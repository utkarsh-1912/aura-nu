/**
 * Billing configuration, read only from the server environment.
 *
 * Nothing here has a default price: a plan can be bought only when its Stripe Price id is set
 * (STRIPE_PRICE_TEAM, STRIPE_PRICE_ENTERPRISE). The amount, currency and interval live in Stripe and are
 * shown by Stripe Checkout; Aura never invents them. When STRIPE_SECRET_KEY is unset billing is "not
 * configured" and every billing route answers 503 BILLING_NOT_CONFIGURED.
 */
export type PaidTier = "team" | "enterprise";
export const PAID_TIERS: PaidTier[] = ["team", "enterprise"];

export interface BillingConfig {
  /** STRIPE_SECRET_KEY (sk_live_... / sk_test_... / rk_...). */
  secretKey: string;
  /** STRIPE_WEBHOOK_SECRET (whsec_...). Without it the webhook answers 503. */
  webhookSecret: string | null;
  /** Price id per paid tier. A tier without a price id cannot be bought with Checkout. */
  prices: Partial<Record<PaidTier, string>>;
  /** Public https origin, used for Checkout success/cancel and Portal return URLs. */
  publicUrl: string | null;
  /** Optional Stripe-Version header. Unset = the account's default API version. */
  apiVersion: string | null;
  /** Allowed signature age in seconds (replay window). */
  toleranceSec: number;
  /** Stripe automatic tax (STRIPE_AUTOMATIC_TAX=1). */
  automaticTax: boolean;
}

type Env = Record<string, string | undefined>;
const s = (v: string | undefined) => (v ?? "").trim();

export function readBillingConfig(env: Env): BillingConfig | null {
  const secretKey = s(env.STRIPE_SECRET_KEY);
  if (!secretKey) return null;
  const prices: Partial<Record<PaidTier, string>> = {};
  if (s(env.STRIPE_PRICE_TEAM)) prices.team = s(env.STRIPE_PRICE_TEAM);
  if (s(env.STRIPE_PRICE_ENTERPRISE)) prices.enterprise = s(env.STRIPE_PRICE_ENTERPRISE);
  const publicUrl = s(env.AURA_PUBLIC_URL).replace(/\/+$/, "") || null;
  const tol = Number(env.STRIPE_WEBHOOK_TOLERANCE_SEC);
  return {
    secretKey,
    webhookSecret: s(env.STRIPE_WEBHOOK_SECRET) || null,
    prices,
    publicUrl,
    apiVersion: s(env.STRIPE_API_VERSION) || null,
    toleranceSec: Number.isFinite(tol) && tol > 0 && tol <= 3600 ? tol : 300,
    automaticTax: env.STRIPE_AUTOMATIC_TAX === "1",
  };
}

/** Reverse lookup: which tier a Stripe Price id grants. Unknown prices grant nothing. */
export function tierForPrice(cfg: BillingConfig, priceId: string | null | undefined): PaidTier | null {
  if (!priceId) return null;
  for (const t of PAID_TIERS) if (cfg.prices[t] === priceId) return t;
  return null;
}
