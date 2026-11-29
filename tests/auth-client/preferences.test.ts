import { afterEach, describe, expect, it, vi } from "vitest";
import {
  changedFields,
  fromServer,
  mergePreferences,
  parseSyncState,
  PreferencesSync,
  readLocalPreferences,
  serializeField,
  syncStateKey,
  type LocalPreferences,
  type PrefStore,
  type SyncState,
} from "../../src/features/account/preferences";
import { checkRemoteOnboarding, resetRemoteOnboarding, setPreferencesFetcher, type FetchResult, type ServerPreferences } from "../../src/features/account/remote";
import { hasCompletedOnboarding, onboardingKey } from "../../src/features/auth/guards";

const EMAIL = "a@corp.com";
const onboarding = { workspaceName: "Acme", role: "Product", teamSize: "2-10", useCase: "projects", completedAt: "2026-11-01T10:00:00.000Z" };
const sf = { id: "sf1", name: "Pinned", rule: { type: "cond" as const, field: "pinned" as const, op: "is" as const, value: true } };

function memStore(init: Record<string, string> = {}): PrefStore & { m: Map<string, string> } {
  const m = new Map(Object.entries(init));
  return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), keys: () => [...m.keys()] };
}

/** Applies server values straight into the fake store (stands in for setAuraMode / writeFlag / ...). */
const applyTo = (store: ReturnType<typeof memStore>) => (email: string, p: LocalPreferences) => {
  if (p.onboarding && !store.m.has(onboardingKey(email))) store.setItem(onboardingKey(email), JSON.stringify(p.onboarding));
  if (p.auraMode) store.setItem("aura-mode", p.auraMode);
  if (p.theme) store.setItem("theme", p.theme);
  if (p.flags) for (const [k, v] of Object.entries(p.flags)) store.setItem(k, v ? "true" : "false");
  if (p.smartFolders) store.setItem(`aura-smart-folders-${email}`, JSON.stringify(p.smartFolders));
};

const state = (o: Partial<SyncState> = {}): SyncState => ({ lastServerAt: 0, pending: {}, snapshot: {}, ...o });

describe("readLocalPreferences", () => {
  it("reads every synced field and defaults Aura mode and theme", () => {
    const s = memStore({
      [onboardingKey(EMAIL)]: JSON.stringify(onboarding),
      "aura-flag-tiptap-editor": "true",
      "unrelated": "x",
      [`aura-smart-folders-${EMAIL}`]: JSON.stringify([sf]),
    });
    expect(readLocalPreferences(EMAIL, s)).toEqual({
      onboarding,
      auraMode: "aura",
      theme: "system",
      flags: { "aura-flag-tiptap-editor": true },
      smartFolders: [sf],
    });
    expect(readLocalPreferences(EMAIL, memStore({ "aura-mode": "bogus", theme: "dark" }))).toEqual({ auraMode: "aura", theme: "dark" });
  });

  it("fromServer drops values this client cannot use", () => {
    const p = fromServer({ updatedAt: 1, auraMode: "unknown", theme: "blue", flags: { "aura-flag-x": true, other: true } });
    expect(p).toEqual({ flags: { "aura-flag-x": true } });
  });

  it("parseSyncState tolerates garbage", () => {
    expect(parseSyncState("{bad")).toEqual(state());
    expect(parseSyncState(JSON.stringify({ lastServerAt: 3, pending: { theme: 5, nope: 1 }, snapshot: { theme: '"dark"' } }))).toEqual(
      state({ lastServerAt: 3, pending: { theme: 5 }, snapshot: { theme: '"dark"' } }),
    );
  });
});

describe("mergePreferences", () => {
  const local: LocalPreferences = { auraMode: "aura", theme: "system" };

  it("new device: server values are applied, local defaults are not pushed over them", () => {
    const snap = { auraMode: serializeField("auraMode", "aura"), theme: serializeField("theme", "system") };
    const m = mergePreferences(local, { updatedAt: 10, auraMode: "ocean", theme: "dark", onboarding, smartFolders: [sf] }, state({ snapshot: snap }));
    expect(m.apply).toEqual({ auraMode: "ocean", theme: "dark", onboarding, smartFolders: [sf] });
    expect(m.push).toEqual([]);
    expect(m.state.lastServerAt).toBe(10);
  });

  it("first sync of a local-only setup pushes local fields", () => {
    const m = mergePreferences({ ...local, auraMode: "plum", onboarding }, null, state());
    expect(m.push.sort()).toEqual(["auraMode", "onboarding", "theme"]);
    expect(m.apply).toEqual({});
  });

  it("a queued local change newer than the server wins", () => {
    const m = mergePreferences({ ...local, theme: "light" }, { updatedAt: 50, theme: "dark", auraMode: "aura" }, state({ lastServerAt: 40, pending: { theme: 60 } }));
    expect(m.push).toEqual(["theme"]);
    expect(m.apply.theme).toBeUndefined();
  });

  it("a server change newer than the queued local change wins", () => {
    const m = mergePreferences({ ...local, theme: "light" }, { updatedAt: 70, theme: "dark", auraMode: "aura" }, state({ lastServerAt: 40, pending: { theme: 60 } }));
    expect(m.push).toEqual([]);
    expect(m.apply.theme).toBe("dark");
    expect(m.state.pending.theme).toBeUndefined();
  });

  it("an existing local onboarding record is never replaced and only sent when the account lacks one", () => {
    const other = { ...onboarding, workspaceName: "Other" };
    expect(mergePreferences({ onboarding }, { updatedAt: 5, onboarding: other }, state()).apply.onboarding).toBeUndefined();
    expect(mergePreferences({ onboarding }, { updatedAt: 5 }, state()).push).toContain("onboarding");
  });

  it("changedFields ignores fields equal to the snapshot", () => {
    expect(changedFields({ theme: "dark", auraMode: "aura" }, { theme: '"dark"' })).toEqual(["auraMode"]);
  });
});

