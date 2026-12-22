import React from "react";
import { FileText, Upload, UserPlus, ArrowRight } from "lucide-react";
import { Kbd } from "../../ui";

/**
 * First-run state for an empty workspace (no notes yet). Disappears as soon as a note exists.
 * Three real next steps; no sample content.
 */
export default function FirstRunPanel({
  workspaceName,
  onCreateNote,
  onImport,
  onInvite,
  onPrefetchImport,
}: {
  workspaceName: string;
  onCreateNote: () => void;
  onImport: () => void;
  onInvite: () => void;
  onPrefetchImport?: () => void;
}) {
  const steps = [
    { id: "create", icon: <FileText size={16} />, title: "Write your first note", desc: "Start from a blank page. Type / for headings, lists, tables and code.", hint: <Kbd>Alt N</Kbd>, onClick: onCreateNote },
    { id: "import", icon: <Upload size={16} />, title: "Import existing notes", desc: "Bring in Markdown, Mem, Evernote, Notion or Apple Notes exports.", onClick: onImport, onHover: onPrefetchImport },
    { id: "invite", icon: <UserPlus size={16} />, title: "Invite your team", desc: "Add teammates so you can share notes and work together.", onClick: onInvite },
  ];
  return (
    <div className="flex h-full w-full flex-col overflow-y-auto">
      <header className="flex h-12 shrink-0 items-center border-b border-line px-6">
        <h1 className="truncate text-[14px] font-semibold text-fg">{workspaceName}</h1>
      </header>
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-6 px-4 py-10 sm:px-6">
        <div className="space-y-1">
          <h2 className="text-[20px] font-semibold tracking-tight text-fg">Set up your workspace</h2>
          <p className="text-[13px] text-fg-muted">Your workspace is empty. Pick a starting point; this page goes away once you have notes.</p>
        </div>
        <ul className="flex flex-col overflow-hidden rounded-lg border border-line bg-panel">
          {steps.map((s) => (
            <li key={s.id} className="border-b border-line last:border-b-0">
              <button
                type="button"
                onClick={s.onClick}
                onMouseEnter={s.onHover}
                onFocus={s.onHover}
                className="group flex w-full items-center gap-3 px-4 py-3.5 text-left outline-none transition-colors hover:bg-hover focus-visible:bg-hover"
              >
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent">{s.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[13px] font-medium text-fg">{s.title}</span>
                  <span className="block text-[12px] text-fg-muted">{s.desc}</span>
                </span>
                {s.hint && <span className="hidden sm:inline-flex">{s.hint}</span>}
                <ArrowRight size={14} className="shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
