import React from "react";
import { Alert, Badge, Button, Progress, Skeleton } from "../../ui";
import { describePolicy, formatReset, type UsageState } from "./usage";

/** AI usage vs quota plus effective policy, from GET /api/usage. Renders all states honestly. */
export function UsageSummary({ state, onRetry, compact }: { state: UsageState; onRetry?: () => void; compact?: boolean }) {
  if (state.status === "loading") {
    return (
      <div className="space-y-2" aria-busy="true">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-1.5 w-full" />
        <Skeleton className="h-3 w-24" />
      </div>
    );
  }
  if (state.status === "signed-out") {
    return <p className="text-[13px] text-fg-muted">Sign in to see AI usage for your account.</p>;
  }
  if (state.status === "unsupported") {
    return <p className="text-[13px] text-fg-muted">Usage reporting is not enabled on this server.</p>;
  }
  if (state.status === "error") {
    return (
      <Alert
        tone="warning"
        title="Could not load AI usage"
        action={onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}
      >
        {state.message}
      </Alert>
    );
  }

  const { data } = state;
  const limit = data.limits.aiActionsPerMonth;
  const used = data.usage.actions;
  const unlimited = limit < 0;
  const ratio = unlimited || limit === 0 ? 0 : used / limit;
  const tone = ratio >= 1 ? "danger" : ratio >= 0.8 ? "warning" : "accent";
  const policy = describePolicy(data.aiPolicy);
  const reset = formatReset(data.resetsAt);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="text-[13px] text-fg">
            <span className="text-[16px] font-semibold tabular-nums">{used.toLocaleString()}</span>
            <span className="text-fg-muted"> {unlimited ? "AI actions this month" : `of ${limit.toLocaleString()} AI actions`}</span>
          </p>
          <Badge className="capitalize">{data.tier}</Badge>
        </div>
        {!unlimited && <Progress value={Math.min(used, limit)} max={Math.max(limit, 1)} tone={tone} label="AI actions used this month" />}
        <p className="text-[12px] text-fg-muted">
          {unlimited ? "No monthly limit on this plan." : `${(data.remaining ?? Math.max(0, limit - used)).toLocaleString()} remaining`}
          {reset && ` · resets ${reset}`}
        </p>
      </div>
      {!compact && policy && (
        <div className="flex items-start justify-between gap-3 border-t border-line pt-3">
          <div className="min-w-0">
            <p className="text-[12px] text-fg-muted">AI policy</p>
            <p className="text-[13px] text-fg">{policy.detail}</p>
          </div>
          <Badge tone={data.aiPolicy === "cloud-allowed" ? "neutral" : "warning"}>{policy.label}</Badge>
        </div>
      )}
      {ratio >= 1 && <Alert tone="danger" title="Quota reached">AI actions are paused until the quota resets{reset ? ` on ${reset}` : ""}.</Alert>}
    </div>
  );
}
