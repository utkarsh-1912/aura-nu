/**
 * Thin client for GET/PUT /api/me/preferences (server/preferences.ts). Kept small and free of React so the
 * route guard can ask "has this account finished onboarding?" without loading the full sync engine.
 */
import { apiFetch } from "../../lib/apiClient";
import { onboardingKey, parseOnboarding, type OnboardingRecord } from "../auth/guards";
import { safeStorage } from "../auth/storage";
import type { SmartFolder } from "../smartFolders/store";

export const PREFERENCES_URL = "/api/me/preferences";

export interface ServerPreferences {
  onboarding?: OnboardingRecord;
  auraMode?: string;
  theme?: string;
  flags?: Record<string, boolean>;
  smartFolders?: SmartFolder[];
  /** Server clock (ms) of the last accepted write. */
  updatedAt: number;
}

export type FetchResult =
  | { ok: true; preferences: ServerPreferences | null }
  | { ok: false; status: number; retryable: boolean };

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetcher = apiFetch;
/** Test seam. */
export function setPreferencesFetcher(f: Fetcher | null): void {
  fetcher = f ?? apiFetch;
  inflight.clear();
}

const retryable = (status: number) => status === 0 || status === 408 || status === 429 || status >= 500;

export function isServerPreferences(v: unknown): v is ServerPreferences {
  return !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as { updatedAt?: unknown }).updatedAt === "number";
}

async function readBody(res: Response): Promise<FetchResult> {
  if (!res.ok) return { ok: false, status: res.status, retryable: retryable(res.status) };
  try {
    const body = (await res.json()) as { preferences?: unknown };
    const p = body?.preferences;
    if (p === null || p === undefined) return { ok: true, preferences: null };
    if (!isServerPreferences(p)) return { ok: false, status: 502, retryable: false };
    return { ok: true, preferences: p };
  } catch {
    return { ok: false, status: 502, retryable: true };
  }
}

const inflight = new Map<string, Promise<FetchResult>>();

/** GET the signed-in user's preferences. Concurrent calls for the same user share one request. */
export function fetchServerPreferences(email: string): Promise<FetchResult> {
  const hit = inflight.get(email);
  if (hit) return hit;
  const p = (async (): Promise<FetchResult> => {
    try {
      return await readBody(await fetcher(PREFERENCES_URL, { method: "GET", headers: { Accept: "application/json" } }));
    } catch {
      return { ok: false, status: 0, retryable: true }; // offline / network error
    }
  })();
  inflight.set(email, p);
  void p.finally(() => inflight.get(email) === p && inflight.delete(email));
  return p;
}

export async function putServerPreferences(patch: Omit<Partial<ServerPreferences>, "updatedAt">): Promise<FetchResult> {
  try {
    return await readBody(
      await fetcher(PREFERENCES_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(patch),
      }),
    );
  } catch {
    return { ok: false, status: 0, retryable: true };
  }
}

/** Per-session answer to "does the server have an onboarding record for this account?". */
const remoteOnboarding = new Map<string, boolean>();

export function cachedRemoteOnboarding(email: string): boolean | undefined {
  return remoteOnboarding.get(email);
}

/**
 * Asks the server whether this account already finished onboarding (e.g. on another device). When it
 * has, the record is written to local storage so later guard checks stay synchronous. Resolves false on
 * timeout, offline or any error, so a user is never stuck on a loader.
 */
export async function checkRemoteOnboarding(email: string, timeoutMs = 5000): Promise<boolean> {
  const known = remoteOnboarding.get(email);
  if (known !== undefined) return known;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const r = await Promise.race([fetchServerPreferences(email), timeout]);
  clearTimeout(timer);
  if (!r) return false; // timed out: do not cache, a later guard mount may try again
  if (r.ok === false) {
    if (!r.retryable) remoteOnboarding.set(email, false);
    return false;
  }
  const rec = r.preferences?.onboarding ? parseOnboarding(JSON.stringify(r.preferences.onboarding)) : null;
  if (rec) storeOnboardingLocally(email, rec);
  remoteOnboarding.set(email, !!rec);
  return !!rec;
}

export function storeOnboardingLocally(email: string, rec: OnboardingRecord): void {
  if (!parseOnboarding(safeStorage.getItem(onboardingKey(email)))) safeStorage.setItem(onboardingKey(email), JSON.stringify(rec));
  remoteOnboarding.set(email, true);
}

/** Forget cached answers (sign-out / account switch). */
export function resetRemoteOnboarding(): void {
  remoteOnboarding.clear();
}
