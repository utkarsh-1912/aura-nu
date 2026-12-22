/**
 * Markdown file / folder-of-markdown importer (Obsidian-style vaults, plain .md folders).
 * Frontmatter keys understood: title, tags / tag, created / date / created_at, updated / modified / updated_at.
 * Folder structure becomes folderPath (file name excluded). Non-markdown files become attachment metadata
 * of the notes in the same folder are NOT guessed; they are ignored (reported via warnings on the first note).
 * Attachments: pass `assets` (the other picked files: path + size) with `attachments: true`. Relative links / images
 * (`![](img/a.png)`) and Obsidian embeds (`![[a.png]]`, resolved by file name anywhere in the vault, like Obsidian)
 * that point at an allowed file under the size limit become upload placeholders; the caller reads the bytes by `path`.
 */
import { parseFrontmatter, extractHashtags } from "../core/markdown";
import {
  ImportedNote, ImportFile, cleanPath, clampTitle, extOf, firstHeading, normalizeNewlines, stripExt, toIso, DEFAULT_LIMITS, DEFAULT_MAX_ATTACHMENT_BYTES,
  attachmentMarker, importRef, pendingAttachmentMarkdown, resolveRelative, type AttachmentImportOptions, type ImportedAttachment,
} from "./common";
import { typeForFile } from "../features/attachments/mime";

export interface AssetFile { path: string; size: number }

/** Rewrites asset references in one note to placeholders. `dir` = the note's folder segments. */
export function linkMarkdownAssets(md: string, dir: string[], assets: AssetFile[], max = DEFAULT_MAX_ATTACHMENT_BYTES): { markdown: string; attachments: ImportedAttachment[] } {
  const byPath = new Map(assets.map((a) => [cleanPath(a.path).join("/"), a]));
  const byLeaf = new Map<string, AssetFile>();
  for (const a of assets) {
    const leaf = (cleanPath(a.path).pop() ?? "").toLowerCase();
    if (leaf && !byLeaf.has(leaf)) byLeaf.set(leaf, a);
  }
  const attachments: ImportedAttachment[] = [];
  const use = (a: AssetFile): string => {
    const path = cleanPath(a.path).join("/");
    const name = cleanPath(a.path).pop() ?? "file";
    const type = typeForFile(name) ?? undefined;
    if (!type || a.size > max || a.size === 0) {
      if (!attachments.some((x) => x.path === path)) attachments.push({ name, mimeType: type, size: a.size, path });
      return attachmentMarker(name);
    }
    let att = attachments.find((x) => x.path === path && x.ref);
    if (!att) { att = { name, mimeType: type, size: a.size, path, ref: importRef(attachments.length) }; attachments.push(att); }
    return pendingAttachmentMarkdown(name, att.ref!, type);
  };
  let out = md.replace(/!\[\[([^\]|#\n]+)(?:\|[^\]\n]*)?\]\]/g, (m, target: string) => {
    const t = target.trim();
    if (["md", "markdown", ""].includes(extOf(t))) return m; // note embeds stay wikilinks
    const a = byPath.get(cleanPath(t).join("/")) ?? byLeaf.get((cleanPath(t).pop() ?? "").toLowerCase());
    return a ? use(a) : m;
  });
  out = out.replace(/(!?)\[([^\]\n]*)\]\(\s*<?((?![a-z][a-z0-9+.-]*:|#|\/\/)[^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/gi, (m, _b: string, _t: string, href: string) => {
    if (["md", "markdown"].includes(extOf(href.split(/[?#]/)[0]))) return m;
    const p = resolveRelative(dir, href);
    const a = p ? byPath.get(p) : undefined;
    return a ? use(a) : m;
  });
  return { markdown: out, attachments };
}

const pick = (d: Record<string, unknown>, ...keys: string[]) => keys.map((k) => d[k]).find((v) => v !== undefined && v !== "");

export function importMarkdownFiles(
  files: ImportFile[],
  opts: { maxNotes?: number; hashtagsAsTags?: boolean; assets?: AssetFile[] } & AttachmentImportOptions = {},
): ImportedNote[] {
  const max = opts.maxNotes ?? DEFAULT_LIMITS.maxNotes;
  const notes: ImportedNote[] = [];
  let skipped = 0;
  for (const f of files) {
    const segs = cleanPath(f.path);
    const name = segs[segs.length - 1] ?? "";
    if (!["md", "markdown", "mdown"].includes(extOf(name)) || segs.some((s) => s.startsWith(".")) ) { skipped++; continue; }
    if (notes.length >= max) { skipped++; continue; }
    const { data, body } = parseFrontmatter(normalizeNewlines(f.content.slice(0, DEFAULT_LIMITS.maxEntryBytes)));
    const fmTitle = pick(data, "title");
    let md = body.trim();
    let title = typeof fmTitle === "string" ? fmTitle : undefined;
    if (!title) {
      const h = firstHeading(md);
      if (h.title) { title = h.title; md = h.rest.trim(); }
    }
    title = clampTitle(title ?? stripExt(name));
    const rawTags = pick(data, "tags", "tag");
    const tags = new Set<string>((Array.isArray(rawTags) ? rawTags : typeof rawTags === "string" ? rawTags.split(/[,\s]+/) : []).map((t) => String(t).replace(/^#/, "").trim().toLowerCase()).filter(Boolean));
    if (opts.hashtagsAsTags) extractHashtags(md).forEach((t) => tags.add(t));
    let attachments: ImportedAttachment[] = [];
    if (opts.attachments && opts.assets?.length) ({ markdown: md, attachments } = linkMarkdownAssets(md, segs.slice(0, -1), opts.assets, opts.maxAttachmentBytes));
    notes.push({
      title, markdown: md, tags: [...tags].slice(0, 50),
      createdAt: toIso(pick(data, "created", "date", "created_at")) ?? toIso(f.createdAt),
      updatedAt: toIso(pick(data, "updated", "modified", "updated_at")) ?? toIso(f.modifiedAt),
      folderPath: segs.slice(0, -1), attachments, source: "markdown",
    });
  }
  if (skipped && notes.length) notes[0].warnings = [`${skipped} non-markdown, hidden or over-limit file(s) were skipped`];
  return notes;
}
