import React from "react";
import { Bell, Check, GitBranch, Repeat, ShieldCheck, Sparkles, UserCheck, Workflow, Zap } from "lucide-react";
import { Avatar, Badge, cn } from "../../../ui";
import { AppFrame, NoteBody, Reveal } from "./AppFrame";
import { SAMPLE } from "./script";

/** One component per demo step. Each renders the state of the app at a given beat. */

export function CaptureScene({ beat }: { beat: number }) {
  return (
    <AppFrame sync="saved">
      <NoteBody showTitle showAttendees={beat >= 1} lines={beat >= 2 ? 3 : -1} showTag={beat >= 3} />
    </AppFrame>
  );
}

function ExtractPanel({ beat }: { beat: number }) {
  return (
    <div className="flex h-full flex-col gap-3 px-3.5 pb-4">
      <div className="flex flex-col items-end">
        <div className="max-w-[90%] rounded-xl border border-line bg-panel px-3 py-2 text-[12.5px] leading-relaxed text-fg shadow-soft">
          Extract action items from <span className="text-accent">{SAMPLE.noteTitle}</span>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Badge tone="neutral">Policy: self-hosted only</Badge>
        <Badge tone="neutral">Model: workspace default</Badge>
      </div>
      <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-accent">
        <Sparkles size={13} aria-hidden className={cn(beat === 1 && "motion-safe:animate-pulse")} /> Answer
      </p>
      <Reveal show={beat === 1} className="text-[12px] text-fg-muted">Reading the note...</Reveal>
      <ul className="space-y-2">
        {SAMPLE.items.map((it, i) => (
          <Reveal key={it.text} as="li" show={beat >= 2} className="rounded-xl border border-line bg-surface p-2.5">
            <p className="text-[12px] font-medium text-fg">{it.text}</p>
            <p className="mt-1 flex items-center gap-1.5 text-[11px] text-fg-muted">
              <Avatar name={it.owner} size={16} /> {it.owner} · due {it.due} · from line {i + 2}
            </p>
          </Reveal>
        ))}
      </ul>
      <Reveal show={beat >= 3} className="space-y-2 text-[12px] text-fg-muted">
        <p>3 items found. Nothing has been changed yet.</p>
        <div className="flex flex-wrap gap-1.5">
          <span className="inline-flex h-7 items-center gap-1 rounded-full border border-line bg-panel px-2.5 text-[12px] font-medium text-accent shadow-soft">
            <Workflow size={12} aria-hidden /> Send to workflow
          </span>
          <span className="inline-flex h-7 items-center rounded-full border border-line bg-panel px-2.5 text-[12px] font-medium text-fg-muted shadow-soft">Discard</span>
        </div>
      </Reveal>
    </div>
  );
}

export function ExtractScene({ beat }: { beat: number }) {
  return (
    <AppFrame sync="saved" side={<ExtractPanel beat={beat} />}>
      <NoteBody highlightLine={beat >= 2 ? 1 : undefined} />
      <div className="px-5 sm:px-8 lg:hidden">
        <ExtractPanel beat={beat} />
      </div>
    </AppFrame>
  );
}

type NodeState = "idle" | "active" | "done" | "waiting";
function FlowNode({ icon, title, meta, state }: { icon: React.ReactNode; title: string; meta: string; state: NodeState }) {
  return (
    <div
      className={cn(
        "flex w-full max-w-[320px] items-center gap-3 rounded-xl border bg-panel px-3 py-2.5 motion-safe:transition-colors motion-safe:duration-300",
        state === "active" && "border-accent shadow-soft",
        state === "waiting" && "border-warning",
        state === "done" && "border-line",
        state === "idle" && "border-line opacity-60",
      )}
    >
      <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md", state === "waiting" ? "bg-warning-soft text-warning" : "bg-accent-soft text-accent")} aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[12px] font-medium text-fg">{title}</p>
        <p className="truncate text-[11px] text-fg-subtle">{meta}</p>
      </div>
      {state === "done" && <Check size={14} className="text-success" aria-label="Done" />}
      {state === "waiting" && <span className="text-[11px] font-medium text-warning">Waiting</span>}
      {state === "active" && <span className="text-[11px] font-medium text-accent">Running</span>}
    </div>
  );
}

function Edge() {
  return <div className="ml-[26px] h-3 w-px bg-line-strong" aria-hidden />;
}

function RunPanel({ beat }: { beat: number }) {
  return (
    <div className="space-y-3 px-4 pb-4">
      <p className="text-[12px] font-medium text-fg">Run</p>
      <Reveal show={beat >= 3} className="rounded-md border border-warning/40 bg-warning-soft p-2.5">
        <p className="text-[12px] font-medium text-fg">Approve 3 reminders?</p>
        <p className="mt-0.5 text-[11px] text-fg-muted">Requested from: Editor role</p>
        <div className="mt-2 flex gap-2">
          <span className={cn("inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-[12px] font-medium", beat >= 4 ? "bg-success-soft text-success" : "bg-accent text-accent-fg")}>
            {beat >= 4 ? <><Check size={12} aria-hidden /> Approved by Alex</> : "Approve"}
          </span>
        </div>
      </Reveal>
      <ul className="space-y-1.5">
        {SAMPLE.items.map((it) => (
          <Reveal key={it.text} as="li" show={beat >= 4} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-2">
            <Bell size={12} className="shrink-0 text-accent" aria-hidden />
            <span className="min-w-0 flex-1 truncate text-[12px] text-fg">{it.text}</span>
            <Avatar name={it.owner} size={16} />
            <span className="text-[11px] text-fg-subtle">{it.due}</span>
          </Reveal>
        ))}
      </ul>
    </div>
  );
}

