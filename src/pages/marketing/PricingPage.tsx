import React from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "../../ui";
import { Container, CtaBand, FaqList, LinkButton, PageHero, SectionHeading } from "../../components/marketing/primitives";
import type { FaqItem } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";
import { TIER_LABELS, TIER_PERMISSIONS } from "../../lib/tierPermissions";

type Tier = "personal" | "team" | "enterprise";
const TIERS: Tier[] = ["personal", "team", "enterprise"];

/** No prices are shown: none are set. Paid plans are arranged with the team. */
const PLAN_COPY: Record<Tier, { name: string; price: string; blurb: string; bar: string; cta: { to: string; label: string; primary?: boolean } }> = {
  personal: {
    name: "Free personal",
    price: "Free",
    blurb: "For one person who wants private, offline-first Markdown notes.",
    bar: "bg-fg-subtle",
    cta: { to: "/register", label: "Start free", primary: true },
  },
  team: {
    name: TIER_LABELS.team,
    price: "Contact sales",
    blurb: "For teams sharing workspaces, with invites and an admin console.",
    bar: "bg-accent",
    cta: { to: "/contact?topic=sales", label: "Contact sales" },
  },
  enterprise: {
    name: TIER_LABELS.enterprise,
    price: "Contact sales",
    blurb: "For organisations that need departments, no plan limits and priority support.",
    bar: "bg-success",
    cta: { to: "/contact?topic=sales", label: "Contact sales" },
  },
};

const n = (v: number) => (v < 0 ? "Unlimited" : v === 0 ? "None" : v.toLocaleString());

type Cell = string | boolean | "soon";
interface Row {
  label: string;
  hint?: string;
  values: Record<Tier, Cell>;
}
interface Group {
  title: string;
  rows: Row[];
}

const all = (v: Cell): Record<Tier, Cell> => ({ personal: v, team: v, enterprise: v });
const map = (fn: (t: Tier) => Cell): Record<Tier, Cell> => ({ personal: fn("personal"), team: fn("team"), enterprise: fn("enterprise") });
const P = TIER_PERMISSIONS;

/** Plan limits come only from TIER_PERMISSIONS. Product features come from features.tsx claims. */
const GROUPS: Group[] = [
  {
    title: "Plan limits",
    rows: [
      { label: "AI actions per month", hint: "Enforced on the server", values: map((t) => n(P[t].aiActionsPerMonth)) },
      { label: "Workspaces", values: map((t) => n(P[t].maxWorkspaces)) },
      { label: "Members per workspace", values: map((t) => n(P[t].maxMembersPerWorkspace)) },
      { label: "Departments", values: map((t) => (P[t].canCreateDepts ? n(P[t].maxDepartments) : false)) },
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
      { label: "Single sign-on", values: map((t) => (P[t].canConfigureSSO ? "soon" : false)) },
      { label: "Audit log export", values: map((t) => (P[t].canExportAuditLogs ? "soon" : false)) },
      { label: "Custom domain", values: map((t) => (P[t].canSetCustomDomain ? "soon" : false)) },
      { label: "Priority support", values: map((t) => P[t].prioritySupport) },
    ],
  },
];

function CellView({ v }: { v: Cell }) {
  if (v === true) return <><Check size={16} className="inline text-accent" aria-hidden /><span className="sr-only">Included</span></>;
  if (v === false) return <><Minus size={16} className="inline text-fg-subtle" aria-hidden /><span className="sr-only">Not included</span></>;
  if (v === "soon") return <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-fg-muted">Coming soon</span>;
  return <span className="tabular-nums text-fg">{v}</span>;
}

const FAQ: FaqItem[] = [
  {
    q: "Why are there no prices for Team and Enterprise?",
    a: "We have not set public prices, so we do not publish any. Tell us about your team and we will talk it through by email.",
  },
  {
    q: "Is the personal plan really free?",
    a: "Yes. It needs no card. Its limits are the ones in the table above.",
  },
  {
    q: "What counts as an AI action?",
    a: "A request your workspace sends to a connected model. Using Aura without AI does not use any. When the monthly limit is reached, AI requests are refused until the next month; everything else keeps working.",
  },
  {
    q: "Do I need AI at all?",
    a: "No. AI is optional. Organisations can also restrict it to self-hosted or local models with a workspace policy.",
  },
  {
    q: "Can I take my notes with me?",
    a: "Yes. Notes are Markdown and any note can be exported as Markdown, HTML or JSON on every plan.",
  },
  {
    q: "How are workspace, member and department limits applied?",
    a: "The admin console shows them for your plan. Today the server enforces the monthly AI action limit; enforcement of the other limits is being added, so treat them as your plan's allowance.",
  },
  {
    q: "How is billing handled?",
    a: "No payment provider is integrated. Paid plans are arranged directly with our team.",
  },
];

