/**
 * Per-user flow library. The local copy (`aura-flows-<email>`) is a cache that keeps working offline;
 * `sync(api)` pushes local changes to /api/flows (optimistic concurrency on `rev`) and pulls the
 * server copy. Flows created before the server existed have no `rev` and are uploaded once.
 */
import type { FlowGraph } from "../../flow/types";
import { FlowsApiError, type FlowsApi, type RemoteFlow } from "./flowsApi";

export const MAX_VERSIONS = 20;

export interface FlowVersion { version: number; savedAt: string; label?: string; graph: FlowGraph }
export interface StoredFlow {
  id: string;
  enabled: boolean;
  graph: FlowGraph;
  versions: FlowVersion[];
  createdAt: string;
  updatedAt: string;
  /** Server revision this copy is based on; absent = never uploaded. */
  rev?: number;
  /** Highest version number the server already holds (only newer versions are uploaded). */
  remoteMaxVersion?: number;
}
export interface SyncResult { ok: boolean; offline?: boolean; pushed: number; pulled: number; conflicts: string[]; error?: string }
type StorageLike = Pick<Storage, "getItem" | "setItem">;

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
export const flowsKey = (email: string) => `aura-flows-${email}`;
export const killSwitchKey = (email: string) => `aura-flows-killswitch-${email}`;

export class FlowLibrary {
  private flows: StoredFlow[] = [];
  private dirty = new Set<string>();
  private deleted = new Set<string>();
  private syncing: Promise<SyncResult> | null = null;
  private listeners = new Set<() => void>();

  constructor(private storage: StorageLike, readonly email: string, private now: () => string = () => new Date().toISOString()) {
    this.reload();
  }

  reload() {
    try {
      const raw = this.storage.getItem(flowsKey(this.email));
      const d = raw ? JSON.parse(raw) : null;
      this.flows = d && d.v === 1 && Array.isArray(d.flows) ? d.flows : [];
      this.dirty = new Set(Array.isArray(d?.sync?.dirty) ? d.sync.dirty : []);
      this.deleted = new Set(Array.isArray(d?.sync?.deleted) ? d.sync.deleted : []);
      // Flows from before server sync have no rev: they are pending uploads (one-time migration).
      for (const f of this.flows) if (f.rev === undefined) this.dirty.add(f.id);
    } catch { this.flows = []; }
  }
  private persist(changedId?: string) {
    if (changedId) this.dirty.add(changedId);
    try {
      this.storage.setItem(flowsKey(this.email), JSON.stringify({ v: 1, flows: this.flows, sync: { dirty: [...this.dirty], deleted: [...this.deleted] } }));
    } catch { /* quota */ }
    this.listeners.forEach((l) => l());
  }
  /** Local changes not yet on the server. */
  pendingCount(): number { return this.dirty.size + this.deleted.size; }
  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  list(): StoredFlow[] { return this.flows.map(clone); }
  get(id: string): StoredFlow | undefined { const f = this.flows.find((x) => x.id === id); return f ? clone(f) : undefined; }
  isKilled(): boolean { try { return this.storage.getItem(killSwitchKey(this.email)) === "1"; } catch { return false; } }
  setKilled(on: boolean) { try { this.storage.setItem(killSwitchKey(this.email), on ? "1" : "0"); } catch { /* ignore */ } this.listeners.forEach((l) => l()); }

  private uniqueId(base: string) {
    let id = base, i = 2;
    while (this.flows.some((f) => f.id === id)) id = `${base}_${i++}`;
    return id;
  }

  /** Adds a flow (id made unique). Starts disabled so nothing runs automatically until the user opts in. */
  create(graph: FlowGraph): StoredFlow {
    const g = clone(graph);
    g.id = this.uniqueId(g.id);
    const ts = this.now();
    const f: StoredFlow = { id: g.id, enabled: false, graph: g, versions: [], createdAt: ts, updatedAt: ts };
    this.flows.push(f);
    this.persist(f.id);
    return clone(f);
  }

  /** Autosave of the working copy: no version bump. */
  saveDraft(id: string, graph: FlowGraph) {
    const f = this.flows.find((x) => x.id === id);
    if (!f) return;
    f.graph = { ...clone(graph), id, version: f.graph.version };
    f.updatedAt = this.now();
    this.persist(id);
  }

  /** Snapshots the current graph into history and bumps the version. */
  commitVersion(id: string, label?: string): StoredFlow | undefined {
    const f = this.flows.find((x) => x.id === id);
    if (!f) return;
    f.versions.push({ version: f.graph.version, savedAt: this.now(), label, graph: clone(f.graph) });
    if (f.versions.length > MAX_VERSIONS) f.versions.splice(0, f.versions.length - MAX_VERSIONS);
    f.graph.version += 1;
    f.updatedAt = this.now();
    this.persist(id);
    return clone(f);
  }

  /** Restores an old version as a NEW version (history is never rewritten). */
  restore(id: string, version: number): StoredFlow | undefined {
    const f = this.flows.find((x) => x.id === id);
    const v = f?.versions.find((x) => x.version === version);
    if (!f || !v) return;
    const keepEnabled = f.enabled;
    this.commitVersion(id, `before rollback to v${version}`);
    f.graph = { ...clone(v.graph), id, version: f.graph.version };
    f.enabled = keepEnabled;
    this.persist(id);
    return clone(f);
  }

