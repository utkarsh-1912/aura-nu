/**
 * Mem (mem.ai) export importer. Pure functions over bytes/strings: no network, no filesystem, content never executed.
 *
 * WHAT MEM DOCUMENTS (help.mem.ai/migration/save-a-copy, read 2026-12-22) - the current "My Computer" / Obsidian export:
 *   a ZIP with `notes/` (one .md file per note), `collections/` (an index per collection, with links to its notes; a note
 *   in two collections appears in both indexes), `attachments/` (files referenced by notes) and, sometimes,
 *   `export-report.md` (items Mem could not include). Transcripts are included where available; audio is opt-in.
 *   Mem's "Bear or Evernote" destination produces an ENEX file instead (collection names as tags): that goes through
 *   the Evernote importer, not this module.
 *
 * WHAT MEM DOES NOT DOCUMENT, so this module handles it defensively:
 *   - Front matter in note files (keys unknown). If a YAML block exists we read title / tags / collections and the
 *     usual created/updated spellings; otherwise title comes from the first "# " heading, then the file name.
 *   - `manifest.json` (described by Capacities' migration guide, not by Mem): if present and parseable, titles, dates
 *     and collections are read from it; any shape we do not recognise is ignored.
 *   - Link syntax between notes: relative Markdown links (`[x](../notes/y.md)`), `[[wikilinks]]` and mem.ai note URLs
 *     are all resolved to `[[Title]]` when the target is in the export.
 *   - Trailing #hashtags (Capacities says Mem writes them at the end of a note): every #hashtag becomes a tag.
 *   - Legacy JSON (Mem 1.x "export all data" flow; shape from a public 2024 forum sample): an array of
 *     `{ id, title, markdown, tags, created, updated }`. Wrapped arrays (`{ mems: [...] }`, `{ notes: [...] }`) and the
 *     aliases content/text/body/html are accepted too.
 *
 * Dates: only taken from the export's own metadata. File modification times are NOT used, because for an export they
 * are the export time, not when the note was written; the caller's planImport then uses the import time.
 */
import { htmlToMarkdown, parseFrontmatter, extractHashtags } from "../../core/markdown";
import {
  DEFAULT_LIMITS, DEFAULT_MAX_ATTACHMENT_BYTES, ImportError, clampTitle, decodeUtf8, extOf, firstHeading, importRef, normalizeNewlines,
  pendingAttachmentMarkdown, readZip, stripExt, toIso,
  type AttachmentImportOptions, type ImportedAttachment, type ImportedNote, type ImportFile, type ImportLimits,
} from "../../import/common";
import { typeForFile } from "../attachments/mime";

/** ImportedNote with "mem" as an allowed source (the shared union lives outside this folder). */
export type MemImportedNote = Omit<ImportedNote, "source"> & { source: "mem" };

export interface MemImportOptions extends AttachmentImportOptions {
  /** Top-level folder every Mem note goes under. Default "Mem". Empty string = no root folder. */
  rootFolder?: string;
  maxNotes?: number;
}

type Role = "note" | "collection" | "attachment" | "report" | "manifest" | "json" | "other";
const ROOT_DIRS = new Set(["notes", "collections", "attachments"]);
const NOTION_ID = /\s[0-9a-f]{32}(?:\.[a-z]+)?$/i;

const segsOf = (p: string) => p.replace(/\\/g, "/").split("/").filter(Boolean);
const baseKey = (p: string) => {
  let leaf = segsOf(p).pop() ?? "";
  try { leaf = decodeURIComponent(leaf); } catch { /* keep raw */ }
  return stripExt(leaf).trim().toLowerCase();
};

