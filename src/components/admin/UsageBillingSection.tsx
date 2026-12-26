import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Alert, Badge, Button, DataTable, Field, Input, Panel, Progress, Skeleton, Stat } from "../../ui";
import type { Column } from "../../ui";
import { getTierPermissions, TIER_LABELS } from "../../lib/tierPermissions";
import type { TierPermissions } from "../../types";
import { ErrorAlert } from "../org/OrgShell";
import { ApiError, formatDate, formatLimit, invalidate, keys, orgApi, useOrg, useResource, useUsage } from "../org/orgApi";
import { apiFetch } from "../../lib/apiClient";
import { DetailRow, SectionHeader, useAdmin } from "./common";

interface LimitRow { id: string; label: string; value: string }

function limitRows(p: TierPermissions): LimitRow[] {
  const yes = (b: boolean) => (b ? "Included" : "Not included");
  return [
    { id: "ai", label: "AI actions per month", value: formatLimit(p.aiActionsPerMonth) },
    { id: "ws", label: "Workspaces", value: formatLimit(p.maxWorkspaces) },
    { id: "mem", label: "Members per workspace", value: formatLimit(p.maxMembersPerWorkspace) },
    { id: "dept", label: "Departments", value: p.canCreateDepts ? formatLimit(p.maxDepartments) : "Not included" },
    { id: "storage", label: "Storage", value: p.storageLimitGB < 0 ? "Unlimited" : `${p.storageLimitGB} GB` },
    { id: "adv", label: "Advanced AI", value: yes(p.canUseAdvancedAI) },
    { id: "sso", label: "SSO and SCIM", value: yes(p.canConfigureSSO) },
    { id: "audit", label: "Audit log export", value: yes(p.canExportAuditLogs) },
    { id: "domain", label: "Custom domain", value: yes(p.canSetCustomDomain) },
    { id: "support", label: "Priority support", value: yes(p.prioritySupport) },
  ];
}

const LIMIT_COLS: Column<LimitRow>[] = [
  { key: "label", header: "Feature", render: (r) => r.label },
  { key: "value", header: "Your plan", align: "right", render: (r) => <span className={r.value === "Not included" ? "text-fg-subtle" : "text-fg"}>{r.value}</span> },
];

export function UsageSection() {
  const { orgId } = useAdmin();
  const org = useOrg(orgId);
  const usage = useUsage(orgId);
  const tier = usage.data?.tier ?? org.data?.tier;
  const u = usage.data;
  const limit = u?.limits.aiActionsPerMonth ?? -1;
  const ratio = limit > 0 && u ? u.usage.actions / limit : 0;

  return (
    <div className="space-y-3">
      <SectionHeader title="Usage and plan" description="Metered AI usage for the current period and the limits of your plan." />
      {usage.error != null && <ErrorAlert error={usage.error} onRetry={usage.reload} />}
      {u && u.scope !== "org" && (
        <Alert tone="warning" title="Showing personal usage">The server resolved your personal account rather than this organisation.</Alert>
      )}
      {usage.loading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : u ? (
        <>
          <Panel className="space-y-2 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[13px] font-medium text-fg">AI actions</p>
              <p className="text-[13px] tabular-nums text-fg-muted">
                <span className="font-semibold text-fg">{u.usage.actions.toLocaleString()}</span> / {formatLimit(limit)}
              </p>
            </div>
            {limit > 0 && <Progress value={u.usage.actions} max={limit} label="AI actions used this period" tone={ratio > 0.9 ? "danger" : ratio > 0.75 ? "warning" : "accent"} />}
            <p className="text-[12px] text-fg-subtle">Period {u.period} · resets {formatDate(u.resetsAt)}{u.remaining !== null ? ` · ${u.remaining.toLocaleString()} remaining` : ""}</p>
          </Panel>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Stat label="Input tokens" value={u.usage.tokensIn.toLocaleString()} hint="this period" />
            <Stat label="Output tokens" value={u.usage.tokensOut.toLocaleString()} hint="this period" />
            <Stat label="Plan" value={TIER_LABELS[u.tier]} />
          </div>
        </>
      ) : null}
      {tier && (
        <section aria-labelledby="plan-limits" className="space-y-2">
          <h3 id="plan-limits" className="text-[14px] font-semibold text-fg">{TIER_LABELS[tier]} plan limits</h3>
          <DataTable dense caption="Plan limits" columns={LIMIT_COLS} rows={limitRows(getTierPermissions(tier))} rowKey={(r) => r.id} />
        </section>
      )}
    </div>
  );
}