export default function PricingPage() {
  usePageMeta({
    title: "Pricing",
    description: "Aura plans: a free personal plan, and Team and Enterprise plans arranged with our team. Limits are listed exactly as the product defines them.",
    path: "/pricing",
  });
  return (
    <>
      <PageHero
        eyebrow="Pricing"
        title="Start free. Talk to us when your team is ready."
        description="The personal plan is free. Team and Enterprise are arranged with our team; we do not publish prices we have not set."
      />

      <section className="py-14 sm:py-20">
        <Container>
          <div className="grid gap-4 md:grid-cols-3">
            {TIERS.map((t) => {
              const c = PLAN_COPY[t];
              const p = P[t];
              return (
                <article key={t} className={cn("flex flex-col overflow-hidden rounded-2xl border bg-panel shadow-panel", t === "team" ? "border-line-strong" : "border-line")}>
                  <div className={cn("h-[3px]", c.bar)} aria-hidden />
                  <div className="flex flex-1 flex-col p-6">
                    <h2 className="text-[15px] font-semibold text-fg">{c.name}</h2>
                    <p className="mt-3 text-[26px] font-semibold tracking-tight text-fg">{c.price}</p>
                    <p className="mt-2 min-h-[42px] text-[13px] leading-relaxed text-fg-muted">{c.blurb}</p>
                    <ul className="mt-5 flex-1 space-y-2.5 border-t border-line pt-5 text-[13px] text-fg-muted">
                      {[
                        `${n(p.aiActionsPerMonth)} AI actions per month`,
                        `${n(p.maxWorkspaces)} workspaces`,
                        `${n(p.maxMembersPerWorkspace)} ${p.maxMembersPerWorkspace === 1 ? "member" : "members"} per workspace`,
                        p.canAccessAdminConsole ? "Admin console" : "Every notes feature",
                        ...(p.canCreateDepts ? ["Departments"] : []),
                      ].map((li) => (
                        <li key={li} className="flex gap-2">
                          <Check size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                          <span>{li}</span>
                        </li>
                      ))}
                    </ul>
                    <LinkButton to={c.cta.to} variant={c.cta.primary ? "primary" : "secondary"} className="mt-6 w-full">
                      {c.cta.label}
                    </LinkButton>
                  </div>
                </article>
              );
            })}
          </div>
        </Container>
      </section>

      <section id="compare" className="scroll-mt-20 bg-surface py-16 sm:py-20">
        <Container>
          <SectionHeading title="Compare plans" description="Limits are read from the same plan definitions the product uses." />
          <div className="mt-10 overflow-x-auto rounded-2xl border border-line bg-panel shadow-panel">
            <table className="w-full min-w-[620px] border-collapse text-left text-[13px]">
              <caption className="sr-only">Plan comparison</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="w-[40%] px-5 py-4 font-medium text-fg-muted">Feature</th>
                  {TIERS.map((t) => (
                    <th key={t} scope="col" className="px-4 py-4 text-[14px] font-semibold text-fg">{PLAN_COPY[t].name}</th>
                  ))}
                </tr>
              </thead>
              {GROUPS.map((g) => (
                <tbody key={g.title}>
                  <tr className="bg-sidebar">
                    <th scope="colgroup" colSpan={4} className="px-5 py-2 text-[11px] font-medium uppercase tracking-[0.08em] text-fg-subtle">{g.title}</th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.label} className="border-t border-line">
                      <th scope="row" className="px-5 py-3 font-normal text-fg-muted">
                        {r.label}
                        {r.hint && <span className="block text-[11px] text-fg-subtle">{r.hint}</span>}
                      </th>
                      {TIERS.map((t) => (
                        <td key={t} className="px-4 py-3"><CellView v={r.values[t]} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p className="mt-3 text-[12px] text-fg-muted">
            Live co-editing is rolling out and the desktop app is in development; neither is tied to a plan yet.
          </p>
        </Container>
      </section>

      <section id="faq" className="scroll-mt-20 py-16 sm:py-20">
        <Container className="grid gap-10 md:grid-cols-[0.8fr_1.2fr]">
          <SectionHeading eyebrow="FAQ" title="Questions about plans" />
          <FaqList items={FAQ} />
        </Container>
      </section>

      <CtaBand />
    </>
  );
}
