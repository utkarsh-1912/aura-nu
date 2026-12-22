import type { RequestHandler } from "express";
import { getTierPermissions } from "../../src/lib/tierPermissions";

/**
 * Seat enforcement for POST /api/org/:orgId/invite. Insert after the role check:
 *
 *   app.post("/api/org/:orgId/invite", orgDb, asAdmin, governance.seatGuard, async (req, res) => { ... })
 *
 * Limit:
 *  - Paid (a Stripe entitlement with a seat count, on a paid tier): the purchased seats. Exhausted -> 402 SEATS_EXHAUSTED
 *    (buy more seats in Billing).
 *  - Unpaid: the plan's member limit, maxMembersPerWorkspace in src/lib/tierPermissions.ts (personal 1, team 25,
 *    enterprise unlimited). Exhausted -> 409 SEATS_EXHAUSTED (upgrade the plan).
 * Addresses that are already members do not consume a seat (the invite then fails with its own 409 duplicate error).
 * The check is not atomic with the insert: two concurrent invites can overshoot by one batch; billing reconciles seats.
 */
export interface SeatEntitlement {
  tier: "personal" | "team" | "enterprise";
  seats: number | null;
  status: string;
}

export interface SeatDeps {
  /** Current member emails of the org (lowercased or not). */
  memberEmails: (orgId: string) => Promise<string[]>;
  /** The org's tier as stored on the org record (billing mirrors it there). Null when the org does not exist. */
  orgTier: (orgId: string) => Promise<"personal" | "team" | "enterprise" | null>;
  /** The billing entitlement (billing.entitlementFor), null without a Stripe subscription. */
  entitlement?: (orgId: string) => Promise<SeatEntitlement | null>;
}

export interface SeatCheck {
  ok: boolean;
  status?: 402 | 409;
  limit: number | null;
  used: number;
  requested: number;
  paid: boolean;
}

const ENTITLED = new Set(["active", "trialing", "past_due"]);

export async function checkSeats(deps: SeatDeps, orgId: string, emails: string[]): Promise<SeatCheck> {
  const members = new Set((await deps.memberEmails(orgId)).map((e) => e.toLowerCase()));
  const requested = new Set(emails.map((e) => e.trim().toLowerCase()).filter((e) => !members.has(e))).size;
  const used = members.size;
  const ent = deps.entitlement ? await deps.entitlement(orgId) : null;
  const paid = !!ent && ent.tier !== "personal" && ent.seats !== null && ENTITLED.has(ent.status);
  if (paid) {
    const limit = ent!.seats!;
    return used + requested > limit ? { ok: false, status: 402, limit, used, requested, paid } : { ok: true, limit, used, requested, paid };
  }
  const tier = (await deps.orgTier(orgId)) ?? "personal";
  const max = getTierPermissions(tier).maxMembersPerWorkspace;
  const limit = max < 0 ? null : max;
  if (limit !== null && used + requested > limit) return { ok: false, status: 409, limit, used, requested, paid };
  return { ok: true, limit, used, requested, paid };
}

export function createSeatGuard(deps: SeatDeps): RequestHandler {
  return async (req, res, next) => {
    const emails = req.body?.emails;
    if (!Array.isArray(emails) || !emails.every((e: unknown) => typeof e === "string")) return next(); // the route validates
    try {
      const c = await checkSeats(deps, req.params.orgId, emails as string[]);
      if (c.ok) return next();
      const free = Math.max(0, (c.limit ?? 0) - c.used);
      res.status(c.status!).json({
        error: "SEATS_EXHAUSTED",
        detail: c.paid
          ? `All ${c.limit} paid seats are in use (${free} free, ${c.requested} requested). Add seats in Billing, then invite again.`
          : `Your plan allows ${c.limit} members (${free} free, ${c.requested} requested). Upgrade the plan to invite more people.`,
        limit: c.limit, used: c.used, requested: c.requested, paid: c.paid,
      });
    } catch (err) {
      next(err);
    }
  };
}
