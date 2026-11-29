/**
 * Account-synced preferences (client side of server/preferences.ts).
 *
 * Synced fields: onboarding record, Aura mode, light/dark theme, feature flags (`aura-flag-*`) and smart
 * folders. Local storage stays the source the UI reads; this module mirrors it to the account:
 *  - On sign-in: GET the server record, merge with local (newer wins per field), apply the result locally.
 *  - Local changes (events, plus a light poll for writers that do not emit events) are queued per field in
 *    `aura-prefs-sync-<email>` and PUT debounced. The queue survives reloads and offline periods and is
 *    flushed on `online`.
 *  - Signed out: nothing runs.
 *
 * Merge rule per field: a queued local change is pushed unless the server copy changed since our last
 * sync AND its server timestamp is newer than the local change; otherwise the server value is applied.
 * A field only the local device has is pushed (first sync of an existing local-only setup).
 */
import { onboardingKey, parseOnboarding, type OnboardingRecord } from "../auth/guards";
import { ONBOARDING_EVENT } from "../auth/onboarding";
import { safeStorage } from "../auth/storage";
import { parseFlag, writeFlag } from "../flags";
import { loadSmartFolders, parseSmartFolders, saveSmartFolders, SMART_FOLDERS_EVENT, type SmartFolder } from "../smartFolders/store";
import {
  getAuraMode,
  getThemePreference,
  isAuraModeId,
  onAppearanceChange,
  setAuraMode,
  setThemePreference,
  type AuraModeId,
  type ThemePreference,
} from "../../ui/theme";
import { fetchServerPreferences, putServerPreferences, storeOnboardingLocally, type FetchResult, type ServerPreferences } from "./remote";

export const FLAG_PREFIX = "aura-flag-";
const FLAG_EVENT = "aura-flag-change";

export interface LocalPreferences {
  onboarding?: OnboardingRecord;
  auraMode?: AuraModeId;
  theme?: ThemePreference;
  flags?: Record<string, boolean>;
  smartFolders?: SmartFolder[];
}
export type PrefField = keyof LocalPreferences;
export const PREF_FIELDS: PrefField[] = ["onboarding", "auraMode", "theme", "flags", "smartFolders"];

export interface SyncState {
  /** `updatedAt` of the server record we last merged (server clock). */
  lastServerAt: number;
  /** Local changes not yet acknowledged by the server: field -> local change time (client clock, ms). */
  pending: Partial<Record<PrefField, number>>;
  /** Serialised value of each field as of the last sync/apply, used to detect local edits. */
  snapshot: Partial<Record<PrefField, string>>;
}

export const syncStateKey = (email: string) => `aura-prefs-sync-${email}`;
const emptyState = (): SyncState => ({ lastServerAt: 0, pending: {}, snapshot: {} });

export function parseSyncState(raw: string | null): SyncState {
  if (!raw) return emptyState();
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return emptyState();
    const pending: SyncState["pending"] = {};
    const snapshot: SyncState["snapshot"] = {};
    for (const f of PREF_FIELDS) {
      if (typeof v.pending?.[f] === "number") pending[f] = v.pending[f];
      if (typeof v.snapshot?.[f] === "string") snapshot[f] = v.snapshot[f];
    }
    return { lastServerAt: typeof v.lastServerAt === "number" ? v.lastServerAt : 0, pending, snapshot };
  } catch {
    return emptyState();
  }
}

/** Key-value store with key enumeration (flags are discovered by prefix). */
export interface PrefStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  keys(): string[];
}

export const browserPrefStore: PrefStore = {
  getItem: (k) => safeStorage.getItem(k),
  setItem: (k, v) => safeStorage.setItem(k, v),
  keys() {
    try {
      const out: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) out.push(k);
      }
      return out;
    } catch {
      return [];
    }
  },
};

