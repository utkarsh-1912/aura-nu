import crypto from "node:crypto";
import { Router, type Request, type Response } from "express";
import { getUserEmail } from "../auth";
import type { DocCollection } from "../persist";
import type { Severity } from "../orgStore";
import { getTierPermissions } from "../../src/lib/tierPermissions";
import { DEFAULT_POLICY, validatePolicy, type RetentionPolicyDoc } from "./policy";
import { HoldInputError, type LegalHolds } from "./legalHold";
import { runRetention, type RetentionDeps, type RetentionRun } from "./retention";
import { csvHeader, csvRow, type AuditFilter, type AuditLogStore } from "./auditLog";

/**
 * Admin routes, mounted behind auth + the org admin check (mergeParams: :orgId comes from the mount path):
 *
 *   GET    /retention                      { policy, default, saved, updatedAt, updatedBy }
 *   PUT    /retention                      body = policy -> saved policy           (audited: retention.policy_updated)
 *   POST   /retention/run   { dryRun }     counts (dryRun) or purges now           (audited: retention.dry_run / retention.purged)
 *   GET    /holds?includeReleased=1        { holds }
 *   POST   /holds  { scope, email?, reason, matter? } -> 201 { hold }              (audited: legal_hold.placed)
 *   DELETE /holds/:holdId                  release (the record is kept)            (audited: legal_hold.released)
 *   GET    /audit-export?format=csv|json&from=&to=&severity=&action=&actor=
 *                                          streamed download, oldest first         (audited: audit_log.exported)
 *
 * Cron route (outside /api auth, Bearer CRON_SECRET, which Vercel Cron sends automatically):
 *   GET|POST /retention[?dryRun=1]         runs every org with a saved policy within a time budget
 */
export interface GovernanceAudit {
  (e: { orgId: string; userEmail: string; action: string; resource: string; resourceId?: string; severity?: Severity; metadata?: unknown; ipAddress?: string; userAgent?: string }): Promise<unknown>;
}

export interface GovernanceRouterDeps {
  policies: DocCollection<RetentionPolicyDoc>;
  holds: LegalHolds;
  retention: RetentionDeps;
  auditLog: AuditLogStore;
  appendAudit: GovernanceAudit;
  orgTier: (orgId: string) => Promise<"personal" | "team" | "enterprise" | null>;
  now?: () => number;
  /** Time budget for one run (ms). Default 45 s, under the default serverless limit. */
  budgetMs?: number;
}

const SEVERITIES = ["info", "warning", "critical"];
const fail = (res: Response, status: number, error: string, detail: string) => void res.status(status).json({ error, detail });
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const policyOf = ({ trashDays, versions, ai, auditDays }: RetentionPolicyDoc) => ({ trashDays, versions, ai, auditDays });
const reqMeta =(req: Request) => ({ ipAddress: req.ip, userAgent: str(req.headers["user-agent"])?.slice(0, 300) });

