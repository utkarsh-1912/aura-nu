import React, { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { cn } from "./cn";

/** Standard 56px page header: breadcrumbs/title/description left, actions right. */
export function PageHeader({
  title,
  description,
  breadcrumbs,
  actions,
  className,
}: {
  title: string;
  description?: string;
  breadcrumbs?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex flex-wrap items-end justify-between gap-3 border-b border-line px-6 pt-5 pb-4", className)}>
      <div className="min-w-0 space-y-1">
        {breadcrumbs}
        <h1 className="truncate text-[20px] font-semibold tracking-tight text-fg">{title}</h1>
        {description && <p className="text-[13px] text-fg-muted">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </header>
  );
}

export interface Crumb {
  label: string;
  href?: string;
  onClick?: () => void;
}
export function Breadcrumbs({ items, className }: { items: Crumb[]; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={className}>
      <ol className="flex flex-wrap items-center gap-1 text-[12px] text-fg-subtle">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${c.label}-${i}`} className="flex items-center gap-1">
              {last || (!c.href && !c.onClick) ? (
                <span aria-current={last ? "page" : undefined} className={last ? "text-fg-muted" : undefined}>{c.label}</span>
              ) : (
                <a href={c.href ?? "#"} onClick={(e) => { if (c.onClick) { e.preventDefault(); c.onClick(); } }} className="hover:text-fg">
                  {c.label}
                </a>
              )}
              {!last && <span aria-hidden>/</span>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export type AlertTone = "info" | "success" | "warning" | "danger";
const ALERT: Record<AlertTone, string> = {
  info: "border-line bg-sidebar text-fg",
  success: "border-success/30 bg-success-soft text-fg",
  warning: "border-warning/30 bg-warning-soft text-fg",
  danger: "border-danger/30 bg-danger-soft text-fg",
};
const ALERT_DOT: Record<AlertTone, string> = { info: "bg-accent", success: "bg-success", warning: "bg-warning", danger: "bg-danger" };

/** Inline, persistent message. Errors use role="alert", everything else role="status". */
export function Alert({
  tone = "info",
  title,
  children,
  action,
  className,
}: {
  tone?: AlertTone;
  title: string;
  children?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={cn("flex items-start gap-3 rounded-lg border px-3.5 py-3", ALERT[tone], className)}>
      <span className={cn("mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full", ALERT_DOT[tone])} aria-hidden />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="text-[13px] font-medium">{title}</p>
        {children && <div className="text-[13px] text-fg-muted">{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

/** KPI tile. `hint` is a short qualifier ("this month"); never invent a trend. */
export function Stat({ label, value, hint, className }: { label: string; value: React.ReactNode; hint?: string; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-line bg-panel px-4 py-3", className)}>
      <p className="text-[12px] text-fg-muted">{label}</p>
      <p className="mt-1 text-[20px] font-semibold tabular-nums tracking-tight text-fg">{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-fg-subtle">{hint}</p>}
    </div>
  );
}

/** Determinate progress bar (usage, quotas). */
export function Progress({ value, max = 100, label, tone = "accent", className }: { value: number; max?: number; label: string; tone?: "accent" | "warning" | "danger"; className?: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bar = tone === "danger" ? "bg-danger" : tone === "warning" ? "bg-warning" : "bg-accent";
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} className={cn("h-1.5 w-full overflow-hidden rounded-full bg-hover", className)}>
      <div className={cn("h-full rounded-full transition-[width] duration-300", bar)} style={{ width: `${pct}%` }} />
    </div>
  );
}

export interface Column<T> {
  key: string;
  header: string;
  render: (row: T) => React.ReactNode;
  className?: string;
  /** Hide this column below the `sm` breakpoint. */
  hideOnMobile?: boolean;
  align?: "left" | "right";
}

/** Dense data table. Scrolls inside its own container on small screens. */
export function DataTable<T>({
  columns,
  rows,
  rowKey,
  empty,
  loading,
  onRowClick,
  caption,
  className,
  dense,
}: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Shorter rows (36px) for dense admin tables. */
  dense?: boolean;
  empty?: React.ReactNode;
  loading?: boolean;
  onRowClick?: (row: T) => void;
  caption?: string;
  className?: string;
}) {
  return (
    <div className={cn("overflow-x-auto rounded-lg border border-line bg-panel", className)}>
      <table className="w-full border-collapse text-[13px]">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-line bg-sidebar">
            {columns.map((c) => (
              <th
                key={c.key}
                scope="col"
                className={cn(
                  "h-9 px-3 text-left text-[12px] font-medium text-fg-muted whitespace-nowrap",
                  c.align === "right" && "text-right",
                  c.hideOnMobile && "max-sm:hidden",
                  c.className,
                )}
              >
                {c.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? Array.from({ length: 4 }).map((_, i) => (
                <tr key={`sk${i}`} className="border-b border-line last:border-0">
                  {columns.map((c) => (
                    <td key={c.key} className={cn(dense ? "h-9 px-3" : "h-11 px-3", c.hideOnMobile && "max-sm:hidden")}>
                      <div className="h-3 w-2/3 animate-pulse rounded bg-hover" />
                    </td>
                  ))}
                </tr>
              ))
            : rows.map((r) => (
                <tr
                  key={rowKey(r)}
                  onClick={onRowClick ? () => onRowClick(r) : undefined}
                  onKeyDown={onRowClick ? (e) => { if (e.key === "Enter") onRowClick(r); } : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  className={cn(
                    "border-b border-line last:border-0",
                    onRowClick && "cursor-pointer hover:bg-hover focus-visible:bg-hover focus-visible:outline-none",
                  )}
                >
                  {columns.map((c) => (
                    <td
                      key={c.key}
                      className={cn(dense ? "h-9 px-3 text-fg" : "h-11 px-3 text-fg", c.align === "right" && "text-right tabular-nums", c.hideOnMobile && "max-sm:hidden", c.className)}
                    >
                      {c.render(r)}
                    </td>
                  ))}
                </tr>
              ))}
        </tbody>
      </table>
      {!loading && rows.length === 0 && empty && <div className="border-t border-line">{empty}</div>}
    </div>
  );
}

/** Side drawer for detail views and filters (full-height bottom sheet on phones). */
export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  side = "right",
  width = 420,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  side?: "right" | "left";
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/30" onClick={onClose} aria-hidden />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{ width: `min(100vw, ${width}px)` }}
        className={cn(
          "absolute top-0 bottom-0 flex flex-col border-line bg-raised shadow-pop outline-none",
          side === "right" ? "right-0 border-l" : "left-0 border-r",
        )}
      >
        <div className="flex h-12 items-center justify-between border-b border-line px-4">
          <h2 id={titleId} className="text-[14px] font-semibold text-fg">{title}</h2>
          <button aria-label="Close" onClick={onClose} className="flex h-8 w-8 items-center justify-center rounded-md text-fg-muted hover:bg-hover hover:text-fg">
            <svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3 pb-[max(12px,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
