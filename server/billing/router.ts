/**
 * Stripe billing: Checkout + Customer Portal sessions and a signature-verified webhook.
 *
 *  createBillingRouter(deps) -> {
 *    router         org-scoped, mount at /api/org/:orgId/billing AFTER requireAuth + the BILLING role check:
 *                     GET  /subscription   plan availability + the org's mirrored subscription
 *                     POST /checkout       { plan: "team" | "enterprise", seats? } -> { url }
 *                     POST /portal         -> { url } (Stripe Customer Portal)
 *    webhookRouter  public, mount at /hooks/billing BEFORE the JSON body parsers (raw bytes are signed):
 *                     POST /stripe
 *    entitlementFor(orgId)  the org's current tier/seats from the mirror (null = no Stripe subscription)
 *  }
 *
 * Without STRIPE_SECRET_KEY every route answers 503 { error: "BILLING_NOT_CONFIGURED" } and the admin UI
 * shows "Contact sales". Prices exist only in Stripe (env holds Price ids); nothing here invents an amount.
 *
 * Webhooks: Stripe-Signature (v1 HMAC-SHA256 over `${t}.${rawBody}`) with a replay window; each event id is
 * processed once (billing_events), and events older than the last one applied to an org are ignored.
 */
import { createHash } from "node:crypto";
import express, { Router, type Request, type Response } from "express";
import { getUserEmail } from "../auth";
import type { DocCollection } from "../persist";
import type { SqlClient } from "../pg";
import { PAID_TIERS, readBillingConfig, tierForPrice, type BillingConfig, type PaidTier } from "./config";
import { createBillingStore, type BillingRecord, type BillingStore, type EntitledTier } from "./store";
import { SignatureError, StripeError, createStripeClient, verifyStripeSignature, type StripeClient } from "./stripe";

export interface Entitlement {
  tier: EntitledTier;
  seats: number | null;
  status: string;
}

