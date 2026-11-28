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
}

export function describeSync(s: SyncState): { label: string; tone: "ok" | "busy" | "warn" | "error"; detail: string } {
  if (!s.online || s.status === "offline")
    return { label: s.pending ? `Offline · ${s.pending} pending` : "Offline", tone: "warn", detail: "Changes are saved on this device and sync when you reconnect." };
  if (s.status === "error") return { label: s.pending ? `Sync failed · ${s.pending} pending` : "Sync failed", tone: "error", detail: "Changes are kept on this device. Select to retry." };
  if (s.status === "syncing") return { label: "Syncing", tone: "busy", detail: "Uploading recent changes." };
  if (s.pending > 0) return { label: `${s.pending} pending`, tone: "busy", detail: "Waiting to upload recent changes." };
  return { label: "Synced", tone: "ok", detail: "All changes are saved to the cloud." };
}

/** Compact sync indicator for navigation surfaces (uses nav tokens so Aura modes recolor it). */
export default function SyncStatusIndicator({ state, collapsed }: { state: SyncState; collapsed?: boolean }) {
  const d = describeSync(state);
  const icon =
    d.tone === "ok" ? <Check size={12} aria-hidden /> :
    d.tone === "busy" ? <RefreshCw size={12} className="motion-safe:animate-spin" aria-hidden /> :
    d.tone === "warn" ? <CloudOff size={12} aria-hidden /> :
    <AlertTriangle size={12} aria-hidden />;
  const dot = d.tone === "ok" ? "bg-success" : d.tone === "busy" ? "bg-accent" : d.tone === "warn" ? "bg-warning" : "bg-danger";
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
