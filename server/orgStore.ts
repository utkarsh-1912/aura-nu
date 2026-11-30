import crypto from "node:crypto";
import type { SqlClient } from "./pg";
import { PgCollection } from "./persist";
import type { OrgRole } from "./orgAccess";

/**
 * Organisations, members, departments and the org audit log on Postgres (Neon).
 *
 *  - orgs        : aura_docs collection "orgs",        id = org id
 *  - members     : aura_docs collection "org_members", id = `${orgId}:${email}` (unique per org + email, like the old
 *                  {orgId,email} unique index). Lookups by {orgId}, {email}, {orgId,id} are jsonb containment filters
 *                  served by the aura_docs GIN index.
 *  - departments : aura_docs collection "departments", id = `${orgId}:${deptId}`
 *  - audit log   : the aura_audit_logs table (org_id, ts, severity indexed; the full record in `data`).
 *
 * There is no file-backed org directory: the routes answer 503 without Postgres (same semantics as before the move to Postgres).
 */
export type Tier = "personal" | "team" | "enterprise";
export type Severity = "info" | "warning" | "critical";

export interface Org {
  id: string;
  name: string;
  domain?: string;
  logoUrl?: string;
  tier: Tier;
  ownerId: string;
  ownerEmail: string;
  seats: number;
  usedSeats: number;
  storageUsedGB: number;
  storageLimitGB: number;
  ssoProvider: string | null;
  ssoClientId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OrgMember {
  id: string;
  orgId: string;
  email: string;
  displayName?: string;
  orgRole: OrgRole;
  joinedAt: string;
  lastActiveAt?: string;
  departmentIds: string[];
  isOwner: boolean;
}

export interface Department {
  id: string;
  orgId: string;
  name: string;
  icon: string;
  color: string;
  leadEmail?: string;
  memberCount: number;
  workspaceCount: number;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  orgId: string;
  userEmail: string;
  action: string;
  resource: string;
  resourceId?: string;
  ipAddress: string;
  userAgent?: string;
  timestamp: string;
  severity: Severity;
  metadata?: unknown;
}

export class DuplicateMemberError extends Error {
  constructor(public email: string) {
    super(`member already exists: ${email}`);
  }
}

const memberKey = (orgId: string, email: string) => `${orgId}:${email.toLowerCase()}`;
const nowIso = () => new Date().toISOString();

export class OrgStore {
  private orgs: PgCollection<Org>;
  private members: PgCollection<OrgMember>;
  private depts: PgCollection<Department>;

  constructor(private sql: SqlClient) {
    this.orgs = new PgCollection<Org>(sql, "orgs");
    this.members = new PgCollection<OrgMember>(sql, "org_members");
    this.depts = new PgCollection<Department>(sql, "departments");
  }

  // ── orgs ────────────────────────────────────────────────────────────────────────────────────────
  getOrg(id: string) {
    return this.orgs.get(id);
  }

  async orgsByIds(ids: string[]): Promise<Org[]> {
    if (!ids.length) return [];
    return (await this.orgs.all({ id: { $in: [...new Set(ids)] } })).map((r) => r.value);
  }

  /** Creates the org and its owner membership in one transaction. */
  async createOrg(input: { name: string; domain?: string; tier: Tier; ownerEmail: string }): Promise<Org> {
    const ts = nowIso();
    const org: Org = {
      id: `org-${crypto.randomUUID()}`, name: input.name, domain: input.domain, tier: input.tier,
      ownerId: input.ownerEmail, ownerEmail: input.ownerEmail, seats: 1, usedSeats: 1, storageUsedGB: 0, storageLimitGB: 1,
      ssoProvider: null, createdAt: ts, updatedAt: ts,
    };
    const owner = this.newMember(org.id, input.ownerEmail, "OrgOwner", true);
    await this.sql.tx(async (t) => {
      if (!(await new PgCollection<Org>(t, "orgs").insertIfAbsent(org.id, org))) throw new Error("org id collision");
      if (!(await new PgCollection<OrgMember>(t, "org_members").insertIfAbsent(memberKey(org.id, owner.email), owner))) {
        throw new DuplicateMemberError(owner.email);
      }
    });
    return JSON.parse(JSON.stringify(org));
  }

  // ── members ─────────────────────────────────────────────────────────────────────────────────────
  private newMember(orgId: string, email: string, orgRole: OrgRole, isOwner = false): OrgMember {
    return { id: `member-${crypto.randomUUID()}`, orgId, email: email.toLowerCase(), orgRole, joinedAt: nowIso(), departmentIds: [], isOwner };
  }

  async roleOf(orgId: string, email: string): Promise<OrgRole | null> {
    return (await this.members.get(memberKey(orgId, email)))?.orgRole ?? null;
  }

  async membersOf(orgId: string): Promise<OrgMember[]> {
    return (await this.members.all({ orgId })).map((r) => r.value).sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  }

  async countMembers(orgId: string): Promise<number> {
    const r = await this.sql.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM aura_docs WHERE collection = 'org_members' AND value @> $1::jsonb",
      [JSON.stringify({ orgId })],
    );
    return r.rows[0]?.n ?? 0;
  }

