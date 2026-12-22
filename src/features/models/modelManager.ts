/**
 * Model manager logic (no React): joins the model catalog with what the detected local runtime has installed, and
 * stores the per-device runtime URL, on-device preference and default model per role in localStorage.
 * Nothing here downloads a model; the UI shows a copyable `ollama pull <tag>` instead.
 */
import catalogJson from "../../../models/catalog.json";
import { ROLES, enterpriseAllowListEligible, type Catalog, type CatalogModel, type ModelRole } from "../../../models/catalog";
import { normalizeOllamaRef, pullCommand, type InstalledModel, type LocalRuntimeKind, type RuntimeStatus } from "../../ai/adapters/localRuntime";

export const catalog = catalogJson as unknown as Catalog;

export const ROLE_LABEL: Record<ModelRole, string> = {
  "quick-actions": "Quick actions",
  "agent-brain": "Agent / tool calling",
  embedding: "Embeddings",
  reranker: "Reranker",
  "speech-to-text": "Speech to text",
  "ocr-vision": "OCR / vision",
  safety: "Safety classifier",
};
/** Roles a local OpenAI-compatible runtime can actually serve today (chat or embeddings). */
export const RUNTIME_ROLES: readonly ModelRole[] = ["quick-actions", "agent-brain", "embedding"];

export interface ModelRow {
  model: CatalogModel;
  roleLabel: string;
  /** "3.8B" from the confirmed parameter count, null when not confirmed. */
  sizeLabel: string | null;
  commercial: "yes" | "no" | "unknown";
  allowListEligible: boolean;
  /** Installed in the detected Ollama runtime (matched by ollamaTag). null = no runtime / not Ollama / no tag. */
  installed: InstalledModel | null;
  installState: "installed" | "not-installed" | "no-tag" | "no-runtime" | "unsupported-runtime";
  pull: string | null;
  servableLocally: boolean;
}

export function formatParams(n: number | null): string | null {
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B`;
  return `${Math.round(n / 1e6)}M`;
}

export function formatBytes(n: number | null): string | null {
  if (n === null || !Number.isFinite(n) || n <= 0) return null;
  const gb = n / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(n / 1024 ** 2)} MB`;
}

export function findInstalled(tag: string, installed: InstalledModel[]): InstalledModel | null {
  const want = normalizeOllamaRef(tag);
  return installed.find((m) => normalizeOllamaRef(m.id) === want) ?? null;
}

export function buildRows(models: CatalogModel[], runtime: RuntimeStatus | null): ModelRow[] {
  return models.map((m) => {
    const tag = m.ollamaTag ?? null;
    let installed: InstalledModel | null = null;
    let installState: ModelRow["installState"];
    if (!tag) installState = "no-tag";
    else if (!runtime || runtime.state !== "available") installState = "no-runtime";
    else if (runtime.kind !== "ollama") installState = "unsupported-runtime";
    else {
      installed = findInstalled(tag, runtime.models);
      installState = installed ? "installed" : "not-installed";
    }
    return {
      model: m, roleLabel: ROLE_LABEL[m.role], sizeLabel: formatParams(m.parameters), commercial: m.commercialUse,
      allowListEligible: enterpriseAllowListEligible(m), installed, installState, pull: tag ? pullCommand(tag) : null,
      servableLocally: RUNTIME_ROLES.includes(m.role),
    };
  });
}

/** Installed runtime models that could serve a role (for the default-model pickers). */
export function candidatesForRole(role: ModelRole, runtime: RuntimeStatus | null): InstalledModel[] {
  if (!runtime || runtime.state !== "available" || !RUNTIME_ROLES.includes(role)) return [];
  const want = role === "embedding" ? "embedding" : "chat";
  const matching = runtime.models.filter((m) => m.kind === want);
  // The kind is a name heuristic, so fall back to every model rather than hiding a usable one.
  return matching.length ? matching : runtime.models;
}

// ── Per-device settings ──────────────────────────────────────────────────────────────────────────────────────

export interface DeviceModelSettings {
  version: 1;
  runtime: LocalRuntimeKind | null;
  urls: Partial<Record<LocalRuntimeKind, string>>;
  /** Use the local runtime even when the policy allows the server. */
  preferLocal: boolean;
  /** Default runtime model id per role, e.g. { "quick-actions": "phi4-mini:3.8b" }. */
  defaults: Partial<Record<ModelRole, string>>;
}

export const DEVICE_SETTINGS_KEY = "aura-local-models-v1";
export const EMPTY_DEVICE_SETTINGS: DeviceModelSettings = { version: 1, runtime: null, urls: {}, preferLocal: false, defaults: {} };

type KV = Pick<Storage, "getItem" | "setItem">;
function storage(s?: KV): KV | null {
  if (s) return s;
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

const isUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/[^\s]+$/.test(v) && v.length < 300;

export function loadDeviceSettings(s?: KV): DeviceModelSettings {
  const st = storage(s);
  let raw: any = null;
  try { raw = JSON.parse(st?.getItem(DEVICE_SETTINGS_KEY) ?? "null"); } catch { raw = null; }
  if (!raw || typeof raw !== "object") return { ...EMPTY_DEVICE_SETTINGS, urls: {}, defaults: {} };
  const urls: DeviceModelSettings["urls"] = {};
  for (const k of ["ollama", "lmstudio"] as const) if (isUrl(raw.urls?.[k])) urls[k] = raw.urls[k];
  const defaults: DeviceModelSettings["defaults"] = {};
  for (const r of ROLES) if (typeof raw.defaults?.[r] === "string" && raw.defaults[r].length < 200) defaults[r] = raw.defaults[r];
  return {
    version: 1,
    runtime: raw.runtime === "ollama" || raw.runtime === "lmstudio" ? raw.runtime : null,
    urls, preferLocal: raw.preferLocal === true, defaults,
  };
}

export function saveDeviceSettings(next: DeviceModelSettings, s?: KV): boolean {
  try { storage(s)?.setItem(DEVICE_SETTINGS_KEY, JSON.stringify(next)); return true; } catch { return false; }
}

export function setRoleDefault(cur: DeviceModelSettings, role: ModelRole, modelId: string | null): DeviceModelSettings {
  const defaults = { ...cur.defaults };
  if (modelId) defaults[role] = modelId; else delete defaults[role];
  return { ...cur, defaults };
}

/**
 * Suggested default per role: the installed model matching the first catalog entry for that role that is
 * allow-list eligible; otherwise null (the user picks). Never picks a model that is not installed.
 */
export function suggestDefault(role: ModelRole, rows: ModelRow[]): string | null {
  const hit = rows.find((r) => r.model.role === role && r.installed && r.allowListEligible);
  return hit?.installed?.id ?? null;
}
