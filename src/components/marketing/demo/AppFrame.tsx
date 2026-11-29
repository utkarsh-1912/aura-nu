import React from "react";
import { ChevronDown, CloudOff, FileText, Folder, PanelLeft, PanelRight, Search, Workflow } from "lucide-react";
import { Avatar, Kbd, cn } from "../../../ui";
import { SAMPLE } from "./script";

export type SyncState = "saved" | "offline" | "syncing" | "synced";

/** Reveal helper: content fades in once `show` is true (instant under reduced motion). */
export function Reveal({ show, children, className, as: Tag = "div" }: { show: boolean; children: React.ReactNode; className?: string; as?: "div" | "li" | "span" }) {
  return (
    <Tag
      aria-hidden={!show || undefined}
      className={cn(
        "motion-safe:transition-[opacity,transform] motion-safe:duration-300 motion-safe:ease-out",
        show ? "opacity-100 translate-y-0" : "pointer-events-none opacity-0 motion-safe:translate-y-1",
        className,
      )}
    >
      {children}
    </Tag>
  );
}

function SyncPill({ state, pending }: { state: SyncState; pending: number }) {
  const map: Record<SyncState, { label: string; cls: string }> = {
    saved: { label: "Saved on device", cls: "bg-success-soft text-success" },
    offline: { label: pending ? `Offline · ${pending} change${pending > 1 ? "s" : ""} queued` : "Offline", cls: "bg-warning-soft text-warning" },
    syncing: { label: `Syncing ${pending} change${pending === 1 ? "" : "s"}`, cls: "bg-accent-soft text-accent" },
    synced: { label: "Synced", cls: "bg-success-soft text-success" },
  };
  const m = map[state];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-[11px] font-medium", m.cls)}>
      {state === "offline" ? <CloudOff size={11} aria-hidden /> : <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden />}
      {m.label}
    </span>
  );
}

function TreeRow({ icon, label, depth = 0, selected, chevron }: { icon: React.ReactNode; label: string; depth?: number; selected?: boolean; chevron?: boolean }) {
  return (
    <div
      className={cn("flex h-8 items-center gap-2 rounded-lg pr-2 text-[12.5px]", selected ? "bg-nav-selected font-medium text-nav-selected-fg" : "text-nav-fg")}
      style={{ paddingLeft: 8 + depth * 14 }}
    >
      {chevron !== undefined && <ChevronDown size={12} className="shrink-0 text-nav-muted" aria-hidden />}
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </div>
  );
}

const PANEL = "min-h-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-panel";

/**
 * Token-built replica of the Aura workspace in its floating-panel look: canvas, tree sidebar, main panel
 * and an optional right panel (the AI chat panel, run panel or share panel). Purely presentational;
 * the scene decides what is inside.
 */
