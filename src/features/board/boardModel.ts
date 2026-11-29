/**
 * Pure logic for the board home (no React, no DOM): which routes show a board, how notes group into
 * folder sections, card previews, relative time, omnibox intent, due reminders, recent notes and
 * the windowing math used for very large sections. Covered by tests/board/*.
 */
import { stripMarkdown } from "../../core/markdown";
import { isEncryptedContent } from "../indexes/noteIndexer";
import type { Folder, Note, Reminder } from "../../types";

// ------------------------------------------------------------------ scopes

/** Built-in views the board can render (others: Trash, Archive, smart folders stay list-only). */
export const BOARD_FILTER_SCOPES = ["Dashboard", "All Notes", "Pinned", "Drafts", "Published", "Favorites", "Shared"] as const;
const LIST_ONLY_SCOPES = new Set(["Trash", "Archive"]);
const SMART_PREFIX = "smart:";

/** True when the route's folder context can be shown as a board (a real folder or a filter view). */
export function isBoardScope(scope: string | null | undefined): boolean {
  if (!scope) return false;
  if (LIST_ONLY_SCOPES.has(scope)) return false;
  if (scope.startsWith(SMART_PREFIX)) return false;
  return true;
}

/** Live (not trashed / archived) notes that belong to a scope. Unknown ids are treated as folder ids. */
export function notesForScope(notes: Note[], scope: string): Note[] {
  const live = notes.filter((n) => !n.isTrashed && !n.isArchived);
  switch (scope) {
    case "Dashboard":
    case "All Notes":
      return live;
    case "Pinned":
      return live.filter((n) => n.isPinned);
    case "Drafts":
      return live.filter((n) => n.status === "Draft" || n.tags.includes("Draft"));
    case "Published":
      return live.filter((n) => n.status === "Published" || n.tags.includes("Published"));
    case "Favorites":
      return live.filter((n) => n.isFavorite);
    case "Shared":
      return live.filter((n) => n.isShared);
    default:
      return live.filter((n) => n.folder === scope);
  }
}

// ---------------------------------------------------------------- sections

export interface BoardSection {
  /** Folder id, or null for notes whose folder no longer exists in this workspace. */
  folderId: string | null;
  title: string;
  color?: string;
  notes: Note[];
}

const time = (iso: string | undefined) => {
  const t = Date.parse(iso || "");
  return Number.isNaN(t) ? 0 : t;
};

/** Pinned first, then most recently updated. Stable for equal keys. */
export function sortForBoard(notes: Note[]): Note[] {
  return notes
    .map((n, i) => ({ n, i }))
    .sort((a, b) => Number(!!b.n.isPinned) - Number(!!a.n.isPinned) || time(b.n.updatedAt) - time(a.n.updatedAt) || a.i - b.i)
    .map((x) => x.n);
}

