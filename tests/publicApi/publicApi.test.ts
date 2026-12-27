import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { EMAIL, OTHER, makeHarness, mint, note } from "./harness";
import { TokenService, bypassFirebaseAuth, isPatRequest, type TokenRecord } from "../../server/publicApi/tokens";
import { PgCollection } from "../../server/persist";
import { createTestPostgres } from "../../server/pg";
import { createPgNoteStore } from "../../server/noteStore";
import { createPublicApiRouter } from "../../server/publicApi/router";
import { parseRevHeader } from "../../server/publicApi/notesService";
import { AiRouter } from "../../src/ai/router";
import { FakeProvider, ok } from "../ai/fakes";

const ALL = ["notes:read", "notes:write", "search"];

describe("personal access tokens", () => {
  it("creates a token shown once, stores only a hash, lists and revokes it, and audits", async () => {
    const h = await makeHarness();
    const res = await request(h.app).post("/api/developer/tokens").set("x-test-user", EMAIL).send({ name: "CLI", scopes: ["notes:read"], expiresInDays: 30 });
    expect(res.status).toBe(201);
    const token: string = res.body.token;
    expect(token).toMatch(/^aura_pat_[0-9a-f]{16}_[A-Za-z0-9_-]{43}$/);
    expect(res.body.tokenInfo).toMatchObject({ name: "CLI", scopes: ["notes:read"], status: "active", lastUsedAt: null });
    expect(res.body.tokenInfo.expiresAt).toBe("2027-01-21T10:00:00.000Z");

    const stored = (await h.col.all())[0].value;
    expect(JSON.stringify(stored)).not.toContain(token.split("_").pop());
    expect(stored.alg).toBe("sha256-salt");
    expect(stored.salt).toMatch(/^[0-9a-f]{32}$/);

    const list = await request(h.app).get("/api/developer/tokens").set("x-test-user", EMAIL);
    expect(list.status).toBe(200);
    expect(list.body.tokens).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain(token);
    expect(list.body.scopes.map((s: { id: string }) => s.id)).toEqual(["notes:read", "notes:write", "search", "flows:run"]);

    // Someone else cannot revoke it.
    expect((await request(h.app).delete(`/api/developer/tokens/${res.body.tokenInfo.id}`).set("x-test-user", OTHER)).status).toBe(404);
    const rev = await request(h.app).delete(`/api/developer/tokens/${res.body.tokenInfo.id}`).set("x-test-user", EMAIL);
    expect(rev.status).toBe(200);
    expect(rev.body.tokenInfo.status).toBe("revoked");
    expect(h.audits.map((a) => a.action)).toEqual(["api_token.created", "api_token.revoked"]);
  });

  it("uses an HMAC with AURA_API_TOKEN_SECRET when configured", async () => {
    const h = await makeHarness({ secret: "x".repeat(40) });
    const t = await mint(h, ["notes:read"]);
    const stored = (await h.col.get(t.id))!;
    expect(stored.alg).toBe("hmac-sha256");
    expect(stored.salt).toBeUndefined();
    expect((await request(h.app).get("/api/v1/me").set(t.auth)).status).toBe(200);
    // Same token is rejected by a server with a different secret.
    const other = new TokenService({ collection: h.col, serverSecret: "y".repeat(40) });
    expect((await other.verify(t.token)).ok).toBe(false);
  });

  it("validates create input and refuses token management through a PAT", async () => {
    const h = await makeHarness();
    const bad = await request(h.app).post("/api/developer/tokens").set("x-test-user", EMAIL).send({ name: "x", scopes: ["admin"] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe("invalid_scopes");
    expect((await request(h.app).post("/api/developer/tokens").set("x-test-user", EMAIL).send({ name: "x", scopes: ["search"], expiresInDays: 9999 })).body.error.code).toBe("invalid_expiry");
    const t = await mint(h, ALL);
    const viaPat = await request(h.app).get("/api/developer/tokens").set(t.auth).set("x-test-user", EMAIL);
    expect(viaPat.status).toBe(403);
    expect((await request(h.app).get("/api/developer/tokens")).status).toBe(401);
  });

  it("rejects missing, malformed, unknown, revoked and expired tokens with 401 + WWW-Authenticate", async () => {
    const h = await makeHarness();
    const none = await request(h.app).get("/api/v1/notes");
    expect(none.status).toBe(401);
    expect(none.headers["www-authenticate"]).toMatch(/^Bearer realm="aura"/);
    expect(none.body.error.code).toBe("unauthenticated");

    expect((await request(h.app).get("/api/v1/notes").set("Authorization", "Bearer aura_pat_nope")).body.error.code).toBe("invalid_token");
    const t = await mint(h, ALL, { expiresInDays: 1 });
    const forged = t.token.slice(0, -4) + (t.token.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect((await request(h.app).get("/api/v1/notes").set("Authorization", `Bearer ${forged}`)).status).toBe(401);

    expect((await request(h.app).get("/api/v1/notes").set(t.auth)).status).toBe(200);
    h.clock.t += 2 * 86_400_000;
    const expired = await request(h.app).get("/api/v1/notes").set(t.auth);
    expect(expired.status).toBe(401);
    expect(expired.body.error.code).toBe("token_expired");

    const t2 = await mint(h, ALL);
    await h.tokens.revoke(EMAIL, t2.id);
    const revoked = await request(h.app).get("/api/v1/notes").set(t2.auth);
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.code).toBe("token_revoked");
  });

  it("records last use and enforces the per-token rate limit", async () => {
    const h = await makeHarness({ perMinute: 3 });
    const t = await mint(h, ALL);
    for (let i = 0; i < 3; i++) expect((await request(h.app).get("/api/v1/me").set(t.auth)).status).toBe(200);
    const limited = await request(h.app).get("/api/v1/me").set(t.auth);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe("rate_limited");
    expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
    // A second token has its own budget.
    const t2 = await mint(h, ALL);
    expect((await request(h.app).get("/api/v1/me").set(t2.auth)).status).toBe(200);
    h.clock.t += 61_000;
    expect((await request(h.app).get("/api/v1/me").set(t.auth)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 10));
    expect((await h.col.get(t.id))!.lastUsedAt).not.toBeNull();
  });

  it("bypassFirebaseAuth only skips PAT requests to /v1 and /mcp (and the public OpenAPI doc)", () => {
    const req = (path: string, authorization?: string) => ({ path, headers: authorization ? { authorization } : {} }) as any;
    expect(bypassFirebaseAuth(req("/v1/notes", "Bearer aura_pat_abc"))).toBe(true);
    expect(bypassFirebaseAuth(req("/mcp", "bearer aura_pat_abc"))).toBe(true);
    expect(bypassFirebaseAuth(req("/v1/openapi.json"))).toBe(true);
    expect(bypassFirebaseAuth(req("/v1/notes", "Bearer eyJhbGciOi"))).toBe(false);
    expect(bypassFirebaseAuth(req("/v1/notes"))).toBe(false);
    expect(bypassFirebaseAuth(req("/v2/notes", "Bearer aura_pat_abc"))).toBe(false);
    expect(bypassFirebaseAuth(req("/v10/x", "Bearer aura_pat_abc"))).toBe(false);
    expect(isPatRequest(req("/x", "Bearer aura_pat_1"))).toBe(true);
  });
});

describe("REST v1 notes", () => {
  it("enforces scopes per route", async () => {
    const h = await makeHarness();
    const read = await mint(h, ["notes:read"]);
    const r1 = await request(h.app).post("/api/v1/notes").set(read.auth).send({ title: "x" });
    expect(r1.status).toBe(403);
    expect(r1.body.error.code).toBe("insufficient_scope");
    expect((await request(h.app).get("/api/v1/search?q=zebra").set(read.auth)).status).toBe(403);
    const write = await mint(h, ["notes:write"]);
    expect((await request(h.app).get("/api/v1/notes").set(write.auth)).status).toBe(403);
    expect((await request(h.app).post("/api/v1/notes").set(write.auth).send({ title: "ok" })).status).toBe(201);
  });

  it("lists only the caller's visible notes, newest first, with cursor pagination", async () => {
    const h = await makeHarness();
    for (let i = 0; i < 5; i++) await h.store.put(EMAIL, note(`p${i}`, `Page ${i}`, "body", { updatedAt: `2026-11-0${i + 1}T00:00:00.000Z` }), null);
    const t = await mint(h, ["notes:read"]);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 10; i++) {
      const res: request.Response = await request(h.app).get("/api/v1/notes").query({ limit: 2, ...(cursor ? { cursor } : {}) }).set(t.auth);
      expect(res.status).toBe(200);
      expect(res.body.data.length).toBeLessThanOrEqual(2);
      expect(res.body.data[0]?.content).toBeUndefined();
      seen.push(...res.body.data.map((n: { id: string }) => n.id));
      cursor = res.body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual(["n1", "n5", "p4", "p3", "p2", "p1", "p0"]);
    const trashed = await request(h.app).get("/api/v1/notes?trashed=true&include=content").set(t.auth);
    expect(trashed.body.data.map((n: { id: string }) => n.id)).toEqual(["n2"]);
    expect(trashed.body.data[0].content).toContain("trash");
    expect((await request(h.app).get("/api/v1/notes?folder=f-ops").set(t.auth)).body.data.map((n: { id: string }) => n.id)).toEqual(["n5"]);
    expect((await request(h.app).get("/api/v1/notes?cursor=%%%").set(t.auth)).body.error.code).toBe("invalid_cursor");
    expect((await request(h.app).get("/api/v1/notes?limit=500").set(t.auth)).body.error.code).toBe("invalid_limit");
  });

  it("never serves locked, encrypted or other users' notes", async () => {
    const h = await makeHarness();
    const t = await mint(h, ALL);
    for (const id of ["n3", "n4", "x1", "missing"]) {
      const res = await request(h.app).get(`/api/v1/notes/${id}`).set(t.auth);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe("not_found");
    }
    expect((await request(h.app).patch("/api/v1/notes/n3").set(t.auth).send({ content: "overwrite" })).status).toBe(404);
    expect((await request(h.app).delete("/api/v1/notes/n4").set(t.auth)).status).toBe(404);
    const all = await request(h.app).get("/api/v1/notes?include=content").set(t.auth);
    expect(JSON.stringify(all.body)).not.toMatch(/payroll|ciphertext|another user/);
  });

  it("creates, reads with ETag/304, updates with If-Match and returns 409 on stale revisions", async () => {
    const h = await makeHarness();
    const t = await mint(h, ALL);
    const c = await request(h.app).post("/api/v1/notes").set(t.auth).send({ title: "From API", content: "hello world", tags: ["api"], folder: "f-plans" });
    expect(c.status).toBe(201);
    expect(c.headers.etag).toBe('"rev-1"');
    expect(c.headers.location).toBe(`/api/v1/notes/${c.body.data.id}`);
    expect(c.body.data).toMatchObject({ title: "From API", content: "hello world", tags: ["api"], workspaceId: "ws1", rev: 1, wordCount: 2, isTrashed: false });
    const id = c.body.data.id;

    const g = await request(h.app).get(`/api/v1/notes/${id}`).set(t.auth);
    expect(g.status).toBe(200);
    expect(g.headers.etag).toBe('"rev-1"');
    expect((await request(h.app).get(`/api/v1/notes/${id}`).set(t.auth).set("If-None-Match", '"rev-1"')).status).toBe(304);

    const u = await request(h.app).patch(`/api/v1/notes/${id}`).set(t.auth).set("If-Match", '"rev-1"').send({ content: "hello again", isPinned: true });
    expect(u.status).toBe(200);
    expect(u.body.data).toMatchObject({ rev: 2, content: "hello again", isPinned: true, title: "From API" });

    const stale = await request(h.app).patch(`/api/v1/notes/${id}`).set(t.auth).set("If-Match", '"rev-1"').send({ title: "lost update" });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: "revision_conflict", currentRev: 2 });
    const staleBody = await request(h.app).patch(`/api/v1/notes/${id}`).set(t.auth).send({ title: "x", rev: 1 });
    expect(staleBody.status).toBe(409);
    expect((await request(h.app).patch(`/api/v1/notes/${id}`).set(t.auth).set("If-Match", "garbage").send({ title: "x" })).body.error.code).toBe("invalid_revision");

    const dup = await request(h.app).post("/api/v1/notes").set(t.auth).send({ id, title: "dup" });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe("already_exists");

    const bad = await request(h.app).post("/api/v1/notes").set(t.auth).send({ title: 5 });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: "validation_failed", field: "title" });

    // The write went to the same v2 store the sync clients read.
    const feed = await h.store.changes(EMAIL, 0, 100);
    expect(feed.notes.find((n) => n.id === id)?.rev).toBe(2);
  });

  it("trashes and restores", async () => {
    const h = await makeHarness();
    const t = await mint(h, ALL);
    const d = await request(h.app).delete("/api/v1/notes/n1").set(t.auth).set("If-Match", '"rev-1"');
    expect(d.status).toBe(200);
    expect(d.body.data).toMatchObject({ isTrashed: true, rev: 2 });
    expect((await request(h.app).get("/api/v1/notes").set(t.auth)).body.data.map((n: { id: string }) => n.id)).not.toContain("n1");
    expect((await request(h.app).get("/api/v1/notes/n1").set(t.auth)).body.data.isTrashed).toBe(true);
    const r = await request(h.app).post("/api/v1/notes/n1/restore").set(t.auth);
    expect(r.body.data).toMatchObject({ isTrashed: false, rev: 3 });
    expect(h.audits.map((a) => a.action)).toEqual(expect.arrayContaining(["api.note.trashed", "api.note.restored"]));
  });

  it("lists folders with counts, including folder values without a record", async () => {
    const h = await makeHarness();
    const t = await mint(h, ["notes:read"]);
    const res = await request(h.app).get("/api/v1/folders").set(t.auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([
      { id: "f-empty", name: "Empty", parentId: null, workspaceId: null, noteCount: 0 },
      { id: "f-ops", name: "f-ops", parentId: null, workspaceId: null, noteCount: 1 },
      { id: "f-plans", name: "Plans", parentId: null, workspaceId: "ws1", noteCount: 1 },
    ]);
  });

  it("returns consistent JSON errors for unknown routes and bad JSON", async () => {
    const h = await makeHarness();
    const t = await mint(h, ALL);
    const nf = await request(h.app).get("/api/v1/nope").set(t.auth);
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe("not_found");
    const a = express();
    a.use("/api/v1", createPublicApiRouter({ tokens: h.tokens, notes: h.store }));
    const bj = await request(a).post("/api/v1/notes").set(t.auth).set("Content-Type", "application/json").send("{bad");
    expect(bj.status).toBe(400);
    expect(bj.body.error.code).toBe("invalid_json");
  });
});

