/**
 * Export entry points for menus (see docs/handoff/attachments.md):
 *   exportNoteMarkdown(note)                     .md, or .zip when the note has attachments
 *   exportFolderMarkdown(folder, notes, folders) .zip of the folder tree with attachments
 *   exportNotePdf(note) / exportFolderPdf(...)   print dialog ("Save as PDF")
 */
import type { Folder, Note } from "../../types";
import { fetchAttachmentBlob, getAttachmentMeta } from "../attachments/client";
import { exportNotesAsMarkdown, notesInFolder, type ExportResult, type FetchAttachment } from "./markdownExport";
import { printNotes } from "./printExport";

export * from "./markdownExport";
export * from "./printExport";

/** Downloads an attachment's bytes and metadata with the signed-in user's token. */
export const fetchAttachmentForExport: FetchAttachment = async (id) => {
  try {
    const [meta, blob] = await Promise.all([getAttachmentMeta(id), fetchAttachmentBlob(id)]);
    return { name: meta.name, contentType: meta.contentType, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch {
    return null;
  }
};

/** Saves bytes as a file via a temporary object URL. */
export function saveFile(result: Pick<ExportResult, "bytes" | "fileName" | "mimeType">): void {
  const copy = new Uint8Array(result.bytes.length);
  copy.set(result.bytes);
  const url = URL.createObjectURL(new Blob([copy.buffer], { type: result.mimeType }));
  const a = document.createElement("a");
  a.href = url;
  a.download = result.fileName;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export async function exportNoteMarkdown(note: Note, fetchAttachment: FetchAttachment = fetchAttachmentForExport): Promise<ExportResult> {
  const r = await exportNotesAsMarkdown({ notes: [note] }, fetchAttachment);
  saveFile(r);
  return r;
}

export async function exportFolderMarkdown(folder: Folder, notes: Note[], folders: Folder[], fetchAttachment: FetchAttachment = fetchAttachmentForExport): Promise<ExportResult> {
  const r = await exportNotesAsMarkdown({ notes: notesInFolder(folder.id, notes, folders), folders, rootFolderId: folder.id, name: folder.name }, fetchAttachment);
  saveFile(r);
  return r;
}

export const exportNotePdf = (note: Note) => printNotes([note], { title: note.title });
export const exportFolderPdf = (folder: Folder, notes: Note[], folders: Folder[]) =>
  printNotes(notesInFolder(folder.id, notes, folders), { title: folder.name });
