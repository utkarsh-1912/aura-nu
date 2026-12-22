import { describe, expect, it } from "vitest";
import { MeetingsApiError, meetingsApi, setMeetingsFetch } from "../../src/features/meetings/api";
import { MemoryChunkQueue, chunkKey } from "../../src/features/meetings/chunkStore";
import { MeetingUploader, type UploaderStatus } from "../../src/features/meetings/uploader";
import { MeetingCapture, CaptureError, type CaptureEnv, type CapturedChunk, type RecorderLike, type StreamLike } from "../../src/features/meetings/capture";
import { LiveCaptions, type RecognitionLike } from "../../src/features/meetings/captions";
import { PendingCreates } from "../../src/features/meetings/pendingCreates";

// ---------------- uploader
function fakeApi() {
  const uploaded: Array<{ id: string; seq: number; startMs: number; source: string }> = [];
  const state = { uploadFail: null as MeetingsApiError | null, transcribe: [] as Array<{ remaining: number } | MeetingsApiError> };
  return {
    uploaded, state,
    api: {
      uploadChunk: async (id: string, c: any) => {
        if (state.uploadFail) throw state.uploadFail;
        uploaded.push({ id, seq: c.seq, startMs: c.startMs, source: c.source });
        return { seq: c.seq };
      },
      transcribe: async () => {
        const step = state.transcribe.shift() ?? { remaining: 0 };
        if (step instanceof MeetingsApiError) throw step;
        return { processed: 1, failed: 0, segmentsAdded: 1, remaining: step.remaining };
      },
    },
  };
}
const chunk = (seq: number, meetingId = "m1") => ({
  meetingId, seq, source: "mic" as const, startMs: seq * 30_000, durationMs: 30_000, mimeType: "audio/webm", blob: new Blob([`a${seq}`]),
});