export interface BillingDeps {
  env: Record<string, string | undefined>;
  /** Persistence: pass the app's collection factory, or memory/dataDir/pg. */
  collection?: <T extends object>(name: string) => DocCollection<T>;
  memory?: boolean;
  dataDir?: string;
  pg?: () => SqlClient | null;
  /** Default seat count for Checkout when the request gives none (e.g. current member count). */
  usedSeats?: (orgId: string) => Promise<number>;
  /** Called after a webhook changes an org's tier, seats or status (e.g. to update the org record). */
  onEntitlementChange?: (orgId: string, e: Entitlement) => Promise<void>;
  /** Tests: point the client at a local fake Stripe. */
  apiBase?: string;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

const PLAN_NAMES: Record<PaidTier, string> = { team: "Team", enterprise: "Enterprise" };
/** Statuses that keep the paid tier. past_due keeps access while Stripe retries the payment. */
const ENTITLED = new Set(["active", "trialing", "past_due"]);
const MAX_SEATS = 10_000;
const SUBSCRIPTION_EVENTS = new Set([
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

const notConfigured = (res: Response, detail: string) =>
  void res.status(503).json({ error: "BILLING_NOT_CONFIGURED", detail });

const iso = (unix: unknown) => (typeof unix === "number" && unix > 0 ? new Date(unix * 1000).toISOString() : null);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const idOf = (v: unknown) => (typeof v === "string" ? v : v && typeof v === "object" ? str((v as any).id) : null);

export function createBillingRouter(deps: BillingDeps) {
  const cfg: BillingConfig | null = readBillingConfig(deps.env);
  const store: BillingStore = createBillingStore(deps);
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => undefined);
  const stripe: StripeClient | null = cfg
    ? createStripeClient({ secretKey: cfg.secretKey, apiBase: deps.apiBase, apiVersion: cfg.apiVersion, fetch: deps.fetch })
    : null;

  const stripeFail = (res: Response, e: unknown, what: string) => {
    if (e instanceof StripeError) {
      log("stripe request failed", { what, status: e.status, type: e.type, code: e.code });
      return void res.status(502).json({ error: "stripe_error", detail: e.message, code: e.code });
    }
    log("billing route failed", { what, error: String(e) });
    res.status(500).json({ error: "billing_error" });
  };

  // ── Org-scoped routes ─────────────────────────────────────────────────────
  const router = Router({ mergeParams: true });
  const orgOf = (req: Request) => String((req.params as Record<string, string>).orgId ?? "");
  router.use((req, res, next) => {
    if (!cfg || !stripe) return notConfigured(res, "Set STRIPE_SECRET_KEY on the server to enable billing.");
    if (!orgOf(req)) return void res.status(400).json({ error: "missing_org", detail: "Mount the billing router at /api/org/:orgId/billing" });
    next();
  });

  router.get("/subscription", async (req, res) => {
    try {
      const rec = await store.subscriptions.get(orgOf(req));
      res.json({
        configured: true,
        provider: "stripe",
        checkoutReady: !!cfg!.publicUrl,
        plans: PAID_TIERS.map((t) => ({ id: t, name: PLAN_NAMES[t], available: !!cfg!.prices[t] })),
        subscription: rec,
      });
    } catch (e) {
      stripeFail(res, e, "subscription");
    }
  });

  router.post("/checkout", async (req: Request, res: Response) => {
    const orgId = orgOf(req);
    const plan = req.body?.plan;
    if (plan !== "team" && plan !== "enterprise") return void res.status(400).json({ error: "invalid_plan", detail: "plan must be team or enterprise" });
    const price = cfg!.prices[plan as PaidTier];
    if (!price) return void res.status(409).json({ error: "PLAN_NOT_AVAILABLE", detail: `No Stripe price is configured for ${PLAN_NAMES[plan as PaidTier]}. Contact sales.` });
    if (!cfg!.publicUrl) return notConfigured(res, "Set AURA_PUBLIC_URL so Stripe can return to the app after checkout.");
    const rawSeats = req.body?.seats;
    if (rawSeats !== undefined && (!Number.isInteger(rawSeats) || rawSeats < 1 || rawSeats > MAX_SEATS)) {
      return void res.status(400).json({ error: "invalid_seats", detail: `seats must be a whole number from 1 to ${MAX_SEATS}` });
    }
    try {
      const cur = await store.subscriptions.get(orgId);
      if (cur?.subscriptionId && ENTITLED.has(cur.status)) {
        return void res.status(409).json({ error: "subscription_exists", detail: "This organisation already has a subscription. Use Manage billing to change it." });
      }
      const seats = rawSeats ?? Math.min(MAX_SEATS, Math.max(1, (await deps.usedSeats?.(orgId)) ?? 1));
      const email = getUserEmail(req);
      const back = `${cfg!.publicUrl}/org/${encodeURIComponent(orgId)}/admin?section=billing`;
      const bucket = Math.floor(now() / 60_000); // same click within a minute -> same session (double-submit safe)
      const idem = createHash("sha256").update([orgId, plan, seats, email, cur?.customerId ?? "", bucket].join("|")).digest("hex");
      const session = await stripe!.post<{ id: string; url: string }>(
        "/v1/checkout/sessions",
        {
          mode: "subscription",
          line_items: [{ price, quantity: seats }],
          success_url: `${back}&checkout=success`,
          cancel_url: `${back}&checkout=cancelled`,
          client_reference_id: orgId,
          ...(cur?.customerId ? { customer: cur.customerId } : email ? { customer_email: email } : {}),
          metadata: { orgId, plan },
          subscription_data: { metadata: { orgId, plan } },
          ...(cfg!.automaticTax ? { automatic_tax: { enabled: true } } : {}),
        },
        { idempotencyKey: `aura-checkout-${idem}` },
      );
      if (!session?.url) return void res.status(502).json({ error: "stripe_error", detail: "Stripe did not return a checkout URL." });
      res.json({ id: session.id, url: session.url });
    } catch (e) {
      stripeFail(res, e, "checkout");
    }
  });

  router.post("/portal", async (req, res) => {
    if (!cfg!.publicUrl) return notConfigured(res, "Set AURA_PUBLIC_URL so Stripe can return to the app from the billing portal.");
    try {
      const cur = await store.subscriptions.get(orgOf(req));
      if (!cur?.customerId) return void res.status(409).json({ error: "no_customer", detail: "This organisation has no Stripe customer yet. Start a subscription first." });
      const session = await stripe!.post<{ url: string }>("/v1/billing_portal/sessions", {
        customer: cur.customerId,
        return_url: `${cfg!.publicUrl}/org/${encodeURIComponent(orgOf(req))}/admin?section=billing`,
      });
      if (!session?.url) return void res.status(502).json({ error: "stripe_error", detail: "Stripe did not return a portal URL." });
      res.json({ url: session.url });
    } catch (e) {
      stripeFail(res, e, "portal");
    }
  });

  // ── Webhook processing ────────────────────────────────────────────────────

  /** Applies a Stripe subscription object to the org mirror. Returns the org id, or null if unmatched/stale. */
  async function applySubscription(sub: any, eventCreated: number, deleted: boolean): Promise<string | null> {
    const subId = str(sub?.id);
    const customerId = idOf(sub?.customer);
    if (!subId) return null;
    let orgId = str(sub?.metadata?.orgId);
    if (!orgId && customerId) orgId = (await store.customers.get(customerId))?.orgId ?? null;
    if (!orgId) {
      log("stripe subscription not linked to an org", { subscription: subId });
      return null;
    }
    if (customerId) await store.customers.set(customerId, { orgId });

    const item = sub?.items?.data?.[0] ?? {};
    const priceId = idOf(item.price);
    const plan = tierForPrice(cfg!, priceId);
    const status = deleted ? "canceled" : String(sub?.status ?? "unknown");
    const seats = Number.isInteger(item.quantity) ? (item.quantity as number) : null;
    const unit = typeof item.price?.unit_amount === "number" ? item.price.unit_amount : null;
    const entitled = !!plan && ENTITLED.has(status);
    const next: Omit<BillingRecord, "lastEventAt" | "updatedAt"> = {
      orgId,
      provider: "stripe",
      customerId,
      subscriptionId: subId,
      priceId,
      plan,
      tier: entitled ? plan! : "personal",
      seats,
      status,
      currentPeriodEnd: iso(sub?.current_period_end ?? item.current_period_end),
      cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
      amount: unit !== null && seats !== null ? unit * seats : null,
      currency: str(item.price?.currency ?? sub?.currency),
      interval: str(item.price?.recurring?.interval),
    };
    if (!plan) log("stripe price is not one of STRIPE_PRICE_*: no paid tier granted", { subscription: subId, price: priceId });

    let before: BillingRecord | null = null;
    let applied = false;
    const result = await store.subscriptions.update(orgId, (cur) => {
      before = cur;
      applied = false;
      if (cur) {
        // Out-of-order delivery: never let an older event overwrite a newer one.
        if (cur.subscriptionId === subId && cur.lastEventAt > eventCreated) return cur;
        // A late event for an old subscription must not revoke a newer, active one.
        if (cur.subscriptionId && cur.subscriptionId !== subId && ENTITLED.has(cur.status) && !entitled) return cur;
      }
      applied = true;
      return { ...next, lastEventAt: eventCreated, updatedAt: new Date(now()).toISOString() };
    });
    const b = before as BillingRecord | null;
    if (applied && result && (!b || b.tier !== result.tier || b.seats !== result.seats || b.status !== result.status)) {
      await deps.onEntitlementChange?.(orgId, { tier: result.tier, seats: result.seats, status: result.status });
    }
    return applied ? orgId : null;
  }

  async function handleEvent(event: any): Promise<string> {
    const type = String(event.type);
    const obj = event.data?.object ?? {};
    const created = typeof event.created === "number" ? event.created : Math.floor(now() / 1000);
    if (type === "checkout.session.completed" || type === "checkout.session.async_payment_succeeded") {
      if (obj.mode !== "subscription") return "ignored";
      const orgId = str(obj.metadata?.orgId) ?? str(obj.client_reference_id);
      const customerId = idOf(obj.customer);
      if (orgId && customerId) await store.customers.set(customerId, { orgId });
      const subId = idOf(obj.subscription);
      if (!subId) return "ignored";
      // The session carries no price/quantity/status: read the subscription itself (authoritative).
      const sub = await stripe!.get(`/v1/subscriptions/${encodeURIComponent(subId)}`);
      if (orgId && !str(sub?.metadata?.orgId)) sub.metadata = { ...(sub.metadata ?? {}), orgId };
      return (await applySubscription(sub, created, false)) ? "applied" : "ignored";
    }
    if (SUBSCRIPTION_EVENTS.has(type)) {
      return (await applySubscription(obj, created, type === "customer.subscription.deleted")) ? "applied" : "ignored";
    }
    return "ignored";
  }

  const webhookRouter = Router();
  webhookRouter.post("/stripe", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    if (!cfg || !stripe) return notConfigured(res, "Set STRIPE_SECRET_KEY on the server to enable billing.");
    if (!cfg.webhookSecret) return notConfigured(res, "Set STRIPE_WEBHOOK_SECRET on the server to accept Stripe webhooks.");
    const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      verifyStripeSignature(raw, req.get("stripe-signature") ?? undefined, cfg.webhookSecret, cfg.toleranceSec, now());
    } catch (e) {
      const reason = e instanceof SignatureError ? e.reason : "invalid";
      log("stripe webhook rejected", { reason });
      return void res.status(400).json({ error: "invalid_signature", reason });
    }
    let event: any;
    try {
      event = JSON.parse(raw.toString("utf8"));
    } catch {
      return void res.status(400).json({ error: "invalid_json" });
    }
    const eventId = str(event?.id);
    if (!eventId || typeof event.type !== "string") return void res.status(400).json({ error: "invalid_event" });

    // Idempotency: claim the event id; a duplicate delivery (or a concurrent retry) is acknowledged without work.
    const claimed = await store.events.insertIfAbsent(eventId, { type: event.type, state: "processing", receivedAt: new Date(now()).toISOString() });
    if (!claimed) return void res.json({ received: true, duplicate: true });
    try {
      const outcome = await handleEvent(event);
      await store.events.set(eventId, { type: event.type, state: "done", receivedAt: new Date(now()).toISOString() });
      res.json({ received: true, outcome });
    } catch (e) {
      // Release the claim so Stripe's retry processes it again.
      await store.events.remove(eventId).catch(() => undefined);
      log("stripe webhook processing failed", { event: eventId, type: event.type, error: e instanceof StripeError ? e.message : String(e) });
      res.status(500).json({ error: "processing_failed" });
    }
  });

  async function entitlementFor(orgId: string): Promise<Entitlement | null> {
    const rec = await store.subscriptions.get(orgId);
    return rec ? { tier: rec.tier, seats: rec.seats, status: rec.status } : null;
  }

  return { router, webhookRouter, store, entitlementFor, configured: !!cfg };
}
