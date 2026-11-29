/**
 * Background sync between the local flow/run cache and /api/flows. Debounced after local edits,
 * retried on `online` and on a slow interval while changes are pending. Framework-free.
 */
import type { SyncedRunStore } from "../../flow/stores";
import type { FlowLibrary, SyncResult } from "./flowLibrary";
import type { FlowsApi } from "./flowsApi";

export type SyncState = "idle" | "syncing" | "offline" | "error";
export interface SyncStatus { state: SyncState; pending: number; lastSyncedAt: string | null; error: string | null }

export interface FlowSyncOptions {
  library: FlowLibrary;
  api: FlowsApi;
  runs?: SyncedRunStore | null;
  debounceMs?: number;
  retryMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  now?: () => string;
}

export class FlowSync {
  private timer: unknown = null;
  private status: SyncStatus = { state: "idle", pending: 0, lastSyncedAt: null, error: null };
  private listeners = new Set<(s: SyncStatus) => void>();
  private unsub: (() => void) | null = null;
  private busy = false;
  private o: Required<Omit<FlowSyncOptions, "runs">> & { runs?: SyncedRunStore | null };

  constructor(opts: FlowSyncOptions) {
    this.o = {
      debounceMs: 1500, retryMs: 60_000, setTimer: (f, ms) => setTimeout(f, ms), clearTimer: (h) => clearTimeout(h as any),
      now: () => new Date().toISOString(), ...opts,
    };
  }

  getStatus(): SyncStatus { return { ...this.status, pending: this.pending() }; }
  onStatus(fn: (s: SyncStatus) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private pending() { return this.o.library.pendingCount() + (this.o.runs?.pendingCount() ?? 0); }
  private set(p: Partial<SyncStatus>) {
    this.status = { ...this.status, ...p };
    const s = this.getStatus();
    this.listeners.forEach((l) => l(s));
  }

  private onOnline = () => { void this.syncNow(); };

  start() {
    this.unsub = this.o.library.subscribe(() => { if (!this.busy && this.o.library.pendingCount() > 0) this.schedule(this.o.debounceMs); });
    if (typeof window !== "undefined") window.addEventListener("online", this.onOnline);
    void this.syncNow();
    return () => this.stop();
  }
  stop() {
    this.unsub?.();
    this.unsub = null;
    if (typeof window !== "undefined") window.removeEventListener("online", this.onOnline);
    if (this.timer) this.o.clearTimer(this.timer);
    this.timer = null;
  }

  schedule(ms: number) {
    if (this.timer) this.o.clearTimer(this.timer);
    this.timer = this.o.setTimer(() => { this.timer = null; void this.syncNow(); }, ms);
  }

  async syncNow(): Promise<SyncResult> {
    this.busy = true;
    this.set({ state: "syncing" });
    let r: SyncResult;
    try {
      r = await this.o.library.sync(this.o.api);
      if (r.ok && this.o.runs) {
        const pushed = await this.o.runs.flush();
        if (pushed) await this.o.runs.pull();
        else r = { ...r, ok: false, offline: true, error: "run history not uploaded" };
      }
    } finally {
      this.busy = false;
    }
    if (r.ok) this.set({ state: "idle", lastSyncedAt: this.o.now(), error: null });
    else {
      this.set({ state: r.offline ? "offline" : "error", error: r.error ?? null });
      this.schedule(this.o.retryMs);
    }
    if (r.ok && this.pending() > 0) this.schedule(this.o.debounceMs);
    return r;
  }
}
