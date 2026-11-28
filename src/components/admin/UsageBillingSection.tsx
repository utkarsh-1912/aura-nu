import React from "react";
import { Alert, Badge, DataTable, Panel, Progress, Skeleton, Stat } from "../../ui";
import type { Column } from "../../ui";
import { getTierPermissions, TIER_LABELS } from "../../lib/tierPermissions";
import type { TierPermissions } from "../../types";
import { ErrorAlert } from "../org/OrgShell";
import { ApiError, formatDate, formatLimit, keys, orgApi, useOrg, useResource, useUsage } from "../org/orgApi";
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
    <div className="space-y-4">
      <SectionHeader title="Usage and plan" description="Metered AI usage for the current period and the limits of your plan." />
      {usage.error != null && <ErrorAlert error={usage.error} onRetry={usage.reload} />}
      {u && u.scope !== "org" && (
        <Alert tone="warning" title="Showing personal usage">The server resolved your personal account rather than this organisation.</Alert>
      )}
      {usage.loading ? (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>
      ) : u ? (
        <>
          <Panel className="space-y-2 p-4">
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
          <DataTable caption="Plan limits" columns={LIMIT_COLS} rows={limitRows(getTierPermissions(tier))} rowKey={(r) => r.id} />
        </section>
      )}
    </div>
  );
}

export function BillingSection() {
  const { orgId } = useAdmin();
  const res = useResource(keys.billing(orgId), () => orgApi.getBilling(orgId));
  const notConfigured = res.error instanceof ApiError && (res.error.status === 501 || res.error.code === "billing_not_configured");
  const b = res.data;

  return (
    <div className="space-y-4">
      <SectionHeader title="Billing" description="Subscription, seats and renewal." />
      {notConfigured ? (
        <Alert tone="info" title="Billing is not set up">
          This deployment has no payment provider configured, so there are no invoices or payment methods to manage. Plan limits still apply; see Usage and plan.
        </Alert>
      ) : res.error != null ? (
        <ErrorAlert error={res.error} onRetry={res.reload} />
      ) : res.loading ? (
        <Skeleton className="h-40" />
      ) : b ? (
        <Panel className="p-4">
          <dl className="divide-y divide-line">
            <DetailRow label="Plan">{b.planName ?? b.planId ?? "-"}</DetailRow>
            <DetailRow label="Status">{b.status ? <Badge tone={b.status === "active" ? "success" : "warning"}>{b.status}</Badge> : "-"}</DetailRow>
            {b.seats !== undefined && <DetailRow label="Seats">{b.seats.toLocaleString()}</DetailRow>}
            {b.amount !== undefined && (
              <DetailRow label="Amount">
                {(b.amount / 100).toLocaleString(undefined, { style: "currency", currency: (b.currency ?? "usd").toUpperCase() })}
              </DetailRow>
            )}
            <DetailRow label="Last billed">{formatDate(b.billedAt)}</DetailRow>
            <DetailRow label="Renews">{formatDate(b.nextRenewalAt)}</DetailRow>
          </dl>
        </Panel>
      ) : null}
    </div>
  );
}
