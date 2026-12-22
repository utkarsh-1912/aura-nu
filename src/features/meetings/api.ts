/**
 * Client for /api/meetings (server/meetings/router.ts). Every call throws MeetingsApiError on a non-2xx answer;
 * network failures (offline) surface as MeetingsApiError with status 0 and code "NETWORK".
 */
import { apiFetch } from "../../lib/apiClient";
import type {
  AudioSource, MeetingDetailView, MeetingNote, MeetingSummaryView, SttStatusView, TranscribeResult,
} from "./types";

export const MEETINGS_URL = "/api/meetings";

export class MeetingsApiError extends Error {
  constructor(public status: number, public code: string, message: string, public body: Record<string, unknown> = {}) {
    super(message);
    this.name = "MeetingsApiError";
  }
  /** Worth retrying later without user action (offline, server/provider hiccup). */
  get transient(): boolean {
    return [0, 500, 502, 504].includes(this.status) || (this.status === 429 && this.code !== "QUOTA_EXCEEDED");
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetch = apiFetch;
/** Tests / embedding: replace the transport. */
export function setMeetingsFetch(f: Fetch | null) {
  fetcher = f ?? apiFetch;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string") headers.set("Content-Type", "application/json");
  let res: Response;
  try {
    res = await fetcher(`${MEETINGS_URL}${path}`, { ...init, headers });
  } catch (e) {
    throw new MeetingsApiError(0, "NETWORK", "You appear to be offline. Recording continues; audio uploads when you reconnect.");
  }
  if (res.status === 204) return undefined as T;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const code = (data && typeof data.code === "string" && data.code) || (res.status === 401 ? "UNAUTHENTICATED" : "HTTP_" + res.status);
    throw new MeetingsApiError(res.status, code, (data && typeof data.error === "string" && data.error) || `Request failed (${res.status})`, data ?? {});
  }
  return data as T;
}

const enc = encodeURIComponent;

export interface MeetingCreateInput {
  id?: string;
  title?: string;
  systemAudio: boolean;
  keepAudio?: boolean;
  language?: string;
}

/** Client-side meeting id, so recording can start before the server is reachable. */
export function newMeetingId(): string {
  const uuid = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      });
  return `mtg_${uuid}`;
}

export const meetingsApi = {
  sttStatus: () => call<SttStatusView>("/stt/status"),
  list: () => call<{ meetings: MeetingSummaryView[] }>("").then((r) => r.meetings),
  /** Idempotent when `id` is given (mtg_<uuid>, see newMeetingId): safe to retry after an offline start. */
  create: (input: MeetingCreateInput) =>
    call<{ meeting: MeetingSummaryView }>("", {
      method: "POST",
      body: JSON.stringify({
        id: input.id, title: input.title, keepAudio: input.keepAudio === true, language: input.language,
        consent: { confirmed: true, systemAudio: input.systemAudio },
      }),
    }).then((r) => r.meeting),
  get: (id: string) => call<{ meeting: MeetingDetailView }>(`/${enc(id)}`).then((r) => r.meeting),
  update: (id: string, patch: { title?: string; status?: "ended"; durationMs?: number }) =>
    call<{ meeting: MeetingSummaryView }>(`/${enc(id)}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => r.meeting),
  remove: (id: string) => call<void>(`/${enc(id)}`, { method: "DELETE" }),
  deleteAudio: (id: string) => call<{ purged: number }>(`/${enc(id)}/audio`, { method: "DELETE" }),
  uploadChunk: (id: string, c: { seq: number; startMs: number; durationMs: number; source: AudioSource; mimeType: string; blob: Blob }) =>
    call<{ seq: number; duplicate?: boolean }>(
      `/${enc(id)}/chunks/${c.seq}?startMs=${Math.round(c.startMs)}&durationMs=${Math.max(1, Math.round(c.durationMs))}&source=${c.source}`,
      { method: "PUT", headers: { "Content-Type": c.mimeType || "audio/webm" }, body: c.blob },
    ),
  transcribe: (id: string, opts: { retryFailed?: boolean } = {}) =>
    call<TranscribeResult>(`/${enc(id)}/transcribe`, { method: "POST", body: JSON.stringify({ retryFailed: opts.retryFailed === true }) }),
  generateNote: (id: string) => call<{ note: MeetingNote; pending: number }>(`/${enc(id)}/note`, { method: "POST", body: "{}" }),
};

export type MeetingsApi = typeof meetingsApi;
