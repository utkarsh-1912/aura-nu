/**
 * Fixes for gaps in the shared importers (src/import/*), applied around them so that module stays untouched.
 *
 * Evernote (.enex)
 *   - Notebook: .enex carries no notebook name, and Evernote's desktop export is per notebook, so the file name
 *     becomes the folder ("Work.enex" -> folder "Work"). Generic names ("Export", "Evernote", "notes") are ignored.
 *   - Evernote 10 checklists are `<ul style="--en-todo:true"><li style="--en-checked:true">`, not `<en-todo>`;
 *     the shared converter dropped the checkbox. They are rewritten to `<en-todo>` first.
 *   - Note links (`evernote:///view/...`, `https://www.evernote.com/shard/.../nl/...`) were stripped by the sanitiser
 *     and left as plain text. They now become [[wikilinks]] to the linked note's title (the link text).
 *   - Literal [[wikilinks]] typed in a note survived only as escaped "\[\[x\]\]"; they are unescaped.
 * Notion
 *   - Notion's Markdown export writes callout blocks as raw HTML (`<aside>`), per notion.com/help/export-your-content.
 *     They are converted to Markdown blockquotes instead of being left as HTML text.
 * Apple Notes and Markdown (Obsidian vaults)
 *   - Inline #hashtags are Apple Notes' and Obsidian's tag syntax; they are added to the note's tags.
 */
import { extractHashtags } from "../../core/markdown";
import { importEnex } from "../../import";
import { cleanPath, stripExt, type AttachmentImportOptions, type ImportedNote, type ImportLimits } from "../../import/common";

const GENERIC_ENEX_NAMES = /^(export|exported notes|evernote|notes|my notes|enex|untitled)(\s*\(\d+\))?$/i;

/** Pre-process ENEX XML text: Evernote 10 checklists -> <en-todo>, note links -> [[wikilinks]]. */
export function preprocessEnex(xml: string): string {
  return xml
    .replace(/<ul\b([^>]*)>([\s\S]*?)<\/ul>/gi, (m, attrs: string, inner: string) => {
      if (!/--en-todo\s*:\s*true/i.test(attrs)) return m;
      const items = inner.replace(/<li\b([^>]*)>/gi, (_l, a: string) => `<li><en-todo checked="${/--en-checked\s*:\s*true/i.test(a) ? "true" : "false"}"/>`);
      return `<ul>${items.replace(/<\/?div\b[^>]*>/gi, "")}</ul>`;
    })
    .replace(
      /<a\b[^>]*href\s*=\s*["'](?:evernote:\/\/\/view\/[^"']*|https?:\/\/(?:www\.)?evernote\.com\/(?:shard\/[^"']*\/nl\/|l\/)[^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi,
      (_m, text: string) => {
        const t = text.replace(/<[^>]*>/g, "").replace(/[[\]|]/g, "").replace(/\s+/g, " ").trim();
        return t ? `<span>[[${t}]]</span>` : "";
      },
    );
}

/** Undo turndown's escaping of wikilinks produced from ENML. */
export const unescapeWikilinks = (md: string) => md.replace(/\\\[\\\[([^\]\n]+?)\\\]\\\]/g, (_m, t: string) => `[[${t.replace(/\\(.)/g, "$1")}]]`);

/** Folder name for an .enex file, or undefined for generic export names. */
export function notebookFromFileName(path: string): string | undefined {
  const leaf = cleanPath(path).pop() ?? "";
  const name = stripExt(leaf).replace(/\s+/g, " ").trim();
  return name && !GENERIC_ENEX_NAMES.test(name) ? name.slice(0, 120) : undefined;
}

/** importEnex plus the fixes above. `path` is the .enex file's path (used for the notebook folder). */
export function importEnexFile(xml: string, path: string, limits?: ImportLimits, opts: AttachmentImportOptions = {}): ImportedNote[] {
  const notes = importEnex(preprocessEnex(xml), limits, opts);
  const notebook = notebookFromFileName(path);
  return notes.map((n) => ({
    ...n,
    markdown: unescapeWikilinks(n.markdown),
    folderPath: n.folderPath.length ? n.folderPath : notebook ? [notebook] : [],
  }));
}

/** Notion callouts (raw `<aside>` HTML in Markdown exports) -> blockquotes. */
export function calloutsToBlockquotes(md: string): string {
  return md.replace(/<aside\b[^>]*>([\s\S]*?)<\/aside>/gi, (_m, inner: string) => {
    const lines = inner
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/?(?:p|div|span|strong|em|b|i)\b[^>]*>/gi, (t) => (/^<\/?(p|div)/i.test(t) ? "\n" : ""))
      .replace(/<img\b[^>]*>/gi, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    return lines.length ? "\n" + lines.map((l) => `> ${l}`).join("\n") + "\n" : "";
  }).replace(/\n{3,}/g, "\n\n");
}

export function fixNotionNotes<T extends ImportedNote>(notes: T[]): T[] {
  return notes.map((n) => (/<aside\b/i.test(n.markdown) ? { ...n, markdown: calloutsToBlockquotes(n.markdown).trim() } : n));
}

/** Add inline #hashtags to tags (Apple Notes and Obsidian both use them as tags). */
export function withHashtagTags<T extends ImportedNote>(notes: T[]): T[] {
  return notes.map((n) => {
    const tags = [...new Set([...n.tags, ...extractHashtags(n.markdown)])].slice(0, 50);
    return tags.length === n.tags.length ? n : { ...n, tags };
  });
}
