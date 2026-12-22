/**
 * Pure comment logic shared by CommentsPanel, CommentHighlights and tests: anchoring a comment to quoted
 * text (with a note-level fallback when the text is gone), @mention editing and unread state.
 * No React, no DOM, no network.
 */

export interface CommentAnchor {
  quote: string;
  /** Plain-text offset of the quote when the comment was made (a hint; text may have moved since). */
  offset?: number;
  prefix?: string;
  suffix?: string;
}

export interface CommentView {
  id: string;
  threadId: string;
  parentId: string | null;
  authorEmail: string;
  body: string;
  mentions: string[];
  anchor: CommentAnchor | null;
  resolved: boolean;
  resolvedBy: string | null;
  resolvedAt: number | null;
  createdAt: number;
  editedAt: number | null;
}

export interface ThreadView extends CommentView {
  replies: CommentView[];
}

export const MAX_QUOTE = 2000;
const CONTEXT = 32;

// ── Anchoring ───────────────────────────────────────────────────────────────────────────────────

/** Builds an anchor for the plain-text range [from, to). Null when the range holds no visible text. */
export function captureAnchor(text: string, from: number, to: number): CommentAnchor | null {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(text.length, Math.max(from, to));
  const quote = text.slice(a, b);
  if (!quote.trim() || quote.length > MAX_QUOTE) return null;
  return { quote, offset: a, prefix: text.slice(Math.max(0, a - CONTEXT), a), suffix: text.slice(b, b + CONTEXT) };
}

/** Length of the common suffix of `a` and `b`. */
function commonSuffix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}
function commonPrefix(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Finds the anchor's quote in the current text. When the quote occurs more than once, the occurrence whose
 * surrounding text best matches the stored prefix/suffix wins, then the one closest to the offset hint.
 * Returns null when the quote no longer exists: the thread then shows as note-level ("text was removed").
 */
export function locateAnchor(text: string, anchor: CommentAnchor | null | undefined): { from: number; to: number } | null {
  if (!anchor || !anchor.quote) return null;
  const q = anchor.quote;
  let best: { from: number; score: number; dist: number } | null = null;
  for (let i = text.indexOf(q); i !== -1; i = text.indexOf(q, i + 1)) {
    const score =
      (anchor.prefix ? commonSuffix(text.slice(Math.max(0, i - anchor.prefix.length), i), anchor.prefix) : 0) +
      (anchor.suffix ? commonPrefix(text.slice(i + q.length, i + q.length + anchor.suffix.length), anchor.suffix) : 0);
    const dist = anchor.offset === undefined ? 0 : Math.abs(i - anchor.offset);
    if (!best || score > best.score || (score === best.score && dist < best.dist)) best = { from: i, score, dist };
  }
  return best ? { from: best.from, to: best.from + q.length } : null;
}

export type AnchorState = "note" | "anchored" | "detached";

/** "note" = note-level comment, "anchored" = quote found, "detached" = quote removed (falls back to note-level). */
export function anchorState(text: string | null, anchor: CommentAnchor | null): AnchorState {
  if (!anchor) return "note";
  if (text === null) return "anchored"; // text unknown: trust the anchor
  return locateAnchor(text, anchor) ? "anchored" : "detached";
}

// ── Mentions ────────────────────────────────────────────────────────────────────────────────────

/** The `@query` being typed at `caret`, or null. The query may itself contain "@" (an email). */
export function mentionQueryAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const m = /(^|[\s(,;])@([^\s@]*(?:@[^\s@]*)?)$/.exec(before);
  if (!m) return null;
  const start = before.length - m[2].length - 1;
  return { start, query: m[2].toLowerCase() };
}

/** Replaces the `@query` at [start, caret) with `@email ` and returns the new value and caret. */
export function applyMention(value: string, start: number, caret: number, email: string): { value: string; caret: number } {
  const ins = `@${email} `;
  return { value: value.slice(0, start) + ins + value.slice(caret), caret: start + ins.length };
}

export interface Person {
  email: string;
  role: string;
}

/** People whose email starts with (or contains) the query; prefix matches first. Excludes `me`. */
export function suggestPeople(people: Person[], query: string, me: string, max = 6): Person[] {
  const q = query.trim().toLowerCase();
  const pool = people.filter((p) => p.email !== me.toLowerCase());
  const pre = pool.filter((p) => p.email.startsWith(q));
  const mid = pool.filter((p) => !p.email.startsWith(q) && p.email.includes(q));
  return [...pre, ...mid].slice(0, max);
}

/** Splits a body into text and mention segments for rendering (mentions only for delivered emails). */
export function segmentBody(body: string, mentions: string[]): Array<{ text: string; mention?: string }> {
  if (!mentions.length) return [{ text: body }];
  const set = new Set(mentions.map((m) => m.toLowerCase()));
  const out: Array<{ text: string; mention?: string }> = [];
  const re = /@([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
  let last = 0;
  for (const m of body.matchAll(re)) {
    const email = m[1].toLowerCase();
    if (!set.has(email)) continue;
    const i = m.index ?? 0;
    if (i > last) out.push({ text: body.slice(last, i) });
    out.push({ text: m[0], mention: email });
    last = i + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out;
}

// ── Threads ─────────────────────────────────────────────────────────────────────────────────────

/** A thread is unread when someone else wrote in it after the caller last opened the comments. */
export function isThreadUnread(t: ThreadView, lastSeenAt: number | null, me: string): boolean {
  const others = [t, ...t.replies].filter((c) => c.authorEmail !== me);
  if (!others.length) return false;
  if (lastSeenAt === null) return true;
  return others.some((c) => Math.max(c.createdAt, c.editedAt ?? 0) > lastSeenAt);
}

export type ThreadFilter = "open" | "resolved" | "all";

/** Sorts anchored threads in document order (by located position), detached and note-level after. */
export function orderThreads(threads: ThreadView[], text: string | null): ThreadView[] {
  const pos = (t: ThreadView) => {
    if (!t.anchor || text === null) return Number.POSITIVE_INFINITY;
    return locateAnchor(text, t.anchor)?.from ?? Number.POSITIVE_INFINITY;
  };
  return [...threads].map((t) => ({ t, p: pos(t) })).sort((a, b) => a.p - b.p || a.t.createdAt - b.t.createdAt).map((x) => x.t);
}

export function displayName(email: string): string {
  return email.split("@")[0] || email;
}