/** Depth-first folder order (parents before children, siblings in stored order). */
export function orderFolders(folders: Folder[], rootId?: string): Folder[] {
  const ids = new Set(folders.map((f) => f.id));
  const byParent = new Map<string, Folder[]>();
  for (const f of folders) {
    const p = f.parentId && ids.has(f.parentId) ? f.parentId : "";
    if (!byParent.has(p)) byParent.set(p, []);
    byParent.get(p)!.push(f);
  }
  const out: Folder[] = [];
  const seen = new Set<string>();
  const walk = (parent: string) => {
    for (const f of byParent.get(parent) || []) {
      if (seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
      walk(f.id);
    }
  };
  if (rootId !== undefined) {
    const root = folders.find((f) => f.id === rootId);
    if (!root) return [];
    seen.add(root.id);
    out.push(root);
    walk(root.id);
  } else {
    walk("");
  }
  return out;
}

/**
 * Groups notes into one section per real folder.
 * - `scopeFolderId`: only that folder and its subfolders.
 * - `includeEmpty`: also list folders without notes (so they can be filled with "+").
 * Notes pointing at a folder that does not exist go to a trailing "Other notes" section.
 */
export function groupIntoSections(
  notes: Note[],
  folders: Folder[],
  opts: { scopeFolderId?: string; includeEmpty?: boolean } = {},
): BoardSection[] {
  const ordered = orderFolders(folders, opts.scopeFolderId);
  const known = new Set(folders.map((f) => f.id));
  const buckets = new Map<string, Note[]>();
  const orphans: Note[] = [];
  for (const n of notes) {
    if (known.has(n.folder)) {
      if (!buckets.has(n.folder)) buckets.set(n.folder, []);
      buckets.get(n.folder)!.push(n);
    } else if (opts.scopeFolderId === undefined) {
      orphans.push(n);
    }
  }
  const sections: BoardSection[] = [];
  for (const f of ordered) {
    const list = buckets.get(f.id) || [];
    if (!list.length && !opts.includeEmpty) continue;
    sections.push({ folderId: f.id, title: f.name || "Untitled folder", color: f.color, notes: sortForBoard(list) });
  }
  if (orphans.length) sections.push({ folderId: null, title: "Other notes", notes: sortForBoard(orphans) });
  return sections;
}

/** Folder colours are user data (hex / rgb / hsl). Anything else (e.g. old Tailwind class names) falls back to the accent. */
export function folderTint(color: string | undefined): string {
  const c = (color || "").trim();
  if (/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(c)) return c;
  if (/^(rgb|rgba|hsl|hsla)\([\d\s.,%/-]+\)$/i.test(c)) return c;
  return "var(--c-accent)";
}

// ----------------------------------------------------------------- preview

export type PreviewBlock = { type: "p"; text: string } | { type: "ul"; items: string[] };

const BULLET_RE = /^\s{0,6}(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;

function htmlToPlainMarkdown(html: string): string {
  return html
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|h[1-6]|li|ul|ol|blockquote|pre)>/gi, "\n\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * Card preview: paragraphs and bullet lists (headings become paragraphs; code, images, tables and
 * rules are skipped). Bounded by `maxChars` so huge notes stay cheap. Locked notes return [].
 */
export function previewBlocks(content: string | undefined, maxChars = 420): PreviewBlock[] {
  if (!content || isEncryptedContent(content)) return [];
  let src = content.length > maxChars * 6 ? content.slice(0, maxChars * 6) : content;
  if (/^\s*<[a-z][\s\S]*>/i.test(src)) src = htmlToPlainMarkdown(src);
  src = src.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "").replace(/```[\s\S]*?(```|$)/g, "\n");

  const blocks: PreviewBlock[] = [];
  let para: string[] = [];
  let used = 0;
  const flushPara = () => {
    if (!para.length) return;
    const text = stripMarkdown(para.join(" "));
    para = [];
    if (text) {
      blocks.push({ type: "p", text });
      used += text.length;
    }
  };
  for (const rawLine of src.split(/\r?\n/)) {
    if (used >= maxChars) break;
    const line = rawLine.trimEnd();
    if (!line.trim()) { flushPara(); continue; }
    if (/^\s*(\|.*\||[-*_]{3,}|!\[[^\]]*\]\([^)]*\)|<img\b.*)\s*$/.test(line)) { flushPara(); continue; }
    const bullet = BULLET_RE.exec(line);
    if (bullet) {
      flushPara();
      const text = stripMarkdown(bullet[1]);
      if (!text) continue;
      const last = blocks[blocks.length - 1];
      if (last && last.type === "ul") last.items.push(text);
      else blocks.push({ type: "ul", items: [text] });
      used += text.length;
      continue;
    }
    if (/^\s{0,3}#{1,6}\s/.test(line)) {
      flushPara();
      para.push(line);
      flushPara();
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (!para.length && last && last.type === "ul" && /^\s{2,}\S/.test(rawLine)) {
      // continuation of the previous bullet
      last.items[last.items.length - 1] += " " + stripMarkdown(line);
      continue;
    }
    para.push(line);
  }
  flushPara();
  return blocks;
}

// ------------------------------------------------------------ relative time

/** "just now", "2 minutes ago", "3 hours ago", "1 day ago", "4 months ago", "2 years ago". */
export function formatRelativeTime(iso: string | undefined, now: number = Date.now()): string {
  const t = Date.parse(iso || "");
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"} ago`;
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return unit(Math.max(1, m), "minute");
  const h = Math.floor(s / 3600);
  if (h < 24) return unit(h, "hour");
  const d = Math.floor(s / 86400);
  if (d < 30) return unit(d, "day");
  const mo = Math.floor(d / 30.44);
  if (mo < 12) return unit(Math.max(1, mo), "month");
  return unit(Math.floor(d / 365.25), "year");
}

// ----------------------------------------------------------------- omnibox

export type OmniboxIntent = { kind: "empty" } | { kind: "search"; query: string } | { kind: "ask"; prompt: string };

