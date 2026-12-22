import { createCollectionFactory, type DocCollection } from "../persist";
import type { SqlClient } from "../pg";
import type { PaidTier } from "./config";

export type EntitledTier = "personal" | PaidTier;

/** One per org (aura_docs "billing_subscriptions", id = orgId). Mirrors Stripe; Stripe stays the source of truth. */
export interface BillingRecord {
  orgId: string;
  provider: "stripe";
  customerId: string | null;
  subscriptionId: string | null;
  priceId: string | null;
  /** Plan the subscription is for (from its price), even when not currently entitled. */
  plan: PaidTier | null;
  /** Tier the org is entitled to right now: the plan while active/trialing/past_due, otherwise personal. */
  tier: EntitledTier;
  seats: number | null;
  /** Stripe subscription status (active, trialing, past_due, canceled, unpaid, incomplete, ...). */
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Minor units for the whole subscription item (unit_amount x quantity), as Stripe reports it. */
  amount: number | null;
  currency: string | null;
  interval: string | null;
  /** `created` (unix seconds) of the newest Stripe event applied: older events are ignored (out-of-order delivery). */
  lastEventAt: number;
  updatedAt: string;
}

export interface BillingEventRecord {
  type: string;
  state: "processing" | "done";
  receivedAt: string;
}

export interface BillingStore {
  subscriptions: DocCollection<BillingRecord>;
  customers: DocCollection<{ orgId: string }>;
  events: DocCollection<BillingEventRecord>;
}

export interface BillingStoreOptions {
  memory?: boolean;
  dataDir?: string;
  pg?: () => SqlClient | null;
  /** Use an existing factory (e.g. the app's platform factory) instead of creating one. */
  collection?: <T extends object>(name: string) => DocCollection<T>;
}

export function createBillingStore(o: BillingStoreOptions): BillingStore {
  const col = o.collection ?? createCollectionFactory({ memory: o.memory, dataDir: o.dataDir ?? ".aura-data/platform", pg: o.pg });
  return {
    subscriptions: col<BillingRecord>("billing_subscriptions"),
    customers: col<{ orgId: string }>("billing_customers"),
    events: col<BillingEventRecord>("billing_events"),
  };
}