export function AppFrame({
  children,
  side,
  sync = "saved",
  pending = 0,
  presence = [SAMPLE.you],
  active = "note",
}: {
  children: React.ReactNode;
  side?: React.ReactNode;
  sync?: SyncState;
  pending?: number;
  presence?: string[];
  active?: "note" | "workflows";
}) {
  return (
    <div className="rounded-[28px] border border-line bg-canvas p-2 shadow-pop sm:p-2.5">
      <div className="flex h-7 items-center px-2 pb-1">
        <span className="truncate text-[11.5px] font-medium text-fg-muted">Sample walkthrough · no account, nothing saved</span>
      </div>
      <div className="flex h-[460px] gap-2 sm:gap-2.5">
        <aside className={cn(PANEL, "hidden w-[196px] shrink-0 flex-col gap-0.5 bg-nav p-2.5 md:flex")} aria-label="Sample sidebar">
          <div className="mb-1 flex h-7 items-center justify-end px-1.5">
            <PanelLeft size={14} className="text-nav-muted" aria-hidden />
          </div>
          <div className="mb-1 flex h-8 items-center gap-2 rounded-lg px-2 text-[12.5px] text-nav-muted">
            <Search size={13} aria-hidden /> Search <Kbd className="ml-auto">K</Kbd>
          </div>
          <p className="mt-2 px-2 pb-1 text-[11px] font-medium text-nav-muted">Workspace</p>
          <TreeRow
            chevron
            icon={<span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] bg-accent text-[9.5px] font-semibold text-accent-fg" aria-hidden>S</span>}
            label={SAMPLE.workspace}
          />
          <TreeRow depth={1} chevron icon={<Folder size={14} className="shrink-0 text-accent" aria-hidden />} label="Meetings" />
          <TreeRow depth={2} icon={<FileText size={14} className="shrink-0" aria-hidden />} label={SAMPLE.noteTitle} selected={active === "note"} />
          <TreeRow depth={1} icon={<Folder size={14} className="shrink-0 text-nav-muted" aria-hidden />} label="Projects" />
          <TreeRow depth={1} icon={<Folder size={14} className="shrink-0 text-nav-muted" aria-hidden />} label="Research" />
          <p className="mt-3 px-2 pb-1 text-[11px] font-medium text-nav-muted">Automations</p>
          <TreeRow icon={<Workflow size={14} className="shrink-0" aria-hidden />} label="Workflows" selected={active === "workflows"} />
        </aside>
        <div className={cn(PANEL, "flex min-w-0 flex-1 flex-col")}>
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 px-3 sm:px-4">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-[12.5px] font-medium text-fg">
              <FileText size={13} aria-hidden className="shrink-0 text-fg-muted" />
              <span className="truncate">{active === "workflows" ? "Workflows / Meeting notes to reminders" : `Meetings / ${SAMPLE.noteTitle}`}</span>
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <div className="flex -space-x-1.5" aria-label={`${presence.length} ${presence.length === 1 ? "person" : "people"} in this note`}>
                {presence.map((p) => (
                  <Avatar key={p} name={p} size={22} className="ring-2 ring-panel" />
                ))}
              </div>
              <SyncPill state={sync} pending={pending} />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
        </div>
        {side && (
          <div className={cn(PANEL, "hidden w-[292px] shrink-0 flex-col lg:flex")}>
            <div className="flex h-11 shrink-0 items-center gap-2 px-3" aria-hidden>
              <PanelRight size={13} className="text-fg-muted" />
              <span className="flex-1" />
              <span className="inline-flex h-6 items-center rounded-full border border-line px-2 text-[10.5px] text-fg-muted">Clear chat</span>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden">{side}</div>
          </div>
        )}
      </div>
    </div>
  );
}

/** The sample note body, shared by several scenes. `lines` limits how many bullet lines are shown. */
export function NoteBody({
  beat,
  showTitle = true,
  showAttendees = true,
  lines = 3,
  showTag = true,
  highlightLine,
  extra,
}: {
  beat?: number;
  showTitle?: boolean;
  showAttendees?: boolean;
  lines?: number;
  showTag?: boolean;
  highlightLine?: number;
  extra?: React.ReactNode;
}) {
  const bullets = [
    "Decided: ship the import improvements in the next release.",
    "Alex to draft the release notes by Thursday.",
    "Sam to review the security questionnaire by Friday.",
    "Jordan to schedule three customer interviews next Tuesday.",
  ];
  void beat;
  return (
    <div className="space-y-3 px-5 py-5 sm:px-8 sm:py-7">
      <Reveal show={showTitle}>
        <h3 className="text-[22px] font-semibold tracking-tight text-fg">{SAMPLE.noteTitle}</h3>
      </Reveal>
      <Reveal show={showAttendees} className="text-[12px] text-fg-subtle">
        Attendees: Alex, Sam, Jordan
      </Reveal>
      <ul className="space-y-1.5 font-mono text-[12.5px] leading-relaxed text-fg-muted">
        {bullets.map((b, i) => (
          <Reveal key={b} as="li" show={i <= lines} className={cn("rounded px-1.5 -mx-1.5", highlightLine === i && "bg-accent-soft text-fg")}>
            - {b}
          </Reveal>
        ))}
      </ul>
      <Reveal show={showTag} className="flex gap-1.5">
        <span className="inline-flex items-center rounded bg-accent-soft px-1.5 py-0.5 font-mono text-[11px] text-accent">#meeting</span>
      </Reveal>
      {extra}
    </div>
  );
}