/** Live interpretation while typing: a leading "?" means "ask AI" (the board is not filtered). */
export function parseOmnibox(raw: string): OmniboxIntent {
  const text = (raw || "").trim();
  if (!text) return { kind: "empty" };
  if (text.startsWith("?")) {
    const prompt = text.replace(/^\?+/, "").trim();
    return prompt ? { kind: "ask", prompt } : { kind: "empty" };
  }
  return { kind: "search", query: text };
}

export type OmniboxAction = { kind: "none" } | { kind: "open"; noteId: string } | { kind: "ask"; prompt: string };

/** Enter: "?" prompts and searches without matches go to the AI panel; otherwise open the top match. */
export function omniboxSubmit(raw: string, resultIds: string[]): OmniboxAction {
  const intent = parseOmnibox(raw);
  if (intent.kind === "empty") return { kind: "none" };
  if (intent.kind === "ask") return { kind: "ask", prompt: intent.prompt };
  if (resultIds.length === 0) return { kind: "ask", prompt: intent.query };
  return { kind: "open", noteId: resultIds[0] };
}

/** Substring fallback used before the search index is ready (or for punctuation-only queries). */
export function substringMatches(notes: Note[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return notes
    .filter((n) => (n.title || "").toLowerCase().includes(q) || (!isEncryptedContent(n.content) && (n.content || "").toLowerCase().includes(q)) || n.tags.some((t) => t.toLowerCase().includes(q)))
    .map((n) => n.id);
}

// --------------------------------------------------------------- reminders

/** Reminder dates are ISO timestamps or plain YYYY-MM-DD (due from the start of that local day). */
export function reminderTime(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || "");
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
  const t = Date.parse(date || "");
  return Number.isNaN(t) ? NaN : t;
}

/** Open reminders whose time has come, oldest first. Undated / unparsable ones are not "due". */
export function dueReminders(reminders: Reminder[], now: number = Date.now()): Reminder[] {
  return reminders
    .filter((r) => !r.completed && reminderTime(r.date) <= now)
    .sort((a, b) => reminderTime(a.date) - reminderTime(b.date));
}

// ------------------------------------------------------------ recent notes

export const RECENT_STORE_LIMIT = 30;

/** Moves `id` to the front of the list (deduped, bounded). Returns the same array when unchanged. */
export function pushRecent(ids: string[], id: string, limit = RECENT_STORE_LIMIT): string[] {
  if (!id) return ids;
  if (ids[0] === id) return ids;
  return [id, ...ids.filter((x) => x !== id)].slice(0, limit);
}

/** Resolves stored ids against live notes of a workspace, most recent first. */
export function resolveRecent(ids: string[], notes: Note[], workspaceId: string, max = 8): Note[] {
  const byId = new Map(notes.map((n) => [n.id, n]));
  const out: Note[] = [];
  for (const id of ids) {
    const n = byId.get(id);
    if (!n || n.workspaceId !== workspaceId || n.isTrashed || n.isArchived) continue;
    out.push(n);
    if (out.length >= max) break;
  }
  return out;
}

// ---------------------------------------------------------------- layout

/** 3 columns from 880px of board width, 2 from 520px, else 1 (container based, see handoff). */
export function columnsForWidth(width: number): number {
  if (width >= 880) return 3;
  if (width >= 520) return 2;
  return 1;
}

/** Visible row range [start, end) for a fixed-row-height grid that starts `top` px into the viewport. */
export function windowRows(opts: { rows: number; rowHeight: number; top: number; viewport: number; overscan?: number }): { start: number; end: number } {
  const { rows, rowHeight, top, viewport } = opts;
  const overscan = opts.overscan ?? 2;
  if (rows <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.floor(-top / rowHeight);
  const last = Math.ceil((viewport - top) / rowHeight);
  const start = Math.min(rows, Math.max(0, first - overscan));
  const end = Math.max(start, Math.min(rows, last + overscan));
  return { start, end };
}

/** Sections longer than this render with windowing. */
export const VIRTUALIZE_AFTER = 60;

/** First word of a display name, else the email-derived first name, else "". */
export function firstName(displayName: string | null | undefined, email: string): string {
  const fromName = (displayName || "").trim().split(/\s+/)[0];
  if (fromName) return fromName;
  const local = (email || "").split("@")[0] || "";
  const first = local.split(/[._\-+\d]/).filter(Boolean)[0] || "";
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "";
}
