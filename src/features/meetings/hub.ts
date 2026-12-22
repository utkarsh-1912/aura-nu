/**
 * Meetings hub helpers (pure, no React): open action items across meeting notes, and meeting notes started
 * from calendar events. Used by src/pages/MeetingsPage.tsx and available to other features (the inbox):
 *
 *   import { listOpenActionItems, readOpenActionItems } from "../features/meetings";
 *   const items = readOpenActionItems(localStorage, userEmail);          // from the notes backup
 *   const items = listOpenActionItems(notes);                            // from notes you already hold
 *
 * A note counts as a meeting note when it is tagged "meeting" (what "Save as note" and "Start notes" write),
 * or carries `meetingEventId`. Items are the unchecked task lines (`- [ ] ...`) under an "Action items"
 * heading; a meeting note without that heading contributes all of its unchecked task lines.
 */
import { readLocalNotes } from "../flows/localBinding";
import type { NoteLike } from "../flows/workspaceApi";
import type { CalendarEvent } from "../integrations/types";

export const MEETING_TAG = "meeting";

export interface OpenActionItem {
  /** `<noteId>:<line>`: stable while the note's lines above it do not move. */
  id: string;
  noteId: string;
  noteTitle: string;
  workspaceId: string | null;
  text: string;
  /** From "(Owner: Name, Due: YYYY-MM-DD)" (the meeting note format) or "Owner: Name" / "@Name" in the line. */
  owner: string | null;
  /** YYYY-MM-DD when stated. */
  due: string | null;
  /** 0-based line index in the note content. */
  line: number;
  noteUpdatedAt: string | null;
}

export interface ParsedTask { text: string; owner: string | null; due: string | null; line: number; checked: boolean }

const TASK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s?(.*)$/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const ACTION_HEADING_RE = /^(?:open\s+)?(?:action\s*items?|actions|next\s+steps|tasks|to-?dos?)\s*:?$/i;

export const isMeetingNote = (n: Pick<NoteLike, "tags"> & { meetingEventId?: unknown }) =>
  (n.tags ?? []).some((t) => t.toLowerCase() === MEETING_TAG) || typeof n.meetingEventId === "string";

