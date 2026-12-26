/**
 * Bot-free meeting capture API. Mount at /api/meetings AFTER the /api auth middleware (see docs/handoff/meetings.md).
 *
 *   GET    /stt/status                    which STT providers exist and whether the caller's AI policy permits one
 *   GET    /                              caller's meetings (newest first)
 *   POST   /                              create a session; requires { consent: { confirmed: true } }; optional client id
 *                                        (mtg_<uuid>) makes it idempotent, so an offline-started recording syncs later
 *   GET    /:id                           meeting + transcript segments + generated note
 *   PATCH  /:id                           { title?, status?: "ended", durationMs? }
 *   DELETE /:id                           meeting, audio, transcript and note
 *   PUT    /:id/chunks/:seq               raw audio body (audio/*), ?startMs=&durationMs=&source=mic|system. Idempotent per seq.
 *   DELETE /:id/audio                     purge stored audio now (pending chunks become failed)
 *   POST   /:id/transcribe                transcribe pending chunks (a few per call; call again while remaining > 0)
 *   POST   /:id/note                      generate the meeting note (AI) or, without AI, the raw transcript note
 *
 * Honesty rules: no STT provider -> 503 STT_UNAVAILABLE (audio is kept so it can be transcribed later, or deleted by the
 * user); a policy that permits none of the configured providers -> 403 POLICY_BLOCKED; no text is ever invented.
 * Raw audio is deleted as soon as its chunk is transcribed unless the meeting was created with keepAudio: true.
 *
 * Each uploaded chunk must be a self-contained audio file (the client restarts MediaRecorder per chunk), so chunks are
 * transcribed independently and their segment timestamps are offset by the chunk's startMs.
 */
import { randomUUID } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { getUserEmail } from "../auth";
import type { AiMeter } from "../ai/router";
import type { DocCollection } from "../persist";
import { AiRouter, allowedLocalities } from "../../src/ai/router";
import { AiError, EMPTY_USAGE, type AiPolicy } from "../../src/ai/types";
import {
  SOURCE_SPEAKER, type AudioSource, type MeetingDetailView, type MeetingNote, type MeetingStatus, type MeetingSummaryView,
  type MeetingsErrorCode, type SttStatusView, type TranscribeResult, type TranscriptSegment,
} from "../../src/features/meetings/types";
import { SttError, baseMime, type SttProvider } from "./stt";
import { NOTE_JSON_SCHEMA, buildMeetingNote, buildNoteMessages, parseNoteOutput, sortSegments, transcriptForPrompt, type ParsedNoteContent } from "./notes";

export interface MeetingDoc {
  owner: string;
  title: string;
  status: MeetingStatus;
  createdAt: string;
  updatedAt: string;
  durationMs: number;
  systemAudio: boolean;
  keepAudio: boolean;
  consentAt: string;
  language: string | null;
  counts: { total: number; transcribed: number; failed: number };
  note: MeetingNote | null;
}

export interface ChunkDoc {
  meetingId: string;
  owner: string;
  seq: number;
  source: AudioSource;
  startMs: number;
  durationMs: number;
  mimeType: string;
  bytes: number;
  /** base64 audio; null once transcribed (unless keepAudio) or purged. */
  audio: string | null;
  status: "pending" | "done" | "failed";
  error: string | null;
  attempts: number;
  uploadedAt: string;
  transcribedAt: string | null;
  provider: string | null;
}

export interface SegmentsDoc {
  meetingId: string;
  owner: string;
  seq: number;
  segments: TranscriptSegment[];
}

export interface MeetingsDeps {
  /** Collection factory (createCollectionFactory: Postgres aura_docs / files / memory). */
  collection: <T extends object>(name: string) => DocCollection<T>;
  /** Caller's effective AI policy, decided server-side (platform.resolvePolicy). */
  resolvePolicy: (email: string) => Promise<AiPolicy> | AiPolicy;
  /** Configured STT providers in preference order ([] = none configured). */
  stt: () => SttProvider[] | Promise<SttProvider[]>;
  /** AI router for note generation, or null when no provider is configured (lazyAskAiRouter). */
  getAiRouter: () => Promise<AiRouter | null>;
  /** Quota check + token metering (platform.aiMeter). */
  meter?: AiMeter;
  audit?: (email: string, action: string, resource: string, meta?: Record<string, unknown>) => void;
  /** Legal hold (governance.isOnHold): while true, nothing of this user's meetings is deleted, raw audio included. */
  isOnHold?: (email: string) => Promise<boolean>;
  log?: (msg: string, err?: unknown) => void;
  now?: () => number;
  /** Max bytes per audio chunk (default 4 MB: below Vercel's 4.5 MB request limit). */
  maxChunkBytes?: number;
  /** Max chunks per meeting (default 720: 6 h at 30 s chunks). */
  maxChunksPerMeeting?: number;
  /** Chunks transcribed per /transcribe call (default 4, keeps serverless calls short). */
  maxChunksPerCall?: number;
  /** Max meetings per user (default 1000). */
  maxMeetingsPerUser?: number;
  /** Max transcript characters sent to the model for the note (default 120k). */
  maxPromptChars?: number;
  /** Attempts before a chunk that keeps failing with a transient error is marked failed (default 3). */
  maxAttempts?: number;
}

