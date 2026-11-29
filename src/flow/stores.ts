import type { RunRecord, RunStore, StepRecord } from "./types";

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

/** In-memory RunStore. Values are JSON-cloned so it behaves like a real persistent store. */
export class MemoryRunStore implements RunStore {
  protected runs = new Map<string, RunRecord>();
  protected steps = new Map<string, Map<string, StepRecord>>();

  protected async changed(): Promise<void> {}

  async createRun(run: RunRecord) {
    this.runs.set(run.id, clone(run));
    this.steps.set(run.id, new Map());
    await this.changed();
  }
  async getRun(id: string) {
    const r = this.runs.get(id);
    return r ? clone(r) : null;
  }
  async updateRun(id: string, patch: Partial<RunRecord>) {
    const cur = this.runs.get(id);
    if (!cur) throw new Error(`run not found: ${id}`);
    const next = { ...cur, ...clone(patch), updatedAt: new Date().toISOString() } as RunRecord;
    this.runs.set(id, next);
    await this.changed();
    return clone(next);
  }
  async putStep(step: StepRecord) {
    const m = this.steps.get(step.runId);
    if (!m) throw new Error(`run not found: ${step.runId}`);
    m.set(step.key, clone(step));
    await this.changed();
  }
  async getSteps(runId: string) {
    return [...(this.steps.get(runId)?.values() ?? [])].sort((a, b) => a.seq - b.seq).map(clone);
  }
  async listRuns(flowId?: string) {
    return [...this.runs.values()]
      .filter((r) => !flowId || r.flowId === flowId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .map(clone);
  }
}

/** Browser persistence (best-effort; keeps the newest runs only). */
export class LocalStorageRunStore extends MemoryRunStore {
  constructor(private storageKey = "aura.flow.runs.v1", private maxRuns = 30) {
    super();
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(storageKey) : null;
      if (raw) {
        const data = JSON.parse(raw) as { runs: RunRecord[]; steps: StepRecord[] };
        for (const r of data.runs) { this.runs.set(r.id, r); this.steps.set(r.id, new Map()); }
        for (const s of data.steps) this.steps.get(s.runId)?.set(s.key, s);
      }
    } catch { /* corrupt or unavailable storage: start empty */ }
  }

  protected async changed() {
    try {
      const keep = [...this.runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, this.maxRuns);
      const ids = new Set(keep.map((r) => r.id));
      for (const id of [...this.runs.keys()]) if (!ids.has(id)) { this.runs.delete(id); this.steps.delete(id); }
      const steps = keep.flatMap((r) => [...(this.steps.get(r.id)?.values() ?? [])]);
      localStorage.setItem(this.storageKey, JSON.stringify({ runs: keep, steps }));
    } catch { /* quota / private mode: in-memory only */ }
  }
}

/** Server side of run history (implemented over /api/flows/runs by src/features/flows/flowsApi.ts). */
export interface RemoteRunSink {
  putRun(run: RunRecord, steps?: StepRecord[]): Promise<void>;
  listRuns(o?: { flowId?: string; limit?: number; before?: string }): Promise<{ runs: RunRecord[]; next: string | null }>;
  getRun(id: string): Promise<{ run: RunRecord; steps: StepRecord[] } | null>;
}

export interface SyncedRunStoreOptions {
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  onError?: (e: unknown) => void;
}

/**
 * Local-first run store: every change lands in localStorage immediately, then is pushed to the server
 * (debounced). Runs from other devices are pulled read-only: they show in history but never resume here.
 */
export class SyncedRunStore extends LocalStorageRunStore {
  private dirty = new Set<string>();
  private remoteOnly = new Map<string, RunRecord>();
  private remoteSteps = new Map<string, StepRecord[]>();
  private timer: unknown = null;
  private flushing: Promise<boolean> | null = null;
  private so: Required<Omit<SyncedRunStoreOptions, "onError">> & Pick<SyncedRunStoreOptions, "onError">;

  constructor(private key: string, maxRuns: number, private remote: RemoteRunSink | null, opts: SyncedRunStoreOptions = {}) {
    super(key, maxRuns);
    this.so = { debounceMs: 1000, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h as any), ...opts };
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(`${key}:dirty`) : null;
      if (raw) for (const id of JSON.parse(raw) as string[]) this.dirty.add(id);
    } catch { /* ignore */ }
  }

  setRemote(remote: RemoteRunSink | null) { this.remote = remote; if (remote && this.dirty.size) this.schedule(); }
  pendingCount() { return this.dirty.size; }

  private saveDirty() {
    try { localStorage.setItem(`${this.key}:dirty`, JSON.stringify([...this.dirty])); } catch { /* ignore */ }
  }
  private mark(id: string) {
    this.dirty.add(id);
    this.saveDirty();
    this.schedule();
  }
  private schedule() {
    if (!this.remote) return;
    if (this.timer) this.so.clearTimer(this.timer);
    this.timer = this.so.setTimer(() => { this.timer = null; void this.flush(); }, this.so.debounceMs);
  }

  override async createRun(run: RunRecord) { await super.createRun(run); this.mark(run.id); }
  override async updateRun(id: string, patch: Partial<RunRecord>) {
    if (!this.runs.has(id) && this.remoteOnly.has(id)) throw new Error("This run was started on another device. Open it there to continue it.");
    const r = await super.updateRun(id, patch);
    this.mark(id);
    return r;
  }
  override async putStep(step: StepRecord) { await super.putStep(step); this.mark(step.runId); }

  /** Pushes pending runs. Returns false when the server could not be reached (kept for the next try). */
  flush(): Promise<boolean> {
    this.flushing ??= (async () => {
      const remote = this.remote;
      if (!remote) return false;
      for (const id of [...this.dirty]) {
        const run = this.runs.get(id);
        if (!run) { this.dirty.delete(id); continue; }
        try {
          this.dirty.delete(id);
          await remote.putRun(clone(run), await super.getSteps(id));
        } catch (e) {
          this.dirty.add(id);
          this.saveDirty();
          this.so.onError?.(e);
          return false;
        }
      }
      this.saveDirty();
      return true;
    })().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  /** Pulls the newest runs from the server so history shows runs from every device. */
  async pull(flowId?: string, limit = 50): Promise<boolean> {
    if (!this.remote) return false;
    try {
      const { runs } = await this.remote.listRuns({ flowId, limit });
      for (const r of runs) if (!this.runs.has(r.id)) this.remoteOnly.set(r.id, r);
      return true;
    } catch (e) { this.so.onError?.(e); return false; }
  }

  /** Runs whose journal lives on this device (the only ones safe to resume after a crash). */
  async listLocalRuns(flowId?: string) { return super.listRuns(flowId); }

  override async listRuns(flowId?: string) {
    const local = await super.listRuns(flowId);
    const ids = new Set(local.map((r) => r.id));
    const extra = [...this.remoteOnly.values()].filter((r) => !ids.has(r.id) && (!flowId || r.flowId === flowId)).map(clone);
    return [...local, ...extra].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }
  override async getRun(id: string) {
    const r = await super.getRun(id);
    if (r) return r;
    const rem = this.remoteOnly.get(id);
    return rem ? clone(rem) : null;
  }
  override async getSteps(runId: string) {
    if (this.runs.has(runId) || !this.remoteOnly.has(runId) || !this.remote) return super.getSteps(runId);
    if (!this.remoteSteps.has(runId)) {
      const got = await this.remote.getRun(runId).catch(() => null);
      if (got) { this.remoteOnly.set(runId, got.run); this.remoteSteps.set(runId, got.steps); }
    }
    return clone(this.remoteSteps.get(runId) ?? []);
  }
}
