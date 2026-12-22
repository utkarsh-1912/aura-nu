/**
 * Uploads the attachments an import plan carries and rewrites the notes' placeholders.
 *
 * Importers (src/import/*, src/features/import/mem.ts with `attachments: true`) leave `[name](aura-import:N)` /
 * `![name](aura-import:N)` in note content and list the file under the note's attachments with that `ref`.
 * After the user confirms, this:
 *   1. reads the bytes (`bytes`, or `loadBytes(path)` for picked folders),
 *   2. checks type (bytes must match; the type is sniffed when the export's name/type is wrong) and size,
 *   3. uploads with the planned note id (so the server links file and note), a few at a time,
 *   4. rewrites each placeholder to `/api/attachments/<id>` (image embed or file link by the real type), or to the
 *      `[attachment: name]` marker when that file could not be uploaded, so no placeholder ever reaches a saved note.
 */
import { IMPORT_REF_LINK_RE, attachmentMarker, type ImportedAttachment } from "../../import/common";
import type { Note } from "../../types";
import { AttachmentError, MAX_ATTACHMENT_BYTES, uploadAttachment, type UploadOptions, type UploadedAttachment } from "./client";
import { resolveImportType } from "./mime";
import { attachmentMarkdown } from "./refs";

export interface ImportUploadReport {
  notes: Note[];
  uploaded: number;
  failed: Array<{ noteTitle: string; name: string; reason: string }>;
}

export interface ImportUploadOptions {
  upload?: (file: Blob, opts: UploadOptions) => Promise<UploadedAttachment>;
  /** Reads bytes for attachments without `bytes` (picked-folder imports). */
  loadBytes?: (path: string) => Promise<Uint8Array | null>;
  onProgress?: (done: number, total: number) => void;
  /** Parallel uploads (default 3). */
  concurrency?: number;
  signal?: AbortSignal;
}

/** Replaces every import placeholder in `md`; `resolve(index)` gives the uploaded attachment or null. */
export function rewriteImportRefs(md: string, items: ImportedAttachment[], resolve: (ref: string) => UploadedAttachment | null): string {
  return md.replace(IMPORT_REF_LINK_RE, (_m, _bang: string, text: string, idx: string) => {
    const ref = `aura-import:${idx}`;
    const item = items.find((a) => a.ref === ref);
    const up = resolve(ref);
    const label = text.replace(/\\([\\[\]])/g, "$1") || item?.name || "attachment";
    if (!up) return attachmentMarker(item?.name ?? label);
    return attachmentMarkdown({ id: up.id, name: label, contentType: up.contentType });
  });
}

export async function uploadImportAttachments(
  plan: { notes: Note[]; pendingAttachments?: { noteId: string; items: ImportedAttachment[] }[] },
  opts: ImportUploadOptions = {},
): Promise<ImportUploadReport> {
  const upload = opts.upload ?? uploadAttachment;
  const pending = plan.pendingAttachments ?? [];
  const jobs = pending.flatMap((p) => p.items.map((item) => ({ noteId: p.noteId, item })));
  const results = new Map<string, Map<string, UploadedAttachment>>(); // noteId -> ref -> attachment
  const failed: ImportUploadReport["failed"] = [];
  const titleOf = new Map(plan.notes.map((n) => [n.id, n.title]));
  let done = 0;
  let next = 0;
  let stopAll = false;
  opts.onProgress?.(0, jobs.length);

  const runOne = async (job: (typeof jobs)[number]) => {
    const { item, noteId } = job;
    const fail = (reason: string) => failed.push({ noteTitle: titleOf.get(noteId) ?? "", name: item.name, reason });
    if (stopAll) return fail("not uploaded");
    try {
      const bytes = item.bytes ?? (item.path && opts.loadBytes ? await opts.loadBytes(item.path) : null);
      if (!bytes) return fail("file not found in the export");
      if (bytes.length > MAX_ATTACHMENT_BYTES) return fail("larger than 4 MB");
      const type = resolveImportType(item.name, item.mimeType, bytes);
      if (!type) return fail("unsupported file type");
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const a = await upload(new Blob([copy.buffer], { type }), { name: item.name, noteId, contentType: type, signal: opts.signal });
      const m = results.get(noteId) ?? new Map<string, UploadedAttachment>();
      m.set(item.ref!, a);
      results.set(noteId, m);
    } catch (e) {
      const err = e instanceof AttachmentError ? e : null;
      // Signed out, quota full or cancelled: every later upload would fail the same way.
      if (err && (err.status === 401 || err.code === "quota_exceeded" || err.code === "aborted")) stopAll = true;
      fail(err?.message ?? String(e));
    } finally {
      done++;
      opts.onProgress?.(done, jobs.length);
    }
  };

  const workers = Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, jobs.length)) }, async () => {
    while (next < jobs.length) await runOne(jobs[next++]);
  });
  await Promise.all(workers);

  const itemsByNote = new Map(pending.map((p) => [p.noteId, p.items]));
  const notes = plan.notes.map((n) => {
    const items = itemsByNote.get(n.id);
    if (!items) return n;
    const got = results.get(n.id);
    return { ...n, content: rewriteImportRefs(n.content, items, (ref) => got?.get(ref) ?? null) };
  });
  return { notes, uploaded: [...results.values()].reduce((x, m) => x + m.size, 0), failed };
}
