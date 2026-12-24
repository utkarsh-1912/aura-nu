import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { findNoteForEvent, isMeetingNote, listOpenActionItems, meetingNoteFromEvent, parseTasks, readOpenActionItems } from "../../src/features/meetings";
import type { CalendarEvent } from "../../src/features/integrations/types";
import type { NoteLike } from "../../src/features/flows/workspaceApi";
import MeetingsPage from "../../src/pages/MeetingsPage";

const note = (id: string, content: string, extra: Partial<NoteLike> = {}): NoteLike => ({ id, title: `Note ${id}`, content, tags: ["meeting"], folder: "f-general", updatedAt: "2026-12-20T10:00:00Z", ...extra });

const GENERATED = `# Weekly sync

Recorded 2026-12-20, 30:00 of audio.

## Decisions

- [ ] Not an action item: under Decisions

## Action items

- [ ] Send the Q1 plan to finance (Owner: Dana, Due: 2026-12-23) [03:15] [04:02]
- [x] Book the room [05:00]
- [ ] Draft the hiring post [07:30]

## Transcript

**[00:01] You:** - [ ] not a task
`;

describe("parseTasks / listOpenActionItems", () => {
  it("reads only the Action items section, with owner, due and citations removed", () => {
    const t = parseTasks(GENERATED);
    expect(t.map((x) => [x.text, x.owner, x.due, x.checked])).toEqual([
      ["Send the Q1 plan to finance", "Dana", "2026-12-23", false],
      ["Book the room", null, null, true],
      ["Draft the hiring post", null, null, false],
    ]);
  });
  it("without an Action items heading takes all task lines; @owner and 'due' inline; empty and fenced lines skipped", () => {
    const t = parseTasks("Notes\n- [ ] Call @sam due 2026-12-30\n- [ ] \n```\n- [ ] code\n```\n* [ ] Other");
    expect(t.map((x) => [x.text, x.owner, x.due])).toEqual([["Call @sam due 2026-12-30", "sam", "2026-12-30"], ["Other", null, null]]);
  });
  it("lists open items from meeting notes only, dated first, skipping trashed notes", () => {
    const notes = [
      note("a", GENERATED),
      note("b", "## Action items\n- [ ] Later item", { updatedAt: "2026-12-21T10:00:00Z" }),
      note("c", "## Action items\n- [ ] Not a meeting", { tags: [] }),
      note("d", "## Action items\n- [ ] Trashed", { isTrashed: true }),
      note("e", "## Next steps\n- [ ] From calendar note", { tags: [], meetingEventId: "conn_x:1" }),
    ];
    const items = listOpenActionItems(notes);
    expect(items.map((i) => `${i.noteId}:${i.text}`)).toEqual(["a:Send the Q1 plan to finance", "b:Later item", "e:From calendar note", "a:Draft the hiring post"]);
    expect(items[0]).toMatchObject({ id: "a:10", owner: "Dana", due: "2026-12-23", noteTitle: "Note a" });
    expect(listOpenActionItems(notes, { limit: 1 })).toHaveLength(1);
    expect(isMeetingNote({ tags: ["Meeting"] })).toBe(true);
  });
  it("reads from the notes backup for pages outside the workspace", () => {
    const s = new Map<string, string>([["aura-notes-backup-a@x.com", JSON.stringify([note("a", GENERATED)])]]);
    expect(readOpenActionItems({ getItem: (k) => s.get(k) ?? null }, "a@x.com")).toHaveLength(2);
    expect(readOpenActionItems({ getItem: () => "corrupt{" }, "a@x.com")).toEqual([]);
  });
});

const EVENT: CalendarEvent = {
  id: "conn_a:g1", providerEventId: "g1", connectionId: "conn_a", connectorId: "google_calendar", title: "Design review",
  start: "2026-12-22T13:00:00.000Z", end: "2026-12-22T14:00:00.000Z", allDay: false,
  attendees: [
    { name: "Bob", email: "bob@contoso.com", response: "accepted", organizer: true, self: false },
    { name: null, email: "cy@contoso.com", response: "none", organizer: false, self: false },
    { name: "Dee", email: "dee@contoso.com", response: "declined", organizer: false, self: false },
  ],
  organizer: { name: "Bob", email: "bob@contoso.com" }, conferenceUrl: "https://teams.microsoft.com/l/x", location: null, htmlLink: null,
};

describe("meetingNoteFromEvent", () => {
  it("prefills title, time, join link and attendees (not those who declined), with an Action items section", () => {
    const n = meetingNoteFromEvent(EVENT, { timeZone: "UTC" });
    expect(n.title).toBe("Design review");
    expect(n.tags).toEqual(["meeting"]);
    expect(n.meetingEventId).toBe("conn_a:g1");
    expect(n.content).toContain("13:00 to 14:00 (UTC)");
    expect(n.content).toContain("**Join:** https://teams.microsoft.com/l/x");
    expect(n.content).toContain("- Bob (bob@contoso.com, organizer)");
    expect(n.content).toContain("- cy@contoso.com");
    expect(n.content).not.toContain("Dee");
    expect(n.content).toContain("## Action items");
    // The empty template contributes no action items.
    expect(listOpenActionItems([note("n", n.content)])).toEqual([]);
    expect(findNoteForEvent([note("n", n.content, { meetingEventId: "conn_a:g1" })], "conn_a:g1")?.id).toBe("n");
  });
});

describe("MeetingsPage (server render)", () => {
  it("renders the three sections and open action items from storage, with loading states for API data", () => {
    const store = new Map<string, string>([["aura-notes-backup-a@x.com", JSON.stringify([note("a", GENERATED)])]]);
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const never = () => new Promise<never>(() => undefined);
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/meetings"]}>
        <MeetingsPage userEmail="a@x.com" storage={storage} integrationsApi={{ upcomingCalendar: never } as any} meetingsApi={{ list: never } as any} />
      </MemoryRouter>,
    );
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain("Upcoming (next 24 hours)");
    expect(html).toContain("Recent recordings");
    expect(html).toContain("Send the Q1 plan to finance");
    expect(html).toMatch(/(Due|Overdue) 2026-12-23/); // the label depends on today's date
    expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
