import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "../../lib/apiClient";

/** Shape of GET /api/usage (server/platform.ts). Only fields the UI reads are typed. */
export interface AiUsage {
  scope?: string;
  orgId: string | null;
  tier: string;
  period: string;
  resetsAt: string;
  limits: { aiActionsPerMonth: number; canUseAdvancedAI: boolean };
  usage: { actions: number; tokensIn?: number; tokensOut?: number };
  remaining: number | null;
  aiPolicy?: string;
}

export type UsageState =
  | { status: "loading" }
  | { status: "ready"; data: AiUsage }
  | { status: "signed-out" }
  | { status: "unsupported" }
  | { status: "error"; message: string };

// One in-flight request and a short-lived cache shared by the dashboard, AI panel and settings,
// so opening several of them does not multiply requests.
const TTL_MS = 30_000;
let cache: { at: number; state: UsageState } | null = null;
let inflight: Promise<UsageState> | null = null;
const listeners = new Set<(s: UsageState) => void>();

async function load(): Promise<UsageState> {
  try {
    const res = await apiFetch("/api/usage");
    if (res.status === 401) return { status: "signed-out" };
    if (res.status === 404) return { status: "unsupported" };
    const body = await res.json().catch(() => null);
    if (!res.ok || !body || typeof body !== "object" || !body.limits || !body.usage) {
      return { status: "error", message: (body && typeof body.error === "string" && body.error) || `Usage request failed (${res.status}).` };
    }
    return { status: "ready", data: body as AiUsage };
  } catch {
    return { status: "error", message: "Could not reach the server." };
  }
}

export function fetchAiUsage(force = false): Promise<UsageState> {
  if (!force && cache && Date.now() - cache.at < TTL_MS) return Promise.resolve(cache.state);
  if (!inflight) {
    inflight = load().then((state) => {
      cache = { at: Date.now(), state };
      inflight = null;
      listeners.forEach((l) => l(state));
      return state;
    });
  }
  return inflight;
}

/** Marks cached usage stale (e.g. after an AI action consumed quota). */
export function invalidateAiUsage() {
  cache = null;
}

/** Reads AI usage vs quota. `enabled=false` skips the request (e.g. closed modal). */
export function useAiUsage(enabled = true) {
  const [state, setState] = useState<UsageState>(() => cache?.state ?? { status: "loading" });
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const l = (s: UsageState) => alive && setState(s);
    listeners.add(l);
    void fetchAiUsage().then(l);
    return () => {
      alive = false;
      listeners.delete(l);
    };
  }, [enabled]);
  const refresh = useCallback(() => {
    setState({ status: "loading" });
    void fetchAiUsage(true);
  }, []);
  return { state, refresh };
}

export const POLICY_LABEL: Record<string, { label: string; detail: string }> = {
  "cloud-allowed": { label: "Cloud allowed", detail: "AI requests may use approved cloud providers." },
  "self-host-only": { label: "Self-hosted only", detail: "AI requests run only on your organization's self-hosted models." },
  "local-only": { label: "Local only", detail: "AI runs only on this device. Cloud AI is blocked by policy." },
};

export function describePolicy(policy?: string | null) {
  if (!policy) return null;
  return POLICY_LABEL[policy] ?? { label: policy, detail: "Set by your organization." };
}

export function formatReset(iso?: string) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** Typed AI failure the panel can render as a specific Alert instead of a generic error. */
export type AiFailure =
  | { kind: "quota"; title: string; message: string }
  | { kind: "policy"; title: string; message: string }
  | { kind: "plan"; title: string; message: string }
  | { kind: "auth"; title: string; message: string }
  | { kind: "unavailable"; title: string; message: string };

/** Maps an /api/ai response status + JSON body to a user-facing failure. */
export function classifyAiFailure(status: number, body: any): AiFailure {
  const err = body && typeof body.error === "string" ? body.error : "";
  if (status === 429 || err === "quota_exceeded") {
    const limit = typeof body?.limit === "number" ? body.limit : null;
    const reset = formatReset(body?.resetsAt);
    return {
      kind: "quota",
      title: "Monthly AI quota reached",
      message: `${limit !== null ? `Your plan includes ${limit.toLocaleString()} AI actions per month. ` : ""}${reset ? `Usage resets on ${reset}. ` : ""}Ask a workspace admin to raise the limit.`,
    };
  }
  if (status === 403 && (body?.code === "POLICY_BLOCKED" || /policy/i.test(err))) {
    return { kind: "policy", title: "Blocked by your organization's AI policy", message: err || "This request is not allowed under the current AI policy." };
  }
  if (status === 403 && err === "feature_unavailable") {
    return { kind: "plan", title: "Not included in your plan", message: body?.detail || "This AI feature is not available on your current plan." };
  }
  if (status === 401) {
    return { kind: "auth", title: "Sign in required", message: "Your session has expired. Sign in again to use AI." };
  }
  return { kind: "unavailable", title: "AI is unavailable", message: err || `The AI service did not respond (${status}). Try again shortly.` };
}
