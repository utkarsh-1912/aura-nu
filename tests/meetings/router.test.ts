import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { createMeetingsRouter, type MeetingsDeps } from "../../server/meetings/router";
import { GeminiStt, OpenAiCompatibleStt, buildSttProviders, inferLocality, type SttProvider } from "../../server/meetings/stt";
import { createCollectionFactory, PgCollection, type DocCollection } from "../../server/persist";
import { createTestPostgres, migrate, type SqlClient } from "../../server/pg";
import { AiRouter } from "../../src/ai/router";
import type { AiPolicy } from "../../src/ai/types";
import { FakeProvider, ok } from "../ai/fakes";

const EMAIL = "u@acme.com";

// ---------- fake STT server (OpenAI-compatible + Gemini shapes)
interface Seen { url: string; auth?: string; body: Buffer; contentType?: string }
const seen: Seen[] = [];
let mode: "ok" | "500" | "400" | "empty" = "ok";
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c) => parts.push(c));
    req.on("end", () => {
      const body = Buffer.concat(parts);
      seen.push({ url: req.url ?? "", auth: req.headers.authorization, body, contentType: req.headers["content-type"] });
      if (mode === "500") return void res.writeHead(500).end("upstream secret detail");
      if (mode === "400") return void res.writeHead(400).end("bad audio");
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url?.includes(":generateContent")) {
        const segs = { segments: [{ start: 0.5, end: 2, speaker: "Speaker 1", text: "Gemini heard this." }, { start: 99, end: 120, text: "beyond the chunk" }] };
        return void res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify(segs) + "\n```" }] } }] }));
      }
      if (mode === "empty") return void res.end(JSON.stringify({ text: "", segments: [] }));
      const marker = body.toString("latin1").match(/AUDIO-(\d+)/)?.[1] ?? "?";
      res.end(JSON.stringify({
        text: "x", model: "whisper-test",
        segments: [
          { start: 0, end: 1.5, text: ` Chunk ${marker} first. ` },
          { start: 1.5, end: 3, text: `Priya will send the deck by 2027-01-15.` },
        ],
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

// ---------- app harness
type Factory = <T extends object>(name: string) => DocCollection<T>;
const memFactory = (): Factory => createCollectionFactory({ dataDir: path.join(os.tmpdir(), "aura-meetings-unused"), memory: true }) as Factory;

function app(over: Partial<MeetingsDeps> = {}, opts: { email?: string | null; collection?: Factory } = {}) {
  const collection = opts.collection ?? memFactory();
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as any).userEmail = opts.email === undefined ? EMAIL : opts.email; next(); });
  const audits: string[] = [];
  a.use("/api/meetings", createMeetingsRouter({
    collection,
    resolvePolicy: () => "cloud-allowed",
    stt: () => [new OpenAiCompatibleStt({ id: "stt", baseUrl: base, apiKey: "k", locality: "self-host" })],
    getAiRouter: async () => null,
    audit: (_e, action) => void audits.push(action),
    ...over,
  }));
  return { a, collection, audits };
}

const audio = (n: number, extra = 0) => Buffer.concat([Buffer.from(`webm-AUDIO-${n}-`), Buffer.alloc(extra, 1)]);
async function createMeeting(a: express.Express, body: Record<string, unknown> = {}) {
  const r = await request(a).post("/api/meetings").send({ title: "Weekly sync", consent: { confirmed: true }, ...body });
  expect(r.status).toBe(201);
  return r.body.meeting.id as string;
}
const put = (a: express.Express, id: string, seq: number, buf: Buffer, q = `startMs=${seq * 30_000}&durationMs=30000`) =>
  request(a).put(`/api/meetings/${id}/chunks/${seq}?${q}`).set("Content-Type", "audio/webm;codecs=opus").send(buf);

