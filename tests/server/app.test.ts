import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { createApp, type MyOrg } from "../../server/app";
import { connectDb, type DbHandle } from "../../server/db";
import { createTestPostgres, type SqlClient } from "../../server/pg";
import { OrgStore } from "../../server/orgStore";
import { createLogger } from "../../server/observability";
import { authConfig, bearer, note } from "./harness";

const silent = createLogger("silent");
const fileDb = (mode: "file" | "unavailable" = "file"): DbHandle => ({
  sql: () => null, production: mode === "unavailable", active: () => false, ready: () => Promise.resolve(), mode: () => mode, close: async () => undefined,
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

  it("org and billing routes never return placeholder data without Postgres", async () => {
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

  it("dev without Postgres keeps legacy per-user JSON files with the destructive-sync guard", async () => {
    const app = await build();
    const a = await bearer("a@x.io");
    const rows = Array.from({ length: 4 }, (_, i) => ({ id: `n${i}`, title: `T${i}` }));
    expect((await request(app).post("/api/notes").set(a).send({ notes: rows })).status).toBe(200);
    expect((await request(app).get("/api/notes").set(a)).body.notes).toEqual(rows);
    expect((await request(app).get("/api/notes").set(await bearer("b@x.io"))).body.notes).toEqual([]);
    expect((await request(app).post("/api/notes").set(a).send({ notes: [] })).status).toBe(409);
  });
});

describe("server/app on Postgres (PGlite, real queries)", () => {
  let sql: SqlClient;
  let db: DbHandle;
  beforeAll(async () => {
    sql = await createTestPostgres();
    db = connectDb({ client: sql, production: true, log: silent });
    await db.ready();
  }, 60_000);
  afterAll(async () => {
    await sql?.close();
  });

  it("connectDb: injected client => postgres; production without DATABASE_URL => unavailable; dev => file", async () => {
    expect(db.mode()).toBe("postgres");
    expect(db.active()).toBe(true);
    const app = await build({ db });
    expect((await request(app).get("/api/health")).body.database).toBe("postgres");
    const prod = connectDb({ production: true, log: silent });
    await prod.ready();
    expect([prod.mode(), prod.sql()]).toEqual(["unavailable", null]);
    expect(connectDb({ production: false, log: silent }).mode()).toBe("file");
  });

  it("org lifecycle: create, /api/me/orgs, members, invite, roles, owner protection, departments, billing", async () => {
    const app = await build({ db });
    const owner = await bearer("owner@acme.io");
    const outsider = await bearer("nobody@x.io");

    const created = await request(app).post("/api/org").set(owner).send({ name: "  Acme  ", tier: "enterprise" });
    expect(created.status).toBe(201);
    const org = created.body.org;
    expect(org).toMatchObject({ name: "Acme", tier: "team", ownerEmail: "owner@acme.io", ownerId: "owner@acme.io", seats: 1, ssoProvider: null });
    expect(org.id).toMatch(/^org-/);
    expect((await request(app).post("/api/org").set(owner).send({ name: "" })).status).toBe(400);

    expect((await request(app).get("/api/me/orgs").set(owner)).body).toEqual({ orgs: [{ id: org.id, name: "Acme", role: "OrgOwner", tier: "team" }] });
    expect((await request(app).get("/api/me/orgs").set(outsider)).body).toEqual({ orgs: [] });

    expect((await request(app).get(`/api/org/${org.id}`).set(owner)).body.org).toEqual(org);
    expect((await request(app).get(`/api/org/${org.id}`).set(outsider)).status).toBe(404); // non-members cannot probe
    expect((await request(app).get("/api/org/org-missing").set(owner)).status).toBe(404);

    const inv = await request(app).post(`/api/org/${org.id}/invite`).set(owner).send({ emails: ["Bob@Acme.io", "carol@acme.io"], role: "OrgOwner" });
    expect(inv.status).toBe(201);
    expect(inv.body.invited.map((m: any) => [m.email, m.orgRole, m.isOwner])).toEqual([["bob@acme.io", "Member", false], ["carol@acme.io", "Member", false]]);
    expect((await request(app).post(`/api/org/${org.id}/invite`).set(owner).send({ emails: ["not-an-email"] })).status).toBe(400);
    // An address that is already a member fails the invite and nothing is created.
    expect((await request(app).post(`/api/org/${org.id}/invite`).set(owner).send({ emails: ["dave@acme.io", "bob@acme.io"] })).status).toBe(409);

    const members = (await request(app).get(`/api/org/${org.id}/members`).set(owner)).body.members;
    expect(members.map((m: any) => m.email).sort()).toEqual(["bob@acme.io", "carol@acme.io", "owner@acme.io"]);
    const bob = members.find((m: any) => m.email === "bob@acme.io");
    const carol = members.find((m: any) => m.email === "carol@acme.io");
    const ownerMember = members.find((m: any) => m.isOwner);

    const bobH = await bearer("bob@acme.io");
    expect((await request(app).post(`/api/org/${org.id}/invite`).set(bobH).send({ emails: ["e@acme.io"] })).status).toBe(403);
    expect((await request(app).get(`/api/org/${org.id}/members`).set(bobH)).status).toBe(200);
    expect((await request(app).get(`/api/org/${org.id}/billing`).set(bobH)).status).toBe(403);

    expect((await request(app).patch(`/api/org/${org.id}/member/${bob.id}/role`).set(owner).send({ role: "Boss" })).status).toBe(400);
    const promoted = await request(app).patch(`/api/org/${org.id}/member/${bob.id}/role`).set(owner).send({ role: "OrgAdmin" });
    expect(promoted.body).toEqual({ success: true, memberId: bob.id, role: "OrgAdmin" });
    expect((await request(app).get("/api/me/orgs").set(bobH)).body.orgs[0].role).toBe("OrgAdmin");
    // Owners are immutable through these routes.
    expect((await request(app).patch(`/api/org/${org.id}/member/${ownerMember.id}/role`).set(bobH).send({ role: "Member" })).status).toBe(404);
    expect((await request(app).delete(`/api/org/${org.id}/member/${ownerMember.id}`).set(bobH)).status).toBe(404);
    expect((await request(app).delete(`/api/org/${org.id}/member/member-nope`).set(bobH)).status).toBe(404);

    expect((await request(app).delete(`/api/org/${org.id}/member/${carol.id}`).set(bobH)).body).toEqual({ success: true });
    expect((await request(app).get(`/api/org/${org.id}`).set(await bearer("carol@acme.io"))).status).toBe(404);

    const dept = await request(app).post(`/api/org/${org.id}/departments`).set(bobH).send({ name: "Eng" });
    expect(dept.status).toBe(201);
    expect(dept.body.department).toMatchObject({ orgId: org.id, name: "Eng", icon: "🏢", color: "#6366f1", memberCount: 0 });
    expect((await request(app).get(`/api/org/${org.id}/departments`).set(owner)).body.departments).toEqual([dept.body.department]);

    const billing = (await request(app).get(`/api/org/${org.id}/billing`).set(owner)).body.billing;
    expect(billing).toMatchObject({ planId: "team", planName: "Team", status: "unmanaged", provider: null, subscription: null, usedSeats: 2 });
  });

  it("audit logs: org + severity filter, newest first, pagination, admins only", async () => {
    const app = await build({ db });
    const owner = await bearer("audit-owner@x.io");
    const org = (await request(app).post("/api/org").set(owner).send({ name: "Audited" })).body.org;
    const store = new OrgStore(sql);
    for (let i = 0; i < 5; i++) {
      await store.appendAudit({ orgId: org.id, userEmail: "a@x.io", action: `a${i}`, resource: "note", severity: i % 2 ? "critical" : "info", timestamp: new Date(Date.UTC(2026, 0, 1 + i)).toISOString() });
    }
    await store.appendAudit({ orgId: "org-other", userEmail: "a@x.io", action: "other", resource: "note" });

    const all = (await request(app).get(`/api/org/${org.id}/audit-logs`).set(owner)).body;
    expect(all.total).toBe(5);
    expect(all.logs.map((l: any) => l.action)).toEqual(["a4", "a3", "a2", "a1", "a0"]);
    expect(all.logs[0]).toMatchObject({ orgId: org.id, ipAddress: "0.0.0.0", severity: "info" });
    const crit = (await request(app).get(`/api/org/${org.id}/audit-logs?severity=critical`).set(owner)).body;
    expect([crit.total, crit.logs.map((l: any) => l.action)]).toEqual([2, ["a3", "a1"]]);
    const p2 = (await request(app).get(`/api/org/${org.id}/audit-logs?page=2&limit=2`).set(owner)).body;
    expect([p2.page, p2.limit, p2.total, p2.logs.map((l: any) => l.action)]).toEqual([2, 2, 5, ["a2", "a1"]]);
    expect((await request(app).get(`/api/org/${org.id}/audit-logs`).set(await bearer("nobody@x.io"))).status).toBe(404);
  });

  it("legacy /api/notes and /api/folders: per-user whole-set replace with the destructive-sync guard", async () => {
    const app = await build({ db });
    const a = await bearer("legacy-a@x.io");
    const b = await bearer("legacy-b@x.io");
    const folders = Array.from({ length: 10 }, (_, i) => ({ id: `f${i}`, workspaceId: "ws1", name: `F${i}`, _id: "stale", __v: 0 }));
    expect((await request(app).post("/api/folders").set(a).send({ folders })).body).toEqual({ success: true, count: 10 });
    const got = (await request(app).get("/api/folders").set(a)).body.folders;
    expect(got).toHaveLength(10);
    expect(got.find((f: any) => f.id === "f0")).toEqual({ id: "f0", workspaceId: "ws1", name: "F0" }); // no userEmail or reserved keys
    expect((await request(app).get("/api/folders").set(b)).body.folders).toEqual([]);
    expect((await request(app).post("/api/folders").set(a).send({ folders: "x" })).status).toBe(400);

    // Wholesale deletion is refused and nothing changes.
    expect((await request(app).post("/api/folders").set(a).send({ folders: [folders[0]] })).status).toBe(409);
    expect((await request(app).get("/api/folders").set(a)).body.folders).toHaveLength(10);
    // A small removal plus an update is applied.
    const next = [{ ...folders[0], name: "Renamed" }, ...folders.slice(1, 8)];
    expect((await request(app).post("/api/folders").set(a).send({ folders: next })).status).toBe(200);
    const after = (await request(app).get("/api/folders").set(a)).body.folders;
    expect(after.map((f: any) => f.id).sort()).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7"]);
    expect(after.find((f: any) => f.id === "f0").name).toBe("Renamed");

    expect((await request(app).post("/api/notes").set(a).send({ notes: [{ id: "n1", title: "Hi" }] })).status).toBe(200);
    expect((await request(app).get("/api/notes").set(a)).body.notes).toEqual([{ id: "n1", title: "Hi" }]);
    expect((await request(app).get("/api/notes").set(b)).body.notes).toEqual([]);
  });
});
