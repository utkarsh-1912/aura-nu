/**
 * Per-user workflow storage: flows (draft graph + version history) and run records.
 *
 * Backends come from server/persist.ts: Postgres `aura_docs` (collections flows, flow_runs, flow_steps) when
 * connected, an atomic file store under `<dataDir>/flows*` in development, memory in tests.
 * Every key and every filter includes the owner email, so one user can never address another's data.
 */
import { createCollectionFactory, type DocCollection } from "./persist";
import type { SqlClient } from "./pg";

export const FLOW_LIMITS = {
  /** Serialized graph size. Requests stay under the default 100 KB body limit. */
  maxGraphBytes: 90_000,
  maxVersions: 20,
  maxFlowsPerUser: 200,
  /** Run record (incl. its graph snapshot) and its step journal. */
  maxRunBytes: 120_000,
  maxStepsBytes: 400_000,
  maxStepsPerRun: 2000,
  /** Retention: oldest runs beyond this are deleted on append. */
  maxRunsPerUser: 300,
  maxPageSize: 100,
} as const;

export type FlowLimits = { [K in keyof typeof FLOW_LIMITS]: number };

export const FLOW_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
export const RUN_ID_RE = /^[A-Za-z0-9_:.-]{1,120}$/;

export interface FlowVersionDoc { version: number; savedAt: string; label?: string; graph: Record<string, unknown> }
export interface FlowDoc {
  ownerEmail: string;
  id: string;
  rev: number;
  enabled: boolean;
  graph: Record<string, unknown>;
  versions: FlowVersionDoc[];
  createdAt: string;
  updatedAt: string;
}
export interface RunDoc {
  ownerEmail: string;
  id: string;
  flowId: string;
  startedAt: string;
  status: string;
  run: Record<string, unknown>;
}
export interface StepsDoc { ownerEmail: string; runId: string; steps: unknown[] }

export interface FlowsStoreOpts {
  dataDir?: string;
  /** Postgres client when connected (Neon), else null -> file backend. */
  pg?: () => SqlClient | null;
  memory?: boolean;
  now?: () => number;
  limits?: Partial<FlowLimits>;
}

export type UpdateResult =
  | { ok: true; flow: FlowDoc }
  | { ok: false; code: "not_found" }
  | { ok: false; code: "rev_conflict"; flow: FlowDoc };

const k = (email: string, id: string) => JSON.stringify([email, id]);
const iso = (ms: number) => new Date(ms).toISOString();

export class FlowsStore {
  readonly limits: FlowLimits;
  private flows: DocCollection<FlowDoc>;
  private runs: DocCollection<RunDoc>;
  private steps: DocCollection<StepsDoc>;
  private now: () => number;

  constructor(o: FlowsStoreOpts = {}) {
    const col = createCollectionFactory({ dataDir: o.dataDir ?? ".aura-data/platform", pg: o.pg, memory: o.memory ?? !o.dataDir });
    this.flows = col<FlowDoc>("flows");
    this.runs = col<RunDoc>("flow_runs");
    this.steps = col<StepsDoc>("flow_steps");
    this.now = o.now ?? Date.now;
    this.limits = { ...FLOW_LIMITS, ...o.limits };
  }

