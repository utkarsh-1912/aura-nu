import React from "react";
import { CloudOff, RefreshCw, Check, AlertTriangle } from "lucide-react";
import { cn } from "../../ui";

export interface SyncState {
  /** From useNoteSync: "idle" | "syncing" | "offline" | "error". */
  status: string;
  /** Local changes not yet acknowledged by the server. */
  pending: number;
  /** navigator.onLine, kept current by online/offline events. */
  online: boolean;
  onRetry?: () => void;
  /** Last sync failure from the server or network, when status is "error". */
  error?: string | null;
}

/** Turns a sync failure message into a short, actionable explanation. */
export function explainSyncError(error?: string | null): string {
  if (!error) return "";
  const status = Number(/\b(\d{3})\b/.exec(error)?.[1]);
  if (/storage_unavailable/.test(error)) return "The server has no database configured (DATABASE_URL).";
  if (status === 401) return "The server could not verify your sign-in. Sign out and in again; if it persists, check FIREBASE_PROJECT_ID on the server.";
  if (status === 403) return "The server refused access to these notes.";
  if (status === 404) return "The sync API was not found on this server (is the API running at /api?).";
  if (status === 413) return "A note is too large to sync.";
  if (status === 429) return "Too many requests; sync will retry shortly.";
  if (status >= 500) return `The server failed (${status}). Check the server logs.`;
  return error;
}

export function describeSync(s: SyncState): { label: string; tone: "ok" | "busy" | "warn" | "error"; detail: string } {
  if (!s.online || s.status === "offline")
    return { label: s.pending ? `Offline · ${s.pending} pending` : "Offline", tone: "warn", detail: "Changes are saved on this device and sync when you reconnect." };
  if (s.status === "error") {
    const why = explainSyncError(s.error);
    return { label: s.pending ? `Sync failed · ${s.pending} pending` : "Sync failed", tone: "error", detail: `${why ? `${why} ` : ""}Changes are kept on this device. Select to retry.` };
  }
  if (s.status === "syncing") return { label: "Syncing", tone: "busy", detail: "Uploading recent changes." };
  if (s.pending > 0) return { label: `${s.pending} pending`, tone: "busy", detail: "Waiting to upload recent changes." };
  return { label: "Synced", tone: "ok", detail: "All changes are saved to the cloud." };
}

/**
 * Compact sync indicator for navigation surfaces (uses nav tokens so Aura modes recolor it).
 * `collapsed`: dot only, full width (icon rail). `iconOnly`: a square icon button that sits beside
 * the account row; the label stays available as its accessible name and tooltip.
 */
export default function SyncStatusIndicator({ state, collapsed, iconOnly }: { state: SyncState; collapsed?: boolean; iconOnly?: boolean }) {
  const d = describeSync(state);
  const icon =
    d.tone === "ok" ? <Check size={iconOnly ? 14 : 12} aria-hidden /> :
    d.tone === "busy" ? <RefreshCw size={iconOnly ? 14 : 12} className="motion-safe:animate-spin" aria-hidden /> :
    d.tone === "warn" ? <CloudOff size={iconOnly ? 14 : 12} aria-hidden /> :
    <AlertTriangle size={iconOnly ? 14 : 12} aria-hidden />;
  const dot = d.tone === "ok" ? "bg-success" : d.tone === "busy" ? "bg-accent" : d.tone === "warn" ? "bg-warning" : "bg-danger";
  if (iconOnly) {
    const tint = d.tone === "ok" ? "text-nav-muted" : d.tone === "busy" ? "text-accent" : d.tone === "warn" ? "text-warning" : "text-danger";
    return (
      <button
        type="button"
        role="status"
        aria-live="polite"
        title={`${d.label}. ${d.detail}`}
        aria-label={`${d.label}. ${d.detail}`}
        onClick={state.onRetry}
        className={cn(
          "relative flex h-8 w-8 shrink-0 items-center justify-center rounded-md outline-none transition-colors hover:bg-nav-hover hover:text-nav-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10 max-md:w-10",
          tint,
        )}
      >
        {icon}
        {state.pending > 0 && d.tone !== "ok" && (
          <span className="absolute right-0.5 top-0.5 min-w-[14px] rounded-full bg-nav px-0.5 text-center text-[9px] font-semibold leading-[14px] tabular-nums text-nav-fg ring-1 ring-nav-line">
            {state.pending > 99 ? "99+" : state.pending}
          </span>
        )}
      </button>
    );
  }
  return (
    <button
      type="button"
      role="status"
      aria-live="polite"
      title={d.detail}
      aria-label={`${d.label}. ${d.detail}`}
      onClick={state.onRetry}
      className={cn(
        "flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-nav-muted outline-none transition-colors hover:bg-nav-hover hover:text-nav-fg focus-visible:outline-2 focus-visible:outline-accent",
        collapsed ? "w-full justify-center" : "w-full",
      )}
    >
      <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dot)} aria-hidden />
      {!collapsed && <span className="min-w-0 flex-1 truncate text-left tabular-nums">{d.label}</span>}
      {!collapsed && <span className="shrink-0">{icon}</span>}
    </button>
  );
}