describe("MeetingUploader", () => {
  it("uploads queued chunks in order, removes them only after the server acknowledged, then transcribes", async () => {
    const q = new MemoryChunkQueue();
    const f = fakeApi();
    f.state.transcribe = [{ remaining: 1 }, { remaining: 0 }];
    const statuses: UploaderStatus[] = [];
    const u = new MeetingUploader({ queue: q, api: f.api, onStatus: (s) => statuses.push(s), events: null });
    await q.put({ ...chunk(1), key: chunkKey("m1", 1), attempts: 0, rejected: null, createdAt: 0 });
    await u.enqueue(chunk(0));
    await u.flush();
    expect(f.uploaded.map((x) => x.seq)).toEqual([0, 1]);
    expect(await q.list()).toEqual([]);
    expect(u.current).toMatchObject({ queued: 0, transcription: "done", remaining: 0 });
    expect(statuses.some((s) => s.transcription === "running")).toBe(true);
  });

  it("batches transcription requests while recording (each call is one metered AI action)", async () => {
    const f = fakeApi();
    let calls = 0;
    const api = { ...f.api, transcribe: async () => { calls++; return { processed: 1, failed: 0, segmentsAdded: 1, remaining: 0 }; } };
    const u = new MeetingUploader({ queue: new MemoryChunkQueue(), api, events: null, transcribeBatch: 3 });
    for (const n of [0, 1]) { await u.enqueue(chunk(n)); await u.drain(); }
    expect(calls).toBe(0);
    await u.enqueue(chunk(2)); await u.drain();
    expect(calls).toBe(1);
    await u.enqueue(chunk(3)); await u.drain();
    expect(calls).toBe(1);
    await u.flush(); // Stop: transcribe whatever is left
    expect(calls).toBe(2);
    expect(f.uploaded).toHaveLength(4);
  });

  it("keeps chunks while offline and retries with backoff, then on reconnect", async () => {
    const q = new MemoryChunkQueue();
    const f = fakeApi();
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const listeners: Record<string, () => void> = {};
    const u = new MeetingUploader({
      queue: q, api: f.api, setTimer: (fn, ms) => timers.push({ fn, ms }), baseBackoffMs: 1000,
      events: { addEventListener: (t, fn) => void (listeners[t] = fn), removeEventListener: (t) => void delete listeners[t] },
    });
    f.state.uploadFail = new MeetingsApiError(0, "NETWORK", "offline");
    await u.enqueue(chunk(0));
    await u.flush();
    expect(u.current).toMatchObject({ offline: true, queued: 1 });
    expect((await q.list())[0].attempts).toBe(1);
    expect(timers.map((t) => t.ms)).toEqual([1000]);
    // Still offline on the timer: backoff doubles.
    timers.shift()!.fn();
    await u.flush();
    expect(timers.map((t) => t.ms)).toEqual([2000]);
    // Back online: the `online` event drains at once.
    f.state.uploadFail = null;
    listeners.online();
    await u.flush();
    expect(f.uploaded.map((x) => x.seq)).toEqual([0]);
    expect(u.current).toMatchObject({ offline: false, queued: 0 });
    u.dispose();
    expect(listeners.online).toBeUndefined();
  });

  it("creates an offline-started meeting before its first upload, and retries the create while offline", async () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const pc = new PendingCreates("u@acme.com", storage);
    pc.add({ id: "m1", title: "Offline", systemAudio: false });
    const creates: string[] = [];
    let online = false;
    const f = fakeApi();
    const create = async (i: { id?: string }) => {
      if (!online) throw new MeetingsApiError(0, "NETWORK", "offline");
      creates.push(i.id!);
      return {} as any;
    };
    const timers: Array<() => void> = [];
    const u = new MeetingUploader({ queue: new MemoryChunkQueue(), api: f.api, ensureMeeting: pc.ensureWith({ create }), events: null, setTimer: (fn) => timers.push(fn) });
    await u.enqueue(chunk(0));
    await u.flush();
    expect(f.uploaded).toEqual([]);
    expect(u.current.offline).toBe(true);
    online = true;
    timers.shift()!();
    await u.flush();
    expect(creates).toEqual(["m1"]);
    expect(f.uploaded.map((x) => x.seq)).toEqual([0]);
    expect(pc.get("m1")).toBeNull();
  });

  it("marks permanently rejected chunks instead of retrying or dropping them silently", async () => {
    const q = new MemoryChunkQueue();
    const f = fakeApi();
    f.state.uploadFail = new MeetingsApiError(413, "PAYLOAD_TOO_LARGE", "Audio chunk exceeds 4000000 bytes.");
    const u = new MeetingUploader({ queue: q, api: f.api, events: null, setTimer: () => { throw new Error("must not retry"); } });
    await u.enqueue(chunk(0));
    await u.flush();
    expect(u.current).toMatchObject({ queued: 0, rejected: 1 });
    expect((await q.list())[0].rejected).toMatch(/exceeds/);
  });

  it("reports STT_UNAVAILABLE / POLICY_BLOCKED / QUOTA_EXCEEDED as states without retrying", async () => {
    for (const [code, status, state] of [["STT_UNAVAILABLE", 503, "unavailable"], ["POLICY_BLOCKED", 403, "blocked"], ["QUOTA_EXCEEDED", 429, "quota"]] as const) {
      const f = fakeApi();
      f.state.transcribe = [new MeetingsApiError(status, code, "x", { remaining: 3 })];
      const u = new MeetingUploader({ queue: new MemoryChunkQueue(), api: f.api, events: null, setTimer: () => { throw new Error("must not retry"); } });
      await u.enqueue(chunk(0));
      await u.flush();
      expect(u.current.transcription).toBe(state);
      expect(u.current.remaining).toBe(3);
      expect(u.current.message).toBeTruthy();
    }
  });
});