const ID_RE = /^mtg_[0-9a-f-]{36}$/;
const AUDIO_MIME = /^(audio\/[a-z0-9.+-]+|video\/webm|application\/octet-stream)$/;

const STATUS: Record<MeetingsErrorCode, number> = {
  UNAUTHENTICATED: 401, LEGAL_HOLD: 423, INVALID_REQUEST: 400, CONSENT_REQUIRED: 400, NOT_FOUND: 404, PAYLOAD_TOO_LARGE: 413,
  TOO_MANY_CHUNKS: 409, STT_UNAVAILABLE: 503, POLICY_BLOCKED: 403, QUOTA_EXCEEDED: 429, STT_FAILED: 502,
  NOTHING_TO_SUMMARIZE: 409, MEETINGS_FAILED: 500,
};
const MESSAGE: Partial<Record<MeetingsErrorCode, string>> = {
  STT_UNAVAILABLE: "No transcription provider is configured on this server. Audio is kept until it can be transcribed or you delete it.",
  POLICY_BLOCKED: "Your workspace AI policy does not allow any configured transcription provider.",
  QUOTA_EXCEEDED: "AI usage limit reached.",
  NOT_FOUND: "Meeting not found.",
  LEGAL_HOLD: "This account is under legal hold, so meetings and their audio cannot be deleted.",
};

function fail(res: Response, code: MeetingsErrorCode, error?: string, extra: Record<string, unknown> = {}) {
  if (res.headersSent) return void res.end();
  res.status(STATUS[code]).json({ error: error ?? MESSAGE[code] ?? code, code, ...extra });
}

const int = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const chunkId = (mid: string, seq: number) => `${mid}:${String(seq).padStart(5, "0")}`;