  rename(id: string, name: string) {
    const f = this.flows.find((x) => x.id === id);
    if (!f || !name.trim()) return;
    f.graph.name = name.trim();
    f.updatedAt = this.now();
    this.persist(id);
  }
  duplicate(id: string): StoredFlow | undefined {
    const f = this.flows.find((x) => x.id === id);
    if (!f) return;
    const g = clone(f.graph);
    g.name = `${g.name} (copy)`;
    g.version = 1;
    g.id = this.uniqueId(`${id}_copy`);
    return this.create(g);
  }
  remove(id: string) {
    const f = this.flows.find((x) => x.id === id);
    this.flows = this.flows.filter((x) => x.id !== id);
    this.dirty.delete(id);
    if (f?.rev !== undefined) this.deleted.add(id);
    this.persist();
  }
  setEnabled(id: string, on: boolean) {
    const f = this.flows.find((x) => x.id === id);
    if (!f) return;
    f.enabled = on;
    f.updatedAt = this.now();
    this.persist(id);
  }
  /** One sync at a time; concurrent callers share the same promise. */
  sync(api: FlowsApi): Promise<SyncResult> {
    this.syncing ??= this.doSync(api).finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private adopt(r: RemoteFlow): StoredFlow {
    const versions = r.versions ?? [];
    return {
      id: r.id, enabled: r.enabled, graph: r.graph, versions, createdAt: r.createdAt, updatedAt: r.updatedAt,
      rev: r.rev, remoteMaxVersion: Math.max(0, ...versions.map((v) => v.version)),
    };
  }
  private replace(id: string, next: StoredFlow) {
    const i = this.flows.findIndex((x) => x.id === id);
    if (i >= 0) this.flows[i] = next; else this.flows.push(next);
  }
  private renamedCopy(f: StoredFlow, nid: string, name?: string): StoredFlow {
    return {
      ...clone(f), id: nid, rev: undefined, remoteMaxVersion: undefined,
      graph: { ...clone(f.graph), id: nid, ...(name ? { name } : {}) },
      versions: f.versions.map((v) => ({ ...clone(v), graph: { ...clone(v.graph), id: nid } })),
    };
  }

  private async pushOne(api: FlowsApi, id: string, res: SyncResult) {
    const f = this.flows.find((x) => x.id === id);
    if (!f) return;
    const sent = JSON.stringify([f.graph, f.enabled, f.versions]);
    let remote: RemoteFlow;
    if (f.rev === undefined) {
      try { remote = await api.createFlow(f.graph, f.enabled, f.versions); }
      catch (e) {
        if (!(e instanceof FlowsApiError && e.code === "flow_exists")) throw e;
        // Same id already on the server (made on another device): keep this copy under a new id.
        const nid = this.uniqueId(`${id}_local`);
        this.flows = this.flows.filter((x) => x.id !== id);
        this.flows.push(this.renamedCopy(f, nid));
        this.dirty.add(nid);
        res.conflicts.push(id);
        return;
      }
    } else {
      const newVersions = f.versions.filter((v) => v.version > (f.remoteMaxVersion ?? 0));
      try { remote = await api.updateFlow(id, f.rev, { graph: f.graph, enabled: f.enabled, newVersions }); }
      catch (e) {
        if (e instanceof FlowsApiError && e.code === "rev_conflict" && e.body?.flow) {
          // Server wins; local edits are kept as a separate, disabled "conflicted copy".
          const server = this.adopt(e.body.flow as RemoteFlow);
          const cur = this.flows.find((x) => x.id === id) ?? f;
          if (JSON.stringify(cur.graph) !== JSON.stringify(server.graph)) {
            const nid = this.uniqueId(`${id}_conflict`);
            this.flows.push({ ...this.renamedCopy(cur, nid, `${cur.graph.name} (conflicted copy)`), enabled: false, versions: [] });
            this.dirty.add(nid);
          }
          this.replace(id, server);
          res.conflicts.push(id);
          return;
        }
        if (e instanceof FlowsApiError && e.status === 404 && e.code !== "route_missing") {
          remote = await api.createFlow(f.graph, f.enabled, f.versions); // deleted elsewhere but edited here
        } else throw e;
      }
    }
    const cur = this.flows.find((x) => x.id === id);
    if (cur) {
      cur.rev = remote.rev;
      cur.remoteMaxVersion = Math.max(0, ...(remote.versions ?? []).map((v) => v.version));
      // Edited again while the request was in flight: push again next time.
      if (JSON.stringify([cur.graph, cur.enabled, cur.versions]) !== sent) this.dirty.add(id);
    }
    res.pushed++;
  }

  private async doSync(api: FlowsApi): Promise<SyncResult> {
    const res: SyncResult = { ok: true, pushed: 0, pulled: 0, conflicts: [] };
    // Pick up writes made by other library instances (another tab, Agent Studio's "Convert to workflow").
    this.reload();
    try {
      for (const id of [...this.deleted]) {
        await api.deleteFlow(id);
        this.deleted.delete(id);
        res.pushed++;
      }
      for (const id of [...this.dirty]) {
        this.dirty.delete(id);
        try { await this.pushOne(api, id, res); }
        catch (e) { this.dirty.add(id); throw e; }
      }
      const remote = await api.listFlows();
      const ids = new Set(remote.map((r) => r.id));
      for (const r of remote) {
        if (this.dirty.has(r.id) || this.deleted.has(r.id)) continue;
        const cur = this.flows.find((x) => x.id === r.id);
        if (!cur || cur.rev !== r.rev) { this.replace(r.id, this.adopt(r)); res.pulled++; }
      }
      // Synced before but gone from the server: deleted on another device.
      this.flows = this.flows.filter((f) => f.rev === undefined || ids.has(f.id) || this.dirty.has(f.id));
      this.persist();
      return res;
    } catch (e) {
      this.persist();
      return { ...res, ok: false, offline: e instanceof FlowsApiError ? e.offline : true, error: (e as Error).message };
    }
  }


  /** Used by subflow nodes. */
  resolveFlow = async (flowId: string): Promise<FlowGraph | null> => this.get(flowId)?.graph ?? null;
}
