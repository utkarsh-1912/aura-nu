/**
 * MeetingCapture: records the microphone and, optionally, tab/system audio (getDisplayMedia) as a series of
 * SELF-CONTAINED audio files. MediaRecorder is restarted every `segmentMs` of recording time, so each chunk has its own
 * container header and can be transcribed on its own (timeslice chunks after the first are not decodable alone).
 * The restart leaves a gap of a few milliseconds between chunks.
 *
 * Timeline: chunk startMs/durationMs are measured in recording time (paused time excluded), the same clock the
 * transcript timestamps use. Mic and system audio are separate recorders with separate chunks (source "mic" /
 * "system"), which gives an honest "You" / "Others" speaker split without diarization.
 *
 * Browser APIs are injected (`env`) so the state machine is unit-tested with fakes; real getUserMedia /
 * getDisplayMedia / MediaRecorder behaviour is UNTESTED-IN-BROWSER.
 */
import type { AudioSource } from "./types";

export type CaptureState = "idle" | "starting" | "recording" | "paused" | "stopping" | "stopped";
export type CaptureErrorCode = "permission-denied" | "no-device" | "unsupported" | "no-system-audio" | "invalid-state" | "recorder-error";

export class CaptureError extends Error {
  constructor(public code: CaptureErrorCode, message: string, public cause?: unknown) {
    super(message);
    this.name = "CaptureError";
  }
}

export interface RecorderLike {
  state: string;
  mimeType: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((e: unknown) => void) | null;
  start(timesliceMs?: number): void;
  stop(): void;
  pause(): void;
  resume(): void;
}

export interface TrackLike {
  kind: string;
  stop(): void;
  addEventListener?(type: "ended", fn: () => void): void;
}
export interface StreamLike {
  getTracks(): TrackLike[];
  getAudioTracks(): TrackLike[];
  getVideoTracks(): TrackLike[];
}

export interface CaptureEnv {
  getUserMedia(c: MediaStreamConstraints): Promise<StreamLike>;
  /** Undefined when the browser has no getDisplayMedia (most mobile browsers). */
  getDisplayMedia?: (c: DisplayMediaStreamOptions) => Promise<StreamLike>;
  /** Wraps the audio tracks of `stream` in a new stream (drops video from a display capture). */
  audioOnly(stream: StreamLike): StreamLike;
  createRecorder(stream: StreamLike, opts: { mimeType?: string }): RecorderLike;
  isTypeSupported(mime: string): boolean;
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export interface CapturedChunk {
  seq: number;
  source: AudioSource;
  startMs: number;
  durationMs: number;
  mimeType: string;
  blob: Blob;
}

export interface CaptureOptions {
  systemAudio?: boolean;
  /** Recording time per chunk (default 30 s). */
  segmentMs?: number;
  /** Hard stop (default 4 h). */
  maxDurationMs?: number;
  /** First seq to use (resume numbering for a meeting that already has chunks). */
  firstSeq?: number;
  preferredMimeTypes?: string[];
  onChunk(c: CapturedChunk): void | Promise<void>;
  onState?(s: CaptureState): void;
  /** A source ended on its own (user clicked "Stop sharing", device unplugged). Mic ending stops the capture. */
  onSourceEnded?(source: AudioSource): void;
  onError?(e: CaptureError): void;
  env?: CaptureEnv;
}

const DEFAULT_MIMES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];

