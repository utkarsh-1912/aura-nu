/** Typed client for /api/flows (server/flowsRoutes.ts). `fetchFn` is apiFetch in the app, a stub in tests. */
import type { FlowGraph, RunRecord, StepRecord } from "../../flow/types";
import type { FlowVersion } from "./flowLibrary";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export interface RemoteFlow {
  id: string;
  rev: number;
  enabled: boolean;
  graph: FlowGraph;
  versions: FlowVersion[];
  createdAt: string;
  updatedAt: string;
}

export class FlowsApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body: any = null) {
    super(`${code} (${status})`);
    this.name = "FlowsApiError";
  }
  /** Network failure, signed out, or server unavailable: keep the local copy and retry later. */
  get offline() { return this.status === 0 || this.status === 401 || this.status >= 500 || (this.status === 404 && this.code === "route_missing"); }
}

export interface FlowsApi {
  listFlows(): Promise<RemoteFlow[]>;
  createFlow(graph: FlowGraph, enabled: boolean, versions: FlowVersion[]): Promise<RemoteFlow>;
  updateFlow(id: string, baseRev: number, patch: { graph?: FlowGraph; enabled?: boolean; newVersions?: FlowVersion[] }): Promise<RemoteFlow>;
  deleteFlow(id: string): Promise<void>;
  putRun(run: RunRecord, steps?: StepRecord[]): Promise<void>;
  listRuns(o?: { flowId?: string; limit?: number; before?: string }): Promise<{ runs: RunRecord[]; next: string | null }>;
  getRun(id: string): Promise<{ run: RunRecord; steps: StepRecord[] } | null>;
}

export function createFlowsApi(fetchFn: FetchFn, base = "/api/flows"): FlowsApi {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new FlowsApiError(0, "network");
    }
    let data: any = null;
    const text = await res.text().catch(() => "");
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    // An HTML SPA fallback (route not mounted) is treated as "server has no flows API yet".
    if (!res.ok || data === null && text) throw new FlowsApiError(res.ok ? 404 : res.status, data?.error ?? (res.ok ? "route_missing" : "http_error"), data);
    return data as T;
  }
  const enc = encodeURIComponent;
  return {
    listFlows: async () => (await call<{ flows: RemoteFlow[] }>("GET", "")).flows,
    createFlow: async (graph, enabled, versions) => (await call<{ flow: RemoteFlow }>("POST", "", { graph, enabled, versions })).flow,
    updateFlow: async (id, baseRev, patch) => (await call<{ flow: RemoteFlow }>("PUT", `/${enc(id)}`, { baseRev, ...patch })).flow,
    deleteFlow: async (id) => {
      try { await call("DELETE", `/${enc(id)}`); } catch (e) { if (!(e instanceof FlowsApiError && e.status === 404 && e.code !== "route_missing")) throw e; }
    },
    putRun: async (run, steps) => { await call("PUT", `/runs/${enc(run.id)}`, { run, steps }); },
    listRuns: async (o = {}) => {
      const q = new URLSearchParams();
      if (o.flowId) q.set("flowId", o.flowId);
      if (o.limit) q.set("limit", String(o.limit));
      if (o.before) q.set("before", o.before);
      const s = q.toString();
      return call("GET", `/runs${s ? `?${s}` : ""}`);
    },
    getRun: async (id) => {
      try { return await call("GET", `/runs/${enc(id)}`); } catch (e) { if (e instanceof FlowsApiError && e.status === 404 && e.code !== "route_missing") return null; throw e; }
    },
  };
}
