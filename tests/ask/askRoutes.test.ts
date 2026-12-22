import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { createAskRouter, type AskDeps } from "../../server/askRoutes";
import { MemoryNoteStore } from "../../server/noteStore";
import { MemoryEmbeddingCache, PgEmbeddingCache } from "../../server/ask/embeddingCache";
import { eligibleNotes, isEncryptedText } from "../../server/ask/notes";
import { citedNumbers, quoteSpan, stripInvalidCitations } from "../../server/ask/prompt";
import { createTestPostgres } from "../../server/pg";
import { AiRouter } from "../../src/ai/router";
import type { NoteInput } from "../../src/core/sync";
import { FakeProvider, ok } from "../ai/fakes";

const EMAIL = "u@acme.com";
const ENVELOPE = JSON.stringify({ v: 1, kdf: "PBKDF2-SHA256", iter: 210000, salt: "c2FsdA", iv: "aXY", ct: "zebra-ciphertext-zebra" });

function note(id: string, title: string, content: string, extra: Partial<NoteInput> = {}): NoteInput {
  const t = "2026-12-01T00:00:00.000Z";
  return {
    id, workspaceId: "ws1", title, content, tags: [], isPinned: false, isShared: false, isFavorite: false, folder: "General",
    createdAt: t, updatedAt: t, wordCount: 0, readingTime: 0, ...extra,
  };
}

async function seed() {
  const store = new MemoryNoteStore();
  await store.put(EMAIL, note("n1", "Zebra migration plan", "# Plan\n\nThe zebra migration happens in March.\n\nOwner is Priya."), null);
  await store.put(EMAIL, note("n2", "Trashed zebra", "Zebra secret from the trash.", { isTrashed: true }), null);
  await store.put(EMAIL, note("n3", "Locked zebra", "Zebra payroll numbers.", { isLocked: true }), null);
  await store.put(EMAIL, note("n4", "Encrypted", ENVELOPE), null);
  await store.put(EMAIL, note("n5", "Other workspace zebra", "Zebra notes elsewhere.", { workspaceId: "ws2", folder: "Ops" }), null);
  await store.put("other@acme.com", note("x1", "Someone else's zebra", "Zebra data of another user."), null);
  return store;
}

function app(deps: Partial<AskDeps> & { notes: AskDeps["notes"] }, email: string | null = EMAIL) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as any).userEmail = email; next(); });
  a.use("/api/ask", createAskRouter({ getAiRouter: async () => null, resolvePolicy: () => "cloud-allowed", perMinute: 0, ...deps }));
  return a;
}
const routerOf = (...p: FakeProvider[]) => async () => new AiRouter({ providers: p, sleep: async () => {} });
const sseParser = (res: any, cb: (e: Error | null, body: string) => void) => {
  let d = "";
  res.setEncoding("utf8");
  res.on("data", (c: string) => (d += c));
  res.on("end", () => cb(null, d));
};
const events = (raw: string) =>
  raw.split("\n\n").filter(Boolean).map((b) => {
    const ev = /^event: (.*)$/m.exec(b)?.[1];
    const data = /^data: (.*)$/m.exec(b)?.[1];
    return { event: ev, data: data ? JSON.parse(data) : null };
  });