export function createGovernanceAdminRouter(d: GovernanceRouterDeps): Router {
  const r = Router({ mergeParams: true });
  const now = d.now ?? Date.now;
  const budget = d.budgetMs ?? 45_000;
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) =>
    void fn(req, res).catch((err) => {
      console.error("governance route failed:", err);
      if (!res.headersSent) fail(res, 500, "governance_failed", "The request failed. Try again.");
      else res.destroy(err instanceof Error ? err : undefined);
    });
  const audit = (req: Request, action: string, resource: string, metadata: unknown, severity: Severity = "warning", resourceId?: string) =>
    d.appendAudit({ orgId: req.params.orgId, userEmail: getUserEmail(req), action, resource, resourceId, severity, metadata, ...reqMeta(req) });

  // ── Retention policy ──────────────────────────────────────────────────────────────────────────────
  r.get("/retention", wrap(async (req, res) => {
    const doc = await d.policies.get(req.params.orgId);
    const { orgId: _o, updatedAt, updatedBy, ...policy } = doc ?? { ...DEFAULT_POLICY, orgId: "", updatedAt: null, updatedBy: null };
    res.json({ policy, default: DEFAULT_POLICY, saved: !!doc, updatedAt, updatedBy });
  }));

  r.put("/retention", wrap(async (req, res) => {
    const v = validatePolicy(req.body?.policy ?? req.body);
    if (v.ok === false) return fail(res, 400, "invalid_policy", v.error);
    const orgId = req.params.orgId;
    const before = await d.policies.get(orgId);
    const doc: RetentionPolicyDoc = { ...v.value, orgId, updatedAt: new Date(now()).toISOString(), updatedBy: getUserEmail(req).toLowerCase() };
    await d.policies.set(orgId, doc);
    await audit(req, "retention.policy_updated", "retention_policy", { before: before ? policyOf(before) : null, after: v.value });
    const { orgId: _o, updatedAt, updatedBy, ...policy } = doc;
    res.json({ policy, default: DEFAULT_POLICY, saved: true, updatedAt, updatedBy });
  }));

  r.post("/retention/run", wrap(async (req, res) => {
    const dryRun = req.body?.dryRun !== false; // dry run unless explicitly false
    const orgId = req.params.orgId;
    if (!(await d.policies.get(orgId))) return fail(res, 409, "no_policy", "Save a retention policy before running it.");
    const actor = getUserEmail(req);
    const run = await runRetention(d.retention, now(), { orgId, dryRun, actor, deadline: Date.now() + budget });
    if (dryRun) await audit(req, "retention.dry_run", "retention_policy", { counts: run.totals }, "info");
    res.json(publicRun(run));
  }));

  // ── Legal holds ───────────────────────────────────────────────────────────────────────────────────
  r.get("/holds", wrap(async (req, res) => {
    const includeReleased = req.query.includeReleased === "1" || req.query.includeReleased === "true";
    res.json({ holds: await d.holds.list(req.params.orgId, { includeReleased }) });
  }));

  r.post("/holds", wrap(async (req, res) => {
    const b = req.body ?? {};
    try {
      const hold = await d.holds.place(req.params.orgId, { scope: b.scope, email: b.email, reason: b.reason, matter: b.matter }, getUserEmail(req));
      await audit(req, "legal_hold.placed", "legal_hold", { scope: hold.scope, email: hold.email, matter: hold.matter, reason: hold.reason }, "critical", hold.id);
      res.status(201).json({ hold });
    } catch (e) {
      if (e instanceof HoldInputError) return fail(res, 400, "invalid_hold", e.message);
      throw e;
    }
  }));

  r.delete("/holds/:holdId", wrap(async (req, res) => {
    const hold = await d.holds.release(req.params.orgId, req.params.holdId, getUserEmail(req));
    if (!hold) return fail(res, 404, "not_found", "No active hold with that id in this organisation.");
    await audit(req, "legal_hold.released", "legal_hold", { scope: hold.scope, email: hold.email, matter: hold.matter }, "critical", hold.id);
    res.json({ hold });
  }));

  // ── Audit export ──────────────────────────────────────────────────────────────────────────────────
  r.get("/audit-export", wrap(async (req, res) => {
    const orgId = req.params.orgId;
    const tier = await d.orgTier(orgId);
    if (!tier || !getTierPermissions(tier).canExportAuditLogs) {
      return fail(res, 403, "feature_unavailable", "Audit log export is available on the Enterprise plan.");
    }
    const format = req.query.format === "json" ? "json" : req.query.format === undefined || req.query.format === "csv" ? "csv" : null;
    if (!format) return fail(res, 400, "invalid_format", "format must be csv or json");
    const filter: AuditFilter = {};
    for (const k of ["from", "to"] as const) {
      const v = str(req.query[k]);
      if (v === undefined) continue;
      const t = Date.parse(v);
      if (Number.isNaN(t)) return fail(res, 400, "invalid_range", `${k} must be an ISO date or date-time`);
      filter[k] = new Date(t).toISOString();
    }
    if (filter.from && filter.to && filter.from >= filter.to) return fail(res, 400, "invalid_range", "from must be before to");
    const sev = str(req.query.severity);
    if (sev && !SEVERITIES.includes(sev)) return fail(res, 400, "invalid_severity", "severity must be info, warning or critical");
    if (sev) filter.severity = sev as Severity;
    const action = str(req.query.action);
    if (action) filter.action = action.slice(0, 120);
    const actor = str(req.query.actor);
    if (actor) filter.actor = actor.slice(0, 320);

    // Audited before the first byte, so an aborted download is still on record.
    await audit(req, "audit_log.exported", "audit_log", { format, filter });

    const stamp = new Date(now()).toISOString().slice(0, 10);
    const safeOrg = orgId.replace(/[^A-Za-z0-9_-]/g, "");
    res.status(200);
    res.setHeader("Content-Type", format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="aura-audit-${safeOrg}-${stamp}.${format}"`);
    res.setHeader("Cache-Control", "no-store");

    let closed = false;
    res.on("close", () => { closed = true; });
    const write = (chunk: string) =>
      res.write(chunk) ? Promise.resolve() : new Promise<void>((resolve) => {
        const done = () => { res.off("drain", done); res.off("close", done); resolve(); };
        res.on("drain", done);
        res.on("close", done);
      });

    let n = 0;
    await write(format === "csv" ? `\uFEFF${csvHeader()}` : "[");
    for await (const log of d.auditLog.iterate(orgId, filter)) {
      if (closed) return;
      await write(format === "csv" ? csvRow(log) : `${n ? "," : ""}\n${JSON.stringify(log)}`);
      n++;
    }
    res.end(format === "csv" ? "" : `${n ? "\n" : ""}]\n`);
  }));

  return r;
}

/** Drops per-user error strings (they carry emails) from what the admin UI receives; counts stay. */
function publicRun(run: RetentionRun) {
  return { ...run, orgs: run.orgs.map((o) => ({ ...o, errors: o.errors.length })) };
}

function bearerMatches(header: unknown, secret: string): boolean {
  if (typeof header !== "string") return false;
  const a = Buffer.from(header);
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export interface CronRouterDeps {
  retention: RetentionDeps;
  /** CRON_SECRET (Vercel Cron sends "Authorization: Bearer <CRON_SECRET>"). Unset -> 503. */
  secret: () => string | undefined;
  now?: () => number;
  budgetMs?: number;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

export function createGovernanceCronRouter(d: CronRouterDeps): Router {
  const r = Router();
  const handler = (req: Request, res: Response) => {
    const secret = d.secret();
    if (!secret || secret.length < 16) return fail(res, 503, "CRON_NOT_CONFIGURED", "Set CRON_SECRET (16+ characters) to enable scheduled retention.");
    if (!bearerMatches(req.headers.authorization, secret)) return fail(res, 401, "unauthorized", "Invalid cron credentials.");
    const dryRun = req.query.dryRun === "1" || req.query.dryRun === "true";
    void runRetention(d.retention, (d.now ?? Date.now)(), { dryRun, actor: "system:retention-cron", deadline: Date.now() + (d.budgetMs ?? 45_000) })
      .then((run) => {
        const errors = run.orgs.reduce((s, o) => s + o.errors.length, 0);
        if (errors) d.log?.("retention cron finished with errors", { errors, orgs: run.orgs.map((o) => ({ orgId: o.orgId, errors: o.errors })) });
        res.json(publicRun(run));
      })
      .catch((err) => {
        d.log?.("retention cron failed", { error: err instanceof Error ? err.message : String(err) });
        fail(res, 500, "retention_failed", "The retention run failed.");
      });
  };
  r.get("/retention", handler);
  r.post("/retention", handler);
  return r;
}
