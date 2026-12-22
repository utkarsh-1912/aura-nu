/** Pure import planning: classify chosen files per importer, then map ImportedNote -> Note + folders. */
import type { Note, Folder } from "../../types";
import type { ImportedAttachment, ImportedNote } from "../../import/common";
import { makeNote, resolveFolderPath } from "../noteUtils";
import { isMemExportPaths } from "./mem";

export type ImportSource = "auto" | "markdown" | "notion" | "evernote" | "apple" | "mem";
export type GroupKind = "markdown" | "notion" | "evernote" | "apple" | "mem";
/** Any importer's output; `source` is widened so importers in this folder (Mem) can add their own value. */
export type PlannableNote = Omit<ImportedNote, "source"> & { source: string };
export interface PickedFile { path: string; size: number }
export interface FileGroup { kind: GroupKind; paths: string[] }

const extOf = (p: string) => (/\.([A-Za-z0-9]{1,8})$/.exec(p)?.[1] ?? "").toLowerCase();
/** Hard cap per file read into memory (the importers enforce their own, tighter limits too). */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

/**
 * Decides which importer handles which file. In "auto": .zip = Notion export, .enex = Evernote, .md/.markdown =
 * Markdown, .html/.htm/.txt = Apple Notes exports, .json = Mem's legacy JSON export. A picked folder with Mem's
 * documented layout (notes/ + collections/ or export-report.md) goes to the Mem importer, so collections and links
 * between notes are kept. A .zip in "auto" is grouped as Notion here; ImportPanel sniffs its entries and routes a Mem
 * ZIP to the Mem importer. Explicit sources only take the extensions they understand.
 */
export function classifyFiles(files: PickedFile[], source: ImportSource): { groups: FileGroup[]; skipped: { path: string; reason: string }[] } {
  const g: Record<GroupKind, string[]> = { markdown: [], notion: [], evernote: [], apple: [], mem: [] };
  const skipped: { path: string; reason: string }[] = [];
  const memFolder = (source === "auto" || source === "mem") && isMemExportPaths(files.map((f) => f.path));
  for (const f of files) {
    const ext = extOf(f.path);
    const hidden = f.path.split("/").some((s) => s.startsWith("."));
    if (hidden) { skipped.push({ path: f.path, reason: "hidden file" }); continue; }
    if (f.size > MAX_FILE_BYTES) { skipped.push({ path: f.path, reason: "file is larger than 200 MB" }); continue; }
    let kind: GroupKind | null = null;
    const md = ext === "md" || ext === "markdown";
    const apple = ext === "html" || ext === "htm" || ext === "txt";
    if (memFolder && (md || ext === "json")) kind = "mem";
    else if (memFolder && f.path.split("/").some((s) => s.toLowerCase() === "attachments")) {
      skipped.push({ path: f.path, reason: "Mem attachment (only note text is imported)" }); continue;
    }
    else if (source === "auto") kind = ext === "zip" ? "notion" : ext === "enex" ? "evernote" : md ? "markdown" : apple ? "apple" : ext === "json" ? "mem" : null;
    else if (source === "mem") kind = ext === "zip" || ext === "json" || md ? "mem" : null;
    else if (source === "markdown") kind = md ? "markdown" : null;
    else if (source === "notion") kind = ext === "zip" ? "notion" : null;
    else if (source === "evernote") kind = ext === "enex" ? "evernote" : null;
    else if (source === "apple") kind = md || apple ? "apple" : null;
    if (!kind) { skipped.push({ path: f.path, reason: ext ? `.${ext} is not supported by this importer` : "unsupported file" }); continue; }
    g[kind].push(f.path);
  }
  const groups = (Object.keys(g) as GroupKind[]).filter((k) => g[k].length).map((k) => ({ kind: k, paths: g[k] }));
  return { groups, skipped };
}

export interface ImportPlan {
  notes: Note[];
  newFolders: Folder[];
  /** folder display path -> number of notes, for the preview */
  folderSummary: { path: string; count: number; isNew: boolean }[];
  warnings: string[];
  /** Attachments to upload after confirmation, per planned note (importers' `ref` placeholders in note content). */
  pendingAttachments?: { noteId: string; items: ImportedAttachment[] }[];
}

export function planImport(
  imported: PlannableNote[],
  existingFolders: Folder[],
  workspaceId: string,
  newId: () => string,
  now: Date = new Date(),
): ImportPlan {
  const pool: Folder[] = [...existingFolders];
  const newFolders: Folder[] = [];
  const summary = new Map<string, { count: number; isNew: boolean }>();
  const warnings: string[] = [];
  const notes: Note[] = [];
  let attachments = 0;
  let uploads = 0;
  const pendingAttachments: { noteId: string; items: ImportedAttachment[] }[] = [];
  for (const im of imported) {
    const { folderId, created } = resolveFolderPath(im.folderPath, pool, workspaceId, newId);
    for (const f of created) { pool.push(f); newFolders.push(f); }
    const key = im.folderPath.filter(Boolean).join(" / ") || "General (default folder)";
    const prev = summary.get(key);
    summary.set(key, { count: (prev?.count ?? 0) + 1, isNew: (prev?.isNew ?? false) || created.length > 0 });
    const id = newId();
    notes.push(makeNote({
      id, workspaceId, title: im.title, content: im.markdown, folder: folderId,
      tags: [...new Set(im.tags)], createdAt: im.createdAt, updatedAt: im.updatedAt ?? im.createdAt,
    }, now));
    const pending = im.attachments.filter((a) => a.ref);
    if (pending.length) pendingAttachments.push({ noteId: id, items: pending });
    uploads += pending.length;
    attachments += im.attachments.length - pending.length;
    for (const w of im.warnings ?? []) if (warnings.length < 50) warnings.push(`${im.title}: ${w}`);
  }
  if (attachments > 0) {
    warnings.unshift(uploads > 0
      ? `${attachments} attachment${attachments === 1 ? "" : "s"} cannot be imported (larger than 4 MB or an unsupported type).`
      : `${attachments} attachment${attachments === 1 ? "" : "s"} were listed in the export but are not imported (only note text is).`);
  }
  if (uploads > 0) warnings.unshift(`${uploads} attachment${uploads === 1 ? "" : "s"} will be uploaded with the notes.`);
  return {
    notes, newFolders, warnings, ...(pendingAttachments.length ? { pendingAttachments } : {}),
    folderSummary: [...summary].map(([path, v]) => ({ path, ...v })).sort((a, b) => a.path.localeCompare(b.path)),
  };
}
