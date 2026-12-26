import React from "react";
import { Panel, cn } from "../../ui";

/** Titled card used across the dashboard: a 40px header row and a compact body. */
export function Card({
  title,
  icon,
  right,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <Panel className={cn("flex min-w-0 flex-col", className)}>
      <div className="flex h-10 items-center justify-between gap-2 border-b border-line px-3">
        <h3 className="flex min-w-0 items-center gap-2 text-[13px] font-semibold text-fg">
          {icon && <span className="flex text-fg-subtle" aria-hidden>{icon}</span>}
          <span className="truncate">{title}</span>
        </h3>
        {right && <div className="flex shrink-0 items-center gap-1.5 text-[12px] text-fg-muted">{right}</div>}
      </div>
      <div className={cn("p-3", bodyClassName)}>{children}</div>
    </Panel>
  );
}

/** One-line empty hint: no illustration, no dashed box. */
export function InlineEmpty({ icon, children, action }: { icon?: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-2 py-1 text-[13px] text-fg-muted">
      {icon && <span className="flex text-fg-subtle" aria-hidden>{icon}</span>}
      <p className="min-w-0 flex-1">{children}</p>
      {action}
    </div>
  );
}

/** Dense KPI cell, meant to sit in a single bordered strip (see Dashboard). */
export function StatCell({ label, value, className }: { label: string; value: React.ReactNode; className?: string }) {
  return (
    <div className={cn("min-w-0 px-3 py-2", className)}>
      <p className="truncate text-[11.5px] text-fg-muted">{label}</p>
      <p className="text-[18px] font-semibold leading-tight tabular-nums tracking-tight text-fg">{value}</p>
    </div>
  );
}

export function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}
