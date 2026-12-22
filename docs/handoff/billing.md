# Handoff: billing (Stripe), pricing config, trust page, self-host

Status: 2026-12-22. Owner of these files: billing/trust/self-host agent. **server/app.ts was not edited**; the lead applies
the mount lines below.

## Files

| File | What |
|---|---|
| `server/billing/config.ts` | `readBillingConfig(env)`: env only, `null` when `STRIPE_SECRET_KEY` is unset; `tierForPrice` |
| `server/billing/stripe.ts` | fetch-based Stripe client (form encoding, Idempotency-Key, errors) + `verifyStripeSignature` |
| `server/billing/store.ts` | DocCollections `billing_subscriptions` (id = orgId), `billing_customers` (id = cus_...), `billing_events` (id = evt_...) |
| `server/billing/router.ts` | `createBillingRouter(deps)` -> `{ router, webhookRouter, store, entitlementFor, configured }` |
| `server/billing/index.ts` | barrel |
| `tests/billing/billing.test.ts`, `tests/billing/fakeStripe.ts` | 19 tests against a local fake Stripe HTTP server |
| `src/components/admin/UsageBillingSection.tsx` | `BillingSection`: Checkout / Manage billing / "Contact sales" when not configured |
| `src/pages/marketing/pricingConfig.ts` | single source of pricing display data (prices from `VITE_PRICING_*`), table rows, FAQ |
| `src/pages/marketing/PricingPage.tsx` | renders `pricingConfig.ts` |
| `src/pages/marketing/SecurityPage.tsx` | + SSO/SCIM, data flow, subprocessors, data residency, updated "what we don't claim", download button |
| `docs/security-overview.md` | downloadable overview (the page imports it with `?raw`, so page and doc never drift) |
| `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `docs/self-host.md` | self-host |
| `.env.example` | appended billing, pricing and compose variables |

## Mount lines for server/app.ts

```ts
// imports
import { createBillingRouter } from "./billing";
import { PgCollection } from "./persist"; // already exports PgCollection
import type { Org } from "./orgStore";

// 1. Right after the integrations public router (line ~107) and BEFORE mountBodyParsers(app):
const billing = createBillingRouter({
  env,
  dataDir: path.join(o.dataDir, "platform"),
  pg,
  usedSeats: (orgId) => (db.active() ? orgs().countMembers(orgId) : Promise.resolve(1)),
  // Stripe is the source of truth; mirror tier + seats onto the org record so every existing tier check follows it.
  onEntitlementChange: async (orgId, e) => {
    const sql = db.sql();
    if (!sql) return;
    await new PgCollection<Org>(sql, "orgs").update(orgId, (cur) =>
      cur ? { ...cur, tier: e.tier, seats: e.seats ?? cur.seats, updatedAt: new Date().toISOString() } : null);
  },
  log: (msg, meta) => log.warn(msg, meta),
});
// Public, raw body (Stripe signs the exact bytes), outside /api auth. Same db.ready() gate as integrations.
app.use("/hooks/billing", (_req, _res, next) => void db.ready().then(() => next(), next), billing.webhookRouter);

