/**
 * Attachments client: upload with progress and retry, authed downloads as object URLs, listing and deletion.
 *
 * Upload uses XMLHttpRequest when available (fetch has no upload progress) and falls back to fetch.
 * Retries: network errors, 408, 429 and 5xx (except 507 quota) are retried with exponential backoff; everything
 * else (415 type, 413 size, 401) fails at once with a readable message. Size and type are checked locally first,
 * using the same rules the server applies (./mime), so obviously bad files never hit the network.
 */
import { apiFetch } from "../../lib/apiClient";
import { formatBytes, resolveImportType, typeForFile, verifyContent } from "./mime";
import { ATTACHMENT_PATH, attachmentMarkdown, isAttachmentId } from "./refs";

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024;

export interface UploadedAttachment {
  id: string;
  name: string;
  contentType: string;
  kind: "image" | "pdf" | "audio" | "video" | "text" | "file";
  size: number;
  sha256: string;
  noteIds: string[];
  createdAt: string;
  url: string;
}

export class AttachmentError extends Error {
  constructor(message: string, public code: string, public status = 0, public retryable = false) {
    super(message);
    this.name = "AttachmentError";
  }
}

export interface TransportRequest {
  method: "POST";
  url: string;
  body: Blob;
  contentType: string;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}
export interface TransportResponse { status: number; body: unknown }
export type UploadTransport = (req: TransportRequest) => Promise<TransportResponse>;
export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

let fetcher: FetchLike = apiFetch;
let transport: UploadTransport | null = null;
/** Test / host override for authed fetch (default: apiFetch with the Firebase ID token). */
export function setAttachmentFetch(f: FetchLike | null) { fetcher = f ?? apiFetch; }
/** Test / host override for the upload transport (default: XHR with progress, else fetch). */
export function setUploadTransport(t: UploadTransport | null) { transport = t; }

async function idToken(): Promise<string | null> {
  try {
    const { auth } = await import("../../firebase");
    return (await auth?.currentUser?.getIdToken()) ?? null;
  } catch {
    return null;
  }
}

const xhrTransport: UploadTransport = async (req) => {
  const token = await idToken();
  if (!token) return { status: 401, body: { error: "Sign in to upload files" } };
  return new Promise<TransportResponse>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(req.method, req.url);
    x.setRequestHeader("Authorization", `Bearer ${token}`);
    x.setRequestHeader("Content-Type", req.contentType);
    x.upload.onprogress = (e) => req.onProgress?.(e.loaded, e.lengthComputable ? e.total : req.body.size);
    x.onload = () => {
      let body: unknown = null;
      try { body = JSON.parse(x.responseText); } catch { /* non-JSON */ }
      resolve({ status: x.status, body });
    };
    x.onerror = () => reject(new AttachmentError("Network error while uploading", "network", 0, true));
    x.onabort = () => reject(new AttachmentError("Upload cancelled", "aborted"));
    req.signal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(req.body);
  });
};

const fetchTransport: UploadTransport = async (req) => {
  let res: Response;
  try {
    res = await fetcher(req.url, { method: req.method, body: req.body, headers: { "Content-Type": req.contentType }, signal: req.signal });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw new AttachmentError("Upload cancelled", "aborted");
    throw new AttachmentError("Network error while uploading", "network", 0, true);
  }
  req.onProgress?.(req.body.size, req.body.size);
  return { status: res.status, body: await res.json().catch(() => null) };
};

const pickTransport = (): UploadTransport =>
  transport ?? (fetcher === apiFetch && typeof XMLHttpRequest !== "undefined" ? xhrTransport : fetchTransport);

const MESSAGES: Record<string, string> = {
  payload_too_large: `Files can be at most ${formatBytes(MAX_ATTACHMENT_BYTES)}.`,
  type_not_allowed: "This file type is not supported.",
  content_mismatch: "The file's content does not match its type.",
  quota_exceeded: "Your attachment storage is full. Delete files you no longer need.",
  empty_file: "The file is empty.",
};

export interface UploadOptions {
  noteId?: string;
  /** File name; defaults to File.name. */
  name?: string;
  /** Content type; defaults to the File's type, then the name's extension, then the bytes. */
  contentType?: string;
  onProgress?: (fraction: number, loaded: number, total: number) => void;
  signal?: AbortSignal;
  /** Attempts in total (default 4). */
  attempts?: number;
  /** Backoff base in ms (default 500). */
  backoffMs?: number;
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(new AttachmentError("Upload cancelled", "aborted")); }, { once: true });
});

/** Checks a file locally with the server's rules. Returns the content type to send, or throws AttachmentError. */
export async function prepareUpload(file: Blob, name: string, declared?: string): Promise<string> {
  if (file.size === 0) throw new AttachmentError(MESSAGES.empty_file, "empty_file", 400);
  if (file.size > MAX_ATTACHMENT_BYTES) throw new AttachmentError(MESSAGES.payload_too_large, "payload_too_large", 413);
  const head = new Uint8Array(await file.slice(0, 64 * 1024).arrayBuffer());
  let type = typeForFile(name, declared ?? (file.type || null));
  if (!type || (!type.startsWith("text/") && type !== "application/json" && !verifyContent(type, head).ok)) {
    type = resolveImportType(name, undefined, head);
  }
  if (!type) throw new AttachmentError(MESSAGES.type_not_allowed, "type_not_allowed", 415);
  return type;
}

