// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { requireAuth } from "../../server/auth";
import { createFlowsRouter } from "../../server/flowsRoutes";
import { FlowsStore } from "../../server/flowsStore";
import { FlowLibrary } from "../../src/features/flows/flowLibrary";
import { createFlowsApi } from "../../src/features/flows/flowsApi";
import { FlowSync } from "../../src/features/flows/flowSync";
import { SyncedRunStore } from "../../src/flow/stores";
import { emptyFlow } from "../../src/flow/schema";
import type { RunRecord } from "../../src/flow/types";

const mkStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };

let server: Server;
let base = "";
let online = true;
beforeAll(async () => {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", requireAuth(() => ({ production: false })));
  app.use("/api/flows", createFlowsRouter({ store: new FlowsStore({ memory: true }), log: () => undefined }));
  server = await new Promise<Server>((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const apiFor = (email: string) => createFlowsApi(async (url, init = {}) => {
  if (!online) throw new TypeError("Failed to fetch");
  const h = new Headers(init.headers);
  h.set("x-user-email", email);
  return fetch(base + url, { ...init, headers: h });
});

describe("FlowLibrary server sync", () => {
  it("migrates pre-existing local flows once, then a second device pulls them", async () => {
    const s1 = mkStorage();
    // A library written by the old, local-only version (no rev, no sync block).
    s1.setItem("aura-flows-mig@x.io", JSON.stringify({ v: 1, flows: [{ id: "old", enabled: false, graph: emptyFlow("old", "Old flow"), versions: [], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }] }));
    const lib1 = new FlowLibrary(s1, "mig@x.io");
    expect(lib1.pendingCount()).toBe(1);
    const r = await lib1.sync(apiFor("mig@x.io"));
    expect(r).toMatchObject({ ok: true, pushed: 1 });
    expect(lib1.get("old")?.rev).toBe(1);
    expect(lib1.pendingCount()).toBe(0);
    expect((await lib1.sync(apiFor("mig@x.io"))).pushed).toBe(0); // only once

    const lib2 = new FlowLibrary(mkStorage(), "mig@x.io");
    await lib2.sync(apiFor("mig@x.io"));
    expect(lib2.list().map((f) => f.graph.name)).toEqual(["Old flow"]);
    // another user sees nothing
    const other = new FlowLibrary(mkStorage(), "other@x.io");
    await other.sync(apiFor("other@x.io"));
    expect(other.list()).toEqual([]);
  });

  it("pushes edits and versions with rev, keeps a conflicted copy on concurrent edits, propagates deletes", async () => {
    const api = apiFor("ed@x.io");
    const a = new FlowLibrary(mkStorage(), "ed@x.io");
    a.create(emptyFlow("f", "Flow"));
    await a.sync(api);
    const b = new FlowLibrary(mkStorage(), "ed@x.io");
    await b.sync(api);

    a.commitVersion("f", "first");
    a.rename("f", "From A");
    await a.sync(api);
    b.rename("f", "From B");
    const r = await b.sync(api);
    expect(r.conflicts).toEqual(["f"]);
    const names = b.list().map((f) => f.graph.name).sort();
    expect(names).toEqual(["From A", "From B (conflicted copy)"]);
    expect(b.get("f")?.versions.map((v) => v.version)).toEqual([1]);
    await b.sync(api); // uploads the conflicted copy
    await a.sync(api);
    expect(a.list()).toHaveLength(2);

    b.remove("f");
    await b.sync(api);
    await a.sync(api);
    expect(a.get("f")).toBeUndefined();
  });

  it("works offline and syncs on reconnect", async () => {
    const api = apiFor("off@x.io");
    const lib = new FlowLibrary(mkStorage(), "off@x.io");
    online = false;
    lib.create(emptyFlow("o1", "Offline"));
    const sync = new FlowSync({ library: lib, api, setTimer: () => 0, clearTimer: () => undefined });
    const r = await sync.syncNow();
    expect(r).toMatchObject({ ok: false, offline: true });
    expect(sync.getStatus()).toMatchObject({ state: "offline", pending: 1 });
    expect(lib.get("o1")).toBeTruthy(); // still usable locally
    online = true;
    expect((await sync.syncNow()).ok).toBe(true);
    expect(sync.getStatus()).toMatchObject({ state: "idle", pending: 0 });
    expect((await api.listFlows()).map((f) => f.id)).toEqual(["o1"]);
  });
});

describe("SyncedRunStore", () => {
  const run = (id: string, at: string): RunRecord => ({
    id, flowId: "f", flowVersion: 1, graph: emptyFlow("f", "F"), status: "completed", dryRun: true, input: {},
    startedBy: "me", startedAt: at, updatedAt: at, usage: { steps: 0, tokens: 0, activeMs: 0 },
  });
  it("pushes runs with steps and shows other devices' runs read-only", async () => {
    const api = apiFor("runs@x.io");
    const timers: Array<() => void> = [];
    const s1 = new SyncedRunStore("k1", 50, api, { setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: () => undefined });
    await s1.createRun(run("r1", "2026-06-01T00:00:00.000Z"));
    await s1.putStep({ runId: "r1", key: "a", seq: 1, nodeId: "a", nodeType: "action", title: "a", status: "completed", attempts: 1, tokens: 0, idempotencyKey: "k", startedAt: "2026-06-01T00:00:00.000Z" } as any);
    expect(s1.pendingCount()).toBe(1);
    expect(await s1.flush()).toBe(true);
    expect(s1.pendingCount()).toBe(0);

    const s2 = new SyncedRunStore("k2", 50, api);
    expect(await s2.pull()).toBe(true);
    expect((await s2.listRuns("f")).map((r) => r.id)).toEqual(["r1"]);
    expect(await s2.listLocalRuns()).toEqual([]); // never resumed on this device
    expect((await s2.getSteps("r1")).map((s) => s.key)).toEqual(["a"]);
    await expect(s2.updateRun("r1", { status: "failed" })).rejects.toThrow(/another device/);
  });
});
