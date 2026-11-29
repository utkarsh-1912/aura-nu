import React from "react";
import { CloudOff, FileText, Folder, Search, Workflow } from "lucide-react";
import { Avatar, Kbd, Logo, cn } from "../../../ui";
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

/**
 * Token-built replica of the Aura workspace chrome: sidebar, note list, editor and an optional side panel.
 * Purely presentational; the scene decides what is inside.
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
    <div className="overflow-hidden rounded-lg border border-line bg-surface shadow-pop">
      <div className="flex h-9 items-center gap-1.5 border-b border-line bg-sidebar px-3">
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" aria-hidden />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" aria-hidden />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" aria-hidden />
        <span className="ml-3 truncate text-[11px] font-medium text-fg-subtle">Sample walkthrough · no account, nothing saved</span>
      </div>
      <div className="grid h-[460px] grid-cols-1 md:grid-cols-[168px_1fr]">
        <aside className="hidden flex-col gap-0.5 border-r border-line bg-sidebar p-2 md:flex" aria-label="Sample sidebar">
          <div className="mb-2 px-1.5 py-1"><Logo size={18} /></div>
          <div className="mb-1 truncate px-2 text-[11px] text-fg-subtle">{SAMPLE.workspace}</div>
          <div className="flex h-7 items-center gap-2 rounded-md bg-hover px-2 text-[12px] text-fg-subtle">
            <Search size={12} aria-hidden /> Search <Kbd className="ml-auto">K</Kbd>
          </div>
          <div className="mt-3 px-2 text-[11px] font-medium text-fg-subtle">Folders</div>
          {["Meetings", "Projects", "Research"].map((f, i) => (
            <div key={f} className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-[12px]", i === 0 && active === "note" ? "bg-active text-fg" : "text-fg-muted")}>
              <Folder size={12} aria-hidden /> {f}
            </div>
          ))}
          <div className="mt-3 px-2 text-[11px] font-medium text-fg-subtle">Automations</div>
          <div className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-[12px]", active === "workflows" ? "bg-active text-fg" : "text-fg-muted")}>
            <Workflow size={12} aria-hidden /> Workflows
          </div>
        </aside>
        <div className="flex min-w-0 flex-col">
          <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-line px-3 sm:px-4">
            <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] text-fg-muted">
              <FileText size={12} aria-hidden className="shrink-0" />
              {active === "workflows" ? "Workflows / Meeting notes to reminders" : `Meetings / ${SAMPLE.noteTitle}`}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <div className="flex -space-x-1.5" aria-label={`${presence.length} ${presence.length === 1 ? "person" : "people"} in this note`}>
                {presence.map((p) => (
                  <Avatar key={p} name={p} size={22} className="ring-2 ring-surface" />
                ))}
              </div>
              <SyncPill state={sync} pending={pending} />
            </div>
          </div>
          <div className={cn("grid min-h-0 flex-1", side ? "grid-cols-1 lg:grid-cols-[1fr_280px]" : "grid-cols-1")}>
            <div className="min-w-0 overflow-hidden">{children}</div>
            {side && <div className="hidden min-w-0 overflow-hidden border-l border-line bg-sidebar lg:block">{side}</div>}
          </div>
        </div>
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
