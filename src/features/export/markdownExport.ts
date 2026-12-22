/**
 * Markdown export.
 *
 *   One note, no attachments        -> "<Title>.md"
 *   One note with attachments        -> "<Title>.zip": "<Title>.md" + "attachments/<file>"
 *   A folder (and its sub-folders)   -> "<Folder>.zip": the folder tree as directories, one .md per note,
 *                                       attachments once each under "attachments/" at the ZIP root
 *
 * Each .md starts with front matter (title, tags, created, updated) so a re-import keeps metadata.
 * `/api/attachments/<id>` references are rewritten to relative paths inside the ZIP. An attachment that cannot be
 * downloaded (deleted, no access) keeps its original reference and is listed in `missing`.
 * Pure apart from the injected `fetchAttachment`; the ZIP is built with fflate (already a dependency).
 */
import { zipSync, strToU8 } from "fflate";
import { stringifyFrontmatter } from "../../core/markdown";
import type { Folder, Note } from "../../types";
import { safeFileName } from "../attachments/mime";
import { escapeLinkUrl, findAttachmentIds, rewriteAttachmentRefs } from "../attachments/refs";

export interface ExportedAttachment { bytes: Uint8Array; name: string; contentType: string }
export type FetchAttachment = (id: string) => Promise<ExportedAttachment | null>;

export interface ExportResult {
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
  notes: number;
  attachments: number;
  /** Attachment ids that could not be included. */
  missing: string[];
}

/** File-system-safe base name for a note or folder (no extension). */
export function baseName(title: string, fallback = "Untitled"): string {
  const s = safeFileName(title.replace(/[/\\]/g, "-"), fallback).replace(/[. ]+$/, "");
  return (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s}_` : s).slice(0, 120) || fallback;
}

/** Returns `name` or `name (2)`, `name (3)`... unique within `used` (case-insensitive). */
export function uniqueName(name: string, used: Set<string>, ext = ""): string {
  let n = `${name}${ext}`;
  for (let i = 2; used.has(n.toLowerCase()); i++) n = `${name} (${i})${ext}`;
  used.add(n.toLowerCase());
  return n;
}

/** Note as Markdown with front matter. `rewrite` maps attachment ids to new targets (null = keep). */
export function noteToMarkdown(note: Note, rewrite?: (id: string) => string | null): string {
  const body = rewrite ? rewriteAttachmentRefs(note.content, rewrite) : note.content;
  return stringifyFrontmatter({
    title: note.title || "Untitled",
    tags: note.tags?.length ? note.tags : undefined,
    created: note.createdAt || undefined,
    updated: note.updatedAt || undefined,
  }, body.endsWith("\n") ? body : `${body}\n`);
}

/** Folder path segments (root first) from `rootId` down to `folderId`; [] when folderId is the root or unrelated. */
export function folderSegments(folderId: string, folders: Folder[], rootId?: string): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur = byId.get(folderId);
  const seen = new Set<string>();
  while (cur && cur.id !== rootId && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(baseName(cur.name, "Folder"));
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  if (rootId && cur?.id !== rootId) return []; // not inside the root
  return out;
}

/** Ids of `rootId` and every folder below it. */
export function folderTree(rootId: string, folders: Folder[]): Set<string> {
  const ids = new Set([rootId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const f of folders) if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
  }
  return ids;
}

/** Live (not trashed) notes inside a folder tree. */
export function notesInFolder(rootId: string, notes: Note[], folders: Folder[]): Note[] {
  const ids = folderTree(rootId, folders);
  return notes.filter((n) => ids.has(n.folder) && !n.isTrashed);
}

async function collectAttachments(notes: Note[], fetchAttachment: FetchAttachment) {
  const files = new Map<string, { path: string; data: ExportedAttachment }>();
  const missing: string[] = [];
  const used = new Set<string>();
  const ids = [...new Set(notes.flatMap((n) => findAttachmentIds(n.content)))];
  for (const id of ids) {
    let a: ExportedAttachment | null = null;
    try { a = await fetchAttachment(id); } catch { a = null; }
    if (!a) { missing.push(id); continue; }
    const name = safeFileName(a.name, id);
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    files.set(id, { path: `attachments/${uniqueName(stem, used, ext)}`, data: a });
  }
  return { files, missing };
}

const relTo = (depth: number, path: string) => escapeLinkUrl(`${"../".repeat(depth)}${path}`);

/** Builds the ZIP (or a bare .md for one note without attachments). */
export async function exportNotesAsMarkdown(
  input: { notes: Note[]; folders?: Folder[]; rootFolderId?: string; name?: string },
  fetchAttachment: FetchAttachment,
): Promise<ExportResult> {
  const folders = input.folders ?? [];
  const notes = input.notes;
  const { files, missing } = await collectAttachments(notes, fetchAttachment);
  const single = notes.length === 1 && !input.rootFolderId;
  if (single && files.size === 0) {
    const n = notes[0];
    return {
      fileName: `${baseName(n.title)}.md`, mimeType: "text/markdown", bytes: strToU8(noteToMarkdown(n)),
      notes: 1, attachments: 0, missing,
    };
  }
  const tree: Record<string, Uint8Array> = {};
  const usedPerDir = new Map<string, Set<string>>();
  for (const n of notes) {
    const segs = single ? [] : input.rootFolderId ? folderSegments(n.folder, folders, input.rootFolderId) : folderSegments(n.folder, folders);
    const dir = segs.join("/");
    const used = usedPerDir.get(dir) ?? new Set<string>(["attachments"]);
    usedPerDir.set(dir, used);
    const file = uniqueName(baseName(n.title), used, ".md");
    const md = noteToMarkdown(n, (id) => (files.has(id) ? relTo(segs.length, files.get(id)!.path) : null));
    tree[dir ? `${dir}/${file}` : file] = strToU8(md);
  }
  for (const { path, data } of files.values()) tree[path] = data.bytes;
  const name = input.name ?? (single ? baseName(notes[0].title) : "Aura export");
  return {
    fileName: `${baseName(name, "Aura export")}.zip`, mimeType: "application/zip",
    bytes: zipSync(tree, { level: 6, mtime: new Date() }), notes: notes.length, attachments: files.size, missing,
  };
}
