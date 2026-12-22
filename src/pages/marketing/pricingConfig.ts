/// <reference types="vite/client" />
/**
 * Single source of the pricing page's display data.
 *
 * Prices are NOT hard-coded. A paid plan shows a price only when the deployment sets it at build time:
 *   VITE_PRICING_TEAM="$12"            display string, shown as-is (currency symbol included)
 *   VITE_PRICING_ENTERPRISE="$24"
 *   VITE_PRICING_UNIT="per seat / month" optional suffix under the price
 * Unset (the default) => "Contact sales". Keep these in line with the Stripe Prices behind STRIPE_PRICE_*:
 * Stripe Checkout always shows the amount that will actually be charged.
 *
 * Limits come from src/lib/tierPermissions.ts (the definitions the server enforces), never from here.
 */
import { TIER_LABELS, TIER_PERMISSIONS } from "../../lib/tierPermissions";
import type { FaqItem } from "../../components/marketing/primitives";

export type Tier = "personal" | "team" | "enterprise";
export const TIERS: Tier[] = ["personal", "team", "enterprise"];

const env = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** Read once at build time. Empty string = not published. */
export const PUBLISHED_PRICES: Record<Exclude<Tier, "personal">, string> = {
  team: env(import.meta.env.VITE_PRICING_TEAM),
  enterprise: env(import.meta.env.VITE_PRICING_ENTERPRISE),
};
export const PRICE_UNIT = env(import.meta.env.VITE_PRICING_UNIT);
export const ANY_PRICE_PUBLISHED = !!(PUBLISHED_PRICES.team || PUBLISHED_PRICES.enterprise);

export interface PlanDisplay {
  name: string;
  /** "Free", a published price, or "Contact sales". */
  price: string;
  /** Suffix under a published price (VITE_PRICING_UNIT), or null. */
  unit: string | null;
  blurb: string;
  bar: string;
  cta: { to: string; label: string; primary?: boolean };
}

function paid(tier: "team" | "enterprise", blurb: string, bar: string): PlanDisplay {
  const price = PUBLISHED_PRICES[tier];
  return {
    name: TIER_LABELS[tier],
    price: price || "Contact sales",
    unit: price && PRICE_UNIT ? PRICE_UNIT : null,
    blurb,
    bar,
    cta: price ? { to: "/register", label: `Start with ${TIER_LABELS[tier]}` } : { to: "/contact?topic=sales", label: "Contact sales" },
  };
}

export const PLANS: Record<Tier, PlanDisplay> = {
  personal: {
    name: "Free personal",
    price: "Free",
    unit: null,
    blurb: "For one person who wants private, offline-first Markdown notes.",
    bar: "bg-fg-subtle",
    cta: { to: "/register", label: "Start free", primary: true },
  },
  team: paid("team", "For teams sharing workspaces, with invites and an admin console.", "bg-accent"),
  enterprise: paid("enterprise", "For organisations that need departments, single sign-on, no plan limits and priority support.", "bg-success"),
};

export const HERO = ANY_PRICE_PUBLISHED
  ? { title: "Start free. Upgrade when your team is ready.", description: "The personal plan is free. Team and Enterprise are billed per organisation; the amount charged is always the one shown at checkout." }
  : { title: "Start free. Talk to us when your team is ready.", description: "The personal plan is free. Team and Enterprise are arranged with our team; we do not publish prices we have not set." };

export const META_DESCRIPTION = ANY_PRICE_PUBLISHED
  ? "Aura plans: a free personal plan, and Team and Enterprise plans. Limits are listed exactly as the product defines them."
  : "Aura plans: a free personal plan, and Team and Enterprise plans arranged with our team. Limits are listed exactly as the product defines them.";

// ── Comparison table ────────────────────────────────────────────────────────

export type Cell = string | boolean | "soon";
export interface Row { label: string; hint?: string; values: Record<Tier, Cell> }
export interface Group { title: string; rows: Row[] }

const P = TIER_PERMISSIONS;
export const formatLimit = (v: number) => (v < 0 ? "Unlimited" : v === 0 ? "None" : v.toLocaleString());
const all = (v: Cell): Record<Tier, Cell> => ({ personal: v, team: v, enterprise: v });
const map = (fn: (t: Tier) => Cell): Record<Tier, Cell> => ({ personal: fn("personal"), team: fn("team"), enterprise: fn("enterprise") });

