// @vitest-environment node
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import express from "express";
import request from "supertest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireAuth } from "../../server/auth";
import { createFlowsRouter } from "../../server/flowsRoutes";
import { FlowsStore } from "../../server/flowsStore";
import { authConfig, bearer } from "./harness";

const graph = (id: string, over: Record<string, unknown> = {}) => ({
  schemaVersion: 1, id, name: `Flow ${id}`, version: 1,
  nodes: [{ id: "trigger", type: "trigger", kind: "manual" }], edges: [],
  budgets: { maxSteps: 10, maxTokens: 1000, maxWallMs: 1000, maxLoopIterations: 5 },
  policy: { allowedTools: [], requireApprovalForUntrusted: true }, ...over,
});
const run = (id: string, flowId: string, startedAt: string, status = "completed") => ({
  id, flowId, flowVersion: 1, graph: graph(flowId), status, dryRun: true, input: {}, startedBy: "me",
  startedAt, updatedAt: startedAt, usage: { steps: 0, tokens: 0, activeMs: 0 },
});

let t = Date.parse("2026-06-01T00:00:00Z");
async function makeApp(store = new FlowsStore({ memory: true, now: () => t, limits: { maxRunsPerUser: 5 } })) {
  const cfg = await authConfig();
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", requireAuth(() => cfg));
  app.use("/api/flows", createFlowsRouter({ store, log: () => undefined }));
  return app;
}
let app: express.Express;
const as = (email: string) => bearer(email);
beforeEach(async () => { t = Date.parse("2026-06-01T00:00:00Z"); app = await makeApp(); });

describe("/api/flows auth", () => {
  it("401 without a token on every route", async () => {
    for (const [m, u] of [["get", "/api/flows"], ["post", "/api/flows"], ["put", "/api/flows/a"], ["delete", "/api/flows/a"], ["get", "/api/flows/runs"], ["put", "/api/flows/runs/r1"]] as const) {
      expect((await (request(app) as any)[m](u).send({})).status).toBe(401);
    }
  });
  it("router refuses requests that skipped auth (defence in depth)", async () => {
    const bare = express();
    bare.use(express.json());
    bare.use("/api/flows", createFlowsRouter({ memory: true }));
    expect((await request(bare).get("/api/flows")).status).toBe(401);
  });
});

describe("flow CRUD + versions + concurrency", () => {
  it("create, list, get, update with rev, conflict, delete", async () => {
    const h = await as("ann@x.io");
    const c = await request(app).post("/api/flows").set(h).send({ graph: graph("f1") });
    expect(c.status).toBe(201);
    expect(c.body.flow).toMatchObject({ id: "f1", rev: 1, enabled: false, versions: [] });
    expect(c.body.flow.ownerEmail).toBeUndefined();
    expect((await request(app).post("/api/flows").set(h).send({ graph: graph("f1") })).status).toBe(409);

    const u = await request(app).put("/api/flows/f1").set(h).send({ baseRev: 1, graph: graph("f1", { name: "Renamed" }), enabled: true });
    expect(u.status).toBe(200);
    expect(u.body.flow).toMatchObject({ rev: 2, enabled: true, graph: { name: "Renamed" } });

    const stale = await request(app).put("/api/flows/f1").set(h).send({ baseRev: 1, enabled: false });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ error: "rev_conflict", flow: { rev: 2, enabled: true } });

    const list = await request(app).get("/api/flows").set(h);
    expect(list.body.flows.map((f: any) => f.id)).toEqual(["f1"]);
    expect((await request(app).get("/api/flows/f1").set(h)).body.flow.rev).toBe(2);
    expect((await request(app).delete("/api/flows/f1").set(h)).status).toBe(200);
    expect((await request(app).get("/api/flows/f1").set(h)).status).toBe(404);
  });

  it("keeps at most 20 versions and dedupes by version number", async () => {
    const h = await as("ann@x.io");
    await request(app).post("/api/flows").set(h).send({ graph: graph("f1") });
    let rev = 1;
    for (let v = 1; v <= 25; v++) {
      const r = await request(app).put("/api/flows/f1").set(h).send({ baseRev: rev, graph: graph("f1", { version: v + 1 }), newVersions: [{ version: v, savedAt: "2026-06-01T00:00:00Z", graph: graph("f1", { version: v }) }] });
      expect(r.status).toBe(200);
      rev = r.body.flow.rev;
    }
    const again = await request(app).put("/api/flows/f1").set(h).send({ baseRev: rev, newVersions: [{ version: 25, savedAt: "x", graph: graph("f1", { version: 25 }) }] });
    const vs = again.body.flow.versions.map((v: any) => v.version);
    expect(vs).toHaveLength(20);
    expect(vs[0]).toBe(6);
    expect(vs[19]).toBe(25);
  });

  it("validates graphs, ids, sizes and versions", async () => {
    const h = await as("ann@x.io");
    expect((await request(app).post("/api/flows").set(h).send({ graph: { id: "x" } })).body.error).toBe("invalid_graph");
    expect((await request(app).post("/api/flows").set(h).send({ graph: graph("bad id!") })).status).toBe(400);
    const huge = graph("big", { description: "x".repeat(95_000) });
    expect((await request(app).post("/api/flows").set(h).send({ graph: huge })).body.detail).toMatch(/exceeds/);
    await request(app).post("/api/flows").set(h).send({ graph: graph("f1") });
    expect((await request(app).put("/api/flows/f1").set(h).send({ graph: graph("f1") })).body.error).toBe("invalid_base_rev");
    expect((await request(app).put("/api/flows/f1").set(h).send({ baseRev: 1, graph: graph("other") })).body.detail).toMatch(/match/);
    expect((await request(app).put("/api/flows/f1").set(h).send({ baseRev: 1, newVersions: [{ version: "1" }] })).body.error).toBe("invalid_versions");
  });
});

