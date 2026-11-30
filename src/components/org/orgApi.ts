/**
 * Typed client for the org/admin APIs with a small in-memory stale-while-revalidate cache.
 * Cache entries are keyed by request path (which always contains the org id), so switching orgs
 * never shows another org's data, and revisiting a page renders instantly from cache while a
 * background refresh runs. In-flight requests are de-duplicated.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { apiFetch } from "../../lib/apiClient";
import type { UserTier } from "../../types";

// ── Types (mirror api/index.ts and server/platform.ts) ──────────────────────

export type OrgRole = "OrgOwner" | "OrgAdmin" | "BillingAdmin" | "DeptLead" | "Member";
export const ASSIGNABLE_ROLES: Exclude<OrgRole, "OrgOwner">[] = ["OrgAdmin", "BillingAdmin", "DeptLead", "Member"];
export const ROLE_LABEL: Record<OrgRole, string> = {
  OrgOwner: "Owner",
  OrgAdmin: "Admin",
  BillingAdmin: "Billing admin",
  DeptLead: "Department lead",
  Member: "Member",
};

export interface Org {
  id: string;
  name: string;
  domain?: string;
  tier: UserTier;
  ownerEmail?: string;
  seats?: number;
  createdAt?: string;
}
export interface OrgMember {
  id: string;
  orgId: string;
  email: string;
  displayName?: string;
  orgRole: OrgRole;
  joinedAt?: string;
  lastActiveAt?: string;
  departmentIds?: string[];
  isOwner?: boolean;
}
export interface Department {
  id: string;
  orgId: string;
  name: string;
  leadEmail?: string;
  memberCount?: number;
  workspaceCount?: number;
  createdAt?: string;
}
export type Severity = "info" | "warning" | "critical";
export interface AuditLog {
  id: string;
  userEmail: string;
  action: string;
  resource: string;
  resourceId?: string;
  ipAddress?: string;
  timestamp: string;
  severity: Severity;
  metadata?: unknown;
}
export interface AuditPage { logs: AuditLog[]; total: number; page: number; limit: number }
export type AiPolicy = "cloud-allowed" | "self-host-only" | "local-only";
export interface AiPolicyDoc { orgId: string; policy: AiPolicy | null; default: AiPolicy; effective: AiPolicy; updatedAt: string | null }
export interface ScimToken { tokenId: string; label: string; createdAt: string; createdBy: string }
export interface MintedScimToken { token: string; tokenId: string; label: string; createdAt: string }
export interface Usage {
  scope: "org" | "user";
  orgId: string | null;
  tier: UserTier;
  period: string;
  resetsAt: string;
  limits: { aiActionsPerMonth: number; canUseAdvancedAI: boolean };
  usage: { actions: number; tokensIn: number; tokensOut: number };
  remaining: number | null;
  aiPolicy: AiPolicy;
}
export interface MyOrg { id: string; name: string; role: OrgRole; tier: UserTier }
export interface Billing {
  planId?: string;
  planName?: string;
  amount?: number;
  currency?: string;
  billedAt?: string;
  nextRenewalAt?: string;
  status?: string;
  seats?: number;
  seatPrice?: number;
}

// ── Errors ──────────────────────────────────────────────────────────────────

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public requestId?: string) {
    super(message);
  }
}

export const isOrgStoreUnavailable = (e: unknown) => e instanceof ApiError && e.status === 503 && e.code === "org_store_unavailable";

/** Human copy for an API failure; consistent across every admin surface. */
export function describeError(e: unknown): { title: string; detail: string } {
  if (e instanceof ApiError) {
    if (e.status === 401) return { title: "Your session has expired", detail: "Sign in again to continue." };
    if (e.status === 403) return { title: "You don't have access", detail: e.code === "feature_unavailable" ? e.message : "Your role in this organisation does not allow this. Ask an owner or admin." };
    if (e.status === 404) return { title: "Not found", detail: "This organisation does not exist or you are not a member of it." };
    if (e.status === 501) return { title: "Not configured", detail: e.message };
    const ref = e.requestId ? ` (request ID ${e.requestId})` : "";
    if (isOrgStoreUnavailable(e)) return { title: "Organizations need the database configured", detail: `Set DATABASE_URL (Postgres) on the server to enable organizations.${ref}` };
    if (e.status === 503) return { title: "Service unavailable", detail: `${e.message || "Try again shortly."}${ref}` };
    if (e.status >= 500) return { title: `Server error (${e.status})`, detail: `${e.message || "Try again in a moment."}${ref}` };
    return { title: "Request failed", detail: e.message };
  }
  return { title: "Could not reach the server", detail: "Check your connection and try again." };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    res = await apiFetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", "Network error");
  }
  if (res.status === 204) return undefined as T;
  let body: any = null;
  try { body = await res.json(); } catch { /* empty or non-JSON */ }
  if (!res.ok) {
    const code = typeof body?.error === "string" ? body.error : `http_${res.status}`;
    const msg = typeof body?.detail === "string" ? body.detail : typeof body?.message === "string" ? body.message : typeof body?.error === "string" ? body.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, code, msg, res.headers.get("X-Request-Id") ?? undefined);
  }
  return body as T;
}

