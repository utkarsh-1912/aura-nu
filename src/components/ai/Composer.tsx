/**
 * Chat composer pinned to the bottom of the AI panel: attachment chips above one compact row that grows
 * with the text: a "+" menu (attach a note, upload a file, dictate), the auto-growing textarea (Enter
 * sends, Shift+Enter newline, "/" opens commands), the model pill and a round send button.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, Check, ChevronDown, File as FileIcon, FileText, Mic, MicOff, Plus, Search, Upload, X, Cpu } from "lucide-react";
import { cn } from "../../ui";
import { ACCEPTED_FILE_EXTENSIONS, MAX_ATTACHMENTS, type ChatAttachment, type ModelOption } from "./chatModel";

export interface SlashItem {
  id: string;
  label: string;
  hint?: string;
  icon?: React.ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

/** Small popover that opens upward from its trigger (the composer sits at the bottom of the panel). */
function useDismiss(open: boolean, close: () => void, root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) close(); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("keydown", onKey); };
  }, [open, close, root]);
}

const POP = "absolute bottom-full z-50 mb-1.5 rounded-lg border border-line bg-raised p-1 shadow-pop";
const POP_ITEM = "flex w-full min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] text-fg outline-none hover:bg-hover focus:bg-hover disabled:opacity-40 max-md:min-h-10";
const ICON_BTN = "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 max-md:h-10 max-md:w-10";

