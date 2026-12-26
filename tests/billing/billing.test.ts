// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { createBillingRouter, type Entitlement } from "../../server/billing";
import { formEncode, signatureHeader, verifyStripeSignature, SignatureError } from "../../server/billing/stripe";
import { FakeStripe, subscription } from "./fakeStripe";

const WHSEC = "whsec_test_secret_abc";
const ORG = "org-acme";
const ADMIN = "admin@acme.test";
const clock = Date.parse("2026-12-20T12:00:00Z");
const nowSec = () => Math.floor(clock / 1000);

const fake = new FakeStripe();
beforeAll(() => fake.start());
afterAll(() => fake.stop());
beforeEach(() => {
  fake.seen = [];
  fake.subscriptions.clear();
  fake.failSubscriptionReads = 0;
});

const ENV = {
  STRIPE_SECRET_KEY: fake.key,
  STRIPE_WEBHOOK_SECRET: WHSEC,
  STRIPE_PRICE_TEAM: "price_team_1",
  STRIPE_PRICE_ENTERPRISE: "price_ent_1",
  AURA_PUBLIC_URL: "https://aura.example/",
};

function makeApp(env: Record<string, string | undefined> = ENV) {
  const changes: Array<{ orgId: string; e: Entitlement }> = [];
  const billing = createBillingRouter({
    env,
    memory: true,
    apiBase: fake.base,
    now: () => clock,
    usedSeats: async () => 3,
    onEntitlementChange: async (orgId, e) => void changes.push({ orgId, e }),
  });
  const app = express();
  app.use("/hooks/billing", billing.webhookRouter); // before the JSON parser, as in server/app.ts
  app.use(express.json());
  app.use("/api", (req, _res, next) => {
    (req as any).userEmail = ADMIN; // stands in for requireAuth
    next();
  });
  app.use("/api/org/:orgId/billing", billing.router);
  return { app, billing, changes };
}

let evN = 0;
function event(type: string, object: unknown, created = nowSec(), id = `evt_${++evN}`) {
  return { id, object: "event", type, created, livemode: false, data: { object } };
}
function deliver(app: express.Express, ev: unknown, opts: { secret?: string; t?: number; header?: string } = {}) {
  const body = JSON.stringify(ev);
  const header = opts.header ?? signatureHeader(body, opts.secret ?? WHSEC, opts.t ?? nowSec());
  return request(app).post("/hooks/billing/stripe").set("Content-Type", "application/json").set("Stripe-Signature", header).send(body);
}

describe("not configured", () => {
  it("answers 503 BILLING_NOT_CONFIGURED on every route when STRIPE_SECRET_KEY is unset", async () => {
    const { app, billing } = makeApp({ STRIPE_PRICE_TEAM: "price_team_1" });
    expect(billing.configured).toBe(false);
    for (const r of [
      request(app).get(`/api/org/${ORG}/billing/subscription`),
      request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team" }),
      request(app).post(`/api/org/${ORG}/billing/portal`),
      request(app).post("/hooks/billing/stripe").send("{}"),
    ]) {
      const res = await r;
      expect(res.status).toBe(503);
      expect(res.body.error).toBe("BILLING_NOT_CONFIGURED");
    }
    expect(fake.seen).toHaveLength(0);
  });

  it("webhook answers 503 when the webhook secret is missing", async () => {
    const { app } = makeApp({ ...ENV, STRIPE_WEBHOOK_SECRET: "" });
    const res = await deliver(app, event("customer.subscription.updated", {}));
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("BILLING_NOT_CONFIGURED");
  });
});

describe("subscription summary", () => {
  it("lists which plans have a Stripe price and no subscription yet", async () => {
    const { app } = makeApp({ ...ENV, STRIPE_PRICE_ENTERPRISE: "" });
    const res = await request(app).get(`/api/org/${ORG}/billing/subscription`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      configured: true, provider: "stripe", checkoutReady: true, subscription: null,
      plans: [{ id: "team", available: true }, { id: "enterprise", available: false }],
    });
  });
});

