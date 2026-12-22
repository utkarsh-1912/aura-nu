/**
 * Board / Table / Calendar / List toggle. Props-only; persistence per user and workspace via useViewPreference.
 */
import React, { useCallback, useEffect, useState } from "react";
import { CalendarDays, LayoutGrid, List, Table2 } from "lucide-react";
import { Segmented } from "../../ui";
import type { TabItem } from "../../ui";
import { VIEW_KINDS, readViewPref, writeViewPref, type ViewKind } from "./model";

const ITEMS: Record<ViewKind, TabItem<ViewKind>> = {
  board: { id: "board", label: "Board", icon: <LayoutGrid size={13} aria-hidden /> },
  table: { id: "table", label: "Table", icon: <Table2 size={13} aria-hidden /> },
  calendar: { id: "calendar", label: "Calendar", icon: <CalendarDays size={13} aria-hidden /> },
  list: { id: "list", label: "List", icon: <List size={13} aria-hidden /> },
};

export interface ViewSwitcherProps {
  value: ViewKind;
  onChange: (v: ViewKind) => void;
  /** Subset / order of views to offer (default: all four). */
  views?: readonly ViewKind[];
  size?: "sm" | "md";
  /** Hide labels below the sm breakpoint (icons stay, with accessible names). */
  compact?: boolean;
  className?: string;
}

export function ViewSwitcher({ value, onChange, views = VIEW_KINDS, size = "sm", compact, className }: ViewSwitcherProps) {
  const items = views.map((v) =>
    compact
      ? { ...ITEMS[v], label: "", icon: <span className="inline-flex items-center gap-1" aria-label={ITEMS[v].label} title={ITEMS[v].label}>{ITEMS[v].icon}</span> }
      : ITEMS[v],
  );
  return (
    <div aria-label="View" className={className}>
      <Segmented items={items} value={value} onChange={onChange} size={size} />
    </div>
  );
}

/** The view chosen by `userEmail` in `workspaceId`, persisted on this device (localStorage key aura-view:<email>:<workspace>). */
export function useViewPreference(userEmail: string, workspaceId: string, fallback: ViewKind = "board"): [ViewKind, (v: ViewKind) => void] {
  const [view, setView] = useState<ViewKind>(() => readViewPref(userEmail, workspaceId, fallback));
  useEffect(() => {
    setView(readViewPref(userEmail, workspaceId, fallback));
  }, [userEmail, workspaceId, fallback]);
  const set = useCallback(
    (v: ViewKind) => {
      setView(v);
      writeViewPref(userEmail, workspaceId, v);
    },
    [userEmail, workspaceId],
  );
  return [view, set];
}

export default ViewSwitcher;
