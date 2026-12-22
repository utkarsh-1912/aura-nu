/**
 * Paste and drag-drop helpers for editors.
 *
 * - filesFromDataTransfer: the files on a paste/drop event (ignores plain text and HTML).
 * - uploadFilesAsMarkdown: uploads files one by one, returning the Markdown for each success and the errors.
 * - createTextareaAttachmentHandlers: paste/drop handlers for the legacy textarea editor (EditorArea.tsx). They insert
 *   an "Uploading ..." placeholder at the cursor, upload, then replace the placeholder with the final reference (or an
 *   error marker), so typing can continue during the upload.
 */
import { AttachmentError, uploadAttachment, type UploadOptions, type UploadedAttachment } from "./client";
import { attachmentMarkdown, escapeLinkText } from "./refs";

type DT = Pick<DataTransfer, "files" | "types"> & { items?: DataTransferItemList };

export function hasFiles(dt: DT | null | undefined): boolean {
  return !!dt && Array.from(dt.types ?? []).includes("Files");
}

export function filesFromDataTransfer(dt: DT | null | undefined): File[] {
  if (!dt) return [];
  const out: File[] = [];
  if (dt.items && dt.items.length) {
    for (const it of Array.from(dt.items)) {
      if (it.kind !== "file") continue;
      const f = it.getAsFile();
      if (f) out.push(f);
    }
  }
  if (!out.length && dt.files) out.push(...Array.from(dt.files));
  // Pasted screenshots arrive as "image.png" with no useful name; give them a dated one.
  return out.map((f) =>
    f.name && f.name !== "image.png" ? f : new File([f], `Pasted image ${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type }));
}

export interface UploadManyResult {
  uploaded: Array<{ file: File; attachment: UploadedAttachment; markdown: string }>;
  failed: Array<{ file: File; error: AttachmentError }>;
}

export async function uploadFilesAsMarkdown(
  files: File[],
  opts: Omit<UploadOptions, "onProgress" | "name"> & { onProgress?: (index: number, fraction: number) => void } = {},
): Promise<UploadManyResult> {
  const result: UploadManyResult = { uploaded: [], failed: [] };
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    try {
      const attachment = await uploadAttachment(file, { ...opts, name: file.name, onProgress: (f) => opts.onProgress?.(i, f) });
      result.uploaded.push({ file, attachment, markdown: attachmentMarkdown(attachment) });
    } catch (e) {
      result.failed.push({ file, error: e instanceof AttachmentError ? e : new AttachmentError(String(e), "unknown") });
    }
  }
  return result;
}

let seq = 0;
/** Unique placeholder text for an upload in progress. */
export const uploadPlaceholder = (name: string) => `[Uploading ${escapeLinkText(name)} (${++seq})…]`;
/** What replaces a placeholder when its upload fails. */
export const failedMarker = (name: string, message: string) => `[Upload failed: ${escapeLinkText(name)} – ${escapeLinkText(message)}]`;

/** Inserts `text` into `value` replacing [start, end). Returns the new value and the caret position after it. */
export function insertAt(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const before = value.slice(0, start);
  const after = value.slice(end);
  const lead = before && !before.endsWith("\n") ? "\n" : "";
  const trail = after && !after.startsWith("\n") ? "\n" : "";
  const ins = `${lead}${text}${trail}`;
  return { value: before + ins + after, caret: before.length + ins.length };
}

export interface TextareaHandlerDeps {
  getValue: () => string;
  setValue: (value: string, caret?: number) => void;
  getSelection: () => { start: number; end: number };
  /** Note the files are linked to. */
  getNoteId: () => string | undefined;
  onError?: (message: string) => void;
  onProgress?: (name: string, fraction: number) => void;
  /** Injected for tests (default uploadAttachment). */
  upload?: typeof uploadAttachment;
}

/** Paste / drop / dragover handlers for a <textarea> holding Markdown. Return value of onPaste/onDrop = handled. */
export function createTextareaAttachmentHandlers(d: TextareaHandlerDeps) {
  const upload = d.upload ?? uploadAttachment;

  async function insertFiles(files: File[]): Promise<void> {
    if (!files.length) return;
    const sel = d.getSelection();
    const holders = files.map((f) => uploadPlaceholder(f.name));
    const ins = insertAt(d.getValue(), sel.start, sel.end, holders.join("\n\n"));
    d.setValue(ins.value, ins.caret);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      let replacement: string;
      try {
        const a = await upload(f, { name: f.name, noteId: d.getNoteId(), onProgress: (x) => d.onProgress?.(f.name, x) });
        replacement = attachmentMarkdown(a);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        d.onError?.(`${f.name}: ${msg}`);
        replacement = failedMarker(f.name, msg);
      }
      const cur = d.getValue();
      if (cur.includes(holders[i])) d.setValue(cur.replace(holders[i], replacement));
    }
  }

  return {
    insertFiles,
    onPaste(e: { clipboardData: DT | null; preventDefault(): void }): boolean {
      const files = filesFromDataTransfer(e.clipboardData);
      if (!files.length) return false;
      e.preventDefault();
      void insertFiles(files);
      return true;
    },
    onDrop(e: { dataTransfer: DT | null; preventDefault(): void }): boolean {
      const files = filesFromDataTransfer(e.dataTransfer);
      if (!files.length) return false;
      e.preventDefault();
      void insertFiles(files);
      return true;
    },
    onDragOver(e: { dataTransfer: (DT & { dropEffect?: string }) | null; preventDefault(): void }): void {
      if (hasFiles(e.dataTransfer)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      }
    },
  };
}