const sortKeys = (o: Record<string, boolean>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/** Serialises one field canonically (undefined = field absent). */
export function serializeField(f: PrefField, v: LocalPreferences[PrefField]): string | undefined {
  if (v === undefined) return undefined;
  if (f === "flags") return JSON.stringify(sortKeys(v as Record<string, boolean>));
  return JSON.stringify(v);
}

/** Reads the current local preferences. Aura mode and theme always have a value (their defaults). */
export function readLocalPreferences(email: string, store: PrefStore = browserPrefStore): LocalPreferences {
  const out: LocalPreferences = {};
  const onboarding = parseOnboarding(store.getItem(onboardingKey(email)));
  if (onboarding) out.onboarding = onboarding;
  const mode = store.getItem("aura-mode");
  out.auraMode = isAuraModeId(mode) ? mode : "aura";
  const theme = store.getItem("theme");
  out.theme = theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
  const flags: Record<string, boolean> = {};
  for (const k of store.keys()) if (k.startsWith(FLAG_PREFIX)) flags[k] = parseFlag(store.getItem(k));
  if (Object.keys(flags).length) out.flags = flags;
  const sfRaw = store.getItem(`aura-smart-folders-${email}`);
  if (sfRaw !== null) out.smartFolders = parseSmartFolders(sfRaw);
  return out;
}

/** Normalises a server record into the client shape, dropping values this client cannot use. */
export function fromServer(p: ServerPreferences): LocalPreferences {
  const out: LocalPreferences = {};
  if (p.onboarding) {
    const rec = parseOnboarding(JSON.stringify(p.onboarding));
    if (rec) out.onboarding = rec;
  }
  if (isAuraModeId(p.auraMode)) out.auraMode = p.auraMode;
  if (p.theme === "light" || p.theme === "dark" || p.theme === "system") out.theme = p.theme;
  if (p.flags && typeof p.flags === "object") {
    const flags: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(p.flags)) if (typeof v === "boolean" && k.startsWith(FLAG_PREFIX)) flags[k] = v;
    out.flags = flags;
  }
  if (Array.isArray(p.smartFolders)) out.smartFolders = parseSmartFolders(JSON.stringify(p.smartFolders));
  return out;
}

/** Fields whose local value differs from the last synced snapshot. */
export function changedFields(local: LocalPreferences, snapshot: SyncState["snapshot"]): PrefField[] {
  return PREF_FIELDS.filter((f) => {
    const cur = serializeField(f, local[f]);
    return cur !== undefined && cur !== snapshot[f];
  });
}

export interface MergeResult {
  /** Server values to write locally. */
  apply: LocalPreferences;
  /** Local fields to PUT. */
  push: PrefField[];
  /** State after the merge (pending entries the server overrode are dropped). */
  state: SyncState;
}

/** Pure merge of local preferences, the server record and the local sync queue. */
export function mergePreferences(local: LocalPreferences, server: ServerPreferences | null, state: SyncState): MergeResult {
  const remote = server ? fromServer(server) : {};
  const serverAt = server?.updatedAt ?? 0;
  const serverChanged = serverAt > state.lastServerAt;
  const next: SyncState = { lastServerAt: Math.max(state.lastServerAt, serverAt), pending: { ...state.pending }, snapshot: { ...state.snapshot } };
  const apply: LocalPreferences = {};
  const push: PrefField[] = [];

  for (const f of PREF_FIELDS) {
    const l = serializeField(f, local[f]);
    const r = serializeField(f, remote[f]);
    const pendingAt = state.pending[f];
    if (f === "onboarding" && l !== undefined) {
      // Any completed local record is final; only send it when the account has none yet.
      next.snapshot[f] = l;
      if (r === undefined) {
        push.push(f);
        next.pending[f] = pendingAt ?? 0;
      } else delete next.pending[f];
      continue;
    }
    if (pendingAt !== undefined && l !== undefined) {
      if (r !== undefined && serverChanged && serverAt > pendingAt) {
        delete next.pending[f];
        if (r !== l) (apply as Record<string, unknown>)[f] = remote[f];
        next.snapshot[f] = r;
      } else if (r === l) {
        delete next.pending[f];
        next.snapshot[f] = l;
      } else push.push(f);
      continue;
    }
    if (pendingAt !== undefined) delete next.pending[f];
    if (r !== undefined) {
      if (r !== l) (apply as Record<string, unknown>)[f] = remote[f];
      next.snapshot[f] = r;
    } else if (l !== undefined) {
      push.push(f);
      next.pending[f] = next.pending[f] ?? 0;
    }
  }
  return { apply, push, state: next };
}

