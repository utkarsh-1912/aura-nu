import * as Y from "yjs";

/**
 * Collaborative note schema (single source of truth for client AND server).
 *
 * The note body is the Y.XmlFragment "prosemirror" that @tiptap/extension-collaboration binds to
 * (y-prosemirror layout: one Y.XmlElement per ProseMirror node, named after the node type, with the
 * node attrs as element attributes; text runs are Y.XmlText whose formatting attributes are the mark
 * names mapped to the mark attrs). `meta` (Y.Map) holds flags such as `seeded`.
 *
 * This file depends on yjs only (no DOM, no ProseMirror), so the server can export the shared document
 * back to Markdown for persistence: fragment -> HTML (here) -> Markdown (src/core/markdown.ts).
 */
export const FRAGMENT_KEY = "prosemirror";
export const META_KEY = "meta";

export const getFragment = (doc: Y.Doc) => doc.getXmlFragment(FRAGMENT_KEY);
export const getMeta = (doc: Y.Doc) => doc.getMap<string>(META_KEY);

/** True once the document has content or was seeded (an empty, never-seeded room must never overwrite a note). */
export function hasCollabContent(doc: Y.Doc): boolean {
  return getFragment(doc).length > 0 || getMeta(doc).get("seeded") !== undefined;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => esc(s).replace(/"/g, "&quot;");
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v));

/** camelCase mark/node attribute -> data-* HTML attribute understood by the Markdown pipeline. */
const DATA_ATTRS: Record<string, string> = {
  dataWikilink: "data-wikilink", dataEmbed: "data-embed", dataHeading: "data-heading", dataAlias: "data-alias",
};

function attrString(pairs: Array<[string, unknown]>): string {
  return pairs
    .filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false)
    .map(([k, v]) => ` ${k}="${escAttr(str(v))}"`)
    .join("");
}

/** Mark nesting order: links outermost, inline code innermost. */
const MARK_ORDER = ["link", "bold", "italic", "underline", "strike", "code"];
const MARK_TAG: Record<string, string> = { bold: "strong", italic: "em", underline: "u", strike: "s", code: "code" };

function wrapMarks(text: string, attrs: Record<string, unknown> | undefined): string {
  let html = esc(text).replace(/\n/g, "<br>");
  if (!attrs) return html;
  const names = Object.keys(attrs).sort((a, b) => {
    const ia = MARK_ORDER.indexOf(a), ib = MARK_ORDER.indexOf(b);
    return (ib < 0 ? -1 : ib) - (ia < 0 ? -1 : ia); // innermost first
  });
  for (const name of names) {
    const tag = MARK_TAG[name];
    if (tag) html = `<${tag}>${html}</${tag}>`;
    else if (name === "link") {
      const a = (attrs.link ?? {}) as Record<string, unknown>;
      const extra = Object.entries(DATA_ATTRS).map(([k, h]) => [h, a[k]] as [string, unknown]);
      html = `<a${attrString([["href", a.href], ["title", a.title], ...extra])}>${html}</a>`;
    }
    // Unknown marks (highlight, etc.) keep their text and drop formatting.
  }
  return html;
}

function textToHtml(t: Y.XmlText): string {
  const delta = t.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>;
  return delta.map((d) => (typeof d.insert === "string" ? wrapMarks(d.insert, d.attributes) : "")).join("");
}

function childrenHtml(el: Y.XmlElement | Y.XmlFragment, depth: number): string {
  let out = "";
  for (const c of el.toArray()) out += nodeToHtml(c as Y.XmlElement | Y.XmlText, depth + 1);
  return out;
}

const MAX_DEPTH = 200;

/** List item body: a leading paragraph is unwrapped so single-paragraph items export as tight lists. */
function itemHtml(el: Y.XmlElement, depth: number): string {
  const kids = el.toArray();
  let out = "";
  kids.forEach((c, i) => {
    if (i === 0 && c instanceof Y.XmlElement && c.nodeName === "paragraph") out += childrenHtml(c, depth + 1);
    else out += nodeToHtml(c as Y.XmlElement | Y.XmlText, depth + 1);
  });
  return out;
}

function nodeToHtml(n: Y.XmlElement | Y.XmlText | Y.XmlHook, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  if (n instanceof Y.XmlText) return textToHtml(n);
  if (!(n instanceof Y.XmlElement)) return "";
  const a = n.getAttributes() as Record<string, unknown>;
  const inner = () => childrenHtml(n, depth);
  switch (n.nodeName) {
    case "paragraph": return `<p>${inner()}</p>`;
    case "heading": {
      const l = Math.min(6, Math.max(1, Number(a.level) || 1));
      return `<h${l}>${inner()}</h${l}>`;
    }
    case "blockquote": return `<blockquote>${inner()}</blockquote>`;
    case "bulletList": return `<ul>${inner()}</ul>`;
    case "orderedList": {
      const start = Number(a.start);
      return `<ol${Number.isInteger(start) && start !== 1 ? ` start="${start}"` : ""}>${inner()}</ol>`;
    }
    case "listItem": return `<li>${itemHtml(n, depth)}</li>`;
    case "taskList": return `<ul data-type="taskList">${inner()}</ul>`;
    case "taskItem": {
      const checked = a.checked === true || a.checked === "true";
      return `<li data-type="taskItem" data-checked="${checked ? "true" : "false"}">${itemHtml(n, depth)}</li>`;
    }
    case "codeBlock": {
      const lang = typeof a.language === "string" && /^[A-Za-z0-9_+-]{1,32}$/.test(a.language) ? a.language : "";
      // Code is plain text; marks inside code blocks are not meaningful.
      const code = n.toArray().map((c) => (c instanceof Y.XmlText ? esc(c.toString()) : "")).join("");
      return `<pre><code${lang ? ` class="language-${lang}"` : ""}>${code}</code></pre>`;
    }
    case "horizontalRule": return "<hr>";
    case "hardBreak": return "<br>";
    case "image": return `<img${attrString([["src", a.src], ["alt", a.alt], ["title", a.title]])}>`;
    case "table": return `<table><tbody>${inner()}</tbody></table>`;
    case "tableRow": return `<tr>${inner()}</tr>`;
    case "tableHeader":
    case "tableCell": {
      const tag = n.nodeName === "tableHeader" ? "th" : "td";
      const span = (v: unknown) => (Number(v) > 1 ? Number(v) : null);
      return `<${tag}${attrString([["colspan", span(a.colspan)], ["rowspan", span(a.rowspan)]])}>${inner()}</${tag}>`;
    }
    default:
      // Unknown block: keep its text content rather than dropping user data.
      return inner();
  }
}

/** Serialises the shared fragment to HTML in the flavour src/core/markdown.ts#htmlToMarkdown expects. */
export function fragmentToHtml(fragment: Y.XmlFragment): string {
  return childrenHtml(fragment, 0);
}
