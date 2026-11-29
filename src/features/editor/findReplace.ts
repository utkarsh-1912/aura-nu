/**
 * Pure find / replace over plain text or Markdown source. Used directly by the legacy editor (which edits
 * Markdown) and, per text block, by the TipTap find extension (src/editor/findReplaceExtension.ts).
 */

export interface FindOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
}

export interface TextMatch { index: number; length: number }

/** Upper bound so a one-letter query in a huge note cannot freeze the UI. */
export const MAX_MATCHES = 2000;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
}

/** Builds the search RegExp (global). Returns null for an empty query. */
export function buildFindRegExp(query: string, opts: FindOptions = {}): RegExp | null {
  if (!query) return null;
  let src = escapeRegExp(query);
  // \b only works next to word characters; for queries that start/end with punctuation use lookarounds.
  if (opts.wholeWord) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`;
  return new RegExp(src, opts.caseSensitive ? "gu" : "giu");
}

/** All non-overlapping matches, in order, capped at MAX_MATCHES. */
export function findMatches(text: string, query: string, opts: FindOptions = {}): TextMatch[] {
  const re = buildFindRegExp(query, opts);
  if (!re || !text) return [];
  const out: TextMatch[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) && out.length < MAX_MATCHES) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    out.push({ index: m.index, length: m[0].length });
  }
  return out;
}

/** Replaces every match. `replacement` is literal (no $1 expansion). */
export function replaceAll(text: string, query: string, replacement: string, opts: FindOptions = {}): { text: string; count: number } {
  const matches = findMatches(text, query, opts);
  if (matches.length === 0) return { text, count: 0 };
  let out = "";
  let last = 0;
  for (const m of matches) {
    out += text.slice(last, m.index) + replacement;
    last = m.index + m.length;
  }
  out += text.slice(last);
  return { text: out, count: matches.length };
}

/** Replaces only the n-th match (0-based). Out-of-range n leaves the text unchanged. */
export function replaceNth(text: string, query: string, replacement: string, n: number, opts: FindOptions = {}): { text: string; replaced: boolean } {
  const matches = findMatches(text, query, opts);
  const m = matches[n];
  if (!m) return { text, replaced: false };
  return { text: text.slice(0, m.index) + replacement + text.slice(m.index + m.length), replaced: true };
}

/** Wraps a 0-based match cursor. */
export function stepMatch(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return 0;
  return (((current + dir) % total) + total) % total;
}
