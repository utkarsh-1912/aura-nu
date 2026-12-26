import React from "react";
import { cn } from "../../ui";

/** A titled group of settings rows: a small section header, then rows separated by hairlines (no card). */
export function SettingsGroup({ title, description, children, className }: { title?: string; description?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-1.5", className)}>
      {(title || description) && (
        <header className="pb-0.5">
          {title && <h3 className="text-[12px] font-semibold text-fg">{title}</h3>}
          {description && <p className="text-[12px] text-fg-muted">{description}</p>}
        </header>
      )}
      {children}
    </section>
  );
}

/** Label + hint on the left, control on the right. Stacks on narrow widths. */
export function SettingRow({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-10 flex-col gap-1.5 border-b border-line py-2 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <p className="text-[13px] text-fg">{title}</p>
        {hint && <p className="text-[12px] leading-snug text-fg-muted">{hint}</p>}
      </div>
      <div className="min-w-0 shrink-0 sm:max-w-[60%]">{children}</div>
    </div>
  );
}

/** Read-only value in a settings row (truncates, right-aligned on wide screens). */
export function SettingValue({ children }: { children: React.ReactNode }) {
  return <span className="block truncate text-[13px] text-fg-muted sm:text-right">{children}</span>;
}

export function DataTable({ head, rows }: { head: string[]; rows: React.ReactNode[][] }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className="w-full min-w-[420px] text-left text-[12px]">
        <thead>
          <tr className="border-b border-line bg-hover text-fg-muted">
            {head.map((h) => (
              <th key={h} scope="col" className="px-3 py-1.5 font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (
                <td key={j} className="px-3 py-1.5 text-fg">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