describe("REST v1 search + ask", () => {
  it("full-text search excludes trashed / locked / encrypted notes and paginates", async () => {
    const h = await makeHarness();
    const t = await mint(h, ["search"]);
    const res = await request(h.app).get("/api/v1/search").query({ q: "zebra" }).set(t.auth);
    expect(res.status).toBe(200);
    const ids = res.body.data.map((x: { id: string }) => x.id).sort();
    expect(ids).toEqual(["n1", "n5"]);
    expect(res.body.total).toBe(2);
    const p1 = await request(h.app).get("/api/v1/search").query({ q: "zebra", limit: 1 }).set(t.auth);
    expect(p1.body.data).toHaveLength(1);
    const p2 = await request(h.app).get("/api/v1/search").query({ q: "zebra", limit: 1, cursor: p1.body.nextCursor }).set(t.auth);
    expect(p2.body.data).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(p2.body.data[0].id).not.toBe(p1.body.data[0].id);
    expect((await request(h.app).get("/api/v1/search").set(t.auth)).body.error.code).toBe("invalid_query");
  });

  it("ask returns sources without AI, and a cited answer with an AI provider", async () => {
    const h = await makeHarness();
    const t = await mint(h, ["search"]);
    const noAi = await request(h.app).post("/api/v1/ask").set(t.auth).send({ question: "When is the zebra migration?" });
    expect(noAi.status).toBe(200);
    expect(noAi.body.data).toMatchObject({ answer: null, aiAvailable: false, noResults: false });
    expect(noAi.body.data.sources[0].noteId).toBe("n1");

    const provider = new FakeProvider("fake", "cloud", [ok("It happens in March [1]. Also [9].")]);
    const h2 = await makeHarness({
      ask: { getAiRouter: async () => new AiRouter({ providers: [provider], sleep: async () => {} }), resolvePolicy: () => "cloud-allowed" },
    });
    const t2 = await mint(h2, ["search"]);
    const withAi = await request(h2.app).post("/api/v1/ask").set(t2.auth).send({ question: "When is the zebra migration?" });
    expect(withAi.status).toBe(200);
    expect(withAi.body.data.answer).toBe("It happens in March [1]. Also .");
    expect(withAi.body.data.citations.map((c: { noteId: string }) => c.noteId)).toEqual(["n1"]);
    expect((await request(h.app).post("/api/v1/ask").set(t.auth).send({})).body.error.code).toBe("invalid_question");
  });
});