describe("POST /api/ask", () => {
  it("requires auth", async () => {
    const r = await request(app({ notes: await seed() }, null)).post("/api/ask").send({ question: "zebra" });
    expect(r.status).toBe(401);
  });

  it("validates the body", async () => {
    const a = app({ notes: await seed() });
    expect((await request(a).post("/api/ask").send({})).status).toBe(400);
    expect((await request(a).post("/api/ask").send({ question: "x".repeat(3000) })).status).toBe(400);
    expect((await request(a).post("/api/ask").send({ question: "q", scope: { workspaceIds: [1] } })).status).toBe(400);
  });

  it("never retrieves or sends trashed, locked, encrypted or other users' notes", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok("The migration is in March [1].")]);
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p) })).post("/api/ask").send({ question: "zebra" });
    expect(r.status).toBe(200);
    const ids = r.body.sources.map((s: any) => s.noteId);
    expect(ids).toContain("n1");
    for (const bad of ["n2", "n3", "n4", "x1"]) expect(ids).not.toContain(bad);
    expect(r.body.excluded).toEqual({ trashed: 1, locked: 1, encrypted: 1 });
    const sent = p.seen.map((q) => q.messages.map((m) => m.content).join("\n")).join("\n");
    expect(sent).not.toMatch(/payroll|from the trash|ciphertext|another user/);
    // Note text is wrapped as untrusted data.
    expect(sent).toMatch(/<untrusted_note_[0-9a-z]+ source="n1#0"/);
  });

  it("citations map to real notes and verbatim spans; invented numbers are dropped", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok("It happens in March [1]. Also [7].")]);
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p) })).post("/api/ask").send({ question: "when is the zebra migration" });
    expect(r.status).toBe(200);
    expect(r.body.answer).toBe("It happens in March [1]. Also .");
    expect(r.body.citations).toHaveLength(1);
    const c = r.body.citations[0];
    expect(c).toMatchObject({ n: 1, noteId: "n1", title: "Zebra migration plan" });
    expect("# Plan\n\nThe zebra migration happens in March.\n\nOwner is Priya.").toContain(c.quote);
    expect(c.quote).toBe("The zebra migration happens in March.");
  });

  it("scope limits notes by workspace and folder", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok("[1]")]);
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p) })).post("/api/ask").send({ question: "zebra", scope: { workspaceIds: ["ws2"] } });
    expect(r.body.sources.map((s: any) => s.noteId)).toEqual(["n5"]);
  });

  it("empty retrieval answers 'No relevant notes found' without calling a model", async () => {
    const p = new FakeProvider("cloud", "cloud");
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p) })).post("/api/ask").send({ question: "kangaroo budget" });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ noResults: true, answer: null, message: "No relevant notes found", sources: [] });
    expect(p.seen).toHaveLength(0); // no chat/generation call (only retrieval embeddings)
  });

  it("no provider configured -> 503 AI_UNAVAILABLE, with the matching sources", async () => {
    const r = await request(app({ notes: await seed() })).post("/api/ask").send({ question: "zebra", stream: true });
    expect(r.status).toBe(503);
    expect(r.body.code).toBe("AI_UNAVAILABLE");
    expect(r.body.sources.map((s: any) => s.noteId)).toContain("n1");
  });

  it("policy blocking is decided server-side -> 403 POLICY_BLOCKED and the provider is not called", async () => {
    const p = new FakeProvider("cloud", "cloud");
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p), resolvePolicy: () => "local-only" }))
      .post("/api/ask").send({ question: "zebra", stream: true, policy: "cloud-allowed" });
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("POLICY_BLOCKED");
    expect(p.calls).toBe(0);
  });

  it("quota rejection from the meter is a typed 429", async () => {
    const r = await request(app({ notes: await seed(), meter: { check: () => ({ allowed: false }), record: () => undefined } }))
      .post("/api/ask").send({ question: "zebra" });
    expect(r.status).toBe(429);
    expect(r.body.code).toBe("QUOTA_EXCEEDED");
  });

  it("streams SSE: sources, deltas, done (with cleaned answer and citations)", async () => {
    const p = new FakeProvider("cloud", "cloud");
    p.streamScript = [{ delta: "March " }, { delta: "[1]" }, { delta: " [4]" }, { usage: { promptTokens: 5, completionTokens: 3, totalTokens: 8 } }];
    const recorded: any[] = [];
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p), meter: { check: () => ({ allowed: true }), record: (_e, ev) => void recorded.push(ev) } }))
      .post("/api/ask").send({ question: "zebra", stream: true }).buffer(true).parse(sseParser);
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toMatch(/text\/event-stream/);
    const ev = events(r.body);
    expect(ev.map((e) => e.event)).toEqual(["sources", "delta", "delta", "delta", "done"]);
    expect(ev[0].data.sources.map((s: any) => s.noteId)).toContain("n1");
    const done = ev[ev.length - 1].data;
    expect(done.answer).toBe(ev[0].data.sources.length >= 4 ? "March [1] [4]" : "March [1]");
    expect(done.citations.map((c: any) => c.noteId)[0]).toBe(ev[0].data.sources[0].noteId);
    expect(recorded.some((x) => x.kind === "chat" && x.ok && x.usage.totalTokens === 8)).toBe(true);
  });

  it("a mid-stream failure ends with an SSE error event", async () => {
    const p = new FakeProvider("cloud", "cloud");
    p.streamScript = [{ delta: "par" }, new Error("boom")];
    const r = await request(app({ notes: await seed(), getAiRouter: routerOf(p) })).post("/api/ask").send({ question: "zebra", stream: true }).buffer(true).parse(sseParser);
    const ev = events(r.body);
    expect(ev[ev.length - 1]).toMatchObject({ event: "error", data: { code: "AI_UNAVAILABLE" } });
  });

  it("streams empty retrieval as sources + done(noResults)", async () => {
    const r = await request(app({ notes: await seed() })).post("/api/ask").send({ question: "kangaroo", stream: true }).buffer(true).parse(sseParser);
    const ev = events(r.body);
    expect(ev.map((e) => e.event)).toEqual(["sources", "done"]);
    expect(ev[1].data.noResults).toBe(true);
  });

  it("uses vectors when an embedding provider is permitted and caches them per note revision", async () => {
    const p = new FakeProvider("cloud", "cloud", [ok("[1]")]);
    const cache = new MemoryEmbeddingCache();
    const notes = await seed();
    const a = app({ notes, getAiRouter: routerOf(p), embeddingCache: () => cache });
    const first = await request(a).post("/api/ask").send({ question: "zebra migration" });
    expect(first.body.mode).toBe("hybrid");
    const callsAfterFirst = p.calls;
    await request(a).post("/api/ask").send({ question: "zebra migration" });
    // second request: chat + query embedding only (chunk vectors come from the cache)
    expect(p.calls - callsAfterFirst).toBe(2);
    expect((await cache.load(EMAIL, "cloud", "e", ["n1"])).length).toBeGreaterThan(0);
    expect((await cache.load(EMAIL, "cloud", "e", ["n3"])).length).toBe(0); // locked note never embedded
  });
});