function roleOf(path: string): Role {
  const segs = segsOf(path);
  const leaf = (segs[segs.length - 1] ?? "").toLowerCase();
  const ext = extOf(leaf);
  const dir = segs.slice(0, -1).map((s) => s.toLowerCase()).find((s) => ROOT_DIRS.has(s));
  if (dir === "attachments") return "attachment";
  if (leaf === "export-report.md") return "report";
  if (leaf === "manifest.json") return "manifest";
  if (ext === "json") return "json";
  if (ext !== "md" && ext !== "markdown") return dir ? "attachment" : "other";
  if (dir === "collections") return "collection";
  return "note";
}

/**
 * True when a set of paths (zip entries or a picked folder) has the documented Mem layout: Markdown under `notes/`
 * plus `collections/`, `export-report.md` or `manifest.json`, and no Notion-style 32-hex id suffixes.
 */
export function isMemExportPaths(paths: string[]): boolean {
  let notes = false, marker = false;
  for (const p of paths) {
    const segs = segsOf(p).map((s) => s.toLowerCase());
    const leaf = segs[segs.length - 1] ?? "";
    if (segsOf(p).some((s) => NOTION_ID.test(s))) return false;
    if (segs.slice(0, -1).includes("notes") && (extOf(leaf) === "md" || extOf(leaf) === "markdown")) notes = true;
    if (segs.slice(0, -1).includes("collections") || leaf === "export-report.md" || leaf === "manifest.json") marker = true;
  }
  return notes && marker;
}

/** Decide whether a .zip is a Mem export or (the default) a Notion export, without inflating anything. */
export function detectZipKind(data: Uint8Array, limits: ImportLimits = DEFAULT_LIMITS): "mem" | "notion" {
  try {
    const entries = readZip(data, () => false, limits);
    return isMemExportPaths(entries.map((e) => e.path)) ? "mem" : "notion";
  } catch {
    return "notion"; // let the Notion importer report the archive error
  }
}

/* ----------------------------------------------------------------- metadata helpers */

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined);
const pick = (d: Dict, keys: string[]) => {
  for (const k of keys) { const v = d[k]; if (v !== undefined && v !== null && v !== "") return v; }
  return undefined;
};
const CREATED = ["created", "created_at", "createdAt", "created_time", "createdTime", "date", "creation_date"];
const UPDATED = ["updated", "updated_at", "updatedAt", "updated_time", "updatedTime", "modified", "last_modified", "lastModified", "edited", "last_edited"];
/** Mem/JSON timestamps may be ISO strings or epoch numbers (seconds or milliseconds). */
function dateOf(v: unknown): string | undefined {
  if (typeof v === "number" && isFinite(v)) return toIso(new Date(v < 1e11 ? v * 1000 : v).toISOString());
  return toIso(str(v));
}
/** A list of names from string | string[] | {name|title}[] | "a, b". */
function names(v: unknown): string[] {
  const arr = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return arr
    .map((x) => (isDict(x) ? str(pick(x, ["name", "title", "label"])) : str(x)) ?? "")
    .map((s) => s.replace(/^#/, "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 50);
}
const tagOf = (s: string) => s.toLowerCase().replace(/\s+/g, "-").slice(0, 64);

interface Meta { title?: string; created?: string; updated?: string; collections: string[]; tags: string[]; id?: string }

function metaFromEntry(e: Dict): Meta {
  return {
    title: str(pick(e, ["title", "name"])),
    created: dateOf(pick(e, CREATED)),
    updated: dateOf(pick(e, UPDATED)),
    collections: names(pick(e, ["collections", "collection"])),
    tags: names(pick(e, ["tags", "tag"])),
    id: str(pick(e, ["id", "memId", "mem_id", "uuid"])),
  };
}

function arrayIn(j: unknown): unknown[] | undefined {
  if (Array.isArray(j)) return j;
  if (isDict(j)) for (const k of ["notes", "mems", "items", "data"]) if (Array.isArray(j[k])) return j[k] as unknown[];
  return undefined;
}

/** Parse manifest.json defensively: path/file -> metadata. Unknown shapes yield an empty map. */
function parseManifest(text: string): { byKey: Map<string, Meta>; byId: Map<string, string> } {
  const byKey = new Map<string, Meta>();
  const byId = new Map<string, string>();
  let j: unknown;
  try { j = JSON.parse(text); } catch { return { byKey, byId }; }
  for (const raw of arrayIn(j) ?? []) {
    if (!isDict(raw)) continue;
    const p = str(pick(raw, ["path", "file", "filename", "fileName", "markdownPath", "markdown_path"]));
    if (!p) continue;
    const key = baseKey(p);
    const m = metaFromEntry(raw);
    byKey.set(key, m);
    if (m.id) byId.set(m.id, key);
  }
  return { byKey, byId };
}

/** True when JSON text looks like a legacy Mem export (array of objects with note text). */
export function looksLikeMemJson(text: string): boolean {
  let j: unknown;
  try { j = JSON.parse(text); } catch { return false; }
  const arr = arrayIn(j);
  return !!arr && arr.length > 0 && arr.slice(0, 20).some((e) => isDict(e) && pick(e, ["markdown", "content", "text", "body", "html"]) !== undefined);
}

/* ----------------------------------------------------------------- body transforms */

/** Normalise checklist spellings to GitHub task syntax ("- [ ] " / "- [x] "). Code fences are left alone. */
export function normalizeChecklists(md: string): string {
  let fence = false;
  return md.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return line; }
    if (fence) return line;
    return line
      .replace(/^(\s*)[-*+]\s+\[([ xX])\]\s+/, (_m, i: string, c: string) => `${i}- [${c === " " ? " " : "x"}] `)
      .replace(/^(\s*)\[([ xX])\]\s+/, (_m, i: string, c: string) => `${i}- [${c === " " ? " " : "x"}] `)
      .replace(/^(\s*)(?:[-*+]\s+)?[☐□]\s+/, "$1- [ ] ")
      .replace(/^(\s*)(?:[-*+]\s+)?[☑☒✅✔]\s+/, "$1- [x] ");
  }).join("\n");
}