describe("REST v1 on Postgres (PGlite)", () => {
  it("works end to end with PgCollection tokens and the Postgres note store", async () => {
    const sql = await createTestPostgres();
    try {
      const tokens = new TokenService({ collection: new PgCollection<TokenRecord>(sql, "api_tokens"), perMinute: 0 });
      const notes = createPgNoteStore(sql);
      const app = express();
      app.use(express.json());
      app.use("/api/v1", createPublicApiRouter({ tokens, notes }));
      const { token } = await tokens.create(EMAIL, { name: "pg", scopes: ["notes:read", "notes:write"], expiresInDays: 7 });
      const auth = { Authorization: `Bearer ${token}` };
      const c = await request(app).post("/api/v1/notes").set(auth).send({ title: "PG note", content: "stored in postgres" });
      expect(c.status).toBe(201);
      const u = await request(app).patch(`/api/v1/notes/${c.body.data.id}`).set(auth).set("If-Match", c.headers.etag).send({ title: "PG note 2" });
      expect(u.body.data.rev).toBe(2);
      expect((await request(app).patch(`/api/v1/notes/${c.body.data.id}`).set(auth).set("If-Match", c.headers.etag).send({ title: "stale" })).status).toBe(409);
      expect((await request(app).get("/api/v1/notes").set(auth)).body.data.map((n: { title: string }) => n.title)).toEqual(["PG note 2"]);
      const [{ value }] = await new PgCollection<TokenRecord>(sql, "api_tokens").all({ email: EMAIL });
      expect(JSON.stringify(value)).not.toContain(token);
    } finally {
      await sql.close();
    }
  });
});

describe("OpenAPI", () => {
  it("serves a public OpenAPI 3.1 document covering every route", async () => {
    const h = await makeHarness();
    const res = await request(h.app).get("/api/v1/openapi.json");
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe("3.1.0");
    expect(res.body.servers[0].url).toMatch(/\/api\/v1$/);
    expect(Object.keys(res.body.paths).sort()).toEqual(["/ask", "/folders", "/me", "/notes", "/notes/{id}", "/notes/{id}/restore", "/search"]);
    expect(res.body.components.securitySchemes.bearerAuth.scheme).toBe("bearer");
  });

  it("parses revision headers", () => {
    expect(parseRevHeader('"rev-3"')).toBe(3);
    expect(parseRevHeader('W/"rev-3"')).toBe(3);
    expect(parseRevHeader(4)).toBe(4);
    expect(parseRevHeader(undefined)).toBeNull();
    expect(parseRevHeader("abc")).toBeNaN();
  });
});