describe("meetings router: sessions and uploads", () => {
  it("requires auth", async () => {
    const { a } = app({}, { email: null });
    const r = await request(a).get("/api/meetings");
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("UNAUTHENTICATED");
  });

  it("refuses to create a session without explicit consent", async () => {
    const { a } = app();
    for (const body of [{}, { consent: {} }, { consent: { confirmed: "yes" } }]) {
      const r = await request(a).post("/api/meetings").send(body);
      expect(r.status).toBe(400);
      expect(r.body.code).toBe("CONSENT_REQUIRED");
    }
  });

  it("creates, lists, renames and ends a meeting; other users get 404", async () => {
    const { a, collection, audits } = app();
    const id = await createMeeting(a, { consent: { confirmed: true, systemAudio: true } });
    expect(audits).toContain("meeting.created");
    const list = await request(a).get("/api/meetings");
    expect(list.body.meetings).toHaveLength(1);
    expect(list.body.meetings[0]).toMatchObject({ id, title: "Weekly sync", status: "recording", systemAudio: true, keepAudio: false });
    const p = await request(a).patch(`/api/meetings/${id}`).send({ title: "Sync", status: "ended", durationMs: 1234 });
    expect(p.body.meeting).toMatchObject({ title: "Sync", status: "ended", durationMs: 1234 });
    expect((await request(a).patch(`/api/meetings/${id}`).send({ status: "recording" })).status).toBe(400);

    const other = app({}, { email: "eve@acme.com", collection }).a;
    expect((await request(other).get(`/api/meetings/${id}`)).status).toBe(404);
    expect((await put(other, id, 0, audio(0))).status).toBe(404);
    expect((await request(other).get("/api/meetings")).body.meetings).toEqual([]);
    expect((await request(a).get("/api/meetings/not-an-id")).status).toBe(404);
  });

  it("accepts a client-chosen id so an offline-started recording can be created later (idempotent)", async () => {
    const { a, collection } = app();
    const id = "mtg_123e4567-e89b-42d3-a456-426614174000";
    const r1 = await request(a).post("/api/meetings").send({ id, title: "Offline", consent: { confirmed: true } });
    expect(r1.status).toBe(201);
    const r2 = await request(a).post("/api/meetings").send({ id, title: "Offline", consent: { confirmed: true } });
    expect(r2.status).toBe(200);
    expect(r2.body.existing).toBe(true);
    expect((await request(a).get("/api/meetings")).body.meetings).toHaveLength(1);
    const eve = app({}, { email: "eve@acme.com", collection }).a;
    expect((await request(eve).post("/api/meetings").send({ id, consent: { confirmed: true } })).status).toBe(400);
    expect((await request(a).post("/api/meetings").send({ id: "mtg_nope", consent: { confirmed: true } })).status).toBe(400);
  });

  it("validates chunk uploads: size, type, seq range, timing; re-upload of a seq is idempotent", async () => {
    const { a } = app({ maxChunkBytes: 1000, maxChunksPerMeeting: 3 });
    const id = await createMeeting(a);
    expect((await put(a, id, 0, audio(0))).status).toBe(201);
    const dup = await put(a, id, 0, audio(0));
    expect(dup.status).toBe(200);
    expect(dup.body.duplicate).toBe(true);
    const big = await put(a, id, 1, audio(1, 2000));
    expect(big.status).toBe(413);
    expect(big.body.code).toBe("PAYLOAD_TOO_LARGE");
    expect((await put(a, id, 3, audio(3))).body.code).toBe("TOO_MANY_CHUNKS");
    expect((await put(a, id, 1, audio(1), "startMs=0")).status).toBe(400);
    const json = await request(a).put(`/api/meetings/${id}/chunks/1?startMs=0&durationMs=10`).set("Content-Type", "text/plain").send("hello");
    expect(json.status).toBe(400);
    const empty = await request(a).put(`/api/meetings/${id}/chunks/1?startMs=0&durationMs=10`).set("Content-Type", "audio/webm").send(Buffer.alloc(0));
    expect(empty.status).toBe(400);
    const d = await request(a).get(`/api/meetings/${id}`);
    expect(d.body.meeting.chunks).toEqual({ total: 1, pending: 1, transcribed: 0, failed: 0 });
    expect(d.body.meeting.durationMs).toBe(30_000);
  });
});

