/**
 * Drains the durable chunk queue to the server and drives transcription.
 *
 *  - A chunk leaves the queue only after the server acknowledged it (201, or 200 duplicate for a re-upload).
 *  - Offline / 5xx / 401: stop, keep everything, retry with exponential backoff (and immediately on the `online` event).
 *  - Permanent rejections (400/404/409/413): the chunk is kept and marked rejected so the user can see what was lost.
 *  - After uploads, transcription is requested until nothing is pending. 503 STT_UNAVAILABLE, 403 POLICY_BLOCKED and
 *    429 QUOTA_EXCEEDED are reported as states, never retried automatically, never papered over.
 */
import { MeetingsApiError, type MeetingsApi } from "./api";
import { chunkKey, type ChunkQueue, type QueuedChunk } from "./chunkStore";

export type TranscriptionState = "idle" | "running" | "done" | "unavailable" | "blocked" | "quota" | "failed";

export interface UploaderStatus {
  queued: number;
  rejected: number;
  uploading: boolean;
  /** Last upload attempt failed for a transient reason (offline, server error); a retry is scheduled. */
  offline: boolean;
  transcription: TranscriptionState;
  /** Chunks still waiting for transcription on the server (last known). */
  remaining: number;
  message: string | null;
}

export interface UploaderOptions {
  queue: ChunkQueue;
  api: Pick<MeetingsApi, "uploadChunk" | "transcribe">;
  onStatus?: (s: UploaderStatus) => void;
  /**
   * Called before the first upload of each meeting in a pass (e.g. create a meeting that was started offline).
   * A throw is handled like an upload failure for that meeting's chunks.
   */
  ensureMeeting?: (meetingId: string) => Promise<void>;
  /** Ask the server to transcribe after uploads (default true). */
  autoTranscribe?: boolean;
  /**
   * While recording, request transcription only once this many new chunks of a meeting were uploaded (default 4,
   * the server's per-call batch). Each /transcribe call counts as one AI action; flush() always transcribes.
   */
  transcribeBatch?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** Window-like target for the `online` event (default: globalThis when it has addEventListener). */
  events?: { addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void } | null;
}

const MESSAGES: Record<string, string> = {
  STT_UNAVAILABLE: "Transcription is not configured on this server. Your audio is stored until it can be transcribed, or you delete it.",
  POLICY_BLOCKED: "Your workspace AI policy does not allow the configured transcription provider. Audio is stored but not transcribed.",
  QUOTA_EXCEEDED: "Your AI usage limit is reached. Audio is stored; transcription resumes when quota is available.",
};

export class MeetingUploader {
  private status: UploaderStatus = { queued: 0, rejected: 0, uploading: false, offline: false, transcription: "idle", remaining: 0, message: null };
  private running: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private timer: unknown = null;
  private disposed = false;
  private touched = new Set<string>();
  private sinceTranscribe = new Map<string, number>();
  private force = false;
  private readonly onOnline = () => void this.drain();

  constructor(private o: UploaderOptions) {
    const ev = o.events === undefined ? (typeof globalThis.addEventListener === "function" ? (globalThis as any) : null) : o.events;
    this.o.events = ev;
    ev?.addEventListener("online", this.onOnline);
  }

  get current(): UploaderStatus {
    return { ...this.status };
  }

  private emit(p: Partial<UploaderStatus>) {
    this.status = { ...this.status, ...p };
    this.o.onStatus?.({ ...this.status });
  }

  /** Persist a freshly recorded chunk, then upload in the background. Resolves once it is durably queued. */
  async enqueue(c: Omit<QueuedChunk, "key" | "attempts" | "rejected" | "createdAt">): Promise<void> {
    await this.o.queue.put({ ...c, key: chunkKey(c.meetingId, c.seq), attempts: 0, rejected: null, createdAt: Date.now() });
    this.touched.add(c.meetingId);
    void this.drain();
  }

  /** Upload everything queued (single flight; a call during a run schedules one more pass). */
  drain(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.pass();
      } while (this.again && !this.disposed);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** Wait until the queue is empty (or blocked) and transcription settled. Used by "Stop". */
  async flush(): Promise<UploaderStatus> {
    this.force = true;
    try {
      await (this.running ?? this.drain());
      // Chunks uploaded by a pass that had already passed its transcription step.
      if (!this.status.offline && this.o.autoTranscribe !== false) {
        for (const id of [...this.touched]) {
          if ((this.sinceTranscribe.get(id) ?? 0) === 0) continue;
          this.sinceTranscribe.set(id, 0);
          await this.transcribe(id);
        }
      }
    } finally {
      this.force = false;
    }
    return this.current;
  }

