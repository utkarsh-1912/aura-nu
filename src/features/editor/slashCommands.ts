/**
 * Slash command registry shared by the TipTap editor and the legacy block editor.
 * Pure data + filtering (no React, no editor imports) so it is unit-testable.
 *
 * Each command carries:
 * - `markdown`: the lines the legacy (Markdown block) editor inserts;
 * - `id`: what the TipTap path maps to an editor command (see runSlashCommand in NoteBodyEditor).
 */

export type SlashCommandId =
  | "h1" | "h2" | "h3"
  | "bullet" | "ordered" | "todo"
  | "table" | "code" | "quote" | "divider"
  | "image" | "wikilink";

export interface SlashCommand {
  id: SlashCommandId;
  label: string;
  hint: string;
  /** Extra search terms (lower case). */
  keywords: string[];
  /** Lines inserted by the legacy Markdown editor. Empty for commands that open UI instead. */
  markdown: string[];
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "h1", label: "Heading 1", hint: "Large section title", keywords: ["h1", "title", "heading"], markdown: ["# "] },
  { id: "h2", label: "Heading 2", hint: "Medium section title", keywords: ["h2", "subtitle", "heading"], markdown: ["## "] },
  { id: "h3", label: "Heading 3", hint: "Small section title", keywords: ["h3", "heading"], markdown: ["### "] },
  { id: "bullet", label: "Bulleted list", hint: "Simple unordered list", keywords: ["ul", "unordered", "bullet", "list"], markdown: ["- "] },
  { id: "ordered", label: "Numbered list", hint: "List with numbering", keywords: ["ol", "ordered", "numbered", "list"], markdown: ["1. "] },
  { id: "todo", label: "Checklist", hint: "Track tasks with checkboxes", keywords: ["todo", "task", "checkbox", "check"], markdown: ["- [ ] "] },
  { id: "table", label: "Table", hint: "Rows and columns", keywords: ["grid", "table", "columns"], markdown: ["| Column 1 | Column 2 |", "|---|---|", "|  |  |"] },
  { id: "code", label: "Code block", hint: "Monospaced code", keywords: ["code", "pre", "snippet", "```"], markdown: ["```", "", "```"] },
  { id: "quote", label: "Quote", hint: "Callout or citation", keywords: ["blockquote", "quote", "citation"], markdown: ["> "] },
  { id: "divider", label: "Divider", hint: "Horizontal rule", keywords: ["hr", "rule", "separator", "line", "---"], markdown: ["---"] },
  { id: "image", label: "Image", hint: "Embed an image from this device or a link", keywords: ["img", "picture", "photo"], markdown: [] },
  { id: "wikilink", label: "Link to note", hint: "Insert a [[wikilink]] to another note", keywords: ["link", "wikilink", "note", "[["], markdown: ["[["] },
];

/**
 * Filters and ranks commands for a query typed after "/".
 * Label prefix > keyword prefix > label substring > keyword substring. Empty query returns all, in order.
 */
export function filterSlashCommands(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands];
  const scored: { c: SlashCommand; s: number; i: number }[] = [];
  commands.forEach((c, i) => {
    const label = c.label.toLowerCase();
    const words = label.split(/\s+/);
    let s = 0;
    if (label.startsWith(q)) s = 5;
    else if (words.some((w) => w.startsWith(q))) s = 4;
    else if (c.keywords.some((k) => k.startsWith(q))) s = 3;
    else if (label.includes(q)) s = 2;
    else if (c.keywords.some((k) => k.includes(q)) || c.hint.toLowerCase().includes(q)) s = 1;
    if (s > 0) scored.push({ c, s, i });
  });
  scored.sort((a, b) => b.s - a.s || a.i - b.i);
  return scored.map((x) => x.c);
}

/**
 * Detects an active slash trigger in the text of the current block before the caret.
 * The "/" must start the block or follow whitespace; the query may not contain whitespace and is capped
 * at 32 characters (beyond that the user is clearly typing a path or a fraction, not a command).
 * Returns the query and the offset of the "/" within `textBefore`, or null.
 */
export function detectSlashTrigger(textBefore: string): { query: string; offset: number } | null {
  const m = /(^|\s)\/([^\s/]{0,32})$/.exec(textBefore);
  if (!m) return null;
  const offset = m.index + m[1].length;
  return { query: m[2], offset };
}
