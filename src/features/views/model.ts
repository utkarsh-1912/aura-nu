/**
 * Pure logic for the database views over notes (TableView, CalendarView, ViewSwitcher): sorting, filtering,
 * row windowing, keyboard grid navigation, calendar grids, grouping by date and the per-user, per-workspace
 * view preference. No React and no DOM (localStorage access is guarded).
 */
import type { Folder, Note, Reminder } from "../../types";

// ── View kinds ──────────────────────────────────────────────────────────────────────────────────

export type ViewKind = "board" | "table" | "calendar" | "list";
export const VIEW_KINDS: readonly ViewKind[] = ["board", "table", "calendar", "list"];
export const isViewKind = (v: unknown): v is ViewKind => typeof v === "string" && (VIEW_KINDS as readonly string[]).includes(v);

export const viewPrefKey = (userEmail: string, workspaceId: string) => `aura-view:${userEmail.trim().toLowerCase()}:${workspaceId}`;

export function readViewPref(userEmail: string, workspaceId: string, fallback: ViewKind = "board", storage: Pick<Storage, "getItem"> | null = safeStorage()): ViewKind {
  try {
    const v = storage?.getItem(viewPrefKey(userEmail, workspaceId));
    return isViewKind(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export function writeViewPref(userEmail: string, workspaceId: string, view: ViewKind, storage: Pick<Storage, "setItem"> | null = safeStorage()): void {
  try {
    storage?.setItem(viewPrefKey(userEmail, workspaceId), view);
  } catch {
    /* storage full or unavailable: the choice lasts for this session only */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// ── Table: columns, sorting, filtering ──────────────────────────────────────────────────────────

export type ColumnId = "title" | "folder" | "tags" | "status" | "createdAt" | "updatedAt" | "wordCount" | "flags";
export type SortDir = "asc" | "desc";
export interface SortSpec {
  column: ColumnId;
  dir: SortDir;
}

export const NOTE_STATUSES = ["Draft", "In Review", "Published", "Archived"] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

export interface ColumnDef {
  id: ColumnId;
  label: string;
  /** Default width in px. */
  width: number;
  minWidth: number;
  editable?: boolean;
  align?: "start" | "end";
}

export const COLUMNS: readonly ColumnDef[] = [
  { id: "title", label: "Title", width: 280, minWidth: 140 },
  { id: "folder", label: "Folder", width: 150, minWidth: 90, editable: true },
  { id: "tags", label: "Tags", width: 200, minWidth: 100, editable: true },
  { id: "status", label: "Status", width: 120, minWidth: 90, editable: true },
  { id: "createdAt", label: "Created", width: 120, minWidth: 90 },
  { id: "updatedAt", label: "Updated", width: 120, minWidth: 90 },
  { id: "wordCount", label: "Words", width: 80, minWidth: 64, align: "end" },
  { id: "flags", label: "Pinned / Fav.", width: 100, minWidth: 80 },
];

export const MAX_COLUMN_WIDTH = 640;
export const clampWidth = (w: number, min: number, max = MAX_COLUMN_WIDTH) => Math.round(Math.min(max, Math.max(min, w)));

export function folderNameOf(folders: Folder[]): (id: string) => string {
  const m = new Map(folders.map((f) => [f.id, f.name]));
  return (id) => m.get(id) ?? id ?? "";
}

const time = (iso: string | undefined) => {
  const t = Date.parse(iso ?? "");
  return Number.isNaN(t) ? 0 : t;
};
const statusRank = (s: Note["status"]) => (s ? NOTE_STATUSES.indexOf(s) : -1);
const collator = typeof Intl !== "undefined" ? new Intl.Collator(undefined, { sensitivity: "base", numeric: true }) : null;
const cmpStr = (a: string, b: string) => (collator ? collator.compare(a, b) : a.localeCompare(b));

/** Stable sort by one column; ties fall back to most recently updated, then id. Does not mutate. */
export function sortNotes(notes: Note[], sort: SortSpec | null, folderName: (id: string) => string = (x) => x): Note[] {
  const out = [...notes];
  const tie = (a: Note, b: Note) => time(b.updatedAt) - time(a.updatedAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (!sort) return out.sort(tie);
  const sign = sort.dir === "asc" ? 1 : -1;
  const by = (a: Note, b: Note): number => {
    switch (sort.column) {
      case "title": return cmpStr(a.title || "", b.title || "");
      case "folder": return cmpStr(folderName(a.folder), folderName(b.folder));
      case "tags": return cmpStr((a.tags ?? []).join(","), (b.tags ?? []).join(","));
      case "status": return statusRank(a.status) - statusRank(b.status);
      case "createdAt": return time(a.createdAt) - time(b.createdAt);
      case "updatedAt": return time(a.updatedAt) - time(b.updatedAt);
      case "wordCount": return (a.wordCount ?? 0) - (b.wordCount ?? 0);
      case "flags": return Number(!!a.isPinned) * 2 + Number(!!a.isFavorite) - (Number(!!b.isPinned) * 2 + Number(!!b.isFavorite));
    }
  };
  return out.sort((a, b) => sign * by(a, b) || tie(a, b));
}

/** Header click: unsorted -> asc -> desc -> unsorted (dates and numbers start descending). */
export function nextSort(cur: SortSpec | null, column: ColumnId): SortSpec | null {
  const firstDir: SortDir = column === "createdAt" || column === "updatedAt" || column === "wordCount" || column === "flags" ? "desc" : "asc";
  if (!cur || cur.column !== column) return { column, dir: firstDir };
  if (cur.dir === firstDir) return { column, dir: firstDir === "asc" ? "desc" : "asc" };
  return null;
}

export interface NoteFilter {
  query?: string;
  status?: NoteStatus | "none" | "";
  tag?: string;
  folder?: string;
  pinnedOnly?: boolean;
  favoritesOnly?: boolean;
  /** Trashed notes are excluded unless true. */
  includeTrashed?: boolean;
  includeArchived?: boolean;
}

export function filterNotes(notes: Note[], f: NoteFilter = {}): Note[] {
  const q = (f.query ?? "").trim().toLowerCase();
  return notes.filter((n) => {
    if (!f.includeTrashed && n.isTrashed) return false;
    if (!f.includeArchived && n.isArchived) return false;
    if (f.pinnedOnly && !n.isPinned) return false;
    if (f.favoritesOnly && !n.isFavorite) return false;
    if (f.folder && n.folder !== f.folder) return false;
    if (f.tag && !(n.tags ?? []).some((t) => t.toLowerCase() === f.tag!.toLowerCase())) return false;
    if (f.status === "none" && n.status) return false;
    if (f.status && f.status !== "none" && n.status !== f.status) return false;
    if (q && !(n.title || "").toLowerCase().includes(q) && !(n.tags ?? []).some((t) => t.toLowerCase().includes(q))) return false;
    return true;
  });
}

/** "a, b ,#c, a" -> ["a","b","c"]: trimmed, "#" stripped, de-duplicated (case-insensitive), max 20 of 40 chars. */
export function parseTags(input: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.split(/[,\n]/)) {
    const t = raw.trim().replace(/^#+/, "").slice(0, 40).trim();
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

export function allTags(notes: Note[]): string[] {
  const m = new Map<string, string>();
  for (const n of notes) for (const t of n.tags ?? []) if (!m.has(t.toLowerCase())) m.set(t.toLowerCase(), t);
  return [...m.values()].sort(cmpStr);
}

// ── Table: virtualisation and keyboard navigation ───────────────────────────────────────────────

export const VIRTUALIZE_AFTER = 200;

/** Rows to render for a scroll position, with spacer heights above and below. */
export function windowRows(scrollTop: number, viewport: number, rowHeight: number, count: number, overscan = 8) {
  if (count <= VIRTUALIZE_AFTER) return { start: 0, end: count, padTop: 0, padBottom: 0 };
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((scrollTop + Math.max(viewport, rowHeight)) / rowHeight) + overscan);
  return { start: first, end: last, padTop: first * rowHeight, padBottom: (count - last) * rowHeight };
}

export interface Cell {
  row: number;
  col: number;
}

/** Grid focus movement for arrow keys, Home/End (row), Ctrl+Home/End (grid), PageUp/PageDown. */
export function moveCell(cell: Cell, key: string, rows: number, cols: number, opts: { ctrl?: boolean; page?: number } = {}): Cell {
  if (rows <= 0 || cols <= 0) return { row: 0, col: 0 };
  const page = Math.max(1, opts.page ?? 10);
  const clampR = (r: number) => Math.max(0, Math.min(rows - 1, r));
  const clampC = (c: number) => Math.max(0, Math.min(cols - 1, c));
  switch (key) {
    case "ArrowDown": return { row: clampR(cell.row + 1), col: cell.col };
    case "ArrowUp": return { row: clampR(cell.row - 1), col: cell.col };
    case "ArrowRight": return { row: cell.row, col: clampC(cell.col + 1) };
    case "ArrowLeft": return { row: cell.row, col: clampC(cell.col - 1) };
    case "Home": return opts.ctrl ? { row: 0, col: 0 } : { row: cell.row, col: 0 };
    case "End": return opts.ctrl ? { row: rows - 1, col: cols - 1 } : { row: cell.row, col: cols - 1 };
    case "PageDown": return { row: clampR(cell.row + page), col: cell.col };
    case "PageUp": return { row: clampR(cell.row - page), col: cell.col };
    default: return cell;
  }
}

// ── Calendar ────────────────────────────────────────────────────────────────────────────────────

export type DateField = "createdAt" | "updatedAt" | "reminder";
export const DATE_FIELDS: ReadonlyArray<{ id: DateField; label: string }> = [
  { id: "reminder", label: "Reminders" },
  { id: "createdAt", label: "Created" },
  { id: "updatedAt", label: "Updated" },
];

/**
 * Whether items of a date field can be dragged to another day. "updatedAt" is written by the app on every
 * save, so it is never editable. "createdAt" is a record of when the note was made: editable only when the
 * host opts in (CalendarView `editableFields`).
 */
export function isFieldEditable(field: DateField, editableFields: readonly DateField[] = ["reminder"]): boolean {
  return field !== "updatedAt" && editableFields.includes(field);
}

export interface CalendarItem {
  /** Unique within the view: `note:<id>` or `reminder:<id>`. */
  key: string;
  kind: "note" | "reminder";
  id: string;
  noteId: string | null;
  title: string;
  /** Raw stored date string. */
  date: string;
  /** Parsed epoch ms (local interpretation for date-only strings). */
  at: number;
  day: string;
  completed?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Local calendar day "YYYY-MM-DD". */
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Parses a stored date; "YYYY-MM-DD" is a local day (not UTC midnight). NaN when unparsable. */
export function parseDate(s: string | undefined): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const t = Date.parse(s ?? "");
  return Number.isNaN(t) ? NaN : t;
}

export function parseDayKey(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function calendarItems(notes: Note[], reminders: Reminder[], field: DateField, opts: { showCompleted?: boolean } = {}): CalendarItem[] {
  const out: CalendarItem[] = [];
  if (field === "reminder") {
    const titles = new Map(notes.map((n) => [n.id, n.title]));
    for (const r of reminders) {
      if (r.completed && !opts.showCompleted) continue;
      const at = parseDate(r.date);
      if (Number.isNaN(at)) continue;
      out.push({
        key: `reminder:${r.id}`, kind: "reminder", id: r.id, noteId: r.noteId ?? null,
        title: r.text || (r.noteId ? titles.get(r.noteId) ?? "" : "") || "Reminder",
        date: r.date, at, day: dayKey(new Date(at)), completed: r.completed,
      });
    }
  } else {
    for (const n of notes) {
      if (n.isTrashed) continue;
      const raw = n[field];
      const at = parseDate(raw);
      if (Number.isNaN(at)) continue;
      out.push({ key: `note:${n.id}`, kind: "note", id: n.id, noteId: n.id, title: n.title || "Untitled", date: raw, at, day: dayKey(new Date(at)) });
    }
  }
  return out.sort((a, b) => a.at - b.at || cmpStr(a.title, b.title));
}

export function groupByDay(items: CalendarItem[]): Map<string, CalendarItem[]> {
  const m = new Map<string, CalendarItem[]>();
  for (const it of items) {
    const list = m.get(it.day);
    if (list) list.push(it);
    else m.set(it.day, [it]);
  }
  return m;
}

/** Start of the week containing `d` (weekStartsOn: 0 = Sunday, 1 = Monday). */
export function startOfWeek(d: Date, weekStartsOn: 0 | 1 = 1): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diff = (x.getDay() - weekStartsOn + 7) % 7;
  x.setDate(x.getDate() - diff);
  return x;
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

/** 6 x 7 days covering the month of `anchor`. */
export function monthGrid(anchor: Date, weekStartsOn: 0 | 1 = 1): Date[] {
  const first = startOfWeek(new Date(anchor.getFullYear(), anchor.getMonth(), 1), weekStartsOn);
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

export function weekDays(anchor: Date, weekStartsOn: 0 | 1 = 1): Date[] {
  const first = startOfWeek(anchor, weekStartsOn);
  return Array.from({ length: 7 }, (_, i) => addDays(first, i));
}

/** Moves the anchor date by one month or week. */
export function shiftAnchor(anchor: Date, mode: "month" | "week", dir: 1 | -1): Date {
  if (mode === "week") return addDays(anchor, 7 * dir);
  return new Date(anchor.getFullYear(), anchor.getMonth() + dir, 1);
}

/**
 * Moves a stored date to another day, keeping the time of day and the storage format:
 * "YYYY-MM-DD" stays date-only, "YYYY-MM-DDTHH:mm" stays a local datetime, anything else becomes ISO.
 */
export function moveDateToDay(stored: string, day: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(stored)) return day;
  const local = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(stored);
  if (local) return day + local[2];
  const t = parseDate(stored);
  const target = parseDayKey(day);
  if (Number.isNaN(t)) return target.toISOString();
  const src = new Date(t);
  target.setHours(src.getHours(), src.getMinutes(), src.getSeconds(), src.getMilliseconds());
  return target.toISOString();
}

/** Agenda for phones: days from `from` (inclusive) that have items, in order, at most `maxDays` days ahead. */
export function agenda(items: CalendarItem[], from: Date, maxDays = 60): Array<{ day: string; items: CalendarItem[] }> {
  const start = dayKey(from);
  const end = dayKey(addDays(from, maxDays));
  const groups = groupByDay(items.filter((i) => i.day >= start && i.day < end));
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, list]) => ({ day, items: list }));
}
