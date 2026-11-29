import { describe, expect, it } from "vitest";
import {
  columnsForWidth,
  dueReminders,
  firstName,
  folderTint,
  formatRelativeTime,
  groupIntoSections,
  isBoardScope,
  notesForScope,
  omniboxSubmit,
  parseOmnibox,
  previewBlocks,
  pushRecent,
  resolveRecent,
  substringMatches,
  windowRows,
} from "../../src/features/board/boardModel";
import type { Folder, Note, Reminder } from "../../src/types";

const note = (id: string, over: Partial<Note> = {}): Note => ({
  id,
  workspaceId: "ws",
  title: id,
  content: "",
  tags: [],
  isPinned: false,
  isShared: false,
  isFavorite: false,
  folder: "f-a",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  wordCount: 0,
  readingTime: 0,
  ...over,
});
const folder = (id: string, over: Partial<Folder> = {}): Folder => ({ id, workspaceId: "ws", name: id.toUpperCase(), ...over });

describe("scopes", () => {
  it("boards everything except trash, archive and smart folders", () => {
    expect(isBoardScope("Dashboard")).toBe(true);
    expect(isBoardScope("All Notes")).toBe(true);
    expect(isBoardScope("folder-1")).toBe(true);
    expect(isBoardScope("Trash")).toBe(false);
    expect(isBoardScope("Archive")).toBe(false);
    expect(isBoardScope("smart:x")).toBe(false);
    expect(isBoardScope(null)).toBe(false);
  });

  it("filters live notes per scope", () => {
    const notes = [
      note("a", { isFavorite: true }),
      note("b", { isTrashed: true, isFavorite: true }),
      note("c", { folder: "f-b", isPinned: true }),
      note("d", { isArchived: true }),
    ];
    expect(notesForScope(notes, "All Notes").map((n) => n.id)).toEqual(["a", "c"]);
    expect(notesForScope(notes, "Favorites").map((n) => n.id)).toEqual(["a"]);
    expect(notesForScope(notes, "Pinned").map((n) => n.id)).toEqual(["c"]);
    expect(notesForScope(notes, "f-b").map((n) => n.id)).toEqual(["c"]);
  });
});

describe("groupIntoSections", () => {
  const folders = [folder("f-a"), folder("f-b"), folder("f-c", { parentId: "f-a" }), folder("f-empty")];

  it("creates one section per folder in tree order with pinned-then-recent notes", () => {
    const notes = [
      note("old", { updatedAt: "2026-01-01T00:00:00Z" }),
      note("new", { updatedAt: "2026-03-01T00:00:00Z" }),
      note("pin", { isPinned: true, updatedAt: "2025-01-01T00:00:00Z" }),
      note("child", { folder: "f-c" }),
      note("b1", { folder: "f-b" }),
    ];
    const s = groupIntoSections(notes, folders);
    expect(s.map((x) => x.folderId)).toEqual(["f-a", "f-c", "f-b"]);
    expect(s[0].notes.map((n) => n.id)).toEqual(["pin", "new", "old"]);
  });

  it("includes empty folders only when asked and collects orphans", () => {
    const s = groupIntoSections([note("x", { folder: "gone" })], folders, { includeEmpty: true });
    expect(s.map((x) => x.folderId)).toEqual(["f-a", "f-c", "f-b", "f-empty", null]);
    expect(s[s.length - 1]).toMatchObject({ title: "Other notes", notes: [{ id: "x" }] });
    expect(groupIntoSections([], folders)).toEqual([]);
  });

  it("limits to a folder subtree", () => {
    const notes = [note("a1"), note("c1", { folder: "f-c" }), note("b1", { folder: "f-b" }), note("o", { folder: "gone" })];
    const s = groupIntoSections(notes, folders, { scopeFolderId: "f-a", includeEmpty: true });
    expect(s.map((x) => x.folderId)).toEqual(["f-a", "f-c"]);
    expect(groupIntoSections(notes, folders, { scopeFolderId: "missing" })).toEqual([]);
  });

  it("only accepts real colour values as tints", () => {
    expect(folderTint("#3b82f6")).toBe("#3b82f6");
    expect(folderTint("rgb(1, 2, 3)")).toBe("rgb(1, 2, 3)");
    expect(folderTint("bg-blue-500")).toBe("var(--c-accent)");
    expect(folderTint("red;background:url(x)")).toBe("var(--c-accent)");
    expect(folderTint(undefined)).toBe("var(--c-accent)");
  });
});

describe("previewBlocks", () => {
  it("renders paragraphs and bullet lists without markdown syntax", () => {
    const md = "# Title\n\nSome **bold** text\nwrapped.\n\n- one\n- [x] two\n* three\n\n```js\ncode()\n```\n![img](x.png)\n\nEnd [link](http://a).";
    expect(previewBlocks(md)).toEqual([
      { type: "p", text: "Title" },
      { type: "p", text: "Some bold text wrapped." },
      { type: "ul", items: ["one", "two", "three"] },
      { type: "p", text: "End link." },
    ]);
  });

  it("handles html content, empty and locked notes", () => {
    expect(previewBlocks("<p>Hello</p><ul><li>a</li><li>b</li></ul>")).toEqual([
      { type: "p", text: "Hello" },
      { type: "ul", items: ["a", "b"] },
    ]);
    expect(previewBlocks("")).toEqual([]);
    expect(previewBlocks(undefined)).toEqual([]);
  });

  it("is bounded for very long notes", () => {
    const long = Array.from({ length: 2000 }, (_, i) => `- item ${i}`).join("\n");
    const blocks = previewBlocks(long, 100);
    const items = blocks[0].type === "ul" ? blocks[0].items : [];
    expect(items.length).toBeLessThan(30);
  });
});

