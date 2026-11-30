import { Router, type Request } from "express";
import { getUserEmail } from "./auth";
import { createCollectionFactory, type DocCollection } from "./persist";
import type { SqlClient } from "./pg";
import { validateRule, type Rule } from "../src/core/smartFolders";

/**
 * Account-synced user preferences: onboarding record, Aura mode, light/dark theme, feature flags and
 * smart folders, so a returning user on a new device keeps their setup.
 *
 *   GET /api/me/preferences   -> { preferences: Preferences | null }
 *   PUT /api/me/preferences   body: any subset of the fields -> { preferences }
 *
 * PUT is a partial, last-write-wins merge: fields present in the body replace the stored fields, the
 * server stamps `updatedAt` (ms since epoch, server clock) and the whole merged record is returned.
 * Storage: Postgres `aura_docs` collection "preferences" (keyed by lower-cased email) when connected, else a file collection.
 */

export interface OnboardingPrefs {
  workspaceName: string;
  role: string;
  teamSize: string;
  useCase: string;
  completedAt: string;
}
export interface SmartFolderPrefs {
  id: string;
  name: string;
  rule: Rule;
}
export type ThemePref = "light" | "dark" | "system";
export interface Preferences {
  onboarding?: OnboardingPrefs;
  auraMode?: string;
  theme?: ThemePref;
  flags?: Record<string, boolean>;
  smartFolders?: SmartFolderPrefs[];
  /** Server time of the last accepted write (ms). */
  updatedAt: number;
}
export type PreferencesPatch = Omit<Partial<Preferences>, "updatedAt">;

export const MAX_PREFERENCES_BYTES = 64 * 1024;
const MAX_FLAGS = 64;
const MAX_SMART_FOLDERS = 100;
const FIELDS = ["onboarding", "auraMode", "theme", "flags", "smartFolders"] as const;
const THEMES: readonly string[] = ["light", "dark", "system"];

type V<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string) => ({ ok: false as const, error });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number, required = false) =>
  typeof v === "string" && v.length <= max && (!required || v.trim().length > 0);

function validateOnboarding(v: unknown): V<OnboardingPrefs> {
  if (!isObj(v)) return bad("onboarding must be an object");
  const { workspaceName, role, teamSize, useCase, completedAt } = v;
  if (!str(workspaceName, 120, true)) return bad("onboarding.workspaceName is required (max 120 chars)");
  for (const [k, x] of [["role", role], ["teamSize", teamSize], ["useCase", useCase]] as const) {
    if (x !== undefined && !str(x, 120)) return bad(`onboarding.${k} must be a string (max 120 chars)`);
  }
  if (!str(completedAt, 40, true) || Number.isNaN(Date.parse(completedAt as string))) return bad("onboarding.completedAt must be an ISO date");
  return {
    ok: true,
    value: {
      workspaceName: (workspaceName as string).trim(),
      role: (role as string) ?? "",
      teamSize: (teamSize as string) ?? "",
      useCase: (useCase as string) ?? "",
      completedAt: completedAt as string,
    },
  };
}

function validateFlags(v: unknown): V<Record<string, boolean>> {
  if (!isObj(v)) return bad("flags must be an object");
  const entries = Object.entries(v);
  if (entries.length > MAX_FLAGS) return bad(`at most ${MAX_FLAGS} flags`);
  const out: Record<string, boolean> = {};
  for (const [k, x] of entries) {
    if (!/^[A-Za-z0-9][\w.-]{0,63}$/.test(k)) return bad(`invalid flag name: ${k.slice(0, 64)}`);
    if (typeof x !== "boolean") return bad(`flag ${k} must be a boolean`);
    out[k] = x;
  }
  return { ok: true, value: out };
}

function validateSmartFolders(v: unknown): V<SmartFolderPrefs[]> {
  if (!Array.isArray(v)) return bad("smartFolders must be an array");
  if (v.length > MAX_SMART_FOLDERS) return bad(`at most ${MAX_SMART_FOLDERS} smart folders`);
  const ids = new Set<string>();
  const out: SmartFolderPrefs[] = [];
  for (const sf of v) {
    if (!isObj(sf) || !str(sf.id, 128, true) || !str(sf.name, 80)) return bad("each smart folder needs an id and a name (max 80 chars)");
    if (ids.has(sf.id as string)) return bad("duplicate smart folder id");
    const r = validateRule(sf.rule);
    if (r.ok === false) return bad(`smart folder rule: ${r.error}`);
    ids.add(sf.id as string);
    out.push({ id: sf.id as string, name: sf.name as string, rule: r.rule });
  }
  return { ok: true, value: out };
}