// ---------------- api client
describe("meetings api client", () => {
  it("sends raw audio with timing in the query and maps errors to typed codes", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    setMeetingsFetch(async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/transcribe")) return new Response(JSON.stringify({ error: "none", code: "STT_UNAVAILABLE", remaining: 2 }), { status: 503 });
      return new Response(JSON.stringify({ seq: 3 }), { status: 201 });
    });
    try {
      await meetingsApi.uploadChunk("mtg_x", { seq: 3, startMs: 90_000.4, durationMs: 30_000, source: "system", mimeType: "audio/ogg", blob: new Blob(["x"]) });
      expect(calls[0].url).toBe("/api/meetings/mtg_x/chunks/3?startMs=90000&durationMs=30000&source=system");
      expect(new Headers(calls[0].init!.headers).get("Content-Type")).toBe("audio/ogg");
      const err = await meetingsApi.transcribe("mtg_x").catch((e) => e);
      expect(err).toBeInstanceOf(MeetingsApiError);
      expect(err).toMatchObject({ status: 503, code: "STT_UNAVAILABLE", body: { remaining: 2 } });
      expect(err.transient).toBe(false);
      setMeetingsFetch(async () => { throw new TypeError("Failed to fetch"); });
      const off = await meetingsApi.list().catch((e) => e);
      expect(off).toMatchObject({ status: 0, code: "NETWORK", transient: true });
    } finally {
      setMeetingsFetch(null);
    }
  });
});

// ---------------- capture
class FakeTrack {
  stopped = false;
  private ended: Array<() => void> = [];
  constructor(public kind: string) {}
  stop() { this.stopped = true; }
  addEventListener(_t: "ended", fn: () => void) { this.ended.push(fn); }
  end() { this.ended.forEach((f) => f()); }
}
class FakeStream implements StreamLike {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((t) => t.kind === "audio"); }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === "video"); }
}
class FakeRecorder implements RecorderLike {
  static all: FakeRecorder[] = [];
  state = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  constructor(public stream: StreamLike) { FakeRecorder.all.push(this); }
  start() { this.state = "recording"; }
  pause() { this.state = "paused"; }
  resume() { this.state = "recording"; }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["audio-data"]) });
    queueMicrotask(() => this.onstop?.());
  }
}

function env(opts: { display?: FakeStream | Error | null; mic?: FakeStream | Error } = {}) {
  const clock = { t: 0 };
  let tick: (() => void) | null = null;
  const mic = opts.mic ?? new FakeStream([new FakeTrack("audio")]);
  const e: CaptureEnv = {
    getUserMedia: async () => { if (mic instanceof Error) throw mic; return mic; },
    getDisplayMedia: opts.display === null ? undefined : async () => {
      const d = opts.display ?? new FakeStream([new FakeTrack("audio"), new FakeTrack("video")]);
      if (d instanceof Error) throw d;
      return d;
    },
    audioOnly: (s) => new FakeStream(s.getAudioTracks() as FakeTrack[]),
    createRecorder: (s) => new FakeRecorder(s),
    isTypeSupported: (m) => m === "audio/webm;codecs=opus",
    now: () => clock.t,
    setInterval: (fn) => { tick = fn; return 1; },
    clearInterval: () => { tick = null; },
  };
  return { e, clock, mic: mic as FakeStream, advance: (ms: number) => { clock.t += ms; tick?.(); } };
}