describe("PreferencesSync engine", () => {
  afterEach(() => vi.useRealTimers());

  function engine(store: ReturnType<typeof memStore>, server: { rec: ServerPreferences | null; online: boolean }, now = { t: 1000 }) {
    const puts: LocalPreferences[] = [];
    const sync = new PreferencesSync(EMAIL, {
      store,
      now: () => now.t,
      listen: () => () => undefined,
      pollMs: 1e9,
      debounceMs: 10,
      apply: applyTo(store),
      fetchPrefs: async (): Promise<FetchResult> => (server.online ? { ok: true, preferences: server.rec } : { ok: false, status: 0, retryable: true }),
      putPrefs: async (patch): Promise<FetchResult> => {
        if (!server.online) return { ok: false, status: 0, retryable: true };
        puts.push(patch);
        server.rec = { ...(server.rec ?? {}), ...(patch as object), updatedAt: (server.rec?.updatedAt ?? 0) + 100 } as ServerPreferences;
        return { ok: true, preferences: server.rec };
      },
    });
    return { sync, puts };
  }

  it("returning user on a new device: onboarding and appearance come from the account", async () => {
    const store = memStore();
    const server = { rec: { updatedAt: 500, onboarding, auraMode: "forest", theme: "dark", flags: { "aura-flag-tiptap-editor": true }, smartFolders: [sf] } as ServerPreferences, online: true };
    const { sync, puts } = engine(store, server);
    await sync.pull();
    expect(hasCompletedOnboarding(store, EMAIL)).toBe(true);
    expect(store.getItem("aura-mode")).toBe("forest");
    expect(store.getItem("theme")).toBe("dark");
    expect(store.getItem("aura-flag-tiptap-editor")).toBe("true");
    expect(JSON.parse(store.getItem(`aura-smart-folders-${EMAIL}`)!)).toEqual([sf]);
    expect(puts).toEqual([]); // applied values are not echoed back
    sync.detect();
    expect(sync.syncState.pending).toEqual({});
    sync.stop();
  });

  it("queues edits while offline, persists the queue and flushes when back online", async () => {
    const store = memStore({ "aura-mode": "aura" });
    const server = { rec: { updatedAt: 10, auraMode: "aura", theme: "system" } as ServerPreferences, online: false };
    const now = { t: 1000 };
    const first = engine(store, server, now);
    await first.sync.pull(); // offline: no-op
    store.setItem("aura-mode", "ember");
    first.sync.detect();
    expect(JSON.parse(store.getItem(syncStateKey(EMAIL))!).pending.auraMode).toBe(1000);
    first.sync.stop();

    // Reload, now online: the queued change is pushed on the first pull.
    server.online = true;
    const second = engine(store, server, now);
    await second.sync.pull();
    expect(second.puts).toEqual([{ auraMode: "ember" }]);
    expect(server.rec.auraMode).toBe("ember");
    expect(second.sync.syncState.pending).toEqual({});
    second.sync.stop();
  });

  it("debounces pushes of local edits after the first pull", async () => {
    vi.useFakeTimers();
    const store = memStore();
    const server = { rec: { updatedAt: 10 } as ServerPreferences, online: true };
    const { sync, puts } = engine(store, server);
    await sync.pull();
    expect(puts).toEqual([{ auraMode: "aura", theme: "system" }]); // first sync seeds the account
    puts.length = 0;
    store.setItem("theme", "light");
    sync.detect();
    store.setItem("theme", "dark");
    sync.detect();
    expect(puts).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(puts).toEqual([{ theme: "dark" }]);
    sync.stop();
  });
});

describe("checkRemoteOnboarding (route guard)", () => {
  afterEach(() => {
    setPreferencesFetcher(null);
    resetRemoteOnboarding();
  });

  it("is true and caches when the account has an onboarding record", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ preferences: { updatedAt: 1, onboarding } }), { status: 200 }));
    setPreferencesFetcher(fetcher);
    expect(await checkRemoteOnboarding("new@corp.com")).toBe(true);
    expect(await checkRemoteOnboarding("new@corp.com")).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("is false for accounts without a record, when signed out, and on network errors", async () => {
    setPreferencesFetcher(async () => new Response(JSON.stringify({ preferences: null }), { status: 200 }));
    expect(await checkRemoteOnboarding("x@corp.com")).toBe(false);
    setPreferencesFetcher(async () => new Response("{}", { status: 401 }));
    expect(await checkRemoteOnboarding("y@corp.com")).toBe(false);
    setPreferencesFetcher(async () => {
      throw new TypeError("offline");
    });
    expect(await checkRemoteOnboarding("z@corp.com")).toBe(false);
  });

  it("gives up after the timeout", async () => {
    setPreferencesFetcher(() => new Promise<Response>(() => undefined));
    expect(await checkRemoteOnboarding("slow@corp.com", 20)).toBe(false);
  });
});