describe("checkout", () => {
  it("creates a subscription Checkout session with the env price, seats and org metadata", async () => {
    const { app } = makeApp();
    const res = await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team", seats: 7 });
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const call = fake.seen.find((s) => s.path === "/v1/checkout/sessions")!;
    expect(call.method).toBe("POST");
    expect(call.headers["idempotency-key"]).toMatch(/^aura-checkout-[0-9a-f]{64}$/);
    const f = call.form;
    expect(f.get("mode")).toBe("subscription");
    expect(f.get("line_items[0][price]")).toBe("price_team_1");
    expect(f.get("line_items[0][quantity]")).toBe("7");
    expect(f.get("client_reference_id")).toBe(ORG);
    expect(f.get("customer_email")).toBe(ADMIN);
    expect(f.get("metadata[orgId]")).toBe(ORG);
    expect(f.get("subscription_data[metadata][orgId]")).toBe(ORG);
    expect(f.get("subscription_data[metadata][plan]")).toBe("team");
    expect(f.get("success_url")).toBe(`https://aura.example/org/${ORG}/admin?section=billing&checkout=success`);
    expect(f.get("cancel_url")).toBe(`https://aura.example/org/${ORG}/admin?section=billing&checkout=cancelled`);
  });

  it("defaults seats to the member count and uses the same idempotency key for a double click", async () => {
    const { app } = makeApp();
    await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "enterprise" });
    await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "enterprise" });
    const calls = fake.seen.filter((s) => s.path === "/v1/checkout/sessions");
    expect(calls[0].form.get("line_items[0][quantity]")).toBe("3");
    expect(calls[0].form.get("line_items[0][price]")).toBe("price_ent_1");
    expect(calls[0].headers["idempotency-key"]).toBe(calls[1].headers["idempotency-key"]);
  });

  it("validates plan and seats, and refuses plans without a configured price", async () => {
    const { app } = makeApp({ ...ENV, STRIPE_PRICE_ENTERPRISE: undefined });
    expect((await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "gold" })).status).toBe(400);
    expect((await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team", seats: 0 })).status).toBe(400);
    expect((await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team", seats: 2.5 })).status).toBe(400);
    const r = await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "enterprise" });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("PLAN_NOT_AVAILABLE");
    expect(fake.seen).toHaveLength(0);
  });

  it("needs AURA_PUBLIC_URL for return URLs", async () => {
    const { app } = makeApp({ ...ENV, AURA_PUBLIC_URL: "" });
    const r = await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team" });
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("BILLING_NOT_CONFIGURED");
  });

  it("surfaces Stripe errors as 502", async () => {
    const { app } = makeApp({ ...ENV, STRIPE_SECRET_KEY: "sk_test_wrong" });
    const r = await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "team" });
    expect(r.status).toBe(502);
    expect(r.body.error).toBe("stripe_error");
  });
});