describe("MeetingCapture", () => {
  it("rotates self-contained chunks per source on recording time, excluding paused time", async () => {
    FakeRecorder.all = [];
    const out: CapturedChunk[] = [];
    const h = env();
    const cap = new MeetingCapture({ env: h.e, systemAudio: true, segmentMs: 30_000, onChunk: (c) => void out.push(c) });
    await cap.start();
    expect(cap.state).toBe("recording");
    expect(cap.activeSources).toEqual(["mic", "system"]);
    expect(FakeRecorder.all).toHaveLength(2);
    h.advance(10_000);
    cap.pause();
    h.advance(60_000); // paused: does not count
    expect(cap.elapsedMs).toBe(10_000);
    cap.resume();
    h.advance(20_000); // 30 s of recording -> rotate
    await Promise.resolve(); await Promise.resolve();
    expect(FakeRecorder.all).toHaveLength(4);
    h.advance(5_000);
    await cap.stop();
    expect(cap.state).toBe("stopped");
    expect(out.map((c) => [c.seq, c.source, c.startMs, c.durationMs])).toEqual([
      [0, "mic", 0, 30_000], [1, "system", 0, 30_000], [2, "mic", 30_000, 5_000], [3, "system", 30_000, 5_000],
    ]);
    expect(out[0].mimeType).toBe("audio/webm;codecs=opus");
    expect((h.mic.tracks[0] as FakeTrack).stopped).toBe(true);
  });

  it("drops the video track of a display capture and refuses a share without audio", async () => {
    const video = new FakeTrack("video");
    const h = env({ display: new FakeStream([new FakeTrack("audio"), video]) });
    const cap = new MeetingCapture({ env: h.e, systemAudio: true, onChunk: () => undefined });
    await cap.start();
    expect(video.stopped).toBe(true);
    await cap.stop();

    const mic = new FakeStream([new FakeTrack("audio")]);
    const h2 = env({ mic, display: new FakeStream([new FakeTrack("video")]) });
    const cap2 = new MeetingCapture({ env: h2.e, systemAudio: true, onChunk: () => undefined });
    const err = await cap2.start().catch((x) => x);
    expect(err).toBeInstanceOf(CaptureError);
    expect(err.code).toBe("no-system-audio");
    expect((mic.tracks[0] as FakeTrack).stopped).toBe(true); // nothing left open
    expect(cap2.state).toBe("idle");
  });

  it("maps permission and support errors", async () => {
    const denied = env({ mic: Object.assign(new Error("x"), { name: "NotAllowedError" }) });
    expect((await new MeetingCapture({ env: denied.e, onChunk: () => undefined }).start().catch((x) => x)).code).toBe("permission-denied");
    const noDisplay = env({ display: null });
    expect((await new MeetingCapture({ env: noDisplay.e, systemAudio: true, onChunk: () => undefined }).start().catch((x) => x)).code).toBe("unsupported");
  });

  it("continues with the mic when tab sharing ends, and stops when the mic ends", async () => {
    const sys = new FakeTrack("audio");
    const ended: string[] = [];
    const h = env({ display: new FakeStream([sys, new FakeTrack("video")]) });
    const out: CapturedChunk[] = [];
    const cap = new MeetingCapture({ env: h.e, systemAudio: true, onChunk: (c) => void out.push(c), onSourceEnded: (s) => void ended.push(s) });
    await cap.start();
    h.advance(4_000);
    sys.end();
    await new Promise((r) => setTimeout(r, 0));
    expect(ended).toEqual(["system"]);
    expect(cap.activeSources).toEqual(["mic"]);
    expect(cap.state).toBe("recording");
    (h.mic.tracks[0] as FakeTrack).end();
    await new Promise((r) => setTimeout(r, 0));
    expect(cap.state).toBe("stopped");
    expect(out.map((c) => c.source).sort()).toEqual(["mic", "system"]);
  });
});

// ---------------- captions
describe("LiveCaptions", () => {
  it("collects final lines with recording-time offsets and restarts after the recognizer ends", () => {
    const made: FakeRec[] = [];
    class FakeRec implements RecognitionLike {
      continuous = false; interimResults = false; lang = "";
      onresult: RecognitionLike["onresult"] = null; onerror: RecognitionLike["onerror"] = null; onend: RecognitionLike["onend"] = null;
      started = false;
      constructor() { made.push(this); }
      start() { this.started = true; }
      stop() { this.onend?.(); }
    }
    let clock = 0;
    const updates: Array<{ lines: string[]; interim: string }> = [];
    const cc = new LiveCaptions({ ctor: FakeRec, lang: "en-US", clock: () => clock, onUpdate: (l, i) => void updates.push({ lines: l.map((x) => `${x.atMs}:${x.text}`), interim: i }) });
    cc.start();
    expect(made[0]).toMatchObject({ continuous: true, interimResults: true, started: true });
    clock = 1200;
    made[0].onresult!({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: " hello there " } }, { isFinal: false, 0: { transcript: "how a" } }] });
    expect(updates.at(-1)).toEqual({ lines: ["1200:hello there"], interim: "how a" });
    made[0].onend!(); // browser ended on silence
    expect(made).toHaveLength(2);
    cc.stop();
    expect(made).toHaveLength(2);
    expect(updates.at(-1)!.interim).toBe("");
    expect(LiveCaptions.supported(null)).toBe(false);
  });
});