export function WorkflowScene({ beat }: { beat: number }) {
  const st = (i: number): NodeState => {
    if (i === 3) return beat < 3 ? "idle" : beat === 3 ? "waiting" : "done";
    if (beat > i) return "done";
    if (beat === i) return "active";
    return "idle";
  };
  return (
    <AppFrame active="workflows" sync="saved" side={<RunPanel beat={beat} />}>
      <div className="flex h-full flex-col items-start bg-surface px-5 py-5 sm:px-8">
        <FlowNode icon={<Zap size={14} />} title="Trigger: note tagged #meeting" meta={SAMPLE.noteTitle} state={st(0)} />
        <Edge />
        <FlowNode icon={<Sparkles size={14} />} title="AI: extract action items" meta="Structured output: text, owner, due" state={st(1)} />
        <Edge />
        <FlowNode icon={<Repeat size={14} />} title="For each item: assign owner" meta={beat >= 2 ? "Alex, Sam, Jordan" : "3 items"} state={st(2)} />
        <Edge />
        <FlowNode icon={<UserCheck size={14} />} title="Approval" meta="Editor role · times out in 24 h" state={st(3)} />
        <Edge />
        <FlowNode icon={<Bell size={14} />} title="Create reminders, tag note" meta="actions-extracted" state={beat >= 4 ? "done" : "idle"} />
        <div className="mt-4 w-full lg:hidden"><RunPanel beat={beat} /></div>
      </div>
    </AppFrame>
  );
}

function SharePanel({ beat }: { beat: number }) {
  return (
    <div className="space-y-3 px-4 pb-4">
      <p className="text-[12px] font-medium text-fg">Share</p>
      <div className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-2">
        <span className="min-w-0 flex-1 truncate text-[12px] text-fg">{SAMPLE.teammateEmail}</span>
        <Badge tone="accent">Editor</Badge>
      </div>
      <Reveal show={beat >= 1} className="space-y-1.5">
        <p className="text-[11px] text-fg-subtle">People with access</p>
        {[{ n: SAMPLE.you, r: "Owner" }, { n: SAMPLE.teammate, r: "Editor" }].map((p) => (
          <div key={p.n} className="flex items-center gap-2 text-[12px] text-fg">
            <Avatar name={p.n} size={18} /> <span className="flex-1">{p.n}</span> <span className="text-[11px] text-fg-subtle">{p.r}</span>
          </div>
        ))}
      </Reveal>
      <Reveal show={beat >= 3} className="rounded-lg border border-line bg-surface p-2.5 text-[11px] text-fg-muted">
        <ShieldCheck size={12} className="mr-1 inline text-accent" aria-hidden />
        Sam edited 1 line · just now
      </Reveal>
    </div>
  );
}

export function ShareScene({ beat }: { beat: number }) {
  const typed = "Questionnaire link is in [[Security review]].";
  const shown = beat >= 3 ? typed : beat === 2 ? typed.slice(0, 22) : "";
  return (
    <AppFrame sync="synced" presence={beat >= 1 ? [SAMPLE.you, SAMPLE.teammate] : [SAMPLE.you]} side={<SharePanel beat={beat} />}>
      <NoteBody
        extra={
          <Reveal show={beat >= 2} className="font-mono text-[12.5px] leading-relaxed text-fg">
            <span className="rounded bg-accent-soft px-1">- {shown}</span>
            <span className="relative ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-accent align-baseline" aria-hidden>
              <span className="absolute -top-4 left-0 whitespace-nowrap rounded bg-accent px-1 font-sans text-[10px] font-medium text-accent-fg">{SAMPLE.teammate}</span>
            </span>
          </Reveal>
        }
      />
    </AppFrame>
  );
}

export function SyncScene({ beat }: { beat: number }) {
  const sync = beat <= 1 ? "offline" : beat === 2 ? "syncing" : "synced";
  const pending = beat === 0 ? 1 : beat <= 2 ? 2 : 0;
  return (
    <AppFrame sync={sync} pending={pending} presence={[SAMPLE.you]}>
      <NoteBody
        extra={
          <div className="space-y-2">
            <p className="font-mono text-[12.5px] text-fg">- Offline edit: release notes outline started.</p>
            <Reveal show={beat >= 1} className="font-mono text-[12.5px] text-fg">- Offline edit: interview script drafted.</Reveal>
            <Reveal show={beat >= 3} className="flex items-start gap-2 rounded-lg border border-line bg-surface p-2.5 text-[12px] text-fg-muted">
              <GitBranch size={13} className="mt-0.5 shrink-0 text-accent" aria-hidden />
              All changes synced. When the same line is edited on two devices, the other version is saved as a conflict copy instead of being overwritten.
            </Reveal>
          </div>
        }
      />
    </AppFrame>
  );
}

export const SCENES = [CaptureScene, ExtractScene, WorkflowScene, ShareScene, SyncScene];