export function createMeetingsRouter(deps: MeetingsDeps): Router {
  const now = () => (deps.now ?? Date.now)();
  const iso = () => new Date(now()).toISOString();
  const log = deps.log ?? ((m: string, e?: unknown) => console.error(m, (e as Error)?.message ?? e));
  const L = {
    maxChunkBytes: deps.maxChunkBytes ?? 4_000_000,
    maxChunks: deps.maxChunksPerMeeting ?? 720,
    perCall: deps.maxChunksPerCall ?? 4,
    maxMeetings: deps.maxMeetingsPerUser ?? 1000,
    maxPromptChars: deps.maxPromptChars ?? 120_000,
    maxAttempts: deps.maxAttempts ?? 3,
  };
  const meetings = deps.collection<MeetingDoc>("meetings");
  const chunks = deps.collection<ChunkDoc>("meeting_chunks");
  const segmentsCol = deps.collection<SegmentsDoc>("meeting_segments");

  const r = Router();
  r.use((req, res, next) => (getUserEmail(req) ? next() : fail(res, "UNAUTHENTICATED", "Authentication required")));

  const load = async (req: Request, res: Response): Promise<{ id: string; doc: MeetingDoc } | null> => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return fail(res, "NOT_FOUND"), null;
    const doc = await meetings.get(id);
    if (!doc || doc.owner !== getUserEmail(req)) return fail(res, "NOT_FOUND"), null;
    return { id, doc };
  };

  const summary = (id: string, d: MeetingDoc): MeetingSummaryView => ({
    id, title: d.title, status: d.status, createdAt: d.createdAt, updatedAt: d.updatedAt, durationMs: d.durationMs,
    systemAudio: d.systemAudio, keepAudio: d.keepAudio,
    chunks: { total: d.counts.total, transcribed: d.counts.transcribed, failed: d.counts.failed, pending: Math.max(0, d.counts.total - d.counts.transcribed - d.counts.failed) },
    hasNote: !!d.note,
  });

  const allSegments = async (id: string): Promise<TranscriptSegment[]> =>
    sortSegments((await segmentsCol.all({ meetingId: id })).flatMap((x) => x.value.segments));

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      log("meetings request failed", e);
      fail(res, "MEETINGS_FAILED", "Meeting request failed.");
    });
  };

  // ---- STT availability (lets the UI be honest before anyone records)
  r.get("/stt/status", wrap(async (req, res) => {
    const policy = await deps.resolvePolicy(getUserEmail(req));
    const providers = await deps.stt();
    const loc = allowedLocalities(policy);
    const view: SttStatusView = {
      configured: providers.length > 0,
      allowed: providers.some((p) => loc.includes(p.locality)),
      policy,
      providers: providers.map((p) => ({ id: p.id, locality: p.locality })),
      limits: { maxChunkBytes: L.maxChunkBytes, maxChunksPerMeeting: L.maxChunks },
    };
    res.json(view);
  }));

  r.get("/", wrap(async (req, res) => {
    const rows = await meetings.all({ owner: getUserEmail(req) });
    rows.sort((a, b) => b.value.createdAt.localeCompare(a.value.createdAt));
    res.json({ meetings: rows.slice(0, 200).map((x) => summary(x.id, x.value)) });
  }));

  r.post("/", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, any>;
    if (!b.consent || b.consent.confirmed !== true) {
      return fail(res, "CONSENT_REQUIRED", "Confirm that everyone in the meeting knows it is being recorded and transcribed.");
    }
    const title = typeof b.title === "string" && b.title.trim() ? b.title.trim().slice(0, 200) : `Meeting ${iso().slice(0, 16).replace("T", " ")}`;
    const language = typeof b.language === "string" && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(b.language) ? b.language : null;
    // Clients may choose the id (so a recording can start offline and be created on reconnect); creation is idempotent.
    if (b.id !== undefined && (typeof b.id !== "string" || !ID_RE.test(b.id))) return fail(res, "INVALID_REQUEST", "id must look like mtg_<uuid>");
    const id: string = b.id ?? `mtg_${randomUUID()}`;
    const prior = b.id ? await meetings.get(id) : null;
    if (prior) {
      if (prior.owner !== email) return fail(res, "INVALID_REQUEST", "id is already in use");
      return void res.status(200).json({ meeting: summary(id, prior), existing: true });
    }
    const existing = await meetings.all({ owner: email });
    if (existing.length >= L.maxMeetings) return fail(res, "INVALID_REQUEST", `Meeting limit reached (${L.maxMeetings}). Delete old meetings first.`);
    const t = iso();
    const doc: MeetingDoc = {
      owner: email, title, status: "recording", createdAt: t, updatedAt: t, durationMs: 0,
      systemAudio: b.consent.systemAudio === true, keepAudio: b.keepAudio === true, consentAt: t, language,
      counts: { total: 0, transcribed: 0, failed: 0 }, note: null,
    };
    if (!(await meetings.insertIfAbsent(id, doc))) {
      const raced = await meetings.get(id);
      if (raced?.owner === email) return void res.status(200).json({ meeting: summary(id, raced), existing: true });
      return fail(res, "INVALID_REQUEST", "id is already in use");
    }
    deps.audit?.(email, "meeting.created", `meeting:${id}`, { systemAudio: doc.systemAudio, keepAudio: doc.keepAudio });
    res.status(201).json({ meeting: summary(id, doc) });
  }));

  r.get("/:id", wrap(async (req, res) => {
    const m = await load(req, res);
    if (!m) return;
    const cs = (await chunks.all({ meetingId: m.id })).map((x) => x.value);
    const pending = cs.filter((c) => c.status === "pending").length;
    const transcribed = cs.filter((c) => c.status === "done").length;
    const failures = cs.filter((c) => c.status === "failed").sort((a, b) => a.seq - b.seq).map((c) => ({ seq: c.seq, error: c.error ?? "failed" }));
    const view: MeetingDetailView = {
      ...summary(m.id, m.doc),
      chunks: { total: cs.length, pending, transcribed, failed: failures.length },
      consent: { confirmedAt: m.doc.consentAt, systemAudio: m.doc.systemAudio },
      segments: await allSegments(m.id),
      note: m.doc.note,
      failures,
    };
    res.json({ meeting: view });
  }));

  r.patch("/:id", wrap(async (req, res) => {
    const m = await load(req, res);
    if (!m) return;
    const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, any>;
    if (b.title !== undefined && (typeof b.title !== "string" || !b.title.trim())) return fail(res, "INVALID_REQUEST", "title must be a non-empty string");
    if (b.status !== undefined && b.status !== "ended") return fail(res, "INVALID_REQUEST", "status can only be set to 'ended'");
    const dur = b.durationMs === undefined ? undefined : int(b.durationMs, 0, 24 * 3_600_000);
    if (dur === null) return fail(res, "INVALID_REQUEST", "durationMs must be an integer");
    const next = await meetings.update(m.id, (cur) => cur && {
      ...cur,
      ...(typeof b.title === "string" ? { title: b.title.trim().slice(0, 200) } : {}),
      ...(b.status === "ended" ? { status: "ended" as const } : {}),
      ...(dur !== undefined ? { durationMs: Math.max(cur.durationMs, dur) } : {}),
      updatedAt: iso(),
    });
    if (!next) return fail(res, "NOT_FOUND");
    res.json({ meeting: summary(m.id, next) });
  }));

  const onHold = async (email: string) => (deps.isOnHold ? deps.isOnHold(email).catch((e) => { log("legal hold check failed", e); return true; }) : false);

  r.delete("/:id", wrap(async (req, res) => {
    const m = await load(req, res);
    if (!m) return;
    if (await onHold(getUserEmail(req))) return fail(res, "LEGAL_HOLD");
    for (const c of await chunks.all({ meetingId: m.id })) await chunks.remove(c.id);
    for (const s of await segmentsCol.all({ meetingId: m.id })) await segmentsCol.remove(s.id);
    await meetings.remove(m.id);
    deps.audit?.(getUserEmail(req), "meeting.deleted", `meeting:${m.id}`);
    res.status(204).end();
  }));

  r.delete("/:id/audio", wrap(async (req, res) => {
    const m = await load(req, res);
    if (!m) return;
    if (await onHold(getUserEmail(req))) return fail(res, "LEGAL_HOLD");
    let purged = 0, failed = 0;
    for (const c of await chunks.all({ meetingId: m.id })) {
      if (c.value.audio === null) continue;
      const wasPending = c.value.status === "pending";
      await chunks.update(c.id, (cur) => cur && {
        ...cur, audio: null,
        ...(cur.status === "pending" ? { status: "failed" as const, error: "Audio deleted before transcription." } : {}),
      });
      purged++;
      if (wasPending) failed++;
    }
    await meetings.update(m.id, (cur) => cur && { ...cur, keepAudio: false, counts: { ...cur.counts, failed: cur.counts.failed + failed }, updatedAt: iso() });
    deps.audit?.(getUserEmail(req), "meeting.audio.deleted", `meeting:${m.id}`, { chunks: purged });
    res.json({ purged });
  }));

  // ---- chunk upload (raw body; the app's JSON parsers skip non-JSON content types)
  const raw = express.raw({ type: () => true, limit: L.maxChunkBytes });
  r.put("/:id/chunks/:seq", (req: Request, res: Response, next: NextFunction) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > L.maxChunkBytes) return fail(res, "PAYLOAD_TOO_LARGE", `Audio chunk exceeds ${L.maxChunkBytes} bytes.`, { limit: L.maxChunkBytes });
    raw(req, res, (err?: any) => {
      if (err?.type === "entity.too.large") return fail(res, "PAYLOAD_TOO_LARGE", `Audio chunk exceeds ${L.maxChunkBytes} bytes.`, { limit: L.maxChunkBytes });
      if (err) return fail(res, "INVALID_REQUEST", "Could not read the audio body.");
      next();
    });
  }, wrap(async (req, res) => {
    const m = await load(req, res);
    if (!m) return;
    const seq = int(req.params.seq, 0, L.maxChunks - 1);
    if (seq === null) {
      return /^\d+$/.test(req.params.seq)
        ? fail(res, "TOO_MANY_CHUNKS", `A meeting can have at most ${L.maxChunks} chunks.`)
        : fail(res, "INVALID_REQUEST", "seq must be a non-negative integer");
    }
    const mime = baseMime(String(req.headers["content-type"] ?? ""));
    if (!AUDIO_MIME.test(mime)) return fail(res, "INVALID_REQUEST", "Content-Type must be an audio type");
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) return fail(res, "INVALID_REQUEST", "Empty audio chunk");
    const startMs = int(req.query.startMs, 0, 24 * 3_600_000);
    const durationMs = int(req.query.durationMs, 1, 10 * 60_000);
    if (startMs === null || durationMs === null) return fail(res, "INVALID_REQUEST", "startMs and durationMs (ms, durationMs <= 10 min) are required");
    const source: AudioSource = req.query.source === "system" ? "system" : "mic";
    const doc: ChunkDoc = {
      meetingId: m.id, owner: m.doc.owner, seq, source, startMs, durationMs,
      mimeType: String(req.headers["content-type"]).slice(0, 100), bytes: body.length, audio: body.toString("base64"),
      status: "pending", error: null, attempts: 0, uploadedAt: iso(), transcribedAt: null, provider: null,
    };
    const created = await chunks.insertIfAbsent(chunkId(m.id, seq), doc);
    if (!created) return void res.status(200).json({ seq, duplicate: true });
    await meetings.update(m.id, (cur) => cur && {
      ...cur, counts: { ...cur.counts, total: cur.counts.total + 1 },
      durationMs: Math.max(cur.durationMs, startMs + durationMs), updatedAt: iso(),
    });
    res.status(201).json({ seq, bytes: body.length });
  }));

  // ---- transcription
  r.post("/:id/transcribe", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const m = await load(req, res);
    if (!m) return;
    if (req.body?.retryFailed === true) {
      let reset = 0;
      for (const c of await chunks.all({ meetingId: m.id, status: "failed" })) {
        if (c.value.audio === null) continue; // audio gone: cannot retry
        await chunks.update(c.id, (cur) => cur && { ...cur, status: "pending", error: null, attempts: 0 });
        reset++;
      }
      if (reset) await meetings.update(m.id, (cur) => cur && { ...cur, counts: { ...cur.counts, failed: Math.max(0, cur.counts.failed - reset) } });
    }
    const held = await onHold(email); // under legal hold, keep raw audio after transcription
    const pending = (await chunks.all({ meetingId: m.id, status: "pending" })).sort((a, b) => a.value.seq - b.value.seq);
    if (!pending.length) {
      const out: TranscribeResult = { processed: 0, failed: 0, remaining: 0, segmentsAdded: 0 };
      return void res.json(out);
    }
    const providers = await deps.stt();
    if (!providers.length) return fail(res, "STT_UNAVAILABLE", undefined, { remaining: pending.length });
    const policy = await deps.resolvePolicy(email);
    const loc = allowedLocalities(policy);
    const permitted = providers.filter((p) => loc.includes(p.locality));
    if (!permitted.length) return fail(res, "POLICY_BLOCKED", undefined, { policy, remaining: pending.length });
    if (deps.meter) {
      const c = await deps.meter.check(email, "chat");
      if (!c.allowed) return fail(res, "QUOTA_EXCEEDED", c.reason ?? MESSAGE.QUOTA_EXCEEDED, { remaining: pending.length });
    }

    const ac = new AbortController();
    res.on("close", () => { if (!res.writableFinished) ac.abort(); });
    let processed = 0, failed = 0, added = 0, transientOnly = true;
    let lastTransient: string | null = null;
    for (const row of pending.slice(0, L.perCall)) {
      if (ac.signal.aborted) break;
      const c = row.value;
      if (!c.audio) {
        await chunks.update(row.id, (cur) => cur && { ...cur, status: "failed", error: "Audio is no longer stored." });
        failed++; transientOnly = false;
        continue;
      }
      const audio = Buffer.from(c.audio, "base64");
      let result: { segments: TranscriptSegment[]; provider: string } | null = null;
      let permanent: string | null = null;
      for (const p of permitted) {
        try {
          const out = await p.transcribe({ audio, mimeType: c.mimeType, durationMs: c.durationMs, language: m.doc.language ?? undefined, signal: ac.signal });
          result = {
            provider: p.id,
            segments: out.segments.map((s) => ({
              speaker: s.speaker ?? SOURCE_SPEAKER[c.source], source: c.source,
              startMs: c.startMs + s.startMs, endMs: c.startMs + Math.max(s.endMs, s.startMs), text: s.text.slice(0, 5000),
            })),
          };
          await Promise.resolve(deps.meter?.record(email, { kind: "chat", provider: p.id, model: out.model, usage: EMPTY_USAGE, ok: true })).catch(() => undefined);
          break;
        } catch (e) {
          const se = e instanceof SttError ? e : new SttError("STT_FAILED", "Transcription failed.", true);
          await Promise.resolve(deps.meter?.record(email, { kind: "chat", provider: p.id, model: "", usage: EMPTY_USAGE, ok: false, errorCode: se.code })).catch(() => undefined);
          if (se.retryable) { lastTransient = se.message; continue; }
          permanent = se.message;
          break;
        }
      }
      if (result) {
        const segs = result.segments;
        await segmentsCol.set(chunkId(m.id, c.seq), { meetingId: m.id, owner: c.owner, seq: c.seq, segments: segs });
        await chunks.update(row.id, (cur) => cur && {
          ...cur, status: "done", error: null, transcribedAt: iso(), provider: result!.provider, attempts: cur.attempts + 1,
          audio: m.doc.keepAudio || held ? cur.audio : null,
        });
        await meetings.update(m.id, (cur) => cur && { ...cur, counts: { ...cur.counts, transcribed: cur.counts.transcribed + 1 }, updatedAt: iso() });
        processed++; added += segs.length; transientOnly = false;
        continue;
      }
      const attempts = c.attempts + 1;
      const giveUp = permanent !== null || attempts >= L.maxAttempts;
      if (permanent !== null) transientOnly = false;
      await chunks.update(row.id, (cur) => cur && {
        ...cur, attempts, ...(giveUp ? { status: "failed" as const, error: (permanent ?? lastTransient ?? "Transcription failed.").slice(0, 300) } : {}),
      });
      if (giveUp) {
        failed++;
        await meetings.update(m.id, (cur) => cur && { ...cur, counts: { ...cur.counts, failed: cur.counts.failed + 1 }, updatedAt: iso() });
      }
      if (!giveUp) break; // provider is down: stop this call, the client retries later
    }
    const remaining = (await chunks.all({ meetingId: m.id, status: "pending" })).length;
    const out: TranscribeResult = { processed, failed, remaining, segmentsAdded: added };
    if (processed === 0 && failed === 0 && transientOnly && lastTransient) {
      return fail(res, "STT_FAILED", "The transcription provider is not responding. Your audio is kept; try again shortly.", { ...out });
    }
    res.json(out);
  }));

  // ---- note generation
  r.post("/:id/note", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const m = await load(req, res);
    if (!m) return;
    const segs = await allSegments(m.id);
    const pending = (await chunks.all({ meetingId: m.id, status: "pending" })).length;
    if (!segs.length) {
      return fail(res, "NOTHING_TO_SUMMARIZE", pending ? "The audio has not been transcribed yet." : "No speech was transcribed in this meeting.", { pending });
    }
    const base = { title: m.doc.title, dateIso: m.doc.createdAt, durationMs: m.doc.durationMs, segments: segs, now: new Date(now()) };
    let note: MeetingNote;
    const router = await deps.getAiRouter().catch((e) => { log("meeting note: AI router build failed", e); return null; });
    if (!router) note = buildMeetingNote({ ...base, content: null, status: "unavailable" });
    else {
      const quota = deps.meter ? await deps.meter.check(email, "chat") : { allowed: true };
      if (!quota.allowed) note = buildMeetingNote({ ...base, content: null, status: "quota" });
      else {
        const policy = await deps.resolvePolicy(email);
        const pt = transcriptForPrompt(segs, L.maxPromptChars);
        const ac = new AbortController();
        res.on("close", () => { if (!res.writableFinished) ac.abort(); });
        try {
          const out = await router.withPolicy(policy).chat({
            messages: buildNoteMessages(m.doc.title, pt), sensitivity: "normal", temperature: 0.1, maxTokens: 4000,
            jsonSchema: NOTE_JSON_SCHEMA as unknown as Record<string, unknown>, signal: ac.signal,
          });
          await Promise.resolve(deps.meter?.record(email, { kind: "chat", provider: out.provider, model: out.model, usage: out.usage, ok: true })).catch(() => undefined);
          const content: ParsedNoteContent = parseNoteOutput(out.json, pt.included);
          note = buildMeetingNote({ ...base, content, status: "generated", truncated: pt.truncated, provider: out.provider, model: out.model });
        } catch (e) {
          const code = e instanceof AiError ? e.code : "AI_UNAVAILABLE";
          await Promise.resolve(deps.meter?.record(email, { kind: "chat", provider: "", model: "", usage: EMPTY_USAGE, ok: false, errorCode: code })).catch(() => undefined);
          const status = code === "POLICY_BLOCKED" ? "blocked" : code === "AI_UNAVAILABLE" ? "unavailable" : "failed";
          note = buildMeetingNote({ ...base, content: null, status });
        }
      }
    }
    await meetings.update(m.id, (cur) => cur && { ...cur, note, updatedAt: iso() });
    res.json({ note, pending });
  }));

  return r;
}
