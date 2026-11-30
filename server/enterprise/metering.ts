import type { NextFunction, Request, Response } from "express";
import { getTierPermissions } from "../../src/lib/tierPermissions";
import type { UserTier } from "../../src/types";
import type { SqlClient } from "../pg";

export interface UsageSnapshot {
  actions: number;
  tokensIn: number;
  tokensOut: number;
}

export interface MeteringStore {
  /**
   * ATOMIC check-and-increment of AI actions for (tenant, period). Must never let concurrent calls
   * exceed `limit`. limit < 0 means unlimited (still counted). Returns the post-update count.
   */
  tryConsume(tenant: string, period: string, amount: number, limit: number): Promise<{ ok: boolean; used: number }>;
  refund(tenant: string, period: string, amount: number): Promise<void>;
  addTokens(tenant: string, period: string, tokensIn: number, tokensOut: number): Promise<void>;
  get(tenant: string, period: string): Promise<UsageSnapshot>;
}

export const periodOf = (d: Date = new Date()) => d.toISOString().slice(0, 7); // UTC "YYYY-MM"
export function nextPeriodStart(d: Date = new Date()): string {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();
}

export class MemoryMeteringStore implements MeteringStore {
  private m = new Map<string, UsageSnapshot>();
  private row(t: string, p: string) {
    const k = `${t}|${p}`;
    if (!this.m.has(k)) this.m.set(k, { actions: 0, tokensIn: 0, tokensOut: 0 });
    return this.m.get(k)!;
  }
  async tryConsume(t: string, p: string, amount: number, limit: number) {
    const r = this.row(t, p); // single-threaded JS: this read-modify-write is atomic
    if (limit >= 0 && r.actions + amount > limit) return { ok: false, used: r.actions };
    r.actions += amount;
    return { ok: true, used: r.actions };
  }
  async refund(t: string, p: string, amount: number) {
    const r = this.row(t, p);
    r.actions = Math.max(0, r.actions - amount);
  }
  async addTokens(t: string, p: string, i: number, o: number) {
    const r = this.row(t, p);
    r.tokensIn += i;
    r.tokensOut += o;
  }
  async get(t: string, p: string) {
    return { ...this.row(t, p) };
  }
}

/**
 * Postgres store on `aura_usage` (tenant, period, used, tokens_in, tokens_out); one row per tenant and period.
 * tryConsume is a single conditional upsert: the first use inserts `amount` (already checked against the limit),
 * later uses only increment when the result stays within the limit (`ON CONFLICT ... DO UPDATE ... WHERE`), so
 * concurrent calls can never exceed the limit. No row returned means the quota is exhausted.
 */
export class PgMeteringStore implements MeteringStore {
  constructor(private sql: SqlClient) {}
  async tryConsume(tenant: string, period: string, amount: number, limit: number) {
    if (limit < 0) {
      const r = await this.sql.query<{ used: number }>(
        `INSERT INTO aura_usage (tenant, period, used) VALUES ($1, $2, $3)
         ON CONFLICT (tenant, period) DO UPDATE SET used = aura_usage.used + $3, updated_at = now()
         RETURNING used`,
        [tenant, period, amount],
      );
      return { ok: true, used: Number(r.rows[0].used) };
    }
    if (amount > limit) return { ok: false, used: (await this.get(tenant, period)).actions };
    const r = await this.sql.query<{ used: number }>(
      `INSERT INTO aura_usage (tenant, period, used) VALUES ($1, $2, $3)
       ON CONFLICT (tenant, period) DO UPDATE SET used = aura_usage.used + $3, updated_at = now()
       WHERE aura_usage.used + $3 <= $4
       RETURNING used`,
      [tenant, period, amount, limit],
    );
    if (r.rows.length) return { ok: true, used: Number(r.rows[0].used) };
    return { ok: false, used: (await this.get(tenant, period)).actions };
  }
  async refund(tenant: string, period: string, amount: number) {
    await this.sql.query(
      "UPDATE aura_usage SET used = GREATEST(0, used - $3), updated_at = now() WHERE tenant = $1 AND period = $2",
      [tenant, period, amount],
    );
  }
  async addTokens(tenant: string, period: string, i: number, o: number) {
    await this.sql.query(
      `INSERT INTO aura_usage (tenant, period, tokens_in, tokens_out) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant, period) DO UPDATE SET tokens_in = aura_usage.tokens_in + $3, tokens_out = aura_usage.tokens_out + $4, updated_at = now()`,
      [tenant, period, i, o],
    );
  }
  async get(tenant: string, period: string) {
    const r = await this.sql.query<{ used: number; tokens_in: string | number; tokens_out: string | number }>(
      "SELECT used, tokens_in, tokens_out FROM aura_usage WHERE tenant = $1 AND period = $2",
      [tenant, period],
    );
    const d = r.rows[0];
    return { actions: Number(d?.used ?? 0), tokensIn: Number(d?.tokens_in ?? 0), tokensOut: Number(d?.tokens_out ?? 0) };
  }
}