// 2. Next to the existing GET /api/org/:orgId/billing (after it; line ~353), behind auth + BILLING role:
app.use("/api/org/:orgId/billing", orgDb, asBilling, billing.router);
```

Notes:
- The existing `GET /api/org/:orgId/billing` stays (plan facts, `usedSeats`); the new router only serves
  `/subscription`, `/checkout`, `/portal` under it, so there is no overlap.
- `/hooks/billing` is outside `/api`, so it is not rate limited by the `/api` limiter or covered by `waitForDb`; the gate
  above handles cold start. Consider adding `/hooks` to `mountRateLimits` if you want damping there too.
- When `STRIPE_SECRET_KEY` is unset nothing changes for users: every billing route returns
  `503 { error: "BILLING_NOT_CONFIGURED" }` and the admin UI shows "Contact sales".
- `serveDist`'s SPA fallback skips only `/api/` and `/scim/`; `/hooks/billing/stripe` is POST-only so the GET fallback
  does not shadow it (verified: the built server answered POST with 404 before mounting, i.e. it reached routing).

## Behaviour

- Checkout: `POST /api/org/:orgId/billing/checkout { plan: "team"|"enterprise", seats? }` -> `{ url }`. Mode
  `subscription`, price from `STRIPE_PRICE_*`, quantity = seats (default: member count), `client_reference_id` and
  `metadata.orgId` + `subscription_data.metadata.orgId`; existing customer reused. Idempotency-Key per org/plan/seats/
  email/minute (double-click safe). 409 `subscription_exists` while entitled, 409 `PLAN_NOT_AVAILABLE` without a price,
  503 when `AURA_PUBLIC_URL` is unset. Return URLs: `${AURA_PUBLIC_URL}/org/:orgId/admin?section=billing&checkout=...`.
- Portal: `POST .../portal` -> `{ url }`; 409 `no_customer` before the first subscription.
- Webhook `POST /hooks/billing/stripe`: v1 HMAC-SHA256 over `${t}.${raw}`, any matching v1 accepted (secret rolling),
  replay window `STRIPE_WEBHOOK_TOLERANCE_SEC` (default 300 s, both directions), timing-safe compare. Event id claimed with
  `insertIfAbsent` (duplicates -> 200 `duplicate: true`); on a processing error the claim is released and 500 is returned so
  Stripe retries. Handled: `checkout.session.completed` / `async_payment_succeeded` (reads the subscription from Stripe),
  `customer.subscription.created|updated|deleted|paused|resumed`. Others -> 200 `ignored`.
- Entitlement: `active`, `trialing`, `past_due` keep the plan; anything else (or an unknown price) -> `personal`. Events
  older than the last applied one are ignored; a late event for an old subscription cannot revoke a newer active one.
- Stripe Dashboard: create the webhook endpoint `https://<host>/hooks/billing/stripe` with the events above, and enable
  the Customer Portal (Settings > Billing > Customer portal) or portal sessions fail.

## Open decisions for the lead

1. Self-service org creation allows `team` for free (`server/app.ts` ~254). With billing on, that makes Team checkout
   optional, and a cancelled subscription drops an org to `personal` even if it was created as `team`. Decide whether
   self-service creation should be `personal` only when `billing.configured`.
2. The pricing FAQ says a cancelled subscription returns the org to free plan limits. That is only true once
   `onEntitlementChange` is wired as above.
3. Seat count is billed but not enforced against invites (plan member limits are not enforced either; see pricing FAQ).

## Environment

| Variable | Required | Purpose |
|---|---|---|
| `STRIPE_SECRET_KEY` | for billing | Unset => billing off (503 BILLING_NOT_CONFIGURED) |
| `STRIPE_WEBHOOK_SECRET` | for billing | `whsec_...` of the endpoint; unset => webhook 503 |
| `STRIPE_PRICE_TEAM`, `STRIPE_PRICE_ENTERPRISE` | per plan | Stripe Price ids; amounts live only in Stripe |
| `AURA_PUBLIC_URL` | for Checkout/Portal | Return URLs (shared with integrations) |
| `STRIPE_API_VERSION` | no | Pin `Stripe-Version`; both pre- and post-2025 subscription shapes are parsed |
| `STRIPE_WEBHOOK_TOLERANCE_SEC` | no | Replay window, 1-3600 s, default 300 |
| `STRIPE_AUTOMATIC_TAX` | no | `1` enables Stripe Tax on Checkout |
| `VITE_PRICING_TEAM`, `VITE_PRICING_ENTERPRISE`, `VITE_PRICING_UNIT` | no (build) | Pricing page display strings; unset => "Contact sales" |
| `POSTGRES_PASSWORD`, `AURA_HTTP_PORT` | Compose | Self-host |

## Verification

- `npx vitest run tests/billing`: 19/19 green.
- `npx tsc --noEmit` clean for billing, marketing and admin paths.
- `vite build` (including the `?raw` import) and the esbuild server bundle were built into a scratch dir; the bundle was
  run with `NODE_ENV=production`: `/api/health` 200 no-store, `/` and `/pricing` serve `index.html` (no-cache), hashed
  assets `public, max-age=31536000, immutable`. serveDist needed no change.
- Docker: **not built or run** (no Docker in the authoring environment). Dockerfile, Compose file and backup commands are
  unverified.