describe("formatRelativeTime", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  it("formats like the reference", () => {
    expect(formatRelativeTime(ago(10_000), now)).toBe("just now");
    expect(formatRelativeTime(ago(60_000), now)).toBe("1 minute ago");
    expect(formatRelativeTime(ago(2 * 60_000), now)).toBe("2 minutes ago");
    expect(formatRelativeTime(ago(3 * 3600_000), now)).toBe("3 hours ago");
    expect(formatRelativeTime(ago(26 * 3600_000), now)).toBe("1 day ago");
    expect(formatRelativeTime(ago(65 * 86400_000), now)).toBe("2 months ago");
    expect(formatRelativeTime(ago(800 * 86400_000), now)).toBe("2 years ago");
  });
  it("handles future and invalid input", () => {
    expect(formatRelativeTime(new Date(now + 60_000).toISOString(), now)).toBe("just now");
    expect(formatRelativeTime("nope", now)).toBe("");
    expect(formatRelativeTime(undefined, now)).toBe("");
  });
});

describe("omnibox", () => {
  it("parses live intent", () => {
    expect(parseOmnibox("   ")).toEqual({ kind: "empty" });
    expect(parseOmnibox(" roadmap ")).toEqual({ kind: "search", query: "roadmap" });
    expect(parseOmnibox("? summarise my week")).toEqual({ kind: "ask", prompt: "summarise my week" });
    expect(parseOmnibox("??")).toEqual({ kind: "empty" });
  });
  it("decides what Enter does", () => {
    expect(omniboxSubmit("", ["a"])).toEqual({ kind: "none" });
    expect(omniboxSubmit("roadmap", ["a", "b"])).toEqual({ kind: "open", noteId: "a" });
    expect(omniboxSubmit("what is due", [])).toEqual({ kind: "ask", prompt: "what is due" });
    expect(omniboxSubmit("?roadmap", ["a"])).toEqual({ kind: "ask", prompt: "roadmap" });
  });
  it("substring fallback matches title, body and tags", () => {
    const notes = [note("a", { title: "Roadmap" }), note("b", { content: "the ROADMAP" }), note("c", { tags: ["road"] }), note("d")];
    expect(substringMatches(notes, "road")).toEqual(["a", "b", "c"]);
    expect(substringMatches(notes, " ")).toEqual([]);
  });
});

describe("reminders, recent notes, layout", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  it("counts open reminders that are due", () => {
    const r = (id: string, date: string, completed = false): Reminder => ({ id, workspaceId: "ws", text: id, date, completed });
    const list = [r("past", "2026-11-28T10:00:00Z"), r("future", "2026-12-30T10:00:00Z"), r("done", "2026-11-01T00:00:00Z", true), r("bad", "soon"), r("old", "2026-11-01")];
    expect(dueReminders(list, now).map((x) => x.id)).toEqual(["old", "past"]);
  });

  it("tracks recent ids and resolves them", () => {
    let ids: string[] = [];
    ids = pushRecent(ids, "a");
    ids = pushRecent(ids, "b");
    ids = pushRecent(ids, "a");
    expect(ids).toEqual(["a", "b"]);
    expect(pushRecent(ids, "a")).toBe(ids);
    expect(pushRecent(["1", "2", "3"], "4", 3)).toEqual(["4", "1", "2"]);
    const notes = [note("a"), note("b", { isTrashed: true }), note("c", { workspaceId: "other" }), note("d")];
    expect(resolveRecent(["d", "b", "c", "a", "zzz"], notes, "ws").map((n) => n.id)).toEqual(["d", "a"]);
    expect(resolveRecent(["d", "a"], notes, "ws", 1).map((n) => n.id)).toEqual(["d"]);
  });

  it("picks columns and visible rows", () => {
    expect(columnsForWidth(1000)).toBe(3);
    expect(columnsForWidth(600)).toBe(2);
    expect(columnsForWidth(360)).toBe(1);
    expect(windowRows({ rows: 100, rowHeight: 300, top: 0, viewport: 900, overscan: 0 })).toEqual({ start: 0, end: 3 });
    expect(windowRows({ rows: 100, rowHeight: 300, top: -3000, viewport: 900, overscan: 1 })).toEqual({ start: 9, end: 14 });
    expect(windowRows({ rows: 5, rowHeight: 300, top: 2000, viewport: 900 })).toEqual({ start: 0, end: 0 });
    expect(windowRows({ rows: 0, rowHeight: 300, top: 0, viewport: 900 })).toEqual({ start: 0, end: 0 });
  });

  it("derives a first name", () => {
    expect(firstName("Jane Doe", "x@y.z")).toBe("Jane");
    expect(firstName(null, "jane.doe@acme.com")).toBe("Jane");
    expect(firstName("", "")).toBe("");
  });
});