/** Validates a PUT body. `updatedAt` from the client is accepted and ignored (the server stamps it). */
export function validatePreferencesPatch(body: unknown): V<PreferencesPatch> {
  if (!isObj(body)) return bad("body must be a JSON object");
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(body), "utf8");
  } catch {
    return bad("body is not serialisable");
  }
  if (size > MAX_PREFERENCES_BYTES) return bad("payload_too_large");
  const out: PreferencesPatch = {};
  for (const k of Object.keys(body)) {
    if (k === "updatedAt") continue;
    if (!(FIELDS as readonly string[]).includes(k)) return bad(`unknown field: ${k.slice(0, 64)}`);
  }
  if (body.onboarding !== undefined) {
    const r = validateOnboarding(body.onboarding);
    if (r.ok === false) return r;
    out.onboarding = r.value;
  }
  if (body.auraMode !== undefined) {
    if (typeof body.auraMode !== "string" || !/^[a-z][a-z0-9-]{0,31}$/.test(body.auraMode)) return bad("invalid auraMode");
    out.auraMode = body.auraMode;
  }
  if (body.theme !== undefined) {
    if (typeof body.theme !== "string" || !THEMES.includes(body.theme)) return bad("theme must be light, dark or system");
    out.theme = body.theme as ThemePref;
  }
  if (body.flags !== undefined) {
    const r = validateFlags(body.flags);
    if (r.ok === false) return r;
    out.flags = r.value;
  }
  if (body.smartFolders !== undefined) {
    const r = validateSmartFolders(body.smartFolders);
    if (r.ok === false) return r;
    out.smartFolders = r.value;
  }
  return { ok: true, value: out };
}

export interface PreferencesStore {
  get(email: string): Promise<Preferences | null>;
  /** Merges the patch into the stored record and stamps `updatedAt` with the server clock. */
  patch(email: string, patch: PreferencesPatch): Promise<Preferences>;
}

export function preferencesStoreFrom(col: DocCollection<Preferences>, now: () => number = Date.now): PreferencesStore {
  const key = (email: string) => email.trim().toLowerCase();
  return {
    get: (email) => col.get(key(email)),
    async patch(email, patch) {
      const t = now();
      const next = await col.update(key(email), (cur) => {
        // Monotonic per user even if the server clock steps back.
        const updatedAt = Math.max(t, (cur?.updatedAt ?? 0) + 1);
        return { ...(cur ?? {}), ...patch, updatedAt };
      });
      return next!;
    },
  };
}

export interface PreferencesStoreOpts {
  /** Root of the dev file backend (e.g. `<dataDir>/platform`). */
  dataDir: string;
  /** Postgres client when connected (Neon), else null -> file backend. */
  pg?: () => SqlClient | null;
  memory?: boolean;
  now?: () => number;
}

/** Postgres (`aura_docs`, collection "preferences") when connected, atomic file collection `<dataDir>/preferences` otherwise. */
export function createPreferencesStore(opts: PreferencesStoreOpts): PreferencesStore {
  const col = createCollectionFactory({ dataDir: opts.dataDir, pg: opts.pg, memory: opts.memory })<Preferences>("preferences");
  return preferencesStoreFrom(col, opts.now);
}

export interface PreferencesRouterDeps {
  store: PreferencesStore;
  log?: (msg: string, err: unknown) => void;
}

/** Mount at `/api/me` behind the global auth middleware. Also answers 401 itself if mounted unauthenticated. */
export function createPreferencesRouter(deps: PreferencesRouterDeps): Router {
  const r = Router();
  const log = deps.log ?? ((msg, err) => console.error(msg, err));
  const emailOf = (req: Request): string | null => {
    const e = getUserEmail(req);
    return typeof e === "string" && e ? e : null;
  };

  r.get("/preferences", async (req, res) => {
    const email = emailOf(req);
    if (!email) return void res.status(401).json({ error: "unauthenticated" });
    try {
      res.json({ preferences: await deps.store.get(email) });
    } catch (err) {
      log("preferences get failed:", err);
      res.status(500).json({ error: "Failed to read preferences" });
    }
  });

  r.put("/preferences", async (req, res) => {
    const email = emailOf(req);
    if (!email) return void res.status(401).json({ error: "unauthenticated" });
    const v = validatePreferencesPatch(req.body);
    if (v.ok === false) {
      if (v.error === "payload_too_large") return void res.status(413).json({ error: "payload_too_large" });
      return void res.status(400).json({ error: v.error });
    }
    try {
      res.json({ preferences: await deps.store.patch(email, v.value) });
    } catch (err) {
      log("preferences put failed:", err);
      res.status(500).json({ error: "Failed to save preferences" });
    }
  });

  return r;
}