  async listFlows(email: string): Promise<FlowDoc[]> {
    const rows = await this.flows.all({ ownerEmail: email });
    return rows.map((r) => r.value).filter((f) => f.ownerEmail === email).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getFlow(email: string, id: string): Promise<FlowDoc | null> {
    const f = await this.flows.get(k(email, id));
    return f && f.ownerEmail === email ? f : null;
  }

  /** null when the id exists; throws "flow_limit" when the user has too many flows. */
  async createFlow(email: string, id: string, graph: Record<string, unknown>, enabled: boolean, versions: FlowVersionDoc[] = []): Promise<FlowDoc | null> {
    if ((await this.flows.all({ ownerEmail: email })).length >= this.limits.maxFlowsPerUser) throw new Error("flow_limit");
    const ts = iso(this.now());
    const doc: FlowDoc = { ownerEmail: email, id, rev: 1, enabled, graph, versions: capVersions(versions, this.limits.maxVersions), createdAt: ts, updatedAt: ts };
    return (await this.flows.insertIfAbsent(k(email, id), doc)) ? doc : null;
  }

  /**
   * Optimistic concurrency: applies only when `baseRev` equals the stored rev, then bumps rev.
   * `newVersions` are appended (deduped by version number) and history is capped at maxVersions.
   */
  async updateFlow(email: string, id: string, baseRev: number, patch: { graph?: Record<string, unknown>; enabled?: boolean; newVersions?: FlowVersionDoc[] }): Promise<UpdateResult> {
    let result: UpdateResult = { ok: false, code: "not_found" };
    await this.flows.update(k(email, id), (cur) => {
      if (!cur || cur.ownerEmail !== email) { result = { ok: false, code: "not_found" }; return cur; }
      if (cur.rev !== baseRev) { result = { ok: false, code: "rev_conflict", flow: cur }; return cur; }
      const seen = new Set(cur.versions.map((v) => v.version));
      const versions = [...cur.versions, ...(patch.newVersions ?? []).filter((v) => !seen.has(v.version))].sort((a, b) => a.version - b.version);
      const next: FlowDoc = {
        ...cur,
        rev: cur.rev + 1,
        graph: patch.graph ?? cur.graph,
        enabled: patch.enabled ?? cur.enabled,
        versions: capVersions(versions, this.limits.maxVersions),
        updatedAt: iso(this.now()),
      };
      result = { ok: true, flow: next };
      return next;
    });
    return result;
  }

  async deleteFlow(email: string, id: string): Promise<boolean> {
    const f = await this.getFlow(email, id);
    if (!f) return false;
    return this.flows.remove(k(email, id));
  }

  // ── runs ──────────────────────────────────────────────────────────────────

  /** Insert or replace a run (runs are appended once and then updated as they progress). */
  async putRun(email: string, run: Record<string, unknown> & { id: string; flowId: string; startedAt: string; status: string }, steps?: unknown[]): Promise<{ created: boolean }> {
    let created = false;
    await this.runs.update(k(email, run.id), (cur) => {
      if (cur && cur.ownerEmail !== email) return cur;
      created = !cur;
      return { ownerEmail: email, id: run.id, flowId: run.flowId, startedAt: run.startedAt, status: run.status, run };
    });
    if (steps) await this.steps.set(k(email, run.id), { ownerEmail: email, runId: run.id, steps });
    if (created) await this.prune(email);
    return { created };
  }

  async getRun(email: string, id: string): Promise<{ run: Record<string, unknown>; steps: unknown[] } | null> {
    const r = await this.runs.get(k(email, id));
    if (!r || r.ownerEmail !== email) return null;
    const s = await this.steps.get(k(email, id));
    return { run: r.run, steps: s && s.ownerEmail === email ? s.steps : [] };
  }

  /** Newest first. `before` is the opaque cursor from the previous page. */
  async listRuns(email: string, o: { flowId?: string; limit?: number; before?: string } = {}): Promise<{ runs: Record<string, unknown>[]; next: string | null }> {
    const limit = Math.min(Math.max(o.limit ?? 50, 1), this.limits.maxPageSize);
    const filter: Record<string, unknown> = { ownerEmail: email };
    if (o.flowId) filter.flowId = o.flowId;
    const all = (await this.runs.all(filter)).map((r) => r.value).filter((r) => r.ownerEmail === email).sort(byNewest);
    let start = 0;
    if (o.before) {
      const [at, id] = decodeCursor(o.before);
      start = all.findIndex((r) => r.startedAt < at || (r.startedAt === at && r.id < id));
      if (start < 0) start = all.length;
    }
    const page = all.slice(start, start + limit);
    const last = page[page.length - 1];
    return { runs: page.map((r) => r.run), next: start + limit < all.length && last ? encodeCursor(last.startedAt, last.id) : null };
  }

  async deleteRun(email: string, id: string): Promise<boolean> {
    const r = await this.runs.get(k(email, id));
    if (!r || r.ownerEmail !== email) return false;
    await this.steps.remove(k(email, id));
    return this.runs.remove(k(email, id));
  }

  private async prune(email: string) {
    const all = (await this.runs.all({ ownerEmail: email })).map((r) => r.value).sort(byNewest);
    for (const r of all.slice(this.limits.maxRunsPerUser)) {
      await this.steps.remove(k(email, r.id));
      await this.runs.remove(k(email, r.id));
    }
  }
}

const byNewest = (a: RunDoc, b: RunDoc) => (b.startedAt === a.startedAt ? b.id.localeCompare(a.id) : b.startedAt.localeCompare(a.startedAt));
const encodeCursor = (at: string, id: string) => Buffer.from(JSON.stringify([at, id])).toString("base64url");
function decodeCursor(c: string): [string, string] {
  try {
    const v = JSON.parse(Buffer.from(c, "base64url").toString("utf-8"));
    if (Array.isArray(v) && typeof v[0] === "string" && typeof v[1] === "string") return [v[0], v[1]];
  } catch { /* fall through */ }
  return ["", ""];
}
function capVersions(v: FlowVersionDoc[], max: number) {
  return v.length > max ? v.slice(v.length - max) : v;
}
