import React from "react";
import { FileText, Folder, Hash, Search, Sparkles, Workflow } from "lucide-react";
import { Kbd, Logo, cn } from "../../ui";

/**
 * Static, token-built picture of the app for the home hero. Decorative (aria-hidden),
 * and every label is generic so nothing reads as a real customer's data.
 */
export default function ProductPreview({ className }: { className?: string }) {
  const notes = [
    { t: "Product sync", m: "Today", sel: true },
    { t: "Hiring plan", m: "Yesterday" },
    { t: "Launch checklist", m: "Mon" },
    { t: "Research log", m: "Last week" },
  ];
  return (
    <div aria-hidden="true" className={cn("overflow-hidden rounded-lg border border-line bg-surface shadow-pop", className)}>
      <div className="flex h-9 items-center gap-1.5 border-b border-line bg-sidebar px-3">
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
        <span className="ml-3 text-[11px] text-fg-subtle">Illustration</span>
      </div>
      <div className="grid h-[300px] grid-cols-1 sm:h-[360px] sm:grid-cols-[176px_1fr] lg:grid-cols-[176px_220px_1fr]">
        <div className="hidden flex-col gap-0.5 border-r border-line bg-sidebar p-2 sm:flex">
          <div className="mb-2 px-1.5 py-1"><Logo size={18} /></div>
          <div className="flex h-7 items-center gap-2 rounded-md bg-hover px-2 text-[12px] text-fg-subtle">
            <Search size={12} /> Search <Kbd className="ml-auto">K</Kbd>
          </div>
          <div className="mt-3 px-2 text-[11px] font-medium text-fg-subtle">Folders</div>
          {["Meetings", "Projects", "Research"].map((f, i) => (
            <div key={f} className={cn("flex h-7 items-center gap-2 rounded-md px-2 text-[12px]", i === 0 ? "bg-active text-fg" : "text-fg-muted")}>
              <Folder size={12} /> {f}
            </div>
          ))}
          <div className="mt-3 px-2 text-[11px] font-medium text-fg-subtle">Automations</div>
          <div className="flex h-7 items-center gap-2 rounded-md px-2 text-[12px] text-fg-muted"><Workflow size={12} /> Workflows</div>
        </div>
        <div className="hidden flex-col border-r border-line lg:flex">
          <div className="flex h-10 items-center border-b border-line px-3 text-[12px] font-medium text-fg">Meetings</div>
          {notes.map((n) => (
            <div key={n.t} className={cn("border-b border-line px-3 py-2.5", n.sel && "bg-accent-soft")}>
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg"><FileText size={11} className="text-fg-subtle" /> {n.t}</div>
              <div className="mt-0.5 text-[11px] text-fg-subtle">{n.m}</div>
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-col">
          <div className="flex h-10 items-center justify-between border-b border-line px-4">
            <span className="text-[11px] text-fg-subtle">Meetings / Product sync</span>
            <span className="inline-flex items-center gap-1 rounded bg-success-soft px-1.5 py-0.5 text-[10px] font-medium text-success">Saved on device</span>
          </div>
          <div className="space-y-3 overflow-hidden px-5 py-4 sm:px-7 sm:py-6">
            <div className="text-[20px] font-semibold tracking-tight text-fg">Product sync</div>
            <div className="flex gap-1.5">
              <span className="inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent"><Hash size={10} />meeting</span>
            </div>
            <div className="space-y-2 text-[13px] leading-relaxed text-fg-muted">
              <p>Decisions from this week, linked to <span className="text-accent underline decoration-accent/40">[[Launch checklist]]</span>.</p>
              <p className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded border border-line-strong" /> Draft the rollout note</p>
              <p className="flex items-center gap-2"><span className="h-3.5 w-3.5 rounded border border-line-strong" /> Review the security questionnaire</p>
            </div>
            <div className="rounded-md border border-line bg-sidebar p-3">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-fg"><Sparkles size={11} className="text-accent" /> Extract action items</div>
              <div className="mt-2 space-y-1.5">
                <div className="h-2 w-4/5 rounded-full bg-hover" />
                <div className="h-2 w-3/5 rounded-full bg-hover" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