describe("ask helpers", () => {
  it("detects encrypted envelopes", () => {
    expect(isEncryptedText(ENVELOPE)).toBe(true);
    expect(isEncryptedText("{ not json")).toBe(false);
    expect(isEncryptedText("plain text")).toBe(false);
  });
  it("eligibleNotes counts exclusions", () => {
    const n = (o: any) => ({ id: "a", rev: 1, seq: 1, deleted: false, title: "t", content: "c", ...o });
    const r = eligibleNotes([n({}), n({ id: "b", isTrashed: true }), n({ id: "c", isLocked: true }), n({ id: "d", content: ENVELOPE }), n({ id: "e", deleted: true })]);
    expect(r.notes.map((x) => x.id)).toEqual(["a"]);
    expect(r.excluded).toEqual({ trashed: 1, locked: 1, encrypted: 1 });
  });
  it("citation parsing keeps only real source numbers", () => {
    expect(citedNumbers("a [2] b [1] c [2] d [9]", 3)).toEqual([2, 1]);
    expect(stripInvalidCitations("x [1] y [0] z [4]", 3)).toBe("x [1] y  z ");
    expect(quoteSpan("intro line\nBudget is 40k for Q3.\nother", "what is the budget")).toBe("Budget is 40k for Q3.");
  });
  it("PgEmbeddingCache round-trips and drops stale revisions", async () => {
    const sql = await createTestPostgres();
    try {
      const c = new PgEmbeddingCache(sql);
      await c.save(EMAIL, "p", "m", [{ noteId: "n1", rev: 1, chunkIndex: 0, hash: "h", vector: [1, 0] }, { noteId: "n1", rev: 1, chunkIndex: 1, hash: "h2", vector: [0, 1] }]);
      expect((await c.load(EMAIL, "p", "m", ["n1"])).length).toBe(2);
      await c.save(EMAIL, "p", "m", [{ noteId: "n1", rev: 2, chunkIndex: 0, hash: "h3", vector: [0.5, 0.5] }]);
      const rows = await c.load(EMAIL, "p", "m", ["n1"]);
      expect(rows).toEqual([{ noteId: "n1", rev: 2, chunkIndex: 0, hash: "h3", vector: [0.5, 0.5] }]);
      expect(await c.load("other@x.com", "p", "m", ["n1"])).toEqual([]);
    } finally {
      await sql.close();
    }
  });
});