const MEM_URL = /^https?:\/\/(?:app\.|www\.)?mem\.ai\/(?:m|mem|mems)\/([A-Za-z0-9_-]+)/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

interface LinkCtx {
  titleByKey: Map<string, string>;
  keyById: Map<string, string>;
  attachments: ImportedAttachment[];
  attachmentSizes: Map<string, number>;
  unresolved: Set<string>;
  /** Attachment mode: files by lower-case leaf name (bytes when read from the ZIP, else read later by path). */
  assets?: Map<string, { path: string; size: number; bytes?: Uint8Array }>;
  maxAttachmentBytes?: number;
}

const wikilink = (title: string, text: string) => `[[${title}${text && text !== title ? "|" + text.replace(/[[\]|]/g, "") : ""}]]`;

/** Rewrite links: notes -> [[Title]], attachments -> "[attachment: name]" markers (+ metadata), externals untouched. */
export function rewriteMemLinks(md: string, ctx: LinkCtx): string {
  let out = md.replace(/(!?)\[([^\]\n]*)\]\(\s*<?([^)>\s]+)>?(?:\s+"[^"]*")?\s*\)/g, (m, bang: string, text: string, href: string) => {
    const memId = MEM_URL.exec(href)?.[1];
    if (memId) {
      const key = ctx.keyById.get(memId);
      const title = key ? ctx.titleByKey.get(key) : undefined;
      if (title) return wikilink(title, text);
      ctx.unresolved.add(href);
      return m;
    }
    if (SCHEME.test(href) || href.startsWith("#") || href.startsWith("//")) return m;
    let target = href.split(/[?#]/)[0];
    try { target = decodeURIComponent(target); } catch { /* keep raw */ }
    const ext = extOf(target);
    const segs = segsOf(target);
    const isAttachment = segs.slice(0, -1).some((s) => s.toLowerCase() === "attachments") || (ext !== "md" && ext !== "markdown" && ext !== "");
    if (isAttachment) {
      const name = segs[segs.length - 1] ?? "file";
      const asset = ctx.assets?.get(name.toLowerCase());
      const type = typeForFile(name) ?? undefined;
      if (asset && type && asset.size > 0 && asset.size <= (ctx.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES)) {
        let a = ctx.attachments.find((x) => x.path === asset.path && x.ref);
        if (!a) {
          a = { name, mimeType: type, size: asset.size, path: asset.path, ...(asset.bytes ? { bytes: asset.bytes } : {}), ref: importRef(ctx.attachments.length) };
          ctx.attachments.push(a);
        }
        return pendingAttachmentMarkdown(name, a.ref!, type);
      }
      if (!ctx.attachments.some((a) => a.name === name)) {
        ctx.attachments.push({ name, size: ctx.attachmentSizes.get(name.toLowerCase()) ?? 0, path: target });
      }
      return `[attachment: ${name.replace(/[[\]]/g, "")}]`;
    }
    const key = baseKey(target);
    const title = ctx.titleByKey.get(key);
    if (title) return wikilink(title, bang ? "" : text);
    ctx.unresolved.add(target);
    return wikilink(clampTitle(stripExt(segs[segs.length - 1] ?? text)), text);
  });
  // [[file-name]] -> [[Title]] when the wikilink names a note file whose title differs.
  out = out.replace(/(!?)\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g, (m, bang: string, target: string, anchor: string | undefined, alias: string | undefined) => {
    if (bang) return m;
    const title = ctx.titleByKey.get(target.trim().toLowerCase().replace(/\.md$/, ""));
    if (!title || title === target.trim()) return m;
    return `[[${title}${anchor ?? ""}${alias ? "|" + alias : ""}]]`;
  });
  return out;
}