describe("meetings router: transcription", () => {
  it("transcribes through an OpenAI-compatible provider, offsets segments, labels speakers and deletes audio", async () => {
    seen.length = 0; mode = "ok";
    const { a, collection } = app({ maxChunksPerCall: 1 });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    await request(a).put(`/api/meetings/${id}/chunks/1?startMs=30000&durationMs=30000&source=system`).set("Content-Type", "audio/webm").send(audio(1));

    const t1 = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(t1.status).toBe(200);
    expect(t1.body).toEqual({ processed: 1, failed: 0, remaining: 1, segmentsAdded: 2 });
    const t2 = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(t2.body).toMatchObject({ processed: 1, remaining: 0 });

    // Multipart request to /audio/transcriptions with the model, response format and bearer key.
    expect(seen[0].url).toBe("/v1/audio/transcriptions");
    expect(seen[0].auth).toBe("Bearer k");
    const form = seen[0].body.toString("latin1");
    expect(form).toContain('name="model"');
    expect(form).toContain("whisper-1");
    expect(form).toContain("verbose_json");
    expect(form).toContain("AUDIO-0");

    const d = (await request(a).get(`/api/meetings/${id}`)).body.meeting;
    expect(d.chunks).toEqual({ total: 2, pending: 0, transcribed: 2, failed: 0 });
    expect(d.segments).toEqual([
      { speaker: "You", source: "mic", startMs: 0, endMs: 1500, text: "Chunk 0 first." },
      { speaker: "You", source: "mic", startMs: 1500, endMs: 3000, text: "Priya will send the deck by 2027-01-15." },
      { speaker: "Others", source: "system", startMs: 30_000, endMs: 31_500, text: "Chunk 1 first." },
      { speaker: "Others", source: "system", startMs: 31_500, endMs: 33_000, text: "Priya will send the deck by 2027-01-15." },
    ]);
    // Raw audio is gone after transcription by default.
    const stored = await collection<any>("meeting_chunks").all({ meetingId: id });
    expect(stored.map((c) => c.value.audio)).toEqual([null, null]);
    // Nothing left: a further call is a no-op.
    expect((await request(a).post(`/api/meetings/${id}/transcribe`).send({})).body).toEqual({ processed: 0, failed: 0, remaining: 0, segmentsAdded: 0 });
  });

  it("keeps audio when the meeting was created with keepAudio, until the user purges it", async () => {
    mode = "ok";
    const { a, collection, audits } = app();
    const id = await createMeeting(a, { keepAudio: true });
    await put(a, id, 0, audio(0));
    await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    const c = collection<any>("meeting_chunks");
    expect((await c.all({ meetingId: id }))[0].value.audio).not.toBeNull();
    const del = await request(a).delete(`/api/meetings/${id}/audio`);
    expect(del.body.purged).toBe(1);
    expect((await c.all({ meetingId: id }))[0].value.audio).toBeNull();
    expect(audits).toContain("meeting.audio.deleted");
  });

  it("answers 503 STT_UNAVAILABLE honestly when no provider is configured, and keeps the audio", async () => {
    const { a, collection } = app({ stt: () => [] });
    const st = await request(a).get("/api/meetings/stt/status");
    expect(st.body).toMatchObject({ configured: false, allowed: false, providers: [] });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    const r = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("STT_UNAVAILABLE");
    expect(r.body.remaining).toBe(1);
    const chunk = (await collection<any>("meeting_chunks").all({ meetingId: id }))[0].value;
    expect(chunk.status).toBe("pending");
    expect(chunk.audio).not.toBeNull();
    expect((await request(a).get(`/api/meetings/${id}`)).body.meeting.segments).toEqual([]);
  });

  it("respects the AI policy: local-only blocks self-host and cloud STT, self-host-only blocks cloud", async () => {
    seen.length = 0;
    const cloud = new GeminiStt({ apiKey: "g", baseUrl: base.replace(/\/v1$/, "") });
    const selfHost = new OpenAiCompatibleStt({ id: "stt", baseUrl: base, locality: "self-host" });
    const cases: Array<[AiPolicy, SttProvider[]]> = [["local-only", [selfHost, cloud]], ["self-host-only", [cloud]]];
    for (const [policy, providers] of cases) {
      const { a } = app({ resolvePolicy: () => policy, stt: () => providers });
      expect((await request(a).get("/api/meetings/stt/status")).body).toMatchObject({ configured: true, allowed: false, policy });
      const id = await createMeeting(a);
      await put(a, id, 0, audio(0));
      const r = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
      expect(r.status).toBe(403);
      expect(r.body.code).toBe("POLICY_BLOCKED");
    }
    expect(seen).toHaveLength(0); // no audio left the server
  });

  it("uses only permitted providers (self-host-only skips Gemini and uses the self-hosted one)", async () => {
    seen.length = 0; mode = "ok";
    const { a } = app({
      resolvePolicy: () => "self-host-only",
      stt: () => [new GeminiStt({ apiKey: "g", baseUrl: base.replace(/\/v1$/, "") }), new OpenAiCompatibleStt({ id: "stt", baseUrl: base, locality: "self-host" })],
    });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    expect((await request(a).post(`/api/meetings/${id}/transcribe`).send({})).body.processed).toBe(1);
    expect(seen.map((s) => s.url)).toEqual(["/v1/audio/transcriptions"]);
  });

  it("enforces the AI quota before calling a provider", async () => {
    seen.length = 0;
    const meter = { check: () => ({ allowed: false, reason: "Monthly AI actions used up." }), record: () => undefined };
    const { a } = app({ meter });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    const r = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(r.status).toBe(429);
    expect(r.body).toMatchObject({ code: "QUOTA_EXCEEDED", error: "Monthly AI actions used up." });
    expect(seen).toHaveLength(0);
  });

  it("records provider usage through the meter", async () => {
    mode = "ok";
    const events: any[] = [];
    const { a } = app({ meter: { check: () => ({ allowed: true }), record: (_e, ev) => void events.push(ev) } });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(events).toEqual([expect.objectContaining({ provider: "stt", model: "whisper-test", ok: true })]);
  });

  it("keeps chunks pending on transient provider failures (502, no upstream detail), fails them after maxAttempts, and retries on request", async () => {
    mode = "500";
    const { a } = app({ maxAttempts: 2 });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    const r1 = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(r1.status).toBe(502);
    expect(r1.body.code).toBe("STT_FAILED");
    expect(JSON.stringify(r1.body)).not.toContain("upstream secret");
    expect(r1.body.remaining).toBe(1);
    const r2 = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(r2.status).toBe(200);
    expect(r2.body).toMatchObject({ processed: 0, failed: 1, remaining: 0 });
    const d = (await request(a).get(`/api/meetings/${id}`)).body.meeting;
    expect(d.failures).toEqual([{ seq: 0, error: "Transcription provider answered 500." }]);
    mode = "ok";
    const r3 = await request(a).post(`/api/meetings/${id}/transcribe`).send({ retryFailed: true });
    expect(r3.body).toMatchObject({ processed: 1, failed: 0, remaining: 0 });
    expect((await request(a).get(`/api/meetings/${id}`)).body.meeting.chunks.failed).toBe(0);
  });

  it("marks a chunk failed at once when the provider rejects the audio", async () => {
    mode = "400";
    const { a } = app();
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    const r = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(r.body).toMatchObject({ processed: 0, failed: 1, remaining: 0 });
    mode = "ok";
  });

  it("an empty transcription stores no invented text", async () => {
    mode = "empty";
    const { a } = app();
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    expect((await request(a).post(`/api/meetings/${id}/transcribe`).send({})).body).toMatchObject({ processed: 1, segmentsAdded: 0 });
    const n = await request(a).post(`/api/meetings/${id}/note`).send({});
    expect(n.status).toBe(409);
    expect(n.body.code).toBe("NOTHING_TO_SUMMARIZE");
    mode = "ok";
  });

  it("Gemini STT: parses fenced JSON segments, keeps its speaker labels, clamps to the chunk", async () => {
    seen.length = 0; mode = "ok";
    const { a } = app({ stt: () => [new GeminiStt({ apiKey: "g-key", baseUrl: base.replace(/\/v1$/, "") })] });
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0), "startMs=60000&durationMs=10000");
    expect((await request(a).post(`/api/meetings/${id}/transcribe`).send({})).body.processed).toBe(1);
    expect(seen[0].url).toBe("/v1beta/models/gemini-2.5-flash:generateContent");
    const sent = JSON.parse(seen[0].body.toString("utf8"));
    expect(sent.contents[0].parts[0].inline_data).toMatchObject({ mime_type: "audio/webm", data: audio(0).toString("base64") });
    const segs = (await request(a).get(`/api/meetings/${id}`)).body.meeting.segments;
    expect(segs).toEqual([
      { speaker: "Speaker 1", source: "mic", startMs: 60_500, endMs: 62_000, text: "Gemini heard this." },
      { speaker: "You", source: "mic", startMs: 70_000, endMs: 70_000, text: "beyond the chunk" },
    ]);
  });

  it("deletes a meeting with its chunks and transcript", async () => {
    mode = "ok";
    const { a, collection } = app();
    const id = await createMeeting(a);
    await put(a, id, 0, audio(0));
    await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect((await request(a).delete(`/api/meetings/${id}`)).status).toBe(204);
    expect(await collection("meeting_chunks").all({ meetingId: id })).toEqual([]);
    expect(await collection("meeting_segments").all({ meetingId: id })).toEqual([]);
    expect((await request(a).get(`/api/meetings/${id}`)).status).toBe(404);
  });
});