  private async refreshCounts() {
    const all = await this.o.queue.list();
    this.emit({ queued: all.filter((c) => !c.rejected).length, rejected: all.filter((c) => c.rejected).length });
    return all;
  }

  private async pass() {
    const all = await this.refreshCounts();
    const todo = all.filter((c) => !c.rejected);
    if (todo.length) this.emit({ uploading: true });
    const ensured = new Set<string>();
    for (const c of todo) {
      if (this.disposed) return;
      try {
        if (this.o.ensureMeeting && !ensured.has(c.meetingId)) {
          await this.o.ensureMeeting(c.meetingId);
          ensured.add(c.meetingId);
        }
        await this.o.api.uploadChunk(c.meetingId, { seq: c.seq, startMs: c.startMs, durationMs: c.durationMs, source: c.source, mimeType: c.mimeType, blob: c.blob });
        await this.o.queue.remove(c.key);
        this.touched.add(c.meetingId);
        this.sinceTranscribe.set(c.meetingId, (this.sinceTranscribe.get(c.meetingId) ?? 0) + 1);
        this.failures = 0;
        this.emit({ offline: false, message: null });
      } catch (e) {
        const err = e instanceof MeetingsApiError ? e : new MeetingsApiError(0, "NETWORK", "Upload failed.");
        if (err.transient || err.status === 401) {
          await this.o.queue.patch(c.key, { attempts: c.attempts + 1 });
          this.emit({ uploading: false, offline: true, message: err.status === 401 ? "Sign in again to upload recorded audio. It is kept on this device." : err.message });
          await this.refreshCounts();
          this.retryLater();
          return;
        }
        await this.o.queue.patch(c.key, { rejected: err.message.slice(0, 200), attempts: c.attempts + 1 });
      }
    }
    await this.refreshCounts();
    this.emit({ uploading: false });
    if (this.o.autoTranscribe === false) return;
    const batch = this.o.transcribeBatch ?? 4;
    for (const id of [...this.touched]) {
      if (!this.force && (this.sinceTranscribe.get(id) ?? 0) < batch) continue;
      this.sinceTranscribe.set(id, 0);
      await this.transcribe(id);
    }
  }

  /** Ask the server to transcribe until nothing is pending for this meeting. */
  async transcribe(meetingId: string, opts: { retryFailed?: boolean } = {}): Promise<void> {
    if (this.disposed) return;
    this.emit({ transcription: "running" });
    let retryFailed = opts.retryFailed === true;
    for (let guard = 0; guard < 500; guard++) {
      try {
        const r = await this.o.api.transcribe(meetingId, { retryFailed });
        retryFailed = false;
        this.emit({ remaining: r.remaining });
        if (r.remaining === 0) {
          this.touched.delete(meetingId);
          this.emit({ transcription: "done", message: null });
          return;
        }
      } catch (e) {
        const err = e instanceof MeetingsApiError ? e : new MeetingsApiError(0, "NETWORK", "Transcription request failed.");
        const remaining = typeof err.body.remaining === "number" ? err.body.remaining : this.status.remaining;
        if (err.code === "STT_UNAVAILABLE") return this.emit({ transcription: "unavailable", remaining, message: MESSAGES.STT_UNAVAILABLE });
        if (err.code === "POLICY_BLOCKED") return this.emit({ transcription: "blocked", remaining, message: MESSAGES.POLICY_BLOCKED });
        if (err.code === "QUOTA_EXCEEDED") return this.emit({ transcription: "quota", remaining, message: MESSAGES.QUOTA_EXCEEDED });
        this.emit({ transcription: "failed", remaining, message: err.message });
        if (err.transient) this.retryLater();
        return;
      }
    }
  }

  private retryLater() {
    if (this.disposed || this.timer !== null) return;
    const base = this.o.baseBackoffMs ?? 2000;
    const ms = Math.min(this.o.maxBackoffMs ?? 60_000, base * 2 ** Math.min(this.failures++, 10));
    const set = this.o.setTimer ?? ((fn: () => void, t: number) => setTimeout(fn, t));
    this.timer = set(() => {
      this.timer = null;
      void this.drain();
    }, ms);
  }

  dispose() {
    this.disposed = true;
    if (this.timer !== null) (this.o.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
    this.o.events?.removeEventListener("online", this.onOnline);
  }
}
