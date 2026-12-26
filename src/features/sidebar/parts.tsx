/**
 * Small presentational pieces of the reference-style sidebar. Navigation surface: nav tokens only,
 * so Aura modes recolor everything here.
 */
import React from "react";
import { ChevronRight } from "lucide-react";
import { Tooltip, cn } from "../../ui";
import { workspaceColor, workspaceInitial } from "./tree";

/** Row geometry shared by every sidebar row: 30px (40px on phones), 13.5px text, 16px icons, 8px inset. */
export const NAV_ROW =
  "group relative flex h-[30px] w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13.5px] outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent max-md:h-10";
export const NAV_IDLE = "text-nav-fg hover:bg-nav-hover";
export const NAV_SELECTED = "bg-nav-selected text-nav-selected-fg";

/** Muted section label ("Workspace", "Recent notes"); collapsible when `onToggle` is given. */
export function SectionLabel({
  label,
  open,
  onToggle,
  action,
  count,
  id,
}: {
  label: string;
  open?: boolean;
  onToggle?: () => void;
  action?: React.ReactNode;
  count?: number;
  id?: string;
}) {
  return (
    <div className="flex h-7 items-center justify-between pl-2 pr-0.5" id={id}>
      {onToggle ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="group/sl flex min-w-0 items-center gap-1 rounded text-[12px] font-medium text-nav-muted outline-none hover:text-nav-fg focus-visible:outline-2 focus-visible:outline-accent"
        >
          <span className="truncate">{label}</span>
          <ChevronRight
            size={12}
            aria-hidden
            className={cn(
              "shrink-0 transition-transform duration-150 group-hover/sl:opacity-100 group-focus-visible/sl:opacity-100",
              open ? "rotate-90 opacity-0" : "opacity-100",
            )}
          />
        </button>
      ) : (
        <span className="truncate text-[12px] font-medium text-nav-muted">{label}</span>
      )}
      <span className="flex shrink-0 items-center gap-1">
        {count !== undefined && count > 0 && <span className="pr-1.5 text-[12px] tabular-nums text-nav-muted">{count}</span>}
        {action}
      </span>
    </div>
  );
}

/** Colored rounded square with the workspace initial (reference: colored workspace icon). */
export function WorkspaceGlyph({ id, name, size = 18 }: { id: string; name: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 select-none items-center justify-center rounded-[5px] font-semibold leading-none text-white"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.58), background: workspaceColor(id) }}
    >
      {workspaceInitial(name)}
    </span>
  );
}

/** Count pill used for notifications (`bg-danger`), hidden when 0. */
export function CountPill({ count, label }: { count: number; label: string }) {
  if (!count) return null;
  return (
    <span
      aria-label={label}
      className="ml-auto inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[11px] font-semibold tabular-nums leading-none text-danger-fg"
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/** 40px icon button for the collapsed rail, with a right-side tooltip. */
export const RailButton = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; dot?: boolean }
>(function RailButton({ label, active, dot, className, children, ...rest }, ref) {
  return (
    <Tooltip text={label} side="right">
      <button
        ref={ref}
        type="button"
        aria-label={label}
        {...rest}
        className={cn(
          "relative flex h-10 w-10 items-center justify-center rounded-lg outline-none transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent",
          active ? NAV_SELECTED : "text-nav-muted hover:bg-nav-hover hover:text-nav-fg",
          className,
        )}
      >
        {children}
        {dot && <span aria-hidden className="absolute right-2 top-2 h-2 w-2 rounded-full bg-danger ring-2 ring-nav" />}
      </button>
    </Tooltip>
  );
});