// ── Billing (Stripe, server/billing) ─────────────────────────────────────────

type PaidPlan = "team" | "enterprise";
interface StripeSubscription {
  plan: PaidPlan | null;
  tier: "personal" | PaidPlan;
  status: string;
  seats: number | null;
  amount: number | null;
  currency: string | null;
  interval: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  customerId: string | null;
}
interface BillingSummary {
  configured: true;
  provider: "stripe";
  checkoutReady: boolean;
  plans: Array<{ id: PaidPlan; name: string; available: boolean }>;
  subscription: StripeSubscription | null;
}

/** JSON call to the billing routes; errors become ApiError with the server's code. */
async function billingCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    res = await apiFetch(path, { ...init, headers });
  } catch {
    throw new ApiError(0, "network", "Network error");
  }
  let body: any = null;
  try { body = await res.json(); } catch { /* empty or non-JSON */ }
  if (!res.ok) {
    const code = typeof body?.error === "string" ? body.error : `http_${res.status}`;
    throw new ApiError(res.status, code, typeof body?.detail === "string" ? body.detail : `Request failed (${res.status})`, res.headers.get("X-Request-Id") ?? undefined);
  }
  return body as T;
}

const billingBase = (orgId: string) => `/api/org/${encodeURIComponent(orgId)}/billing`;
const isNotConfigured = (e: unknown) => e instanceof ApiError && (e.code === "BILLING_NOT_CONFIGURED" || e.status === 501 || e.code === "billing_not_configured");
const STATUS_TONE: Record<string, "success" | "warning" | "danger" | "neutral"> = {
  active: "success", trialing: "success", past_due: "warning", incomplete: "warning", unpaid: "danger", canceled: "neutral", incomplete_expired: "neutral", paused: "warning",
};
const statusLabel = (s: string) => s.replace(/_/g, " ");
const money = (amount: number, currency: string | null) =>
  (amount / 100).toLocaleString(undefined, { style: "currency", currency: (currency ?? "usd").toUpperCase() });

function ContactSales({ children = "Contact sales" }: { children?: React.ReactNode }) {
  return (
    <a
      href="/contact?topic=sales"
      className="inline-flex h-8 items-center justify-center rounded-md border border-line bg-panel px-3 text-[13px] font-medium text-fg shadow-soft hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      {children}
    </a>
  );
}