describe("meetings router: note generation", () => {
  const AI_JSON = JSON.stringify({
    summary: "The team reviewed the launch.",
    decisions: [
      { text: "Ship the deck in January.", citations: ["S2"] },
      { text: "An invented decision.", citations: ["S99"] },
    ],
    actionItems: [
      { text: "Send the deck", owner: "Priya", due: "2027-01-15", citations: ["S2", 2] },
      { text: "Book the room", owner: "Marcus", due: "next Friday", citations: ["S1"] },
      { text: "Uncited task", owner: null, due: null, citations: [] },
    ],
  });

  async function transcribed(over: Partial<MeetingsDeps>) {
    mode = "ok";
    const h = app(over);
    const id = await createMeeting(h.a);
    await put(h.a, id, 0, audio(0));
    await request(h.a).post(`/api/meetings/${id}/transcribe`).send({});
    return { ...h, id };
  }

  it("generates summary, decisions and action items grounded in cited transcript timestamps", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok(AI_JSON)]);
    const { a, id } = await transcribed({ getAiRouter: async () => new AiRouter({ providers: [p], sleep: async () => {} }) });
    const r = await request(a).post(`/api/meetings/${id}/note`).send({});
    expect(r.status).toBe(200);
    const note = r.body.note;
    expect(note.ai.status).toBe("generated");
    expect(note.summary).toBe("The team reviewed the launch.");
    expect(note.decisions).toEqual([{ text: "Ship the deck in January.", citations: [{ startMs: 1500, endMs: 3000, speaker: "You", quote: "Priya will send the deck by 2027-01-15." }] }]);
    expect(note.actionItems).toEqual([
      { text: "Send the deck", owner: "Priya", due: "2027-01-15", citations: [{ startMs: 1500, endMs: 3000, speaker: "You", quote: "Priya will send the deck by 2027-01-15." }] },
      // Marcus never appears in the cited segment; "next Friday" is not a date: both dropped.
      { text: "Book the room", owner: null, due: null, citations: [{ startMs: 0, endMs: 1500, speaker: "You", quote: "Chunk 0 first." }] },
    ]);
    expect(note.droppedUncited).toBe(2);
    expect(note.markdown).toContain("- [ ] Send the deck (Owner: Priya, Due: 2027-01-15) [00:01]");
    expect(note.markdown).toContain("## Transcript");
    // The transcript went to the model as wrapped, numbered data.
    const userMsg = p.seen[0].messages.find((m) => m.role === "user")!.content;
    expect(userMsg).toContain("<transcript>\n[S1 00:00] You: Chunk 0 first.");
    expect(p.seen[0].jsonSchema).toBeTruthy();
    // Stored on the meeting.
    expect((await request(a).get(`/api/meetings/${id}`)).body.meeting.note.ai.status).toBe("generated");
  });

  it("without an AI provider saves the raw transcript note only and says so", async () => {
    const { a, id } = await transcribed({ getAiRouter: async () => null });
    const r = await request(a).post(`/api/meetings/${id}/note`).send({});
    expect(r.status).toBe(200);
    expect(r.body.note).toMatchObject({ summary: null, decisions: [], actionItems: [], ai: { status: "unavailable" } });
    expect(r.body.note.ai.message).toMatch(/raw transcript only/);
    expect(r.body.note.markdown).toContain("**[00:00] You:** Chunk 0 first.");
    expect(r.body.note.markdown).not.toContain("## Summary");
  });

  it("policy blocks the only AI provider -> raw transcript note marked blocked; quota -> marked quota", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok(AI_JSON)]);
    const blocked = await transcribed({
      // STT is self-hosted (allowed); the note model is cloud (blocked under self-host-only).
      resolvePolicy: () => "self-host-only",
      getAiRouter: async () => new AiRouter({ providers: [p], sleep: async () => {} }),
    });
    const r = await request(blocked.a).post(`/api/meetings/${blocked.id}/note`).send({});
    expect(r.body.note.ai.status).toBe("blocked");
    expect(p.calls).toBe(0);

    let n = 0;
    const quota = await transcribed({
      meter: { check: () => ({ allowed: n++ < 1 }), record: () => undefined }, // first check is transcription
      getAiRouter: async () => new AiRouter({ providers: [p], sleep: async () => {} }),
    });
    const q = await request(quota.a).post(`/api/meetings/${quota.id}/note`).send({});
    expect(q.body.note.ai.status).toBe("quota");
    expect(p.calls).toBe(0);
  });

  it("unusable model output -> raw transcript note marked failed", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok("not json at all")]);
    const { a, id } = await transcribed({ getAiRouter: async () => new AiRouter({ providers: [p], sleep: async () => {}, maxRetries: 0 }) });
    const r = await request(a).post(`/api/meetings/${id}/note`).send({});
    expect(r.body.note.ai.status).toBe("failed");
  });
});