export function browserCaptureEnv(): CaptureEnv {
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  return {
    getUserMedia: (c) => {
      if (!md?.getUserMedia) return Promise.reject(Object.assign(new Error("getUserMedia unavailable"), { name: "NotSupportedError" }));
      return md.getUserMedia(c) as unknown as Promise<StreamLike>;
    },
    getDisplayMedia: md && typeof md.getDisplayMedia === "function" ? (c) => md.getDisplayMedia(c) as unknown as Promise<StreamLike> : undefined,
    audioOnly: (s) => new MediaStream((s as unknown as MediaStream).getAudioTracks()) as unknown as StreamLike,
    createRecorder: (s, o) => new MediaRecorder(s as unknown as MediaStream, o) as unknown as RecorderLike,
    isTypeSupported: (m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m),
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
}

/** What this browser can do, for the setup screen. */
export function captureSupport(env?: Partial<CaptureEnv>): { mic: boolean; systemAudio: boolean } {
  if (env) return { mic: !!env.getUserMedia && !!env.createRecorder, systemAudio: !!env.getDisplayMedia };
  const md = typeof navigator !== "undefined" ? navigator.mediaDevices : undefined;
  return {
    mic: !!md?.getUserMedia && typeof MediaRecorder !== "undefined",
    systemAudio: !!md && typeof md.getDisplayMedia === "function" && typeof MediaRecorder !== "undefined",
  };
}

export function mapCaptureError(e: unknown, source: AudioSource): CaptureError {
  if (e instanceof CaptureError) return e;
  const name = (e as { name?: string } | null)?.name;
  const what = source === "mic" ? "Microphone" : "Screen or tab audio";
  if (name === "NotAllowedError" || name === "SecurityError") return new CaptureError("permission-denied", `${what} permission was denied.`, e);
  if (name === "NotFoundError" || name === "OverconstrainedError") return new CaptureError("no-device", source === "mic" ? "No microphone was found." : "No audio source was shared.", e);
  if (name === "NotSupportedError" || name === "TypeError") return new CaptureError("unsupported", `${what} recording is not supported in this browser.`, e);
  return new CaptureError("recorder-error", `${what} recording failed.`, e);
}

class SourceRecorder {
  private rec: RecorderLike | null = null;
  private parts: Blob[] = [];
  private segStart = 0;
  private stopping: Promise<void> | null = null;
  ended = false;

  constructor(
    readonly source: AudioSource,
    private stream: StreamLike,
    private mimeType: string | undefined,
    private env: CaptureEnv,
    private emit: (source: AudioSource, startMs: number, endMs: number, blob: Blob, mime: string) => void,
    private onError: (e: CaptureError) => void,
  ) {}

  /** Start a new segment at recording time `at`. */
  begin(at: number) {
    if (this.ended) return;
    const rec = this.env.createRecorder(this.stream, this.mimeType ? { mimeType: this.mimeType } : {});
    this.rec = rec;
    this.parts = [];
    this.segStart = at;
    rec.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) this.parts.push(e.data);
    };
    rec.onerror = (e) => this.onError(new CaptureError("recorder-error", "The recorder reported an error.", e));
    rec.start(1000); // timeslice: data reaches JS every second, so a crash loses at most the current second
  }

  /** Close the current segment at recording time `at` and emit it. */
  end(at: number): Promise<void> {
    const rec = this.rec;
    if (!rec) return Promise.resolve();
    this.rec = null;
    const parts = this.parts;
    const startMs = this.segStart;
    const finish = () => {
      const mime = rec.mimeType || this.mimeType || "audio/webm";
      if (parts.length) this.emit(this.source, startMs, Math.max(at, startMs + 1), new Blob(parts, { type: mime }), mime);
    };
    if (rec.state === "inactive") {
      finish();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      rec.onstop = () => {
        finish();
        resolve();
      };
      try {
        rec.stop();
      } catch {
        finish();
        resolve();
      }
    });
  }

  rotate(at: number): Promise<void> {
    const p = this.end(at);
    this.begin(at);
    return p;
  }
  pause() {
    if (this.rec?.state === "recording") this.rec.pause();
  }
  resume() {
    if (this.rec?.state === "paused") this.rec.resume();
  }
  async close(at: number) {
    this.stopping ??= this.end(at).then(() => {
      this.ended = true;
      this.stream.getTracks().forEach((t) => t.stop());
    });
    return this.stopping;
  }
}

export class MeetingCapture {
  private env: CaptureEnv;
  private _state: CaptureState = "idle";
  private sources: SourceRecorder[] = [];
  private accumulated = 0;
  private runStart = 0;
  private segAt = 0;
  private tick: unknown = null;
  private seq: number;
  private pending: Promise<unknown>[] = [];
  private stopped: Promise<void> | null = null;

  constructor(private o: CaptureOptions) {
    this.env = o.env ?? browserCaptureEnv();
    this.seq = o.firstSeq ?? 0;
  }

  get state() {
    return this._state;
  }
  /** Recording time so far (paused time excluded). */
  get elapsedMs(): number {
    return this.accumulated + (this._state === "recording" ? this.env.now() - this.runStart : 0);
  }
  get activeSources(): AudioSource[] {
    return this.sources.filter((s) => !s.ended).map((s) => s.source);
  }
  get nextSeq() {
    return this.seq;
  }

  private set(s: CaptureState) {
    this._state = s;
    this.o.onState?.(s);
  }