export function BillingSection() {
  const { orgId, toast } = useAdmin();
  const [params, setParams] = useSearchParams();
  const facts = useResource(keys.billing(orgId), () => orgApi.getBilling(orgId));
  const summary = useResource(`${keys.billing(orgId)}/subscription`, () => billingCall<BillingSummary>(`${billingBase(orgId)}/subscription`));
  const usedSeats = (facts.data as { usedSeats?: number } | undefined)?.usedSeats;
  const [seats, setSeats] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const checkout = params.get("checkout");

  useEffect(() => {
    if (checkout === "success") invalidate(keys.billing(orgId)); // webhook may already have landed
  }, [checkout, orgId]);

  const dismissCheckout = () => {
    const next = new URLSearchParams(params);
    next.delete("checkout");
    setParams(next, { replace: true });
  };

  const redirect = async (key: string, path: string, body?: unknown) => {
    setBusy(key);
    setActionError(null);
    try {
      const r = await billingCall<{ url: string }>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
      window.location.assign(r.url);
    } catch (e) {
      setActionError(e);
      toast("Could not open Stripe", "error");
      setBusy(null);
    }
  };

  const startCheckout = (plan: PaidPlan) => {
    const n = seats.trim() ? Number(seats) : undefined;
    if (n !== undefined && (!Number.isInteger(n) || n < 1 || n > 10000)) {
      setActionError(new ApiError(400, "invalid_seats", "Seats must be a whole number from 1 to 10,000."));
      return;
    }
    void redirect(`checkout:${plan}`, `${billingBase(orgId)}/checkout`, { plan, ...(n !== undefined ? { seats: n } : {}) });
  };

  const notConfigured = isNotConfigured(summary.error);
  const s = summary.data;
  const sub = s?.subscription ?? null;
  const b = facts.data;

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Billing"
        description="Subscription, seats and renewal."
        action={sub?.customerId ? (
          <Button variant="secondary" loading={busy === "portal"} onClick={() => void redirect("portal", `${billingBase(orgId)}/portal`)}>Manage billing</Button>
        ) : undefined}
      />

      {checkout === "success" && (
        <Alert tone="success" title="Checkout complete" action={<Button size="sm" variant="ghost" onClick={dismissCheckout}>Dismiss</Button>}>
          Your plan changes here once Stripe confirms the payment, usually within a minute.
        </Alert>
      )}
      {checkout === "cancelled" && (
        <Alert tone="info" title="Checkout cancelled" action={<Button size="sm" variant="ghost" onClick={dismissCheckout}>Dismiss</Button>}>
          Nothing was charged.
        </Alert>
      )}
      {actionError != null && <ErrorAlert error={actionError} />}

      {facts.error != null && !isNotConfigured(facts.error) ? (
        <ErrorAlert error={facts.error} onRetry={facts.reload} />
      ) : facts.loading ? (
        <Skeleton className="h-28" />
      ) : b ? (
        <Panel className="p-3">
          <dl className="divide-y divide-line">
            <DetailRow label="Plan">{b.planName ?? b.planId ?? "-"}</DetailRow>
            {usedSeats !== undefined && <DetailRow label="Members">{usedSeats.toLocaleString()}</DetailRow>}
            {sub && (
              <>
                <DetailRow label="Subscription">
                  <Badge tone={STATUS_TONE[sub.status] ?? "neutral"}>{statusLabel(sub.status)}</Badge>
                  {sub.plan && <span className="ml-2 text-fg-muted">{s?.plans.find((p) => p.id === sub.plan)?.name ?? sub.plan}</span>}
                </DetailRow>
                {sub.seats !== null && <DetailRow label="Paid seats">{sub.seats.toLocaleString()}</DetailRow>}
                {sub.amount !== null && (
                  <DetailRow label="Amount">{money(sub.amount, sub.currency)}{sub.interval ? ` per ${sub.interval}` : ""}</DetailRow>
                )}
                {sub.currentPeriodEnd && <DetailRow label={sub.cancelAtPeriodEnd ? "Ends" : "Renews"}>{formatDate(sub.currentPeriodEnd)}</DetailRow>}
              </>
            )}
          </dl>
        </Panel>
      ) : null}

      {notConfigured ? (
        <Alert tone="info" title="Online billing is not set up" action={<ContactSales />}>
          This deployment has no payment provider configured. Paid plans are arranged with our team. Plan limits still apply; see Usage and plan.
        </Alert>
      ) : summary.error != null ? (
        <ErrorAlert error={summary.error} onRetry={summary.reload} />
      ) : summary.loading ? (
        <Skeleton className="h-32" />
      ) : s && sub && sub.status === "past_due" ? (
        <Alert tone="warning" title="Payment past due" action={<Button size="sm" onClick={() => void redirect("portal", `${billingBase(orgId)}/portal`)}>Update payment</Button>}>
          Stripe could not collect the last payment and will retry. Your plan stays active meanwhile.
        </Alert>
      ) : s && (!sub || !["active", "trialing", "past_due"].includes(sub.status)) ? (
        <section aria-labelledby="choose-plan" className="space-y-3">
          <h3 id="choose-plan" className="text-[14px] font-semibold text-fg">Choose a plan</h3>
          {!s.checkoutReady && (
            <Alert tone="warning" title="Checkout needs a public URL">The server administrator must set AURA_PUBLIC_URL before checkout can start.</Alert>
          )}
          <Field label="Seats" hint={`Defaults to your current member count${usedSeats !== undefined ? ` (${usedSeats})` : ""}. You can change it later in Manage billing.`}>
            {(f) => (
              <Input {...f} type="number" inputMode="numeric" min={1} max={10000} value={seats} onChange={(e) => setSeats(e.target.value)} placeholder={usedSeats !== undefined ? String(Math.max(1, usedSeats)) : "1"} className="w-32" />
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            {s.plans.map((p) => (
              <Panel key={p.id} className="flex flex-col gap-2 p-3">
                <div>
                  <p className="text-[14px] font-semibold text-fg">{p.name}</p>
                  <p className="text-[12px] text-fg-muted">The price is shown by Stripe at checkout.</p>
                </div>
                {p.available ? (
                  <Button variant="primary" disabled={!s.checkoutReady || busy !== null} loading={busy === `checkout:${p.id}`} onClick={() => startCheckout(p.id)}>
                    Continue to checkout
                  </Button>
                ) : (
                  <ContactSales />
                )}
              </Panel>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