/** Task lines of a markdown note, with owner/due parsed and timestamp citations ("[03:15]") removed. */
export function parseTasks(markdown: string): ParsedTask[] {
  const lines = (markdown ?? "").split(/\r?\n/);
  const all: (ParsedTask & { inAction: boolean })[] = [];
  let section: { level: number; action: boolean } | null = null;
  let hasActionHeading = false;
  let inFence = false;
  lines.forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) { inFence = !inFence; return; }
    if (inFence) return;
    const h = HEADING_RE.exec(raw);
    if (h) {
      const level = h[1].length;
      const action = ACTION_HEADING_RE.test(h[2].replace(/[*_`]/g, "").trim());
      if (action) { section = { level, action: true }; hasActionHeading = true; }
      else if (!section || level <= section.level) section = { level, action: false };
      return;
    }
    const m = TASK_RE.exec(raw);
    if (!m) return;
    let text = m[2].trim();
    let owner: string | null = null, due: string | null = null;
    const meta = /\((?:[^()]*?(?:Owner|Due):[^()]*)\)/i.exec(text);
    if (meta) {
      owner = /Owner:\s*([^,()]+)/i.exec(meta[0])?.[1]?.trim() || null;
      due = /Due:\s*(\d{4}-\d{2}-\d{2})/i.exec(meta[0])?.[1] ?? null;
      text = text.replace(meta[0], " ");
    }
    if (!owner) { const at = /(?:^|\s)@([A-Za-z][\w.-]{0,40})/.exec(text); if (at) owner = at[1]; }
    if (!due) due = /\b(?:due|by)\s*:?\s*(\d{4}-\d{2}-\d{2})\b/i.exec(text)?.[1] ?? null;
    text = text.replace(/\[(?:\d{1,2}:)?\d{2}:\d{2}\]/g, " ").replace(/\s+/g, " ").trim();
    if (!text) return;
    all.push({ text: text.slice(0, 500), owner: owner?.slice(0, 120) ?? null, due, line: i, checked: m[1] !== " ", inAction: !!(section as { action: boolean } | null)?.action });
  });
  return all.filter((t) => !hasActionHeading || t.inAction).map(({ inAction: _x, ...t }) => t);
}

/** Open (unchecked) action items across meeting notes. Sorted by due date (dated first), then newest note. */
export function listOpenActionItems(notes: readonly NoteLike[], opts: { limit?: number } = {}): OpenActionItem[] {
  const out: OpenActionItem[] = [];
  for (const n of notes) {
    if (n.isTrashed || n.isArchived || !isMeetingNote(n)) continue;
    for (const t of parseTasks(n.content ?? "")) {
      if (t.checked) continue;
      out.push({
        id: `${n.id}:${t.line}`, noteId: n.id, noteTitle: n.title || "Untitled", workspaceId: typeof n.workspaceId === "string" && n.workspaceId ? n.workspaceId : null,
        text: t.text, owner: t.owner, due: t.due, line: t.line, noteUpdatedAt: n.updatedAt ?? null,
      });
    }
  }
  out.sort((a, b) => (a.due && b.due ? a.due.localeCompare(b.due) : a.due ? -1 : b.due ? 1 : 0)
    || String(b.noteUpdatedAt ?? "").localeCompare(String(a.noteUpdatedAt ?? "")) || a.line - b.line);
  return opts.limit ? out.slice(0, opts.limit) : out;
}

/** Same, read from this device's notes backup (`aura-notes-backup-<email>`), for pages outside the workspace. */
export function readOpenActionItems(storage: Pick<Storage, "getItem">, email: string, opts: { limit?: number } = {}): OpenActionItem[] {
  return listOpenActionItems(readLocalNotes(storage as Storage, email), opts);
}

// ── notes from calendar events ────────────────────────────────────────────

const pad = (n: number) => String(n).padStart(2, "0");
function when(e: CalendarEvent, timeZone?: string): string {
  if (e.allDay) return `${e.start} (all day)`;
  const fmt = (iso: string, withDate: boolean) => {
    const d = new Date(iso);
    try {
      return new Intl.DateTimeFormat("en-GB", {
        ...(withDate ? { weekday: "short", day: "numeric", month: "short", year: "numeric" } : {}),
        hour: "2-digit", minute: "2-digit", hour12: false, ...(timeZone ? { timeZone } : {}),
      }).format(d);
    } catch { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  };
  return `${fmt(e.start, true)} to ${fmt(e.end, false)}${timeZone ? ` (${timeZone})` : ""}`;
}
const escapeMd = (s: string) => s.replace(/([\\`*_[\]<>#|])/g, "\\$1");

/** Markdown for a meeting note started from a calendar event (agenda, notes, decisions, action items). */
export function meetingNoteFromEvent(e: CalendarEvent, opts: { timeZone?: string } = {}): { title: string; content: string; tags: string[]; meetingEventId: string } {
  const out: string[] = [`**When:** ${when(e, opts.timeZone)}`];
  if (e.conferenceUrl) out.push(`**Join:** ${e.conferenceUrl}`);
  if (e.location && e.location !== e.conferenceUrl) out.push(`**Where:** ${escapeMd(e.location)}`);
  const people = e.attendees.filter((a) => a.response !== "declined");
  if (people.length) {
    out.push("", "**Attendees:**", "");
    for (const a of people) {
      const name = a.name ? escapeMd(a.name) : a.email ?? "Unknown";
      const extra = [a.name && a.email ? a.email : null, a.organizer ? "organizer" : null].filter(Boolean).join(", ");
      out.push(`- ${name}${extra ? ` (${extra})` : ""}`);
    }
  }
  out.push("", "## Agenda", "", "- ", "", "## Notes", "", "", "## Decisions", "", "- ", "", "## Action items", "", "- [ ] ", "");
  return { title: e.title, content: out.join("\n"), tags: [MEETING_TAG], meetingEventId: e.id };
}

/** Existing meeting note for this event (so "Start notes" twice opens the same note). */
export const findNoteForEvent = <N extends NoteLike>(notes: readonly N[], eventId: string): N | undefined =>
  notes.find((n) => !n.isTrashed && n.meetingEventId === eventId);
