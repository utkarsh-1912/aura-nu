/**
 * /api/flows: authenticated per-user workflow CRUD (with version history) and run history.
 *
 *   GET    /                     -> { flows: FlowDoc-without-owner[] }
 *   POST   /                     { graph, enabled?, versions? } -> 201 { flow } | 409 flow_exists
 *   GET    /:id                  -> { flow }
 *   PUT    /:id                  { baseRev, graph?, enabled?, newVersions? } -> { flow } | 409 { error:"rev_conflict", flow }
 *   DELETE /:id                  -> { ok }
 *   GET    /runs?flowId&limit&before -> { runs, next }
 *   GET    /runs/:runId          -> { run, steps }
 *   PUT    /runs/:runId          { run, steps? } -> { ok, created }
 *   DELETE /runs/:runId          -> { ok }
 *
 * Mount behind requireAuth: app.use("/api/flows", createFlowsRouter({ dataDir, mongo })).
 */
import { Router, type Request, type Response } from "express";
import { getUserEmail } from "./auth";
import { FLOW_ID_RE, FlowsStore, RUN_ID_RE, type FlowDoc, type FlowVersionDoc, type FlowsStoreOpts, type UpdateResult } from "./flowsStore";

export interface FlowsRouterDeps extends FlowsStoreOpts {
  store?: FlowsStore;
  log?: (msg: string, err: unknown) => void;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v) ?? "", "utf-8");
const ISO_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/;
const RUN_STATUSES = new Set(["running", "paused_approval", "completed", "failed", "cancelled", "budget_exceeded"]);

const publicFlow = ({ ownerEmail: _o, ...f }: FlowDoc) => f;