export interface MeteringDeps {
  store: MeteringStore;
  /** Tenant id (org id or user email) derived from the AUTHENTICATED request, never from client input. */
  tenantOf: (req: Request) => string | null;
  /** Tier of that tenant, read server-side. */
  tierOf: (req: Request) => Promise<UserTier>;
  /** Actions consumed by this request (default 1). */
  cost?: (req: Request) => number;
  /** Optional per-tenant override of the monthly action limit (e.g. an admin-set AI policy cap). */
  limitOverride?: (req: Request, tierLimit: number) => Promise<number | null> | number | null;
  /** Require the tier's canUseAdvancedAI flag. */
  requireAdvancedAI?: boolean;
  now?: () => Date;
}

/**
 * Express middleware: enforces the tier's aiActionsPerMonth BEFORE the handler runs.
 * Fails closed: store errors -> 503. Server errors (>=500) from the handler refund the action.
 * Handlers can report tokens via res.locals.meterTokens(in, out).
 */
export function meteringMiddleware(deps: MeteringDeps) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const tenant = deps.tenantOf(req);
    if (!tenant) return res.status(401).json({ error: "Authentication required" });
    const now = (deps.now ?? (() => new Date()))();
    const period = periodOf(now);
    const cost = Math.max(1, Math.floor(deps.cost?.(req) ?? 1));
    try {
      const perms = getTierPermissions(await deps.tierOf(req));
      if (deps.requireAdvancedAI && !perms.canUseAdvancedAI) {
        return res.status(403).json({ error: "feature_unavailable", detail: "Advanced AI is not included in this plan" });
      }
      let limit = perms.aiActionsPerMonth;
      const ov = await deps.limitOverride?.(req, limit);
      if (typeof ov === "number" && ov >= 0 && (limit < 0 || ov < limit)) limit = ov; // overrides may only tighten
      const r = await deps.store.tryConsume(tenant, period, cost, limit);
      res.setHeader("X-Aura-AI-Quota-Limit", limit < 0 ? "unlimited" : String(limit));
      res.setHeader("X-Aura-AI-Quota-Used", String(r.used));
      if (!r.ok) {
        res.setHeader("Retry-After", String(Math.max(1, Math.ceil((Date.parse(nextPeriodStart(now)) - now.getTime()) / 1000))));
        return res.status(429).json({ error: "quota_exceeded", limit, used: r.used, resetsAt: nextPeriodStart(now) });
      }
      res.locals.meterTokens = (i: number, o: number) =>
        deps.store.addTokens(tenant, period, Math.max(0, Math.floor(i) || 0), Math.max(0, Math.floor(o) || 0)).catch(() => undefined);
      res.on("finish", () => {
        if (res.statusCode >= 500) void deps.store.refund(tenant, period, cost).catch(() => undefined);
      });
      next();
    } catch {
      res.status(503).json({ error: "Usage metering unavailable" });
    }
  };
}