/** Writes server values into local storage through the owning modules so open UI updates. */
export function applyLocalPreferences(email: string, p: LocalPreferences): void {
  if (p.onboarding) storeOnboardingLocally(email, p.onboarding);
  if (p.auraMode && p.auraMode !== getAuraMode()) setAuraMode(p.auraMode);
  if (p.theme && p.theme !== getThemePreference()) setThemePreference(p.theme);
  if (p.flags) for (const [k, v] of Object.entries(p.flags)) writeFlag(k, v);
  if (p.smartFolders) {
    const cur = JSON.stringify(loadSmartFolders(email));
    if (cur !== JSON.stringify(p.smartFolders)) saveSmartFolders(email, p.smartFolders);
  }
}

// ── Sync engine ─────────────────────────────────────────────────────────────────────────────────

export interface SyncDeps {
  store?: PrefStore;
  now?: () => number;
  fetchPrefs?: (email: string) => Promise<FetchResult>;
  putPrefs?: (patch: LocalPreferences) => Promise<FetchResult>;
  apply?: (email: string, p: LocalPreferences) => void;
  debounceMs?: number;
  pollMs?: number;
  /** Subscribe to local change signals; returns unsubscribe. */
  listen?: (onChange: () => void, onOnline: () => void) => () => void;
}

function browserListen(email: string) {
  return (onChange: () => void, onOnline: () => void) => {
    if (typeof window === "undefined") return () => undefined;
    const offAppearance = onAppearanceChange(onChange);
    const onSmart = (e: Event) => { if ((e as CustomEvent<{ email: string }>).detail?.email === email) onChange(); };
    const onVisibility = () => { if (document.visibilityState === "hidden") onChange(); };
    window.addEventListener(FLAG_EVENT, onChange);
    window.addEventListener(SMART_FOLDERS_EVENT, onSmart);
    window.addEventListener(ONBOARDING_EVENT, onChange);
    window.addEventListener("storage", onChange);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      offAppearance();
      window.removeEventListener(FLAG_EVENT, onChange);
      window.removeEventListener(SMART_FOLDERS_EVENT, onSmart);
      window.removeEventListener(ONBOARDING_EVENT, onChange);
      window.removeEventListener("storage", onChange);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  };
}

export class PreferencesSync {
  private state: SyncState;
  private store: PrefStore;
  private now: () => number;
  private pulled = false;
  private applying = false;
  private stopped = false;
  private pushing: Promise<void> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private poll: ReturnType<typeof setInterval> | null = null;
  private retryAt = 0;
  private failures = 0;
  private unlisten: () => void = () => undefined;

  constructor(readonly email: string, private deps: SyncDeps = {}) {
    this.store = deps.store ?? browserPrefStore;
    this.now = deps.now ?? Date.now;
    this.state = parseSyncState(this.store.getItem(syncStateKey(email)));
    // First run for this account on this device: today's local values (often just defaults) are the
    // baseline, not edits, so they never override the account's values. Later edits are queued.
    const local = readLocalPreferences(email, this.store);
    for (const f of PREF_FIELDS) if (this.state.snapshot[f] === undefined && local[f] !== undefined) this.state.snapshot[f] = serializeField(f, local[f]);
  }

  start(): void {
    const listen = this.deps.listen ?? browserListen(this.email);
    this.unlisten = listen(() => this.detect(), () => this.kick(true));
    this.poll = setInterval(() => this.kick(false), this.deps.pollMs ?? 5000);
    void this.pull();
  }

  stop(): void {
    this.stopped = true;
    this.unlisten();
    if (this.debounce) clearTimeout(this.debounce);
    if (this.poll) clearInterval(this.poll);
  }

  /** Snapshot of the queue, for tests and diagnostics. */
  get syncState(): SyncState {
    return structuredClone(this.state);
  }

  private save() {
    this.store.setItem(syncStateKey(this.email), JSON.stringify(this.state));
  }

  /** Records local edits into the queue and schedules a push. */
  detect(): void {
    if (this.applying || this.stopped) return;
    const local = readLocalPreferences(this.email, this.store);
    const changed = changedFields(local, this.state.snapshot);
    if (!changed.length) return;
    const t = this.now();
    for (const f of changed) {
      this.state.pending[f] = t;
      this.state.snapshot[f] = serializeField(f, local[f]);
    }
    this.save();
    this.schedulePush();
  }

  private kick(force: boolean) {
    this.detect();
    if (this.stopped) return;
    if (!force && this.now() < this.retryAt) return;
    if (!this.pulled) void this.pull();
    else if (Object.keys(this.state.pending).length) void this.flush();
  }