/** Links inside a collection index (relative Markdown links and wikilinks) -> note keys. */
function collectionTargets(md: string): string[] {
  const out: string[] = [];
  for (const m of md.matchAll(/\[[^\]\n]*\]\(\s*<?([^)>\s]+)>?[^)]*\)/g)) {
    const href = m[1];
    if (SCHEME.test(href) || href.startsWith("#")) continue;
    out.push(baseKey(href.split(/[?#]/)[0]));
  }
  for (const m of md.matchAll(/\[\[([^\]|#\n]+)/g)) out.push(m[1].trim().toLowerCase().replace(/\.md$/, ""));
  return out;
}

/** Bullet lines of export-report.md, as short notices. */
function reportNotices(md: string): string[] {
  const body = parseFrontmatter(normalizeNewlines(md)).body;
  const items = body.split("\n").map((l) => /^\s*(?:[-*+]|\d+\.)\s+(.+)$/.exec(l)?.[1]?.trim()).filter((s): s is string => !!s);
  const lines = items.length ? items : body.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  return lines.slice(0, 30).map((l) => `Mem export report: ${l.slice(0, 300)}`);
}

/* ----------------------------------------------------------------- main entry points */

interface Draft {
  key: string;
  path: string;
  title: string;
  body: string;
  meta: Meta;
  fromJson: boolean;
}

/**
 * Import a Mem export given as text files (a picked/extracted folder, or entries read from the ZIP).
 * `otherPaths` lists files that were not read (attachments), so their sizes can be reported.
 */
export function importMemFiles(
  files: ImportFile[],
  opts: MemImportOptions & { otherPaths?: { path: string; size: number; bytes?: Uint8Array }[] } = {},
): MemImportedNote[] {
  const max = opts.maxNotes ?? DEFAULT_LIMITS.maxNotes;
  const root = opts.rootFolder ?? "Mem";
  const drafts: Draft[] = [];
  const collectionsByKey = new Map<string, Set<string>>();
  const notices: string[] = [];
  let manifest = { byKey: new Map<string, Meta>(), byId: new Map<string, string>() };
  const attachmentSizes = new Map<string, number>();
  const assets = opts.attachments ? new Map<string, { path: string; size: number; bytes?: Uint8Array }>() : undefined;
  for (const o of opts.otherPaths ?? []) {
    const leaf = (segsOf(o.path).pop() ?? "").toLowerCase();
    attachmentSizes.set(leaf, o.size);
    if (assets && !assets.has(leaf)) assets.set(leaf, o);
  }
  const collectionFiles: ImportFile[] = [];
  let skippedJson = 0;

  // Pass 1: classify; manifest first so note titles can use it.
  for (const f of files) {
    const role = roleOf(f.path);
    if (role === "manifest") manifest = parseManifest(f.content);
  }
  for (const f of files) {
    const role = roleOf(f.path);
    const content = normalizeNewlines(f.content.slice(0, DEFAULT_LIMITS.maxEntryBytes));
    if (role === "report") { notices.push(...reportNotices(content)); continue; }
    if (role === "collection") { collectionFiles.push({ ...f, content }); continue; }
    if (role === "json") {
      if (!looksLikeMemJson(content)) { skippedJson++; continue; }
      const arr = arrayIn(JSON.parse(content)) ?? [];
      arr.forEach((e, i) => {
        if (!isDict(e) || drafts.length >= max) return;
        const meta = metaFromEntry(e);
        let body = str(pick(e, ["markdown", "content", "text", "body"]));
        if (body === undefined) { const html = str(e.html); body = html ? htmlToMarkdown(html) : ""; }
        const key = meta.id ? `id:${meta.id}` : `json:${i}`;
        drafts.push({ key, path: f.path, title: meta.title ?? "", body: normalizeNewlines(body), meta, fromJson: true });
      });
      continue;
    }
    if (role !== "note") continue;
    if (drafts.length >= max) { notices.push(`Stopped after ${max} notes (import limit).`); break; }
    const { data, body } = parseFrontmatter(content);
    const key = baseKey(f.path);
    const fm = metaFromEntry(data);
    const man = manifest.byKey.get(key);
    const meta: Meta = {
      title: fm.title ?? man?.title,
      created: fm.created ?? man?.created,
      updated: fm.updated ?? man?.updated,
      collections: [...fm.collections, ...(man?.collections ?? [])],
      tags: [...fm.tags, ...(man?.tags ?? [])],
      id: fm.id ?? man?.id,
    };
    drafts.push({ key, path: f.path, title: meta.title ?? "", body, meta, fromJson: false });
  }
  if (drafts.length === 0) {
    if (files.length && !files.some((f) => ["note", "json"].includes(roleOf(f.path)))) throw new ImportError("BAD_INPUT", "no Mem notes found (expected a notes/ folder of .md files or a Mem JSON export)");
    return [];
  }

  // Titles: metadata, then leading "# " heading (removed from the body), then file name.
  for (const d of drafts) {
    const h = firstHeading(d.body);
    if (!d.title && h.title) { d.title = h.title; d.body = h.rest; }
    else if (h.title && h.title.trim() === d.title.trim()) d.body = h.rest;
    if (!d.title && d.fromJson) d.title = d.body.split("\n").find((l) => l.trim())?.replace(/^#+\s*/, "") ?? "";
    d.title = clampTitle(d.title || stripExt(segsOf(d.path).pop() ?? ""));
  }

  // Collections from index files.
  const titleByKey = new Map<string, string>();
  const keyById = new Map<string, string>(manifest.byId);
  for (const d of drafts) {
    if (!titleByKey.has(d.key)) titleByKey.set(d.key, d.title);
    const lower = d.title.toLowerCase();
    if (!titleByKey.has(lower)) titleByKey.set(lower, d.title);
    if (d.meta.id) keyById.set(d.meta.id, d.key);
  }
  for (const c of collectionFiles) {
    const { data, body } = parseFrontmatter(c.content);
    const name = (str(data.title) ?? firstHeading(body).title ?? stripExt(segsOf(c.path).pop() ?? "Collection")).replace(/\s+/g, " ").trim();
    for (const k of collectionTargets(body)) {
      const set = collectionsByKey.get(k) ?? new Set<string>();
      set.add(name);
      collectionsByKey.set(k, set);
    }
  }

  const out: MemImportedNote[] = drafts.map((d) => {
    const ctx: LinkCtx = { titleByKey, keyById, attachments: [], attachmentSizes, unresolved: new Set(), assets, maxAttachmentBytes: opts.maxAttachmentBytes };
    let md = rewriteMemLinks(normalizeChecklists(d.body), ctx);
    md = md.replace(/\\\[attachment: ([^\]\n]*)\\\]/g, "[attachment: $1]").trim();
    const collections = [...new Set([...d.meta.collections, ...(collectionsByKey.get(d.key) ?? []), ...(collectionsByKey.get(d.title.toLowerCase()) ?? [])])]
      .sort((a, b) => a.localeCompare(b));
    const tags = [...new Set([...d.meta.tags.map(tagOf), ...collections.map(tagOf), ...extractHashtags(md)])].filter(Boolean).slice(0, 50);
    const warnings: string[] = [];
    if (collections.length > 1) warnings.push(`in ${collections.length} collections; filed under "${collections[0]}", all kept as tags`);
    if (ctx.unresolved.size) { warnings.push(`${ctx.unresolved.size} link(s) point to notes that are not in this export`); }
    return {
      title: d.title,
      markdown: md,
      tags,
      createdAt: d.meta.created,
      updatedAt: d.meta.updated,
      folderPath: [root, collections[0] ?? ""].filter(Boolean),
      attachments: ctx.attachments.slice(0, 200),
      source: "mem" as const,
      ...(warnings.length ? { warnings } : {}),
    };
  });
  if (skippedJson) notices.push(`${skippedJson} JSON file(s) were not recognised as a Mem export and were skipped.`);
  if (out.every((n) => !n.createdAt)) notices.push("The export had no creation dates; notes are dated at import time.");
  if (notices.length) out[0].warnings = [...notices, ...(out[0].warnings ?? [])];
  return out;
}

/**
 * Import Mem's ZIP download. Only .md/.json entries are inflated; attachment entries are listed by size only, unless
 * `attachments: true`, which also inflates allowed attachment files under the per-file limit.
 */
export function importMemZip(data: Uint8Array, opts: MemImportOptions & { limits?: ImportLimits } = {}): MemImportedNote[] {
  const limits = opts.limits ?? DEFAULT_LIMITS;
  const text = (p: string) => ["md", "markdown", "json"].includes(extOf(p));
  let wanted = text;
  if (opts.attachments) {
    const max = opts.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    const small = new Set(readZip(data, () => false, limits).filter((e) => roleOf(e.path) === "attachment" && e.size <= max && typeForFile(e.path)).map((e) => e.path));
    wanted = (p) => text(p) || small.has(p);
  }
  const entries = readZip(data, wanted, limits);
  const files: ImportFile[] = [];
  const otherPaths: { path: string; size: number; bytes?: Uint8Array }[] = [];
  for (const e of entries) {
    if (e.bytes && text(e.path)) files.push({ path: e.path, content: decodeUtf8(e.bytes) });
    else otherPaths.push({ path: e.path, size: e.size, ...(e.bytes ? { bytes: e.bytes } : {}) });
  }
  return importMemFiles(files, { ...opts, maxNotes: opts.maxNotes ?? limits.maxNotes, otherPaths });
}

/** Import a legacy Mem JSON export (one file). */
export function importMemJson(text: string, opts: MemImportOptions = {}): MemImportedNote[] {
  if (text.length > DEFAULT_LIMITS.maxInputBytes) throw new ImportError("TOO_LARGE", "file too large");
  if (!looksLikeMemJson(text)) throw new ImportError("BAD_INPUT", "not a Mem JSON export (expected a list of notes with title and markdown)");
  return importMemFiles([{ path: "mem-export.json", content: text }], opts);
}