  private emit = (source: AudioSource, startMs: number, endMs: number, blob: Blob, mimeType: string) => {
    const c: CapturedChunk = { seq: this.seq++, source, startMs, durationMs: Math.max(1, endMs - startMs), mimeType, blob };
    this.pending.push(Promise.resolve(this.o.onChunk(c)).catch(() => undefined));
  };

  async start(): Promise<void> {
    if (this._state !== "idle") throw new CaptureError("invalid-state", `Cannot start from state ${this._state}.`);
    this.set("starting");
    const mime = (this.o.preferredMimeTypes ?? DEFAULT_MIMES).find((m) => this.env.isTypeSupported(m));
    const opened: StreamLike[] = [];
    try {
      let mic: StreamLike;
      try {
        mic = await this.env.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
      } catch (e) {
        throw mapCaptureError(e, "mic");
      }
      opened.push(mic);
      const streams: Array<[AudioSource, StreamLike]> = [["mic", mic]];
      if (this.o.systemAudio) {
        if (!this.env.getDisplayMedia) throw new CaptureError("unsupported", "This browser cannot capture tab or system audio. Record the microphone only.");
        let disp: StreamLike;
        try {
          // Chromium only offers tab/system audio together with a video surface; video is dropped right away.
          disp = await this.env.getDisplayMedia({ audio: true, video: true });
        } catch (e) {
          throw mapCaptureError(e, "system");
        }
        opened.push(disp);
        if (!disp.getAudioTracks().length) {
          throw new CaptureError("no-system-audio", "The shared screen or tab has no audio. Share a tab and tick \"Share tab audio\", or record the microphone only.");
        }
        disp.getVideoTracks().forEach((t) => t.stop());
        streams.push(["system", this.env.audioOnly(disp)]);
      }
      for (const [source, stream] of streams) {
        const sr = new SourceRecorder(source, stream, mime, this.env, this.emit, (e) => this.o.onError?.(e));
        this.sources.push(sr);
        for (const t of stream.getAudioTracks()) t.addEventListener?.("ended", () => void this.onTrackEnded(sr));
      }
    } catch (e) {
      opened.forEach((s) => s.getTracks().forEach((t) => t.stop()));
      this.sources = [];
      this.set("idle");
      throw e instanceof CaptureError ? e : mapCaptureError(e, "mic");
    }
    this.accumulated = 0;
    this.segAt = 0;
    this.runStart = this.env.now();
    try {
      for (const s of this.sources) s.begin(0);
    } catch (e) {
      this.sources.forEach((s) => void s.close(0));
      this.set("idle");
      throw new CaptureError("unsupported", "Audio recording is not supported in this browser.", e);
    }
    this.tick = this.env.setInterval(() => this.onTick(), 500);
    this.set("recording");
  }

  private onTick() {
    if (this._state !== "recording") return;
    const at = this.elapsedMs;
    if (at >= (this.o.maxDurationMs ?? 4 * 3_600_000)) return void this.stop();
    if (at - this.segAt >= (this.o.segmentMs ?? 30_000)) {
      this.segAt = at;
      for (const s of this.sources) if (!s.ended) this.pending.push(s.rotate(at));
    }
  }

  private async onTrackEnded(sr: SourceRecorder) {
    if (sr.ended || this._state === "stopping" || this._state === "stopped") return;
    await sr.close(this.elapsedMs);
    this.o.onSourceEnded?.(sr.source);
    if (sr.source === "mic") await this.stop();
  }

  pause() {
    if (this._state !== "recording") throw new CaptureError("invalid-state", "Not recording.");
    this.accumulated += this.env.now() - this.runStart;
    for (const s of this.sources) s.pause();
    this.set("paused");
  }

  resume() {
    if (this._state !== "paused") throw new CaptureError("invalid-state", "Not paused.");
    this.runStart = this.env.now();
    for (const s of this.sources) s.resume();
    this.set("recording");
  }

  /** Stops all sources, emits the final chunks and waits until every onChunk handler settled. */
  stop(): Promise<void> {
    if (this._state === "idle") return Promise.resolve();
    this.stopped ??= (async () => {
      const at = this.elapsedMs;
      if (this._state === "recording") this.accumulated = at;
      this.set("stopping");
      if (this.tick !== null) this.env.clearInterval(this.tick);
      this.tick = null;
      await Promise.all(this.sources.map((s) => s.close(at)));
      // Handlers may have queued more work while we waited.
      let n = 0;
      while (n < this.pending.length) {
        const batch = this.pending.slice(n);
        n = this.pending.length;
        await Promise.all(batch);
      }
      this.set("stopped");
    })();
    return this.stopped;
  }
}
