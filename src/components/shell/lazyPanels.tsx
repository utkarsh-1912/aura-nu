import React, { lazy } from "react";
import { Skeleton, Spinner } from "../../ui";

/**
 * Heavy, rarely-first-paint panels are split into their own chunks. Each loader is memoised so
 * calling `prefetch.x()` on hover / idle / shortcut warms the same promise React.lazy uses.
 */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null;
  return () => {
    if (!p) p = load().catch((err) => { p = null; throw err; });
    return p;
  };
}

const loaders = {
  ai: once(() => import("../AiPanel")),
  dashboard: once(() => import("../Dashboard")),
  settings: once(() => import("../SettingsModal")),
  palette: once(() => import("../CommandPalette")),
  importer: once(() => import("../../features/import/ImportPanel")),
  history: once(() => import("../views/VersionHistoryDrawer")),
  ink: once(() => import("./SketchDialog")),
  board: once(() => import("../../features/board/BoardView")),
  table: once(() => import("../../features/views/TableView").then((m) => ({ default: m.TableView }))),
  calendar: once(() => import("../../features/views/CalendarView").then((m) => ({ default: m.CalendarView }))),
};

export type PanelId = keyof typeof loaders;

export const prefetch: Record<PanelId, () => void> = Object.fromEntries(
  Object.entries(loaders).map(([k, load]) => [k, () => void load().catch(() => {})]),
) as Record<PanelId, () => void>;

/** Warm the chunks most likely to be opened next, without competing with first paint. */
export function prefetchWhenIdle(ids: PanelId[]) {
  const run = () => ids.forEach((id) => prefetch[id]());
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
  if (w.requestIdleCallback) w.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}

export const LazyAiPanel = lazy(loaders.ai);
export const LazyDashboard = lazy(loaders.dashboard);
export const LazySettingsModal = lazy(loaders.settings);
export const LazyCommandPalette = lazy(loaders.palette);
export const LazyImportPanel = lazy(loaders.importer);
export const LazyVersionHistoryDrawer = lazy(loaders.history);
export const LazySketchDialog = lazy(loaders.ink);
export const LazyBoardView = lazy(loaders.board);
export const LazyTableView = lazy(loaders.table);
export const LazyCalendarView = lazy(loaders.calendar);

// ---- Suspense fallbacks (shapes match the real panels so nothing jumps) ----

export function PaneSkeleton({ label = "Loading" }: { label?: string }) {
  return (
    <div className="flex h-full w-full flex-col" role="status" aria-label={label} aria-busy="true">
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-line px-6">
        <Skeleton className="h-4 w-40" />
      </div>
      <div className="flex flex-col gap-4 p-6">
        <Skeleton className="h-6 w-64" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
          <Skeleton className="h-20" />
        </div>
        <Skeleton className="h-40" />
      </div>
    </div>
  );
}

export function SidePanelSkeleton() {
  return (
    <aside className="flex h-full w-[360px] max-w-full shrink-0 flex-col overflow-hidden bg-panel md:rounded-2xl md:border md:border-line md:shadow-panel" role="status" aria-label="Loading assistant" aria-busy="true">
      <div className="flex h-12 items-center border-b border-line px-4">
        <Skeleton className="h-4 w-28" />
      </div>
      <div className="flex flex-col gap-3 p-4">
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
        <Skeleton className="h-9" />
      </div>
    </aside>
  );
}

/** Overlay fallback for dialogs: nothing visual until slow (>~150ms) loads, then a small spinner. */
export function OverlayFallback() {
  const [show, setShow] = React.useState(false);
  React.useEffect(() => {
    const t = setTimeout(() => setShow(true), 150);
    return () => clearTimeout(t);
  }, []);
  if (!show) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center" role="status" aria-label="Loading">
      <div className="rounded-lg border border-line bg-raised p-3 shadow-pop">
        <Spinner size={18} />
      </div>
    </div>
  );
}
