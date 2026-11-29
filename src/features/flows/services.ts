/** Wires executor + tools + run store + workspace + AI (+ MCP) for one user. Framework-free (testable). */
import { FlowExecutor, type McpCaller } from "../../flow/executor";
import { LocalStorageRunStore, MemoryRunStore, SyncedRunStore, type RemoteRunSink } from "../../flow/stores";
import { createToolRegistry } from "../../flow/tools";
import type { AiClient, FlowGraph, NoteRef, RunRecord, RunStore, RunTriggerInfo, TriggerInput, WorkspaceApi } from "../../flow/types";
import { createWorkspaceApi, StorageIdempotencyStore, type NoteLike, type WorkspaceBinding, type WriteEvent } from "./workspaceApi";
import type { FlowLibrary } from "./flowLibrary";

export interface FlowRuntimeOptions<N extends NoteLike = NoteLike> {
  email: string;
  storage: Pick<Storage, "getItem" | "setItem">;
  library: FlowLibrary;
  ai: AiClient;
  binding: Omit<WorkspaceBinding<N>, "idempotency" | "flowId">;
  store?: RunStore;
  /** Server run history; when given (and no `store`), runs are cached locally and pushed to it. */
  remoteRuns?: RemoteRunSink | null;
  mcp?: McpCaller;
  onWrite?: (e: WriteEvent) => void;
  aiTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export const runsKey = (email: string) => `aura-flow-runs-${email}`;
export const MAX_LOCAL_RUNS = 50;

export function createFlowRuntime<N extends NoteLike>(o: FlowRuntimeOptions<N>) {
  const store = o.store ?? (o.remoteRuns !== undefined ? new SyncedRunStore(runsKey(o.email), MAX_LOCAL_RUNS, o.remoteRuns) : new LocalStorageRunStore(runsKey(o.email), MAX_LOCAL_RUNS));
  const idem = new StorageIdempotencyStore(o.storage, `aura-flow-idem-${o.email}`);
  const cache = new Map<string, { ex: FlowExecutor; ws: WorkspaceApi }>();
  const tools = createToolRegistry();
  const now = o.now ?? Date.now;

  function executorFor(flowId: string) {
    let c = cache.get(flowId);
    if (!c) {
      const ws = createWorkspaceApi<N>({ ...o.binding, idempotency: idem, flowId, onWrite: (e) => { o.binding.onWrite?.(e); o.onWrite?.(e); } });
      const ex = new FlowExecutor({ store, tools, workspace: ws, ai: o.ai, resolveFlow: o.library.resolveFlow, aiTimeoutMs: o.aiTimeoutMs, sleep: o.sleep, mcp: o.mcp, now: o.now });
      c = { ex, ws };
      cache.set(flowId, c);
    }
    return c.ex;
  }

  return {
    store,
    executorFor,
    start(graph: FlowGraph, input: TriggerInput, opts: { dryRun?: boolean; startedBy?: string; trigger?: RunTriggerInfo } = {}): Promise<RunRecord> {
      return executorFor(graph.id).start(graph, { input, dryRun: opts.dryRun, startedBy: opts.startedBy ?? o.email, trigger: opts.trigger });
    },
    /**
     * Records a trigger fire that did not execute (rate limit, kill switch, loop protection...) so run
     * history has an entry for every fire. Nothing runs and nothing is written.
     */
    async recordSkipped(graph: FlowGraph, info: { trigger: RunTriggerInfo; reason: string; input: TriggerInput }): Promise<RunRecord> {
      const ts = new Date(now()).toISOString();
      const run: RunRecord = {
        id: `run_${now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_skip`,
        flowId: graph.id, flowVersion: graph.version, graph: JSON.parse(JSON.stringify(graph)), status: "cancelled",
        dryRun: false, input: JSON.parse(JSON.stringify(info.input ?? {})), startedBy: `trigger:${info.trigger.kind}`,
        startedAt: ts, updatedAt: ts, endedAt: ts, usage: { steps: 0, tokens: 0, activeMs: 0 },
        error: `Not run: ${info.reason}`, trigger: { ...info.trigger, skipped: info.reason },
      };
      await store.createRun(run);
      return run;
    },
    /** Resume runs left "running" by a crash/reload on THIS device. Safe: writes dedupe on idempotency keys. */
    async recover(): Promise<RunRecord[]> {
      const out: RunRecord[] = [];
      const local = store instanceof SyncedRunStore ? await store.listLocalRuns() : await store.listRuns();
      for (const r of local) if (r.status === "running") out.push(await executorFor(r.flowId).resume(r.id));
      return out;
    },
  };
}

export type FlowRuntime = ReturnType<typeof createFlowRuntime>;
export { MemoryRunStore };
export type { NoteRef };
