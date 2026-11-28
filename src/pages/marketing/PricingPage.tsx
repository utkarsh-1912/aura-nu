import React from "react";
import { Check, Minus } from "lucide-react";
import { DataTable, cn } from "../../ui";
import type { Column } from "../../ui";
import { CtaBand, LinkButton, PageHero, Section } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";
import { TIER_LABELS, TIER_PERMISSIONS } from "../../lib/tierPermissions";

type Tier = "personal" | "team" | "enterprise";
const TIERS: Tier[] = ["personal", "team", "enterprise"];

const PLAN_COPY: Record<Tier, { price: string; blurb: string; cta: { to: string; label: string; primary?: boolean } }> = {
  personal: { price: "Free", blurb: "For individuals who want private, offline-first notes.", cta: { to: "/register", label: "Start free", primary: true } },
  team: { price: "Contact sales", blurb: "For teams sharing workspaces, with invites and an admin console.", cta: { to: "/contact?topic=sales", label: "Contact sales" } },
  enterprise: { price: "Contact sales", blurb: "For organisations that need departments, no plan limits and priority support.", cta: { to: "/contact?topic=sales", label: "Contact sales" } },
};

const n = (v: number, unit = "") => (v < 0 ? "Unlimited" : v === 0 ? "None" : `${v.toLocaleString()}${unit}`);

type Cell = string | boolean | "soon";
interface Row {
  label: string;
  values: Record<Tier, Cell>;
}

/** Built only from TIER_PERMISSIONS. Entitlements that are not built yet are shown as "Coming soon". */
const ROWS: Row[] = [
  { label: "Workspaces", values: map((t) => n(TIER_PERMISSIONS[t].maxWorkspaces)) },
  { label: "Members per workspace", values: map((t) => n(TIER_PERMISSIONS[t].maxMembersPerWorkspace)) },
  { label: "Departments", values: map((t) => n(TIER_PERMISSIONS[t].maxDepartments)) },
  { label: "AI actions per month", values: map((t) => n(TIER_PERMISSIONS[t].aiActionsPerMonth)) },
  { label: "Member invites", values: map((t) => TIER_PERMISSIONS[t].canInviteMembers) },
  { label: "Admin console", values: map((t) => TIER_PERMISSIONS[t].canAccessAdminConsole) },
  { label: "Single sign-on", values: map((t) => (TIER_PERMISSIONS[t].canConfigureSSO ? "soon" : false)) },
  { label: "Audit log export", values: map((t) => (TIER_PERMISSIONS[t].canExportAuditLogs ? "soon" : false)) },
  { label: "Priority support", values: map((t) => TIER_PERMISSIONS[t].prioritySupport) },
];

function map(fn: (t: Tier) => Cell): Record<Tier, Cell> {
  return { personal: fn("personal"), team: fn("team"), enterprise: fn("enterprise") };
}

function CellView({ v }: { v: Cell }) {
  if (v === true) return <><Check size={15} className="inline text-accent" aria-hidden /><span className="sr-only">Included</span></>;
  if (v === false) return <><Minus size={15} className="inline text-fg-subtle" aria-hidden /><span className="sr-only">Not included</span></>;
  if (v === "soon") return <span className="text-[12px] text-fg-muted">Coming soon</span>;
  return <span className="tabular-nums">{v}</span>;
}

const COLUMNS: Column<Row>[] = [
  { key: "label", header: "Plan limits", render: (r) => <span className="text-fg-muted">{r.label}</span> },
  ...TIERS.map((t) => ({ key: t, header: TIER_LABELS[t], render: (r: Row) => <CellView v={r.values[t]} /> })),
];

export default function PricingPage() {
  usePageMeta({
    title: "Pricing",
    description: "Aura plans: a free Personal plan, and Team and Enterprise plans through sales. Limits are listed exactly as the product enforces them.",
    path: "/pricing",
  });
  return (
    <>
      <PageHero
        eyebrow="Pricing"
        title="Start free. Talk to us when your team is ready."
        description="The Personal plan is free. Team and Enterprise are arranged with our team; we do not publish prices we have not set."
      />
      <Section bordered={false} className="!pt-0">
        <div className="grid gap-4 md:grid-cols-3">
          {TIERS.map((t) => {
            const c = PLAN_COPY[t];
            const p = TIER_PERMISSIONS[t];
            return (
              <div key={t} className={cn("flex flex-col rounded-lg border bg-panel p-6", t === "team" ? "border-line-strong shadow-soft" : "border-line")}>
                <h2 className="text-[15px] font-semibold text-fg">{TIER_LABELS[t]}</h2>
                <p className="mt-3 text-[26px] font-semibold tracking-tight text-fg">{c.price}</p>
                <p className="mt-2 min-h-[42px] text-[13px] leading-relaxed text-fg-muted">{c.blurb}</p>
                <ul className="mt-5 flex-1 space-y-2 text-[13px] text-fg-muted">
                  <li>{n(p.maxWorkspaces)} workspaces</li>
                  <li>{n(p.maxMembersPerWorkspace)} {p.maxMembersPerWorkspace === 1 ? "member" : "members"} per workspace</li>
                  <li>{n(p.aiActionsPerMonth)} AI actions per month</li>
                </ul>
                <LinkButton to={c.cta.to} variant={c.cta.primary ? "primary" : "secondary"} className="mt-6 w-full">
                  {c.cta.label}
                </LinkButton>
              </div>
            );
          })}
        </div>
        <div className="mt-12">
          <DataTable columns={COLUMNS} rows={ROWS} rowKey={(r) => r.label} caption="Plan comparison" />
          <p className="mt-3 text-[12px] text-fg-subtle">
            AI actions are counted when your workspace uses a connected model. Using Aura without AI does not consume them.
          </p>
        </div>
      </Section>
      <CtaBand />
    </>
  );
}
