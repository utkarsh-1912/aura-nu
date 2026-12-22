/**
 * Client for /api/org/:orgId/governance (server/governance/router.ts): retention policy, legal holds, audit export.
 * Errors are ApiError, like orgApi, so describeError / ErrorAlert work unchanged.
 */
import { apiFetch } from "../../lib/apiClient";
import { ApiError, type Severity } from "../org/orgApi";

export interface RetentionPolicy {
  trashDays: number | null;
  versions: { keepCount: number | null; keepDays: number | null };
  ai: { promptsDays: number | null; transcriptsDays: number | null; audioDays: number | null };
  auditDays: number | null;
}
export interface RetentionDoc { policy: RetentionPolicy; default: RetentionPolicy; saved: boolean; updatedAt: string | null; updatedBy: string | null }
export interface RetentionCounts {
  trashedNotes: number; versionEntries: number; notesTrimmed: number; agentRuns: number;
  transcripts: number; meetingNotes: number; audioChunks: number; auditLogs: number;
}
export interface RetentionRun {
  dryRun: boolean; partial: boolean; now: string; totals: RetentionCounts;
  orgs: Array<{ orgId: string; skipped: "org_on_hold" | "no_policy" | null; heldUsers: number; usersProcessed: number; conflicts: number; errors: number; counts: RetentionCounts }>;
}
export interface LegalHold {
  id: string; orgId: string; scope: "user" | "org"; email: string | null; reason: string; matter: string | null;
  createdBy: string; createdAt: string; releasedAt: string | null; releasedBy: string | null;
}
export interface AuditExportFilter { from?: string; to?: string; severity?: Severity; action?: string; actor?: string }

export const MIN_AUDIT_DAYS = 365;

async function toError(res: Response): Promise<ApiError> {
  let body: { error?: unknown; detail?: unknown } | null = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const code = typeof body?.error === "string" ? body.error : `http_${res.status}`;
  const msg = typeof body?.detail === "string" ? body.detail : typeof body?.error === "string" ? body.error : `Request failed (${res.status})`;
  return new ApiError(res.status, code, msg, res.headers.get("X-Request-Id") ?? undefined);
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    res = await apiFetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", "Network error");
  }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

const base = (orgId: string) => `/api/org/${encodeURIComponent(orgId)}/governance`;

export const governanceKeys = {
  retention: (orgId: string) => `${base(orgId)}/retention`,
  holds: (orgId: string, released: boolean) => `${base(orgId)}/holds?r=${released ? 1 : 0}`,
};

export const governanceApi = {
  getRetention: (orgId: string) => call<RetentionDoc>(`${base(orgId)}/retention`),
  putRetention: (orgId: string, policy: RetentionPolicy) =>
    call<RetentionDoc>(`${base(orgId)}/retention`, { method: "PUT", body: JSON.stringify({ policy }) }),
  runRetention: (orgId: string, dryRun: boolean) =>
    call<RetentionRun>(`${base(orgId)}/retention/run`, { method: "POST", body: JSON.stringify({ dryRun }) }),

  listHolds: (orgId: string, includeReleased: boolean) =>
    call<{ holds: LegalHold[] }>(`${base(orgId)}/holds${includeReleased ? "?includeReleased=1" : ""}`).then((r) => r.holds ?? []),
  placeHold: (orgId: string, input: { scope: "user" | "org"; email?: string; reason: string; matter?: string }) =>
    call<{ hold: LegalHold }>(`${base(orgId)}/holds`, { method: "POST", body: JSON.stringify(input) }).then((r) => r.hold),
  releaseHold: (orgId: string, holdId: string) =>
    call<{ hold: LegalHold }>(`${base(orgId)}/holds/${encodeURIComponent(holdId)}`, { method: "DELETE" }).then((r) => r.hold),

  /** Downloads the export through the authenticated fetch and hands it to the browser as a file. */
  async exportAudit(orgId: string, format: "csv" | "json", f: AuditExportFilter): Promise<void> {
    const q = new URLSearchParams({ format });
    for (const [k, v] of Object.entries(f)) if (v) q.set(k, v);
    let res: Response;
    try {
      res = await apiFetch(`${base(orgId)}/audit-export?${q}`);
    } catch {
      throw new ApiError(0, "network", "Network error");
    }
    if (!res.ok) throw await toError(res);
    const blob = await res.blob();
    const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `aura-audit.${format}`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