const enc = encodeURIComponent;
const org = (id: string) => `/api/org/${enc(id)}`;

// ── Cache ───────────────────────────────────────────────────────────────────

interface Entry { data?: unknown; at: number; inflight?: Promise<unknown> }
const cache = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
/** Entries younger than this are served without a background refresh. */
const FRESH_MS = 30_000;

function notify(key: string) { listeners.get(key)?.forEach((l) => l()); }

function load<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const e = cache.get(key) ?? { at: 0 };
  if (e.inflight) return e.inflight as Promise<T>;
  const p = fetcher().then(
    (data) => { cache.set(key, { data, at: Date.now() }); notify(key); return data; },
    (err) => { const cur = cache.get(key); if (cur) { delete cur.inflight; } throw err; },
  );
  cache.set(key, { ...e, inflight: p });
  return p;
}

/** Drop cached entries whose key starts with `prefix` (call after a mutation). */
export function invalidate(prefix: string) {
  for (const k of [...cache.keys()]) if (k.startsWith(prefix)) { cache.delete(k); notify(k); }
}
/** Test hook. */
export function _clearOrgCache() { cache.clear(); }

export interface Resource<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  /** True while a background refresh runs over cached data. */
  validating: boolean;
  reload: () => Promise<void>;
  /** Optimistically replace cached data (no request). */
  mutate: (next: T) => void;
}

/** SWR hook. Pass `key = null` to skip. */
export function useResource<T>(key: string | null, fetcher: () => Promise<T>): Resource<T> {
  const cached = key ? (cache.get(key)?.data as T | undefined) : undefined;
  const [, force] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [validating, setValidating] = useState(false);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const run = useCallback(async (k: string) => {
    setValidating(true);
    try { await load(k, () => fetcherRef.current()); setError(null); }
    catch (e) { setError(e); }
    finally { setValidating(false); }
  }, []);

  useEffect(() => {
    if (!key) return;
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    const l = () => force((n) => n + 1);
    set.add(l);
    setError(null);
    const e = cache.get(key);
    if (!e || e.data === undefined || Date.now() - e.at > FRESH_MS) void run(key);
    return () => { set!.delete(l); };
  }, [key, run]);

  return {
    data: cached,
    error,
    loading: !!key && cached === undefined && !error,
    validating,
    reload: async () => { if (key) { const e = cache.get(key); if (e) e.at = 0; await run(key); } },
    mutate: (next: T) => { if (key) { cache.set(key, { data: next, at: Date.now() }); notify(key); } },
  };
}

// ── Endpoints ───────────────────────────────────────────────────────────────

export const orgApi = {
  createOrg: (name: string, domain?: string) =>
    request<{ org: Org }>("/api/org", { method: "POST", body: JSON.stringify({ name, domain: domain || undefined }) }).then((r) => r.org),

  getOrg: (id: string) => request<{ org: Org }>(org(id)).then((r) => r.org),
  listMembers: (id: string) => request<{ members: OrgMember[] }>(`${org(id)}/members`).then((r) => r.members ?? []),
  invite: (id: string, emails: string[], role: OrgRole) =>
    request<{ invited: unknown[] }>(`${org(id)}/invite`, { method: "POST", body: JSON.stringify({ emails, role }) }),
  changeRole: (id: string, memberId: string, role: OrgRole) =>
    request<{ success: boolean }>(`${org(id)}/member/${enc(memberId)}/role`, { method: "PATCH", body: JSON.stringify({ role }) }),
  removeMember: (id: string, memberId: string) => request<{ success: boolean }>(`${org(id)}/member/${enc(memberId)}`, { method: "DELETE" }),

  listDepartments: (id: string) => request<{ departments: Department[] }>(`${org(id)}/departments`).then((r) => r.departments ?? []),
  createDepartment: (id: string, name: string, leadEmail?: string) =>
    request<{ department: Department }>(`${org(id)}/departments`, { method: "POST", body: JSON.stringify({ name, leadEmail: leadEmail || undefined }) }).then((r) => r.department),

  auditLogs: (id: string, page: number, limit: number, severity?: Severity) => {
    const q = new URLSearchParams({ page: String(page), limit: String(limit) });
    if (severity) q.set("severity", severity);
    return request<AuditPage>(`${org(id)}/audit-logs?${q}`);
  },

  getAiPolicy: (id: string) => request<AiPolicyDoc>(`${org(id)}/ai-policy`),
  putAiPolicy: (id: string, policy: AiPolicy) => request<AiPolicyDoc>(`${org(id)}/ai-policy`, { method: "PUT", body: JSON.stringify({ policy }) }),

  listScimTokens: (id: string) => request<{ tokens: ScimToken[] }>(`${org(id)}/scim-tokens`).then((r) => r.tokens ?? []),
  mintScimToken: (id: string, label: string) => request<MintedScimToken>(`${org(id)}/scim-tokens`, { method: "POST", body: JSON.stringify({ label }) }),
  revokeScimToken: (id: string, tokenId: string) => request<void>(`${org(id)}/scim-tokens/${enc(tokenId)}`, { method: "DELETE" }),

  getBilling: (id: string) => request<{ billing: Billing }>(`${org(id)}/billing`).then((r) => r.billing),
  myOrgs: () => request<{ orgs: MyOrg[] }>("/api/me/orgs").then((r) => r.orgs ?? []),
  getUsage: (id?: string | null) => request<Usage>("/api/usage", id ? { headers: { "x-aura-org": id } } : {}),
};