/** Uploads one file. Resolves with the stored attachment (deduplicated server-side by content). */
export async function uploadAttachment(file: Blob, opts: UploadOptions = {}): Promise<UploadedAttachment> {
  const name = opts.name ?? (file as File).name ?? "file";
  const contentType = opts.contentType ?? (await prepareUpload(file, name));
  const qs = new URLSearchParams({ name });
  if (opts.noteId) qs.set("noteId", opts.noteId);
  const url = `${ATTACHMENT_PATH.replace(/\/$/, "")}?${qs}`;
  const attempts = Math.max(1, opts.attempts ?? 4);
  const base = opts.backoffMs ?? 500;
  let last: AttachmentError | null = null;
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await sleep(base * 2 ** (i - 1) * (0.75 + Math.random() * 0.5), opts.signal);
    try {
      opts.onProgress?.(0, 0, file.size);
      const res = await pickTransport()({
        method: "POST", url, body: file, contentType, signal: opts.signal,
        onProgress: (loaded, total) => opts.onProgress?.(total ? Math.min(1, loaded / total) : 0, loaded, total),
      });
      const body = (res.body ?? {}) as { attachment?: UploadedAttachment; error?: string; detail?: string };
      if (res.status >= 200 && res.status < 300 && body.attachment) {
        opts.onProgress?.(1, file.size, file.size);
        return body.attachment;
      }
      const code = body.error ?? `http_${res.status}`;
      const retryable = res.status === 408 || res.status === 429 || (res.status >= 500 && res.status !== 507);
      last = new AttachmentError(MESSAGES[code] ?? body.detail ?? `Upload failed (HTTP ${res.status})`, code, res.status, retryable);
    } catch (e) {
      last = e instanceof AttachmentError ? e : new AttachmentError("Network error while uploading", "network", 0, true);
    }
    if (!last.retryable) throw last;
  }
  throw last ?? new AttachmentError("Upload failed", "unknown");
}

/** Uploads and returns the Markdown that references the file (image embed or file link). */
export async function uploadAsMarkdown(file: Blob, opts: UploadOptions = {}): Promise<{ attachment: UploadedAttachment; markdown: string }> {
  const attachment = await uploadAttachment(file, opts);
  return { attachment, markdown: attachmentMarkdown(attachment) };
}

async function json<T>(res: Response): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AttachmentError((body as { error?: string }).error ?? `HTTP ${res.status}`, (body as { error?: string }).error ?? `http_${res.status}`, res.status);
  return body as T;
}

export async function listNoteAttachments(noteRef: string): Promise<UploadedAttachment[]> {
  const r = await json<{ attachments: UploadedAttachment[] }>(await fetcher(`${ATTACHMENT_PATH}?noteId=${encodeURIComponent(noteRef)}`));
  return r.attachments;
}
export async function getAttachmentMeta(id: string): Promise<UploadedAttachment> {
  return (await json<{ attachment: UploadedAttachment }>(await fetcher(`${ATTACHMENT_PATH}${id}/meta`))).attachment;
}
export async function deleteAttachment(id: string): Promise<void> {
  await json(await fetcher(`${ATTACHMENT_PATH}${id}`, { method: "DELETE" }));
  revokeAttachmentUrl(id);
}
export async function linkAttachmentToNote(id: string, noteId: string): Promise<UploadedAttachment> {
  return (await json<{ attachment: UploadedAttachment }>(await fetcher(`${ATTACHMENT_PATH}${id}/notes`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ noteId }),
  }))).attachment;
}
export async function attachmentUsage(): Promise<{ usedBytes: number; quotaBytes: number; files: number; maxFiles: number; maxFileBytes: number }> {
  return json(await fetcher(`${ATTACHMENT_PATH}usage`));
}

/** Downloads the bytes (authed). */
export async function fetchAttachmentBlob(id: string): Promise<Blob> {
  if (!isAttachmentId(id)) throw new AttachmentError("Invalid attachment id", "invalid_id", 400);
  const res = await fetcher(`${ATTACHMENT_PATH}${id}`);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new AttachmentError(res.status === 404 ? "File not found or you no longer have access" : `Download failed (HTTP ${res.status})`, body.error ?? `http_${res.status}`, res.status);
  }
  return res.blob();
}

// ---- object-URL cache (bounded; URLs revoked on eviction)
const MAX_URLS = 200;
const urls = new Map<string, Promise<string>>();

/** Object URL for an attachment, fetched once with auth and cached. */
export function resolveAttachmentUrl(id: string): Promise<string> {
  const hit = urls.get(id);
  if (hit) {
    urls.delete(id);
    urls.set(id, hit);
    return hit;
  }
  const p = fetchAttachmentBlob(id).then((b) => URL.createObjectURL(b));
  p.catch(() => urls.delete(id));
  urls.set(id, p);
  while (urls.size > MAX_URLS) {
    const [oldest, v] = urls.entries().next().value as [string, Promise<string>];
    urls.delete(oldest);
    void v.then((u) => URL.revokeObjectURL(u), () => undefined);
  }
  return p;
}
export function revokeAttachmentUrl(id: string) {
  const v = urls.get(id);
  urls.delete(id);
  void v?.then((u) => URL.revokeObjectURL(u), () => undefined);
}
export function clearAttachmentUrlCache() {
  for (const id of [...urls.keys()]) revokeAttachmentUrl(id);
}

/** Saves an attachment to disk via a temporary link. */
export async function downloadAttachment(id: string, name: string): Promise<void> {
  const url = await resolveAttachmentUrl(id);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}