function AttachMenu({
  notes,
  attachedNoteIds,
  full,
  onAttachNote,
  onAttachFiles,
  listening,
  onToggleDictation,
}: {
  notes: { id: string; title: string; folder?: string }[];
  attachedNoteIds: Set<string>;
  full: boolean;
  onAttachNote: (id: string) => void;
  onAttachFiles: (files: FileList) => void;
  listening: boolean;
  onToggleDictation: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return notes.filter((n) => !s || (n.title || "").toLowerCase().includes(s)).slice(0, 50);
  }, [notes, q]);

  return (
    <div ref={root} className="relative">
      <button type="button" className={ICON_BTN} aria-label="Attach notes or files, or dictate" title="Attach or dictate" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Plus size={16} />
      </button>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept={ACCEPTED_FILE_EXTENSIONS.join(",")}
        className="hidden"
        onChange={(e) => { if (e.target.files?.length) onAttachFiles(e.target.files); e.target.value = ""; setOpen(false); }}
      />
      {open && (
        <div role="dialog" aria-label="Attach context" className={cn(POP, "left-0 w-[min(300px,80vw)]")}>
          <button type="button" className={POP_ITEM} onClick={() => { onToggleDictation(); setOpen(false); }}>
            {listening ? <MicOff size={14} className="text-danger" aria-hidden /> : <Mic size={14} className="text-fg-muted" aria-hidden />}
            <span className="flex-1">{listening ? "Stop dictation" : "Dictate message"}</span>
          </button>
          <button type="button" className={POP_ITEM} disabled={full} onClick={() => fileRef.current?.click()}>
            <Upload size={14} className="text-fg-muted" aria-hidden />
            <span className="flex-1">Upload text file</span>
            <span className="text-[11px] text-fg-subtle">.md .txt .csv</span>
          </button>
          <div className="my-1 h-px bg-line" role="separator" />
          {full && <p className="px-2 py-1 text-[12px] text-fg-subtle">Up to {MAX_ATTACHMENTS} attachments per message.</p>}
          <label className="flex h-8 items-center gap-2 rounded-md px-2 text-fg-muted focus-within:bg-hover">
            <Search size={13} aria-hidden />
            <input
              autoFocus
              disabled={full}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Attach a note"
              aria-label="Search notes to attach"
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
            />
          </label>
          <ul className="max-h-56 overflow-y-auto" role="listbox" aria-label="Notes">
            {filtered.length === 0 ? (
              <li className="px-2 py-2 text-[12px] text-fg-subtle">{notes.length ? "No matching notes." : "No notes in this workspace yet."}</li>
            ) : (
              filtered.map((n) => {
                const on = attachedNoteIds.has(n.id);
                return (
                  <li key={n.id}>
                    <button type="button" role="option" aria-selected={on} disabled={on || full} className={POP_ITEM} onClick={() => { onAttachNote(n.id); setOpen(false); setQ(""); }}>
                      <FileText size={13} className="shrink-0 text-fg-muted" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{n.title || "Untitled"}</span>
                      {on ? <Check size={13} className="text-accent" aria-hidden /> : n.folder ? <span className="max-w-[90px] truncate text-[11px] text-fg-subtle">{n.folder}</span> : null}
                    </button>
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}

function ModelPill({ models, status, value, onChange }: { models: ModelOption[]; status: "loading" | "ready" | "unavailable"; value: string | null; onChange: (id: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const close = React.useCallback(() => setOpen(false), []);
  useDismiss(open, close, root);
  const current = value ? models.find((m) => m.id === value) : undefined;
  const label = current ? current.id : "Default model";
  const disabled = status !== "ready" || models.length === 0;
  // Nothing to choose (still loading, or the server only has its default): keep the row clear.
  if (disabled) return null;
  return (
    <div ref={root} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Model: ${label}`}
        title="Choose model"
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 max-w-[120px] items-center gap-1 rounded-lg px-1.5 text-[12px] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10"
      >
        <Cpu size={13} className="shrink-0" aria-hidden />
        <span className="truncate">{label}</span>
        <ChevronDown size={12} className="shrink-0" aria-hidden />
      </button>
      {open && (
        <div role="menu" className={cn(POP, "right-0 w-[min(260px,75vw)] max-h-64 overflow-y-auto")}>
          <button type="button" role="menuitemradio" aria-checked={!current} className={POP_ITEM} onClick={() => { onChange(null); setOpen(false); }}>
            <span className="flex-1">Default model</span>
            {!current && <Check size={13} className="text-accent" aria-hidden />}
          </button>
          {models.map((m) => (
            <button key={m.id} type="button" role="menuitemradio" aria-checked={current?.id === m.id} className={POP_ITEM} onClick={() => { onChange(m.id); setOpen(false); }}>
              <span className="min-w-0 flex-1 truncate">{m.id}</span>
              {m.provider && <span className="shrink-0 text-[11px] text-fg-subtle">{m.provider}</span>}
              {current?.id === m.id && <Check size={13} className="shrink-0 text-accent" aria-hidden />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Composer({
  value,
  onChange,
  onSubmit,
  busy,
  attachments,
  onRemoveAttachment,
  notes,
  onAttachNote,
  onAttachFiles,
  models,
  modelsStatus,
  model,
  onModelChange,
  slashItems,
  listening,
  onToggleDictation,
  textareaRef,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  busy: boolean;
  attachments: ChatAttachment[];
  onRemoveAttachment: (id: string) => void;
  notes: { id: string; title: string; folder?: string }[];
  onAttachNote: (id: string) => void;
  onAttachFiles: (files: FileList) => void;
  models: ModelOption[];
  modelsStatus: "loading" | "ready" | "unavailable";
  model: string | null;
  onModelChange: (id: string | null) => void;
  slashItems: SlashItem[];
  listening: boolean;
  onToggleDictation: () => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  placeholder: string;
}) {
  const [hi, setHi] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const slashQuery = /^\/(\S*)$/.exec(value)?.[1];
  const slashOpen = slashQuery !== undefined && !slashDismissed;
  const slashFiltered = useMemo(() => {
    if (slashQuery === undefined) return [];
    const q = slashQuery.toLowerCase();
    return slashItems.filter((s) => !q || s.id.toLowerCase().includes(q) || s.label.toLowerCase().includes(q));
  }, [slashItems, slashQuery]);
  useEffect(() => { setHi(0); }, [slashQuery]);
  useEffect(() => { if (!value.startsWith("/")) setSlashDismissed(false); }, [value]);

  // Auto-grow up to ~8 lines.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, textareaRef]);

  const canSend = !!value.trim() && !busy && !slashOpen;
  const pick = (item?: SlashItem) => {
    if (!item || item.disabled) return;
    onChange("");
    item.onSelect();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashOpen && slashFiltered.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => (h + 1) % slashFiltered.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => (h - 1 + slashFiltered.length) % slashFiltered.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(slashFiltered[hi]); return; }
    }
    if (slashOpen && e.key === "Escape") { e.preventDefault(); setSlashDismissed(true); return; }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (canSend || (slashDismissed && value.trim() && !busy)) onSubmit();
    }
  };

  const attachedNoteIds = useMemo(() => new Set(attachments.filter((a) => a.noteId).map((a) => a.noteId!)), [attachments]);

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (value.trim() && !busy) onSubmit(); }}
      className="relative shrink-0 px-3 pb-3 pt-1.5"
    >
      {slashOpen && (
        <div role="listbox" aria-label="Commands" className="absolute bottom-full left-3 right-3 z-40 mb-1 max-h-72 overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-pop">
          {slashFiltered.length === 0 ? (
            <p className="px-2 py-2 text-[12px] text-fg-subtle">No matching command.</p>
          ) : (
            slashFiltered.map((s, i) => (
              <button
                key={s.id}
                type="button"
                role="option"
                aria-selected={i === hi}
                disabled={s.disabled}
                onMouseEnter={() => setHi(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(s)}
                className={cn(POP_ITEM, i === hi && "bg-hover")}
              >
                {s.icon && <span className="flex text-fg-muted" aria-hidden>{s.icon}</span>}
                <span className="flex-1 truncate">{s.label}</span>
                {s.hint && <span className="max-w-[45%] truncate text-[11px] text-fg-subtle">{s.hint}</span>}
              </button>
            ))
          )}
        </div>
      )}
      <div className="rounded-xl border border-line bg-surface shadow-soft transition-colors focus-within:border-line-strong">
        {attachments.length > 0 && (
          <ul className="flex flex-wrap gap-1 px-2 pt-2" aria-label="Attachments">
            {attachments.map((a) => (
              <li key={a.id} className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-hover pl-1.5 pr-0.5 text-[12px] text-fg" title={a.truncated ? `${a.name} (only the first part is sent)` : a.name}>
                {a.kind === "note" ? <FileText size={12} className="shrink-0 text-accent" aria-hidden /> : <FileIcon size={12} className="shrink-0 text-fg-muted" aria-hidden />}
                <span className="max-w-[150px] truncate">{a.name}</span>
                {a.truncated && <span className="text-[11px] text-fg-subtle">partial</span>}
                <button type="button" aria-label={`Remove ${a.name}`} onClick={() => onRemoveAttachment(a.id)} className="inline-flex h-5 w-5 items-center justify-center rounded text-fg-muted hover:bg-active hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-8 max-md:w-8">
                  <X size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-end gap-0.5 p-1">
          <AttachMenu
            notes={notes}
            attachedNoteIds={attachedNoteIds}
            full={attachments.length >= MAX_ATTACHMENTS}
            onAttachNote={onAttachNote}
            onAttachFiles={onAttachFiles}
            listening={listening}
            onToggleDictation={onToggleDictation}
          />
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            aria-label="Message Aura"
            placeholder={placeholder}
            title="Enter to send, Shift+Enter for a new line, / for actions and agents"
            className="block max-h-[200px] min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[14px] leading-5 text-fg outline-none placeholder:text-fg-subtle max-md:min-h-10 max-md:py-2.5"
          />
          {listening && (
            <button type="button" className={cn(ICON_BTN, "text-danger hover:text-danger")} aria-label="Stop dictation" title="Stop dictation" aria-pressed onClick={onToggleDictation}>
              <MicOff size={15} />
            </button>
          )}
          <ModelPill models={models} status={modelsStatus} value={model} onChange={onModelChange} />
          <button
            type="submit"
            aria-label="Send message"
            title="Send (Enter)"
            disabled={!value.trim() || busy}
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent text-accent-fg transition-colors hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-40 disabled:hover:bg-accent max-md:h-10 max-md:w-10"
          >
            <ArrowUp size={16} />
          </button>
        </div>
      </div>
    </form>
  );
}