describe("cross-user isolation", () => {
  it("one user cannot read, update, delete or list another user's flows or runs", async () => {
    const ann = await as("ann@x.io");
    const eve = await as("eve@x.io");
    await request(app).post("/api/flows").set(ann).send({ graph: graph("shared-id") });
    await request(app).put("/api/flows/runs/r1").set(ann).send({ run: run("r1", "shared-id", "2026-06-01T00:00:00.000Z") });

    expect((await request(app).get("/api/flows").set(eve)).body.flows).toEqual([]);
    expect((await request(app).get("/api/flows/shared-id").set(eve)).status).toBe(404);
    expect((await request(app).put("/api/flows/shared-id").set(eve).send({ baseRev: 1, enabled: true })).status).toBe(404);
    expect((await request(app).delete("/api/flows/shared-id").set(eve)).status).toBe(404);
    expect((await request(app).get("/api/flows/runs").set(eve)).body.runs).toEqual([]);
    expect((await request(app).get("/api/flows/runs/r1").set(eve)).status).toBe(404);
    expect((await request(app).delete("/api/flows/runs/r1").set(eve)).status).toBe(404);

    // Same ids are independent per user.
    expect((await request(app).post("/api/flows").set(eve).send({ graph: graph("shared-id", { name: "Eve" }) })).status).toBe(201);
    await request(app).put("/api/flows/runs/r1").set(eve).send({ run: run("r1", "shared-id", "2026-06-02T00:00:00.000Z", "failed") });
    expect((await request(app).get("/api/flows/shared-id").set(ann)).body.flow.graph.name).toBe("Flow shared-id");
    expect((await request(app).get("/api/flows/runs/r1").set(ann)).body.run.status).toBe("completed");
  });
});

describe("runs", () => {
  it("append + update, steps, pagination newest-first and retention cap", async () => {
    const h = await as("ann@x.io");
    for (let i = 0; i < 7; i++) {
      const at = new Date(Date.parse("2026-06-01T00:00:00Z") + i * 60_000).toISOString();
      const r = await request(app).put(`/api/flows/runs/r${i}`).set(h).send({ run: run(`r${i}`, i % 2 ? "a" : "b", at, "running"), steps: [{ runId: `r${i}`, key: "k", seq: 1 }] });
      expect(r.status).toBe(201);
    }
    const upd = await request(app).put("/api/flows/runs/r6").set(h).send({ run: run("r6", "b", new Date(Date.parse("2026-06-01T00:00:00Z") + 6 * 60_000).toISOString(), "completed") });
    expect(upd.status).toBe(200);
    // retention: 5 newest kept
    const p1 = await request(app).get("/api/flows/runs?limit=3").set(h);
    expect(p1.body.runs.map((r: any) => r.id)).toEqual(["r6", "r5", "r4"]);
    expect(p1.body.next).toBeTruthy();
    const p2 = await request(app).get(`/api/flows/runs?limit=3&before=${p1.body.next}`).set(h);
    expect(p2.body.runs.map((r: any) => r.id)).toEqual(["r3", "r2"]);
    expect(p2.body.next).toBeNull();
    expect((await request(app).get("/api/flows/runs/r0").set(h)).status).toBe(404);
    const one = await request(app).get("/api/flows/runs/r6").set(h);
    expect(one.body.run.status).toBe("completed");
    expect(one.body.steps).toHaveLength(1);
    expect((await request(app).get("/api/flows/runs?flowId=a").set(h)).body.runs.map((r: any) => r.id)).toEqual(["r5", "r3"]);
  });

  it("validates run records", async () => {
    const h = await as("ann@x.io");
    const ok = run("r1", "f", "2026-06-01T00:00:00.000Z");
    expect((await request(app).put("/api/flows/runs/r2").set(h).send({ run: ok })).status).toBe(400);
    expect((await request(app).put("/api/flows/runs/r1").set(h).send({ run: { ...ok, status: "weird" } })).status).toBe(400);
    expect((await request(app).put("/api/flows/runs/r1").set(h).send({ run: ok, steps: [{ runId: "other" }] })).status).toBe(400);
    expect((await request(app).put("/api/flows/runs/r1").set(h).send({ run: { ...ok, output: "x".repeat(130_000) } })).status).toBe(413);
    expect((await request(app).get("/api/flows/runs?limit=1000").set(h)).status).toBe(400);
  });
});

describe("file backend (dev)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aura-flows-"));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  it("persists across store instances", async () => {
    const a = await makeApp(new FlowsStore({ dataDir: dir }));
    const h = await as("ann@x.io");
    expect((await request(a).post("/api/flows").set(h).send({ graph: graph("f1") })).status).toBe(201);
    const b = await makeApp(new FlowsStore({ dataDir: dir }));
    expect((await request(b).get("/api/flows").set(h)).body.flows.map((f: any) => f.id)).toEqual(["f1"]);
  });
});