describe("meetings router on Postgres (PGlite)", () => {
  let sql: SqlClient;
  beforeAll(async () => { sql = await createTestPostgres(); await migrate(sql); }, 60_000);
  afterAll(async () => { await sql?.close(); });

  it("stores meetings, chunks and segments in aura_docs and transcribes end to end", async () => {
    mode = "ok";
    const factory: Factory = <T extends object>(name: string) => new PgCollection<T>(sql, name);
    const { a } = app({}, { collection: factory });
    const id = await createMeeting(a);
    expect((await put(a, id, 0, audio(0))).status).toBe(201);
    expect((await put(a, id, 0, audio(0))).body.duplicate).toBe(true);
    expect((await request(a).post(`/api/meetings/${id}/transcribe`).send({})).body).toMatchObject({ processed: 1, remaining: 0 });
    const rows = await sql.query<{ collection: string; n: number }>(
      "SELECT collection, count(*)::int AS n FROM aura_docs WHERE collection LIKE 'meeting%' GROUP BY collection ORDER BY collection",
    );
    expect(rows.rows).toEqual([{ collection: "meeting_chunks", n: 1 }, { collection: "meeting_segments", n: 1 }, { collection: "meetings", n: 1 }]);
    const n = await request(a).post(`/api/meetings/${id}/note`).send({});
    expect(n.body.note.ai.status).toBe("unavailable");
    expect((await request(a).delete(`/api/meetings/${id}`)).status).toBe(204);
    expect((await sql.query("SELECT 1 FROM aura_docs WHERE collection LIKE 'meeting%'")).rows).toHaveLength(0);
  });
});

