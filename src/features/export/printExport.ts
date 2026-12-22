/**
 * PDF export without a PDF library: a print-ready HTML document (one note per page, print stylesheet) shown in a
 * hidden same-origin iframe, then the browser's print dialog ("Save as PDF").
 *
 * - buildPrintHtml is pure: note Markdown -> sanitised HTML (core/markdown), attachment images pointed at URLs the
 *   caller resolved (object URLs fetched with auth), other attachments shown as "name (attached file)".
 * - printNotes resolves images, writes the document, waits for images to load (bounded), prints and cleans up.
 * Colours are fixed print values (black on white) on purpose: theme tokens do not apply on paper.
 */
import { markdownToHtml } from "../../core/markdown";
import type { Note } from "../../types";
import { resolveAttachmentUrl } from "../attachments/client";
import { findAttachmentIds, parseAttachmentRef } from "../attachments/refs";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export const PRINT_CSS = `
@page { size: auto; margin: 18mm 16mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; }
body { font: 11pt/1.55 Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
.note { break-after: page; page-break-after: always; }
.note:last-child { break-after: auto; page-break-after: auto; }
.note-header { border-bottom: 1px solid #ccc; margin-bottom: 14pt; padding-bottom: 6pt; }
.note-title { font-size: 20pt; font-weight: 600; margin: 0 0 4pt; line-height: 1.25; }
.note-meta { color: #555; font-size: 9pt; }
.note-body h1 { font-size: 16pt; } .note-body h2 { font-size: 14pt; } .note-body h3 { font-size: 12pt; }
.note-body h1, .note-body h2, .note-body h3 { break-after: avoid; page-break-after: avoid; margin: 14pt 0 6pt; }
.note-body p, .note-body li { orphans: 3; widows: 3; }
.note-body img { max-width: 100%; height: auto; break-inside: avoid; page-break-inside: avoid; }
.note-body pre, .note-body blockquote, .note-body table, .note-body figure { break-inside: avoid; page-break-inside: avoid; }
.note-body pre { background: #f5f5f5; border: 1px solid #ddd; border-radius: 4px; padding: 8pt; white-space: pre-wrap; font: 9pt/1.45 "JetBrains Mono", ui-monospace, monospace; }
.note-body code { font: 9.5pt "JetBrains Mono", ui-monospace, monospace; }
.note-body blockquote { border-left: 3px solid #bbb; margin: 8pt 0; padding: 2pt 10pt; color: #333; }
.note-body table { border-collapse: collapse; width: 100%; font-size: 10pt; }
.note-body th, .note-body td { border: 1px solid #ccc; padding: 4pt 6pt; text-align: left; vertical-align: top; }
.note-body a { color: #111; text-decoration: underline; }
.note-body a[href^="http"]::after { content: " (" attr(href) ")"; color: #555; font-size: 8.5pt; word-break: break-all; }
.note-body ul.contains-task-list, .note-body ul[data-type="taskList"] { list-style: none; padding-left: 1.2em; }
.attachment-file { border: 1px solid #ccc; border-radius: 4px; padding: 0 4pt; font-size: 9.5pt; }
.attachment-missing { color: #555; font-style: italic; }
@media screen { body { max-width: 760px; margin: 24px auto; padding: 0 16px; } .note { border-bottom: 1px dashed #ccc; padding-bottom: 24px; margin-bottom: 24px; } }
`;

export interface PrintOptions {
  /** Document title (the default PDF file name in most browsers). */
  title?: string;
  /** URL to show for an attachment image (object URL); null = show a "not available" marker. */
  imageUrl?: (id: string) => string | null;
  /** Locale for dates. */
  locale?: string;
}

const fmtDate = (iso: string, locale?: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString(locale, { year: "numeric", month: "short", day: "numeric" });
};

/** Replaces attachment <img>/<a> in sanitised HTML for print. */
export function printAttachments(html: string, imageUrl: (id: string) => string | null): string {
  return html
    .replace(/<img\b([^>]*?)\bsrc="([^"]*)"([^>]*)>/gi, (m, pre: string, src: string, post: string) => {
      const id = parseAttachmentRef(src);
      if (!id) return m;
      const url = imageUrl(id);
      const alt = /\balt="([^"]*)"/i.exec(pre + post)?.[1] ?? "";
      return url ? `<img${pre}src="${esc(url)}"${post}>` : `<span class="attachment-missing">[Image not available${alt ? `: ${alt}` : ""}]</span>`;
    })
    .replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (m, href: string, inner: string) =>
      parseAttachmentRef(href) ? `<span class="attachment-file">${inner} (attached file)</span>` : m);
}

/** Full print document for one or more notes. */
export function buildPrintHtml(notes: Note[], opts: PrintOptions = {}): string {
  const imageUrl = opts.imageUrl ?? (() => null);
  const sections = notes.map((n) => {
    const meta = [n.updatedAt && `Updated ${fmtDate(n.updatedAt, opts.locale)}`, n.tags?.length ? n.tags.map((t) => `#${t}`).join(" ") : ""]
      .filter(Boolean).map((x) => esc(String(x))).join(" · ");
    const body = printAttachments(markdownToHtml(n.content), imageUrl);
    return `<article class="note"><header class="note-header"><h1 class="note-title">${esc(n.title || "Untitled")}</h1>${meta ? `<div class="note-meta">${meta}</div>` : ""}</header><div class="note-body">${body}</div></article>`;
  });
  const title = esc(opts.title ?? (notes.length === 1 ? notes[0].title || "Untitled" : "Aura notes"));
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${PRINT_CSS}</style></head><body>${sections.join("")}</body></html>`;
}

const waitForImages = (doc: Document, timeoutMs: number) => Promise.race([
  Promise.all(Array.from(doc.images).map((img) => (img.complete ? Promise.resolve() : new Promise<void>((r) => { img.onload = img.onerror = () => r(); })))),
  new Promise<void>((r) => setTimeout(r, timeoutMs)),
]);

export interface PrintNotesOptions extends Omit<PrintOptions, "imageUrl"> {
  /** Defaults to the authed object-URL cache. */
  resolveImage?: (id: string) => Promise<string>;
  imageTimeoutMs?: number;
}

/** Opens the print dialog for `notes` (the user picks "Save as PDF"). Resolves once the dialog was opened. */
export async function printNotes(notes: Note[], opts: PrintNotesOptions = {}): Promise<{ missingImages: string[] }> {
  const resolve = opts.resolveImage ?? resolveAttachmentUrl;
  const urls = new Map<string, string>();
  const missingImages: string[] = [];
  for (const id of new Set(notes.flatMap((n) => findAttachmentIds(n.content)))) {
    try { urls.set(id, await resolve(id)); } catch { missingImages.push(id); }
  }
  const html = buildPrintHtml(notes, { ...opts, imageUrl: (id) => urls.get(id) ?? null });
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.title = "Print preview";
  Object.assign(frame.style, { position: "fixed", right: "0", bottom: "0", width: "0", height: "0", border: "0", visibility: "hidden" });
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    throw new Error("Printing is not available in this browser");
  }
  doc.open();
  doc.write(html);
  doc.close();
  await waitForImages(doc, opts.imageTimeoutMs ?? 8000);
  const cleanup = () => setTimeout(() => frame.remove(), 500);
  win.addEventListener("afterprint", cleanup, { once: true });
  win.focus();
  win.print();
  // Some browsers never fire afterprint for iframes; remove after a minute regardless.
  setTimeout(() => frame.isConnected && frame.remove(), 60_000);
  return { missingImages };
}