// ── Cached hooks ────────────────────────────────────────────────────────────

export const keys = {
  org: (id: string) => `${org(id)}`,
  members: (id: string) => `${org(id)}/members`,
  departments: (id: string) => `${org(id)}/departments`,
  audit: (id: string, page: number, limit: number, sev?: string) => `${org(id)}/audit-logs?p=${page}&l=${limit}&s=${sev ?? ""}`,
  aiPolicy: (id: string) => `${org(id)}/ai-policy`,
  scim: (id: string) => `${org(id)}/scim-tokens`,
  billing: (id: string) => `${org(id)}/billing`,
  usage: (id?: string | null) => `/api/usage#${id ?? ""}`,
  myOrgs: () => "/api/me/orgs",
};

export const useOrg = (id: string | null) => useResource(id ? keys.org(id) : null, () => orgApi.getOrg(id!));
export const useMembers = (id: string | null) => useResource(id ? keys.members(id) : null, () => orgApi.listMembers(id!));
export const useDepartments = (id: string | null) => useResource(id ? keys.departments(id) : null, () => orgApi.listDepartments(id!));
export const useUsage = (id: string | null | undefined, enabled = true) =>
  useResource(enabled ? keys.usage(id) : null, () => orgApi.getUsage(id));

// ── Org resolution ──────────────────────────────────────────────────────────

/** Route ids that are placeholders from older builds, never real orgs. */
const PLACEHOLDER_IDS = new Set(["org-aura-main", "new", "default"]);

export type OrgResolution =
  | { state: "loading" }
  | { state: "resolved"; orgId: string }
  | { state: "none" }
  /** The server has no org store (503 org_store_unavailable). */
  | { state: "unavailable"; error: unknown; retry: () => void }
  | { state: "error"; error: unknown; retry: () => void };

export const isPlaceholderOrgId = (v?: string | null) => !v || PLACEHOLDER_IDS.has(v);

/**
 * The org this page is about: the `:orgId` route param when it is a real id, otherwise the caller's
 * first membership from GET /api/me/orgs. `none` means the user belongs to no organisation.
 */
export function useResolvedOrgId(propOrgId?: string): OrgResolution {
  const params = useParams<{ orgId?: string }>();
  const candidate = [params.orgId, propOrgId].find((v) => !isPlaceholderOrgId(v)) ?? null;
  const mine = useResource(candidate ? null : keys.myOrgs(), () => orgApi.myOrgs());
  if (candidate) return { state: "resolved", orgId: candidate };
  if (mine.error) {
    const retry = () => void mine.reload();
    return isOrgStoreUnavailable(mine.error) ? { state: "unavailable", error: mine.error, retry } : { state: "error", error: mine.error, retry };
  }
  if (!mine.data) return { state: "loading" };
  return mine.data.length ? { state: "resolved", orgId: mine.data[0].id } : { state: "none" };
}

// ── Formatting ──────────────────────────────────────────────────────────────

export function formatDate(iso?: string | null, withTime = false): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return withTime
    ? d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatRelative(iso?: string | null): string {
  if (!iso) return "Never";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "-";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "Just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return formatDate(iso);
}

export const formatLimit = (n: number) => (n < 0 ? "Unlimited" : n.toLocaleString());
