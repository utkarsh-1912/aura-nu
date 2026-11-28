import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import request from "supertest";
import { createApp, type MyOrg } from "../../server/app";
import type { DbHandle } from "../../server/db";
import { createLogger } from "../../server/observability";
import { authConfig, bearer, note } from "./harness";

const silent = createLogger("silent");
const fileDb = (mode: "file" | "unavailable" = "file"): DbHandle => ({
  mongoose, production: mode === "unavailable", active: () => false, ready: () => Promise.resolve(), mode: () => mode,
});

let tmp: string;
beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aura-app-"));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function build(opts: { myOrgs?: (email: string) => Promise<MyOrg[]>; db?: DbHandle } = {}) {
  const cfg = await authConfig();
  const dir = fs.mkdtempSync(path.join(tmp, "a-"));
  const { app, finalize } = createApp({
    production: false, serverless: true, db: opts.db ?? fileDb(), dataDir: dir, legacyDir: dir,
    authConfig: () => cfg, log: silent, accessLog: false, rateLimit: { disabled: true, log: silent }, env: {}, myOrgs: opts.myOrgs,
  });
  finalize();
  return app;
}

describe("server/app composition", () => {
  it("GET /api/me/orgs: 401 when signed out, the caller's memberships when signed in", async () => {
    const seen: string[] = [];
    const app = await build({
      myOrgs: async (email) => {
        seen.push(email);
        return email === "a@x.io" ? [{ id: "org-1", name: "Acme", role: "OrgAdmin", tier: "team" }] : [];
      },
    });
    expect((await request(app).get("/api/me/orgs")).status).toBe(401);
    const a = await request(app).get("/api/me/orgs").set(await bearer("a@x.io"));
    expect(a.status).toBe(200);
    expect(a.body).toEqual({ orgs: [{ id: "org-1", name: "Acme", role: "OrgAdmin", tier: "team" }] });
    const b = await request(app).get("/api/me/orgs").set(await bearer("b@x.io"));
    expect(b.body).toEqual({ orgs: [] });
    expect(seen).toEqual(["a@x.io", "b@x.io"]);
  });

  it("GET /api/me/orgs without a membership store answers 503, never invented orgs", async () => {
    const app = await build();
    const r = await request(app).get("/api/me/orgs").set(await bearer("a@x.io"));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("org_store_unavailable");
  });

  it("org and billing routes never return placeholder data without MongoDB", async () => {
    const app = await build();
    const h = await bearer("a@x.io");
    for (const p of ["/api/org/org-1", "/api/org/org-1/billing", "/api/org/org-1/members"]) {
      const r = await request(app).get(p).set(h);
      expect(r.status, p).toBe(503);
      expect(JSON.stringify(r.body)).not.toMatch(/Aura Corp|4900|seatPrice/);
    }
    expect((await request(app).post("/api/org").set(h).send({ name: "X" })).status).toBe(503);
  });

  it("agent runs are scoped to the caller", async () => {
    const app = await build();
    const a = await bearer("a@x.io");
    const b = await bearer("b@x.io");
    expect((await request(app).post("/api/agents/runs").set(a).send({ run: { id: "r1", orgId: "org-1", goal: "g" } })).status).toBe(200);
    expect((await request(app).post("/api/agents/runs").set(a).send({ run: { id: "r2" } })).status).toBe(200);
    expect((await request(app).get("/api/agents/runs").set(b)).body.runs).toEqual([]);
    const mine = (await request(app).get("/api/agents/runs").set(a)).body.runs.map((r: any) => r.id).sort();
    expect(mine).toEqual(["r1", "r2"]);
    const other = (await request(app).get("/api/agents/runs?orgId=org-2").set(a)).body.runs.map((r: any) => r.id);
    expect(other).toEqual(["r2"]); // runs without an org stay visible to their owner; org-1's run is filtered out
    expect((await request(app).get("/api/agents/runs")).status).toBe(401);
    expect((await request(app).post("/api/agents/runs").set(a).send({ run: {} })).status).toBe(400);
  });

  it("changes feed: ETag + 304, private no-cache, Server-Timing, request id, compression", async () => {
    const app = await build();
    const h = await bearer("a@x.io");
    for (let i = 0; i < 20; i++) {
      const r = await request(app).put(`/api/v2/notes/n${i}`).set(h).send({ baseRev: null, note: note(`n${i}`, { content: "x".repeat(500) }) });
      expect(r.status).toBe(200);
    }
    const first = await request(app).get("/api/v2/notes/changes?since=0").set(h).set("Accept-Encoding", "gzip");
    expect(first.status).toBe(200);
    expect(first.headers["content-encoding"]).toBe("gzip");
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    expect(first.headers.vary).toMatch(/Authorization/);
    expect(first.headers["server-timing"]).toMatch(/auth;dur=[\d.]+.*store;dur=[\d.]+.*total;dur=[\d.]+/);
    expect(first.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(first.headers.etag).toBeTruthy();
    const again = await request(app).get("/api/v2/notes/changes?since=0").set(h).set("If-None-Match", first.headers.etag);
    expect(again.status).toBe(304);
    const echoed = await request(app).get("/api/health").set("X-Request-Id", "client-req-12345");
    expect(echoed.headers["x-request-id"]).toBe("client-req-12345");
    expect(echoed.headers["cache-control"]).toBe("no-store");
    expect(echoed.body).not.toHaveProperty("dbFileSize");
  });

  it("per-route body limits answer 413 JSON", async () => {
    const app = await build();
    const h = await bearer("a@x.io");
    const big = { name: "x".repeat(150 * 1024) }; // > 100kb default
    const r = await request(app).post("/api/org").set(h).send(big);
    expect(r.status).toBe(413);
    expect(r.body.error).toBe("payload_too_large");
    // the v2 note route allows larger bodies (2mb)
    const n = await request(app).put("/api/v2/notes/big").set(h).send({ baseRev: null, note: note("big", { content: "y".repeat(150 * 1024) }) });
    expect(n.status).not.toBe(413);
    expect((await request(app).get("/api/nope").set(h)).body).toEqual({ error: "not_found" });
  });

  it("production without a database answers 503 storage_unavailable instead of using files", async () => {
    const app = await build({ db: fileDb("unavailable") });
    const r = await request(app).get("/api/v2/notes/changes").set(await bearer("a@x.io"));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("storage_unavailable");
    expect((await request(app).get("/api/health")).body.database).toBe("unavailable");
  });
});