export function createFlowsRouter(deps: FlowsRouterDeps = {}): Router {
  const store = deps.store ?? new FlowsStore(deps);
  const L = store.limits;
  const r = Router();
  const log = deps.log ?? ((m, e) => console.error(m, e));

  r.use((req, res, next) => {
    if (!getUserEmail(req)) return void res.status(401).json({ error: "Authentication required" });
    next();
  });

  const bad = (res: Response, error: string, detail?: string) => void res.status(400).json({ error, detail });
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      log("flows:", e);
      if (!res.headersSent) res.status(500).json({ error: "flow_store_failed" });
    });
  };

  /** Structural checks only: drafts may be mid-edit and fail the full flow validator. */
  function checkGraph(g: unknown, id?: string): string | null {
    if (!isObj(g)) return "graph must be an object";
    if (g.schemaVersion !== 1) return "graph.schemaVersion must be 1";
    if (typeof g.id !== "string" || !FLOW_ID_RE.test(g.id)) return "graph.id is invalid";
    if (id && g.id !== id) return "graph.id must match the flow id";
    if (typeof g.name !== "string" || g.name.length > 200) return "graph.name must be a string (max 200)";
    if (!Number.isInteger(g.version) || (g.version as number) < 1) return "graph.version must be a positive integer";
    if (!Array.isArray(g.nodes) || !Array.isArray(g.edges)) return "graph.nodes and graph.edges must be arrays";
    if (bytes(g) > L.maxGraphBytes) return `graph exceeds ${L.maxGraphBytes} bytes`;
    return null;
  }
  function checkVersions(v: unknown, id: string): FlowVersionDoc[] | string {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > L.maxVersions) return `versions must be an array of at most ${L.maxVersions}`;
    for (const x of v) {
      if (!isObj(x) || !Number.isInteger(x.version) || typeof x.savedAt !== "string" || x.savedAt.length > 40) return "invalid version entry";
      if (x.label !== undefined && (typeof x.label !== "string" || x.label.length > 200)) return "version label must be a string (max 200)";
      const e = checkGraph(x.graph, id);
      if (e) return `version ${String(x.version)}: ${e}`;
    }
    return (v as FlowVersionDoc[]).map((x) => ({ version: x.version, savedAt: x.savedAt, ...(x.label ? { label: x.label } : {}), graph: x.graph }));
  }

  // ── runs (declared before /:id so "runs" is never taken as a flow id) ───────

  r.get("/runs", wrap(async (req, res) => {
    const flowId = typeof req.query.flowId === "string" ? req.query.flowId : undefined;
    if (flowId !== undefined && !FLOW_ID_RE.test(flowId)) return bad(res, "invalid_flow_id");
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > L.maxPageSize) return bad(res, "invalid_limit", `1-${L.maxPageSize}`);
    const before = typeof req.query.before === "string" && req.query.before.length <= 300 ? req.query.before : undefined;
    res.json(await store.listRuns(getUserEmail(req), { flowId, limit, before }));
  }));

  r.get("/runs/:runId", wrap(async (req, res) => {
    if (!RUN_ID_RE.test(req.params.runId)) return void res.status(404).json({ error: "Not found" });
    const got = await store.getRun(getUserEmail(req), req.params.runId);
    if (!got) return void res.status(404).json({ error: "Not found" });
    res.json(got);
  }));

  r.put("/runs/:runId", wrap(async (req, res) => {
    const id = req.params.runId;
    const run = req.body?.run;
    const steps = req.body?.steps;
    if (!RUN_ID_RE.test(id)) return bad(res, "invalid_run_id");
    if (!isObj(run) || run.id !== id) return bad(res, "invalid_run", "run.id must match the URL");
    if (typeof run.flowId !== "string" || !FLOW_ID_RE.test(run.flowId)) return bad(res, "invalid_run", "run.flowId is invalid");
    if (typeof run.startedAt !== "string" || !ISO_RE.test(run.startedAt)) return bad(res, "invalid_run", "run.startedAt must be an ISO timestamp");
    if (typeof run.status !== "string" || !RUN_STATUSES.has(run.status)) return bad(res, "invalid_run", "run.status is invalid");
    if (bytes(run) > L.maxRunBytes) return void res.status(413).json({ error: "run_too_large", limit: L.maxRunBytes });
    if (steps !== undefined) {
      if (!Array.isArray(steps) || steps.length > L.maxStepsPerRun || !steps.every(isObj)) return bad(res, "invalid_steps");
      if (steps.some((s) => (s as Record<string, unknown>).runId !== id)) return bad(res, "invalid_steps", "every step must belong to this run");
      if (bytes(steps) > L.maxStepsBytes) return void res.status(413).json({ error: "steps_too_large", limit: L.maxStepsBytes });
    }
    const out = await store.putRun(getUserEmail(req), run as any, steps);
    res.status(out.created ? 201 : 200).json({ ok: true, created: out.created });
  }));

  r.delete("/runs/:runId", wrap(async (req, res) => {
    const ok = RUN_ID_RE.test(req.params.runId) && (await store.deleteRun(getUserEmail(req), req.params.runId));
    if (!ok) return void res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  }));

  // ── flows ─────────────────────────────────────────────────────────────────

  r.get("/", wrap(async (req, res) => {
    res.json({ flows: (await store.listFlows(getUserEmail(req))).map(publicFlow) });
  }));

  r.post("/", wrap(async (req, res) => {
    const g = req.body?.graph;
    const e = checkGraph(g);
    if (e) return bad(res, "invalid_graph", e);
    const id = (g as { id: string }).id;
    const enabled = req.body?.enabled ?? false;
    if (typeof enabled !== "boolean") return bad(res, "invalid_enabled");
    const versions = checkVersions(req.body?.versions, id);
    if (typeof versions === "string") return bad(res, "invalid_versions", versions);
    try {
      const f = await store.createFlow(getUserEmail(req), id, g, enabled, versions);
      if (!f) return void res.status(409).json({ error: "flow_exists" });
      res.status(201).json({ flow: publicFlow(f) });
    } catch (err) {
      if ((err as Error).message === "flow_limit") return void res.status(409).json({ error: "flow_limit", limit: L.maxFlowsPerUser });
      throw err;
    }
  }));

  r.get("/:id", wrap(async (req, res) => {
    const f = FLOW_ID_RE.test(req.params.id) ? await store.getFlow(getUserEmail(req), req.params.id) : null;
    if (!f) return void res.status(404).json({ error: "Not found" });
    res.json({ flow: publicFlow(f) });
  }));

  r.put("/:id", wrap(async (req, res) => {
    const id = req.params.id;
    if (!FLOW_ID_RE.test(id)) return void res.status(404).json({ error: "Not found" });
    const b = req.body ?? {};
    if (!Number.isInteger(b.baseRev) || b.baseRev < 1) return bad(res, "invalid_base_rev");
    if (b.graph !== undefined) { const e = checkGraph(b.graph, id); if (e) return bad(res, "invalid_graph", e); }
    if (b.enabled !== undefined && typeof b.enabled !== "boolean") return bad(res, "invalid_enabled");
    const newVersions = checkVersions(b.newVersions, id);
    if (typeof newVersions === "string") return bad(res, "invalid_versions", newVersions);
    const out = await store.updateFlow(getUserEmail(req), id, b.baseRev, { graph: b.graph, enabled: b.enabled, newVersions });
    if (out.ok === true) return void res.json({ flow: publicFlow((out as Extract<UpdateResult, { ok: true }>).flow) });
    const failed = out as Extract<UpdateResult, { ok: false }>;
    if (failed.code === "rev_conflict") return void res.status(409).json({ error: "rev_conflict", flow: publicFlow(failed.flow) });
    res.status(404).json({ error: "Not found" });
  }));

  r.delete("/:id", wrap(async (req, res) => {
    const ok = FLOW_ID_RE.test(req.params.id) && (await store.deleteFlow(getUserEmail(req), req.params.id));
    if (!ok) return void res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  }));

  return r;
}