  async membershipsOf(email: string): Promise<OrgMember[]> {
    return (await this.members.all({ email: email.toLowerCase() })).map((r) => r.value);
  }

  /** Invites all addresses or none: an address that is already a member aborts with DuplicateMemberError. */
  async invite(orgId: string, emails: string[], role: OrgRole): Promise<OrgMember[]> {
    const created = emails.map((e) => this.newMember(orgId, e, role));
    await this.sql.tx(async (t) => {
      const col = new PgCollection<OrgMember>(t, "org_members");
      for (const m of created) if (!(await col.insertIfAbsent(memberKey(orgId, m.email), m))) throw new DuplicateMemberError(m.email);
    });
    return created;
  }

  private async findById(orgId: string, memberId: string) {
    return (await this.members.all({ orgId, id: memberId }))[0] ?? null;
  }

  /** Changes a non-owner member's role. False when there is no such non-owner member (owners are immutable here). */
  async setRole(orgId: string, memberId: string, role: OrgRole): Promise<boolean> {
    const hit = await this.findById(orgId, memberId);
    if (!hit || hit.value.isOwner) return false;
    let ok = false;
    await this.members.update(hit.id, (cur) => {
      ok = !!cur && !cur.isOwner && cur.id === memberId;
      return cur && ok ? { ...cur, orgRole: role } : cur;
    });
    return ok;
  }

  /** Removes a non-owner member by member id. */
  async removeById(orgId: string, memberId: string): Promise<boolean> {
    const hit = await this.findById(orgId, memberId);
    return hit ? this.removeKey(hit.id, memberId) : false;
  }

  /** Removes a non-owner member by email (SCIM deprovisioning). */
  removeByEmail(orgId: string, email: string): Promise<boolean> {
    return this.removeKey(memberKey(orgId, email));
  }

  private async removeKey(key: string, memberId?: string): Promise<boolean> {
    let removed = false;
    await this.members.update(key, (cur) => {
      if (!cur || cur.isOwner || (memberId && cur.id !== memberId)) return cur;
      removed = true;
      return null;
    });
    return removed;
  }

  // ── departments ─────────────────────────────────────────────────────────────────────────────────
  async departmentsOf(orgId: string): Promise<Department[]> {
    return (await this.depts.all({ orgId })).map((r) => r.value).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createDepartment(orgId: string, d: { name: string; icon?: string; color?: string; leadEmail?: string }): Promise<Department> {
    const dept: Department = {
      id: `dept-${crypto.randomUUID()}`, orgId, name: d.name, icon: d.icon || "🏢", color: d.color || "#6366f1", leadEmail: d.leadEmail,
      memberCount: 0, workspaceCount: 0, createdAt: nowIso(),
    };
    await this.depts.set(`${orgId}:${dept.id}`, dept);
    return JSON.parse(JSON.stringify(dept));
  }

  // ── audit log ───────────────────────────────────────────────────────────────────────────────────
  async appendAudit(e: { orgId: string; userEmail: string; action: string; resource: string; resourceId?: string; ipAddress?: string; userAgent?: string; severity?: Severity; metadata?: unknown; timestamp?: string }): Promise<AuditLog> {
    const log: AuditLog = {
      id: `audit-${crypto.randomUUID()}`, orgId: e.orgId, userEmail: e.userEmail, action: e.action, resource: e.resource,
      resourceId: e.resourceId, ipAddress: e.ipAddress ?? "0.0.0.0", userAgent: e.userAgent,
      timestamp: e.timestamp ?? nowIso(), severity: e.severity ?? "info", metadata: e.metadata,
    };
    const data = JSON.parse(JSON.stringify(log));
    await this.sql.query("INSERT INTO aura_audit_logs (id, org_id, ts, severity, data) VALUES ($1, $2, $3, $4, $5::jsonb)", [
      log.id, log.orgId, log.timestamp, log.severity, JSON.stringify(data),
    ]);
    return data;
  }

  /** Newest first, paginated; `total` counts every match. */
  async auditLogs(orgId: string, q: { severity?: Severity; page: number; limit: number }): Promise<{ logs: AuditLog[]; total: number }> {
    const params: unknown[] = [orgId];
    let where = "org_id = $1";
    if (q.severity) {
      params.push(q.severity);
      where += " AND severity = $2";
    }
    const [rows, count] = await Promise.all([
      this.sql.query<{ data: AuditLog }>(
        `SELECT data FROM aura_audit_logs WHERE ${where} ORDER BY ts DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, q.limit, (q.page - 1) * q.limit],
      ),
      this.sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM aura_audit_logs WHERE ${where}`, params),
    ]);
    return { logs: rows.rows.map((r) => r.data), total: count.rows[0]?.n ?? 0 };
  }
}

/** One store per client (the client changes only when the connection does). */
export function orgStoreFor(sql: () => SqlClient | null): () => OrgStore | null {
  let cached: { sql: SqlClient; store: OrgStore } | null = null;
  return () => {
    const s = sql();
    if (!s) return null;
    if (!cached || cached.sql !== s) cached = { sql: s, store: new OrgStore(s) };
    return cached.store;
  };
}
