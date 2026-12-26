/**
 * Compact page chrome shared by the standalone signed-in pages (Inbox, Meetings, Graph, Integrations, the org pages):
 * one 48px sticky bar with back, title, an optional count/status, at most one primary action and a "More" menu for
 * everything else. Replaces the old "top bar + 80px PageHeader" pair so content starts right under the bar.
 */
import React from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, MoreHorizontal } from "lucide-react";
import { IconButton, LogoMark, Menu, cn, type MenuEntry } from "../../ui";
import { WORKSPACE_HOME } from "./OrgShell";

/** Width and padding every standalone page body uses. */
export const PAGE_BODY = "mx-auto w-full max-w-5xl px-3 py-4 sm:px-6";

/** "More" overflow menu; renders nothing when there are no items. */
export function MoreMenu({ items, label = "More actions", className }: { items: MenuEntry[]; label?: string; className?: string }) {
  if (!items.some((i) => i !== "separator")) return null;
  return (
    <Menu
      align="end"
      items={items}
      trigger={({ toggle, props }) => (
        <IconButton {...(props as object)} label={label} size="sm" onClick={toggle} className={cn("max-md:!h-10 max-md:!w-10", className)}>
          <MoreHorizontal size={16} />
        </IconButton>
      )}
    />
  );
}

/** True while a page is rendered inside the workspace shell (its sidebar already gives navigation and the logo). */
export const PageEmbedContext = React.createContext(false);

export function PageBar({
  title,
  meta,
  actions,
  menu,
  back,
  backLabel = "Back to workspace",
  children,
  className,
}: {
  title: React.ReactNode;
  /** Small text or badge after the title (count, status). */
  meta?: React.ReactNode;
  /** The page's primary action(s). Keep it to one where possible. */
  actions?: React.ReactNode;
  /** Secondary actions, shown in the "More" menu. */
  menu?: MenuEntry[];
  /** Where back goes (default: the workspace). */
  back?: string | (() => void);
  backLabel?: string;
  /** Extra controls between the title and the actions (tabs, filters). */
  children?: React.ReactNode;
  className?: string;
}) {
  const navigate = useNavigate();
  const goBack = () => (typeof back === "function" ? back() : navigate(back ?? WORKSPACE_HOME));
  const embedded = React.useContext(PageEmbedContext);
  return (
    <header className={cn("sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 sm:px-3", className)}>
      {!embedded && (
        <>
          <IconButton label={backLabel} size="sm" onClick={goBack} className="max-md:!h-10 max-md:!w-10">
            <ArrowLeft size={16} />
          </IconButton>
          <LogoMark size={18} />
        </>
      )}
      <h1 className="min-w-0 truncate text-[14px] font-semibold text-fg">{title}</h1>
      {meta && <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-fg-subtle tabular-nums">{meta}</span>}
      {children && <div className="flex min-w-0 items-center gap-2">{children}</div>}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {actions}
        {menu && <MoreMenu items={menu} />}
      </div>
    </header>
  );
}

/** Compact section heading inside a page body: title, optional count, optional actions on the right. */
export function SectionBar({ id, title, icon, count, actions, className }: {
  id?: string; title: string; icon?: React.ReactNode; count?: React.ReactNode; actions?: React.ReactNode; className?: string;
}) {
  return (
    <div className={cn("flex h-10 items-center gap-2 border-b border-line px-3", className)}>
      {icon && <span className="text-fg-muted" aria-hidden>{icon}</span>}
      <h2 id={id} className="truncate text-[13px] font-semibold text-fg">{title}</h2>
      {count !== undefined && count !== null && <span className="text-[12px] text-fg-subtle tabular-nums">{count}</span>}
      {actions && <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

/** One compact strip of KPIs (replaces a row of separate Stat tiles). */
export function StatStrip({ items, className, label = "Summary" }: { items: { label: string; value: React.ReactNode; extra?: React.ReactNode }[]; className?: string; label?: string }) {
  return (
    <section aria-label={label} className={cn("grid grid-cols-2 divide-line overflow-hidden rounded-lg border border-line bg-panel sm:flex sm:divide-x", className)}>
      {items.map((it, i) => (
        <div key={it.label} className={cn("min-w-0 flex-1 px-3 py-2", i % 2 === 1 && "max-sm:border-l max-sm:border-line", i >= 2 && "max-sm:border-t max-sm:border-line")}>
          <p className="truncate text-[11px] text-fg-muted">{it.label}</p>
          <div className="text-[15px] font-semibold tabular-nums text-fg">{it.value}</div>
          {it.extra}
        </div>
      ))}
    </section>
  );
}
