import type { SqlClient } from "../pg";
import type { AuditLog, Severity } from "../orgStore";

/**
 * Governance access to the aura_audit_logs table (written by OrgStore.appendAudit): retention purge and filtered,
 * keyset-paginated reads for the streamed export. No new tables: the existing (org_id, ts DESC) index serves both.
 */
export interface AuditFilter {
  /** Inclusive lower bound (ISO). */
  from?: string;
  /** Exclusive upper bound (ISO). */
  to?: string;
  severity?: Severity;
  /** Exact action, or a prefix ending in "*" (e.g. "retention.*"). */
  action?: string;
  /** Actor email (case-insensitive exact match). */
  actor?: string;
}

export interface AuditLogStore {
  /** Rows older than `before` (ISO), excluding rows whose actor is in `excludeEmails`. */
  countBefore(orgId: string, before: string, excludeEmails: string[]): Promise<number>;
  /** Deletes those rows; returns how many were deleted. */
  purgeBefore(orgId: string, before: string, excludeEmails: string[]): Promise<number>;
  /** Yields matching rows oldest first, `batch` rows per query. */
  iterate(orgId: string, filter: AuditFilter, batch?: number): AsyncGenerator<AuditLog>;
}

function where(orgId: string, f: AuditFilter): { sql: string; params: unknown[] } {
  const params: unknown[] = [orgId];
  const parts = ["org_id = $1"];
  const add = (cond: (n: number) => string, v: unknown) => {
    params.push(v);
    parts.push(cond(params.length));
  };
  if (f.from) add((n) => `ts >= $${n}::timestamptz`, f.from);
  if (f.to) add((n) => `ts < $${n}::timestamptz`, f.to);
  if (f.severity) add((n) => `severity = $${n}`, f.severity);
  if (f.action) {
    if (f.action.endsWith("*")) add((n) => `starts_with(data->>'action', $${n})`, f.action.slice(0, -1));
    else add((n) => `data->>'action' = $${n}`, f.action);
  }
  if (f.actor) add((n) => `lower(data->>'userEmail') = $${n}`, f.actor.toLowerCase());
  return { sql: parts.join(" AND "), params };
}

export function createPgAuditLogStore(sql: () => SqlClient | null): AuditLogStore {
  const db = () => {
    const s = sql();
    if (!s) throw new Error("audit log unavailable: Postgres is not connected");
    return s;
  };
  const expiry = (orgId: string, before: string, exclude: string[]) => ({
    text: "org_id = $1 AND ts < $2::timestamptz AND NOT (lower(coalesce(data->>'userEmail', '')) = ANY($3::text[]))",
    params: [orgId, before, exclude.map((e) => e.toLowerCase())],
  });
  return {
    async countBefore(orgId, before, exclude) {
      const w = expiry(orgId, before, exclude);
      const r = await db().query<{ n: number }>(`SELECT count(*)::int AS n FROM aura_audit_logs WHERE ${w.text}`, w.params);
      return Number(r.rows[0]?.n ?? 0);
    },
    async purgeBefore(orgId, before, exclude) {
      const w = expiry(orgId, before, exclude);
      const r = await db().query<{ id: string }>(`DELETE FROM aura_audit_logs WHERE ${w.text} RETURNING id`, w.params);
      return r.rows.length;
    },
    async *iterate(orgId, filter, batch = 500) {
      const base = where(orgId, filter);
      let after: { ts: string; id: string } | null = null;
      for (;;) {
        const params = [...base.params];
        let cond = base.sql;
        if (after) {
          params.push(after.ts, after.id);
          cond += ` AND (ts, id) > ($${params.length - 1}::timestamptz, $${params.length})`;
        }
        params.push(batch);
        const r: { rows: Array<{ data: AuditLog; ts: unknown; id: string }> } = await db().query(
          `SELECT data, ts, id FROM aura_audit_logs WHERE ${cond} ORDER BY ts ASC, id ASC LIMIT $${params.length}`,
          params,
        );
        for (const row of r.rows) yield row.data;
        if (r.rows.length < batch) return;
        const last = r.rows[r.rows.length - 1];
        after = { ts: last.ts instanceof Date ? last.ts.toISOString() : String(last.ts), id: last.id };
      }
    },
  };
}

// ── Export formats ─────────────────────────────────────────────────────────────────────────────────

export const CSV_COLUMNS = ["timestamp", "id", "severity", "userEmail", "action", "resource", "resourceId", "ipAddress", "userAgent", "metadata"] as const;

/** RFC 4180 field; also defuses spreadsheet formula injection (=, +, -, @, tab, CR at the start). */
export function csvField(v: unknown): string {
  let s = v === undefined || v === null ? "" : typeof v === "string" ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const csvHeader = () => `${CSV_COLUMNS.join(",")}\r\n`;
export const csvRow = (l: AuditLog) => `${CSV_COLUMNS.map((c) => csvField((l as unknown as Record<string, unknown>)[c])).join(",")}\r\n`;