describe("STT provider configuration", () => {
  it("builds providers from env in preference order; nothing configured -> none", () => {
    expect(buildSttProviders({})).toEqual([]);
    const a = buildSttProviders({ AURA_STT_BASE_URL: "http://whisper.internal:8000/v1", AURA_LLM_BASE_URL: "http://llm/v1", GEMINI_API_KEY: "g" });
    expect(a.map((p) => [p.id, p.locality])).toEqual([["stt", "self-host"], ["gemini-stt", "cloud"]]);
    const b = buildSttProviders({ AURA_LLM_BASE_URL: "https://api.openai.com/v1", AURA_LLM_API_KEY: "k" });
    expect(b.map((p) => [p.id, p.locality])).toEqual([["self-host-stt", "cloud"]]);
    expect(buildSttProviders({ GEMINI_API_KEY: "g", AURA_STT_GEMINI: "off" })).toEqual([]);
  });

  it("infers locality: known public APIs are cloud, explicit AURA_STT_LOCALITY wins", () => {
    expect(inferLocality("https://api.groq.com/openai/v1")).toBe("cloud");
    expect(inferLocality("http://10.0.0.5:9000/v1")).toBe("self-host");
    expect(inferLocality("http://localhost:9000/v1", "local")).toBe("local");
    expect(inferLocality("https://api.openai.com/v1", "self-host")).toBe("self-host");
  });
});

describe("meetings router: legal hold", () => {
  it("refuses to delete a meeting or its audio, and keeps audio after transcription, while on hold", async () => {
    let held = true;
    const { a, collection } = app({ isOnHold: async () => held });
    const id = await createMeeting(a);
    expect((await put(a, id, 0, audio(0))).status).toBe(201);

    const del = await request(a).delete(`/api/meetings/${id}`);
    expect(del.status).toBe(423);
    expect(del.body.code).toBe("LEGAL_HOLD");
    expect((await request(a).delete(`/api/meetings/${id}/audio`)).status).toBe(423);

    const t = await request(a).post(`/api/meetings/${id}/transcribe`).send({});
    expect(t.status).toBe(200);
    const rows = await collection<{ audio: string | null; status: string }>("meeting_chunks").all({ meetingId: id });
    expect(rows[0].value.status).toBe("done");
    expect(rows[0].value.audio).not.toBeNull(); // kept although keepAudio is false

    held = false;
    expect((await request(a).delete(`/api/meetings/${id}`)).status).toBe(204);
  });

  it("fails closed when the hold check itself errors", async () => {
    const { a } = app({ isOnHold: async () => { throw new Error("db down"); }, log: () => undefined });
    const id = await createMeeting(a);
    expect((await request(a).delete(`/api/meetings/${id}`)).status).toBe(423);
  });
});
