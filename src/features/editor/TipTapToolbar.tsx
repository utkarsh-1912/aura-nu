/**
 * Formatting toolbar for the TipTap editor. Drives editor commands directly and reflects the active
 * marks / nodes at the selection. Only type-imports TipTap, so it adds nothing to the workspace chunk
 * (the editor itself stays lazy).
 */
import React, { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import {
  Bold, Italic, Strikethrough, Code, Heading1, Heading2, Heading3, List, ListOrdered, CheckSquare,
  Quote, SquareCode, Table as TableIcon, Minus, Link as LinkIcon, Image as ImageIcon, PenTool, Undo, Redo,
} from "lucide-react";
import { IconButton, Input, Button, Kbd, cn } from "../../ui";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent || "");
const MOD = isMac ? "Cmd" : "Ctrl";
const ALT = isMac ? "Option" : "Alt";

export interface ToolbarState {
  bold: boolean; italic: boolean; strike: boolean; code: boolean;
  h1: boolean; h2: boolean; h3: boolean;
  bullet: boolean; ordered: boolean; task: boolean; quote: boolean; codeBlock: boolean; table: boolean; link: boolean;
  canUndo: boolean; canRedo: boolean; hasHistory: boolean;
}

function readState(ed: Editor): ToolbarState {
  const can = ed.can();
  const hasHistory = typeof (can as unknown as { undo?: unknown }).undo === "function";
  return {
    bold: ed.isActive("bold"), italic: ed.isActive("italic"), strike: ed.isActive("strike"), code: ed.isActive("code"),
    h1: ed.isActive("heading", { level: 1 }), h2: ed.isActive("heading", { level: 2 }), h3: ed.isActive("heading", { level: 3 }),
    bullet: ed.isActive("bulletList"), ordered: ed.isActive("orderedList"), task: ed.isActive("taskList"),
    quote: ed.isActive("blockquote"), codeBlock: ed.isActive("codeBlock"), table: ed.isActive("table"), link: ed.isActive("link"),
    canUndo: hasHistory && can.undo(), canRedo: hasHistory && can.redo(), hasHistory,
  };
}

/** Subscribes to editor transactions and returns the toolbar state (null until the editor exists). */
export function useToolbarState(editor: Editor | null): ToolbarState | null {
  const [st, setSt] = useState<ToolbarState | null>(() => (editor ? readState(editor) : null));
  useEffect(() => {
    if (!editor) { setSt(null); return; }
    const update = () => { if (!editor.isDestroyed) setSt(readState(editor)); };
    update();
    editor.on("transaction", update);
    editor.on("focus", update);
    return () => { editor.off("transaction", update); editor.off("focus", update); };
  }, [editor]);
  return st;
}

/** Applies a link to the selection (or inserts the URL as linked text). Empty href removes the link. */
export function applyLink(editor: Editor, href: string) {
  const url = href.trim();
  const chain = editor.chain().focus().extendMarkRange("link");
  if (!url) { chain.unsetLink().run(); return; }
  const safe = /^(https?:|mailto:|tel:)/i.test(url) ? url : `https://${url}`;
  if (editor.state.selection.empty && !editor.isActive("link")) {
    editor.chain().focus().insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: safe } }] }).insertContent(" ").run();
  } else {
    chain.setLink({ href: safe }).run();
  }
}

export function LinkPopover({ editor, open, onClose }: { editor: Editor | null; open: boolean; onClose: () => void }) {
  const [href, setHref] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open || !editor) return;
    setHref((editor.getAttributes("link").href as string | undefined) ?? "");
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, editor]);
  if (!open || !editor) return null;
  const submit = (e: React.FormEvent) => { e.preventDefault(); applyLink(editor, href); onClose(); };
  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); editor.commands.focus(); } }}
      className="flex h-11 items-center gap-2 border-b border-line bg-panel px-3 sm:px-4"
      aria-label="Edit link"
    >
      <LinkIcon size={13} className="shrink-0 text-fg-subtle" aria-hidden />
      <Input ref={inputRef} size="sm" value={href} onChange={(e) => setHref(e.target.value)} placeholder="Paste or type a link (https://…)" aria-label="Link address" className="min-w-0 flex-1" />
      <Button type="submit" size="sm" variant="primary">Apply</Button>
      {editor.isActive("link") && <Button size="sm" variant="ghost" onClick={() => { applyLink(editor, ""); onClose(); }}>Remove</Button>}
      <Button size="sm" variant="ghost" onClick={() => { onClose(); editor.commands.focus(); }}>Cancel</Button>
    </form>
  );
}

interface Props {
  editor: Editor | null;
  disabled?: boolean;
  onLink: () => void;
  onImage: () => void;
  onSketch?: () => void;
}

