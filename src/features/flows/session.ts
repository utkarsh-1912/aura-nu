/**
 * One flow library, run store, server sync and MCP manager per signed-in user per tab. Workflow Studio
 * and the background trigger hook share these so they never overwrite each other's local cache.
 */
import { apiFetch } from "../../lib/apiClient";
import { SyncedRunStore } from "../../flow/stores";
import { FlowLibrary } from "./flowLibrary";
import { createFlowsApi, type FlowsApi } from "./flowsApi";
import { FlowSync } from "./flowSync";
import { getMcpManager, type McpServerManager } from "./mcpServers";
import { MAX_LOCAL_RUNS, runsKey } from "./services";

export interface FlowSession {
  email: string;
  library: FlowLibrary;
  api: FlowsApi;
  runs: SyncedRunStore;
  sync: FlowSync;
  mcp: McpServerManager;
  /** Starts background sync once; safe to call from several components. */
  ensureStarted(): void;
}

const sessions = new Map<string, FlowSession>();

export function getFlowSession(email: string): FlowSession {
  let s = sessions.get(email);
  if (s) return s;
  const api = createFlowsApi(apiFetch);
  const library = new FlowLibrary(localStorage, email);
  const runs = new SyncedRunStore(runsKey(email), MAX_LOCAL_RUNS, api);
  const sync = new FlowSync({ library, api, runs });
  let started = false;
  s = {
    email, library, api, runs, sync, mcp: getMcpManager(email),
    ensureStarted() { if (!started) { started = true; sync.start(); } },
  };
  sessions.set(email, s);
  return s;
}

/** Last schedule fire per flow on this device (drives catch-up on next open). */
export const schedKey = (email: string) => `aura-flow-sched-${email}`;
export function readScheduleFires(storage: Pick<Storage, "getItem">, email: string): Record<string, number> {
  try { const d = JSON.parse(storage.getItem(schedKey(email)) ?? "{}"); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}
export function writeScheduleFire(storage: Pick<Storage, "getItem" | "setItem">, email: string, flowId: string, at: number | null) {
  const d = readScheduleFires(storage, email);
  if (at === null) delete d[flowId]; else d[flowId] = at;
  try { storage.setItem(schedKey(email), JSON.stringify(d)); } catch { /* quota */ }
}