  private schedulePush() {
    if (!this.pulled) return; // the first pull merges and pushes the queue
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.flush(), this.deps.debounceMs ?? 1500);
  }

  private fail(r: Extract<FetchResult, { ok: false }>) {
    this.failures++;
    this.retryAt = r.retryable ? this.now() + Math.min(60_000, 2000 * 2 ** Math.min(this.failures, 5)) : Number.POSITIVE_INFINITY;
  }

  private applyServer(server: ServerPreferences | null): PrefField[] {
    const local = readLocalPreferences(this.email, this.store);
    const m = mergePreferences(local, server, this.state);
    this.state = m.state;
    if (Object.keys(m.apply).length) {
      this.applying = true;
      try {
        (this.deps.apply ?? applyLocalPreferences)(this.email, m.apply);
      } finally {
        this.applying = false;
      }
    }
    // Snapshot what is now local so applied values are not echoed back as edits.
    const after = readLocalPreferences(this.email, this.store);
    for (const f of PREF_FIELDS) if (this.state.pending[f] === undefined && after[f] !== undefined) this.state.snapshot[f] = serializeField(f, after[f]);
    this.save();
    return m.push;
  }

  async pull(): Promise<void> {
    if (this.stopped) return;
    const r = await (this.deps.fetchPrefs ?? fetchServerPreferences)(this.email);
    if (this.stopped) return;
    if (r.ok === false) return this.fail(r);
    this.failures = 0;
    this.retryAt = 0;
    const push = this.applyServer(r.preferences);
    this.pulled = true;
    for (const f of push) this.state.pending[f] = this.state.pending[f] ?? this.now();
    this.save();
    if (push.length) await this.flush();
  }

  /** PUT every queued field now (one request in flight at a time). */
  async flush(): Promise<void> {
    if (this.pushing) return this.pushing;
    this.pushing = this.doFlush().finally(() => {
      this.pushing = null;
    });
    return this.pushing;
  }

  private async doFlush(): Promise<void> {
    if (this.stopped || !this.pulled) return;
    const fields = Object.keys(this.state.pending) as PrefField[];
    if (!fields.length) return;
    const local = readLocalPreferences(this.email, this.store);
    const patch: LocalPreferences = {};
    const sent: Partial<Record<PrefField, number>> = {};
    for (const f of fields) {
      if (local[f] === undefined) {
        delete this.state.pending[f];
        continue;
      }
      (patch as Record<string, unknown>)[f] = local[f];
      sent[f] = this.state.pending[f];
    }
    if (!Object.keys(patch).length) return this.save();
    const r = await (this.deps.putPrefs ?? putServerPreferences)(patch);
    if (this.stopped) return;
    if (r.ok === false) {
      if (r.status === 400 || r.status === 413) {
        // The server will never accept this value: drop it rather than retrying forever.
        console.warn("Preferences rejected by the server; keeping them on this device only.", r.status);
        for (const f of Object.keys(sent) as PrefField[]) if (this.state.pending[f] === sent[f]) delete this.state.pending[f];
        this.save();
        return;
      }
      return this.fail(r);
    }
    this.failures = 0;
    this.retryAt = 0;
    // Acknowledge what we sent unless it was edited again meanwhile.
    for (const f of Object.keys(sent) as PrefField[]) if (this.state.pending[f] === sent[f]) delete this.state.pending[f];
    if (r.preferences) this.applyServer(r.preferences);
    if (Object.keys(this.state.pending).length) this.schedulePush();
  }
}

// One engine per signed-in account, shared by every caller.
let active: { sync: PreferencesSync; refs: number } | null = null;

/** Starts syncing for `email` (idempotent, ref-counted). Returns a stop function. */
export function startPreferencesSync(email: string, deps?: SyncDeps): () => void {
  if (active && active.sync.email !== email) {
    active.sync.stop();
    active = null;
  }
  if (!active) {
    const sync = new PreferencesSync(email, deps);
    active = { sync, refs: 0 };
    sync.start();
  }
  const mine = active;
  mine.refs++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    mine.refs--;
    if (mine.refs <= 0 && active === mine) {
      mine.sync.stop();
      active = null;
    }
  };
}

/** Push queued changes now (e.g. right after onboarding). No-op when signed out. */
export function flushPreferences(): Promise<void> {
  if (!active) return Promise.resolve();
  active.sync.detect();
  return active.sync.flush();
}