export default function TipTapToolbar({ editor, disabled, onLink, onImage, onSketch }: Props) {
  const st = useToolbarState(editor);
  const off = disabled || !editor || !st;
  const run = (fn: (ed: Editor) => void) => () => { if (editor && !off) fn(editor); };
  const btn = "shrink-0 max-md:!h-10 max-md:!w-10";
  const on = (v?: boolean) => cn(btn, v && "!bg-accent-soft !text-accent");
  const sep = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-line" />;

  return (
    <div
      role="toolbar"
      aria-label="Formatting"
      className="flex h-11 shrink-0 select-none flex-row items-center gap-0.5 overflow-x-auto whitespace-nowrap border-b border-line bg-surface px-3 sm:px-4 scrollbar-none md:h-10"
      onMouseDown={(e) => { if ((e.target as HTMLElement).closest("button")) e.preventDefault(); }}
    >
      {st?.hasHistory !== false && (
        <>
          <IconButton label={`Undo (${MOD}+Z)`} className={btn} disabled={off || !st?.canUndo} onClick={run((ed) => ed.chain().focus().undo().run())}><Undo size={15} /></IconButton>
          <IconButton label={`Redo (${MOD}+Shift+Z)`} className={btn} disabled={off || !st?.canRedo} onClick={run((ed) => ed.chain().focus().redo().run())}><Redo size={15} /></IconButton>
          {sep}
        </>
      )}
      <IconButton label={`Bold (${MOD}+B)`} aria-pressed={!!st?.bold} className={on(st?.bold)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleBold().run())}><Bold size={15} /></IconButton>
      <IconButton label={`Italic (${MOD}+I)`} aria-pressed={!!st?.italic} className={on(st?.italic)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleItalic().run())}><Italic size={15} /></IconButton>
      <IconButton label={`Strikethrough (${MOD}+Shift+S)`} aria-pressed={!!st?.strike} className={on(st?.strike)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleStrike().run())}><Strikethrough size={15} /></IconButton>
      <IconButton label={`Inline code (${MOD}+E)`} aria-pressed={!!st?.code} className={on(st?.code)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleCode().run())}><Code size={15} /></IconButton>
      {sep}
      <IconButton label={`Heading 1 (${MOD}+${ALT}+1)`} aria-pressed={!!st?.h1} className={on(st?.h1)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleHeading({ level: 1 }).run())}><Heading1 size={15} /></IconButton>
      <IconButton label={`Heading 2 (${MOD}+${ALT}+2)`} aria-pressed={!!st?.h2} className={on(st?.h2)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleHeading({ level: 2 }).run())}><Heading2 size={15} /></IconButton>
      <IconButton label={`Heading 3 (${MOD}+${ALT}+3)`} aria-pressed={!!st?.h3} className={on(st?.h3)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleHeading({ level: 3 }).run())}><Heading3 size={15} /></IconButton>
      {sep}
      <IconButton label={`Bulleted list (${MOD}+Shift+8)`} aria-pressed={!!st?.bullet} className={on(st?.bullet)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleBulletList().run())}><List size={15} /></IconButton>
      <IconButton label={`Numbered list (${MOD}+Shift+7)`} aria-pressed={!!st?.ordered} className={on(st?.ordered)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleOrderedList().run())}><ListOrdered size={15} /></IconButton>
      <IconButton label={`Checklist (${MOD}+Shift+9)`} aria-pressed={!!st?.task} className={on(st?.task)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleTaskList().run())}><CheckSquare size={15} /></IconButton>
      <IconButton label={`Quote (${MOD}+Shift+B)`} aria-pressed={!!st?.quote} className={on(st?.quote)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleBlockquote().run())}><Quote size={15} /></IconButton>
      <IconButton label={`Code block (${MOD}+${ALT}+C)`} aria-pressed={!!st?.codeBlock} className={on(st?.codeBlock)} disabled={off} onClick={run((ed) => ed.chain().focus().toggleCodeBlock().run())}><SquareCode size={15} /></IconButton>
      {sep}
      <IconButton label="Insert table" aria-pressed={!!st?.table} className={on(st?.table)} disabled={off || !!st?.table} onClick={run((ed) => ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run())}><TableIcon size={15} /></IconButton>
      <IconButton label="Divider" className={btn} disabled={off} onClick={run((ed) => ed.chain().focus().setHorizontalRule().run())}><Minus size={15} /></IconButton>
      <IconButton label={`Link (${MOD}+K)`} aria-pressed={!!st?.link} className={on(st?.link)} disabled={off} onClick={onLink}><LinkIcon size={15} /></IconButton>
      <IconButton label="Insert image" className={btn} disabled={off} onClick={onImage}><ImageIcon size={15} /></IconButton>
      {onSketch && <IconButton label="Insert sketch" className={btn} disabled={off} onClick={onSketch}><PenTool size={15} /></IconButton>}
      <span className="ml-auto hidden shrink-0 items-center gap-1 text-[12px] text-fg-subtle lg:inline-flex">
        Type <Kbd>/</Kbd> for blocks, <Kbd>[[</Kbd> to link a note
      </span>
    </div>
  );
}