/** Card bullets per plan, derived from the plan definitions. */
export function planBullets(t: Tier): string[] {
  const p = P[t];
  return [
    `${formatLimit(p.aiActionsPerMonth)} AI actions per month`,
    `${formatLimit(p.maxWorkspaces)} workspaces`,
    `${formatLimit(p.maxMembersPerWorkspace)} ${p.maxMembersPerWorkspace === 1 ? "member" : "members"} per workspace`,
    p.canAccessAdminConsole ? "Admin console" : "Every notes feature",
    ...(p.canCreateDepts ? ["Departments"] : []),
    ...(p.canConfigureSSO ? ["SAML or OIDC single sign-on, SCIM"] : []),
  ];
}

export const GROUPS: Group[] = [
  {
    title: "Plan limits",
    rows: [
      { label: "AI actions per month", hint: "Enforced on the server", values: map((t) => formatLimit(P[t].aiActionsPerMonth)) },
      { label: "Workspaces", values: map((t) => formatLimit(P[t].maxWorkspaces)) },
      { label: "Members per workspace", values: map((t) => formatLimit(P[t].maxMembersPerWorkspace)) },
      { label: "Departments", values: map((t) => (P[t].canCreateDepts ? formatLimit(P[t].maxDepartments) : false)) },
    ],
  },
  {
    title: "Notes",
    rows: [
      { label: "Offline-first sync with conflict copies", values: all(true) },
      { label: "Markdown, backlinks and full-text search", values: all(true) },
      { label: "Import from Notion, Evernote, Apple Notes", values: all(true) },
      { label: "Export as Markdown, HTML or JSON", values: all(true) },
      { label: "Per-note encryption", values: all(true) },
      { label: "Workflow designer with approvals", values: all(true) },
      { label: "Sharing with roles and expiring links", values: all(true) },
    ],
  },
  {
    title: "Organisation",
    rows: [
      { label: "Member invites", values: map((t) => P[t].canInviteMembers) },
      { label: "Admin console", hint: "Members, roles, AI policy, SCIM, audit log, usage", values: map((t) => P[t].canAccessAdminConsole) },
      { label: "Single sign-on and SCIM", hint: "SAML or OIDC through Firebase Identity Platform", values: map((t) => P[t].canConfigureSSO) },
      { label: "Audit log export", values: map((t) => (P[t].canExportAuditLogs ? "soon" : false)) },
      { label: "Custom domain", values: map((t) => (P[t].canSetCustomDomain ? "soon" : false)) },
      { label: "Priority support", values: map((t) => P[t].prioritySupport) },
    ],
  },
];

export const TABLE_FOOTNOTE = "Live co-editing is rolling out and the desktop app is in development; neither is tied to a plan yet.";

// ── FAQ (factual answers only; each maps to code or docs) ──────────────────

export const FAQ: FaqItem[] = [
  ANY_PRICE_PUBLISHED
    ? { q: "What will I be charged?", a: "The amount shown at checkout. Payments are taken by Stripe, and the checkout page shows the exact price, currency and billing interval before you confirm." }
    : { q: "Why are there no prices for Team and Enterprise?", a: "We have not set public prices, so we do not publish any. Tell us about your team and we will talk it through by email." },
  { q: "Is the personal plan really free?", a: "Yes. It needs no card. Its limits are the ones in the table above." },
  {
    q: "How is billing handled?",
    a: "Where online billing is enabled, an organisation owner, admin or billing admin subscribes from the admin console. Payment runs on Stripe Checkout and invoices, cards and cancellation are managed in the Stripe customer portal. Aura never receives or stores card numbers. Where it is not enabled, paid plans are arranged directly with our team.",
  },
  { q: "How are seats counted?", a: "Checkout starts with your organisation's current member count, and you can choose a different number. The seat count on the subscription is what Stripe bills." },
  { q: "What happens if a payment fails or I cancel?", a: "While Stripe retries a failed payment the plan stays active. When a subscription ends, the organisation returns to the free plan limits. Notes are not deleted." },
  {
    q: "What counts as an AI action?",
    a: "A request your workspace sends to a connected model. Using Aura without AI does not use any. When the monthly limit is reached, AI requests are refused until the next month; everything else keeps working.",
  },
  { q: "Do I need AI at all?", a: "No. AI is optional. Organisations can also restrict it to self-hosted or local models with a workspace policy." },
  { q: "Can I self-host Aura?", a: "Yes. The repository includes a Dockerfile and a Docker Compose file with Postgres, and a self-hosting guide. You run it on your own infrastructure and choose where the data lives." },
  { q: "Can I take my notes with me?", a: "Yes. Notes are Markdown and any note can be exported as Markdown, HTML or JSON on every plan." },
  {
    q: "How are workspace, member and department limits applied?",
    a: "The admin console shows them for your plan. Today the server enforces the monthly AI action limit; enforcement of the other limits is being added, so treat them as your plan's allowance.",
  },
];