describe("webhook", () => {
  it("rejects missing, wrong and replayed signatures", async () => {
    const { app } = makeApp();
    const ev = event("customer.subscription.updated", subscription({ id: "sub_1", customer: "cus_1", price: "price_team_1", quantity: 2, orgId: ORG }));
    expect((await request(app).post("/hooks/billing/stripe").send(JSON.stringify(ev))).status).toBe(400);
    expect((await deliver(app, ev, { secret: "whsec_other" })).body.reason).toBe("no_matching_signature");
    expect((await deliver(app, ev, { t: nowSec() - 301 })).body.reason).toBe("timestamp_outside_tolerance");
    expect((await deliver(app, ev, { t: nowSec() + 301 })).body.reason).toBe("timestamp_outside_tolerance");
    expect((await deliver(app, ev, { header: "garbage" })).body.reason).toBe("malformed_header");
  });

  it("rejects a body altered after signing", async () => {
    const { app } = makeApp();
    const body = JSON.stringify(event("customer.subscription.updated", {}));
    const header = signatureHeader(body, WHSEC, nowSec());
    const res = await request(app).post("/hooks/billing/stripe").set("Content-Type", "application/json").set("Stripe-Signature", header).send(body.replace("updated", "deleted"));
    expect(res.status).toBe(400);
  });

  it("checkout.session.completed reads the subscription and grants the tier and seats", async () => {
    const { app, billing, changes } = makeApp();
    fake.subscriptions.set("sub_9", subscription({ id: "sub_9", customer: "cus_9", price: "price_team_1", quantity: 5 }));
    const res = await deliver(app, event("checkout.session.completed", { object: "checkout.session", mode: "subscription", client_reference_id: ORG, customer: "cus_9", subscription: "sub_9", metadata: { orgId: ORG, plan: "team" } }));
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe("applied");
    expect(fake.seen.some((s) => s.method === "GET" && s.path === "/v1/subscriptions/sub_9")).toBe(true);
    expect(await billing.entitlementFor(ORG)).toEqual({ tier: "team", seats: 5, status: "active" });
    expect(changes).toEqual([{ orgId: ORG, e: { tier: "team", seats: 5, status: "active" } }]);
    const rec = (await request(app).get(`/api/org/${ORG}/billing/subscription`)).body.subscription;
    expect(rec).toMatchObject({ customerId: "cus_9", subscriptionId: "sub_9", plan: "team", amount: 5000, currency: "usd", interval: "month" });
    expect(rec.currentPeriodEnd).toBe(new Date(1_800_000_000 * 1000).toISOString());

    // A second checkout is refused while subscribed; the portal now works.
    expect((await request(app).post(`/api/org/${ORG}/billing/checkout`).send({ plan: "enterprise" })).status).toBe(409);
    const portal = await request(app).post(`/api/org/${ORG}/billing/portal`);
    expect(portal.status).toBe(200);
    expect(portal.body.url).toBe("https://billing.stripe.test/p/session/cus_9");
    const pcall = fake.seen.find((s) => s.path === "/v1/billing_portal/sessions")!;
    expect(pcall.form.get("return_url")).toBe(`https://aura.example/org/${ORG}/admin?section=billing`);
  });

  it("portal needs a customer", async () => {
    const { app } = makeApp();
    const r = await request(app).post(`/api/org/${ORG}/billing/portal`);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("no_customer");
  });

  it("processes each event id once", async () => {
    const { app, changes } = makeApp();
    const ev = event("customer.subscription.created", subscription({ id: "sub_2", customer: "cus_2", price: "price_team_1", quantity: 4, orgId: ORG }));
    expect((await deliver(app, ev)).body.outcome).toBe("applied");
    const again = await deliver(app, ev);
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(changes).toHaveLength(1);
  });

  it("seat changes, out-of-order events and cancellation", async () => {
    const { app, billing, changes } = makeApp();
    const t0 = nowSec();
    await deliver(app, event("customer.subscription.created", subscription({ id: "sub_3", customer: "cus_3", price: "price_team_1", quantity: 4, orgId: ORG }), t0 - 100));
    await deliver(app, event("customer.subscription.updated", subscription({ id: "sub_3", customer: "cus_3", price: "price_ent_1", quantity: 12, orgId: ORG }), t0 - 50));
    expect(await billing.entitlementFor(ORG)).toEqual({ tier: "enterprise", seats: 12, status: "active" });
    // An older event delivered late is ignored.
    const stale = await deliver(app, event("customer.subscription.updated", subscription({ id: "sub_3", customer: "cus_3", price: "price_team_1", quantity: 1, orgId: ORG }), t0 - 80));
    expect(stale.body.outcome).toBe("ignored");
    expect((await billing.entitlementFor(ORG))!.seats).toBe(12);
    // past_due keeps access while Stripe retries payment.
    await deliver(app, event("customer.subscription.updated", subscription({ id: "sub_3", customer: "cus_3", price: "price_ent_1", quantity: 12, orgId: ORG, status: "past_due" }), t0 - 40));
    expect((await billing.entitlementFor(ORG))!.tier).toBe("enterprise");
    // Deletion drops the org to personal. Linked by customer id even without metadata.
    const sub = subscription({ id: "sub_3", customer: "cus_3", price: "price_ent_1", quantity: 12 });
    await deliver(app, event("customer.subscription.deleted", { ...sub, status: "canceled" }, t0));
    expect(await billing.entitlementFor(ORG)).toEqual({ tier: "personal", seats: 12, status: "canceled" });
    expect(changes.map((c) => c.e.tier)).toEqual(["team", "enterprise", "enterprise", "personal"]);
  });

  it("a late event for an old subscription does not revoke a newer active one", async () => {
    const { app, billing } = makeApp();
    const t0 = nowSec();
    await deliver(app, event("customer.subscription.created", subscription({ id: "sub_new", customer: "cus_4", price: "price_team_1", quantity: 2, orgId: ORG }), t0 - 10));
    await deliver(app, event("customer.subscription.deleted", subscription({ id: "sub_old", customer: "cus_4", price: "price_team_1", quantity: 2, orgId: ORG, status: "canceled" }), t0));
    expect(await billing.entitlementFor(ORG)).toEqual({ tier: "team", seats: 2, status: "active" });
  });

  it("an unknown price grants no paid tier; unrelated events are acknowledged", async () => {
    const { app, billing } = makeApp();
    await deliver(app, event("customer.subscription.created", subscription({ id: "sub_5", customer: "cus_5", price: "price_unknown", quantity: 3, orgId: ORG })));
    expect((await billing.entitlementFor(ORG))!.tier).toBe("personal");
    const r = await deliver(app, event("invoice.paid", { id: "in_1" }));
    expect(r.status).toBe(200);
    expect(r.body.outcome).toBe("ignored");
  });

  it("releases the event on failure so Stripe's retry is processed", async () => {
    const { app, billing } = makeApp();
    fake.subscriptions.set("sub_6", subscription({ id: "sub_6", customer: "cus_6", price: "price_team_1", quantity: 1 }));
    fake.failSubscriptionReads = 1;
    const ev = event("checkout.session.completed", { mode: "subscription", client_reference_id: ORG, customer: "cus_6", subscription: "sub_6", metadata: {} });
    expect((await deliver(app, ev)).status).toBe(500);
    expect(await billing.entitlementFor(ORG)).toBeNull();
    const retry = await deliver(app, ev);
    expect(retry.status).toBe(200);
    expect(retry.body.outcome).toBe("applied");
    expect((await billing.entitlementFor(ORG))!.tier).toBe("team");
  });
});

describe("helpers", () => {
  it("formEncode nests objects and arrays the way Stripe expects", () => {
    expect(formEncode({ a: 1, b: [{ price: "p", quantity: 2 }], m: { k: "v w" }, skip: undefined, n: null })).toBe(
      "a=1&b%5B0%5D%5Bprice%5D=p&b%5B0%5D%5Bquantity%5D=2&m%5Bk%5D=v%20w",
    );
  });

  it("accepts any matching v1 signature (secret rotation)", () => {
    const body = Buffer.from('{"id":"evt"}');
    const t = 1_700_000_000;
    const good = signatureHeader(body, WHSEC, t).split(",")[1];
    const header = `t=${t},v1=${"0".repeat(64)},${good},v0=abc`;
    expect(() => verifyStripeSignature(body, header, WHSEC, 300, t * 1000)).not.toThrow();
    expect(() => verifyStripeSignature(body, `t=${t},v1=${"0".repeat(64)}`, WHSEC, 300, t * 1000)).toThrow(SignatureError);
  });
});
