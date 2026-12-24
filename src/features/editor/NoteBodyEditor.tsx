/**
 * Wrapper around AuraEditor (TipTap), the default note body editor. EditorArea renders the legacy Markdown
 * block editor instead only when the user turned `aura-flag-tiptap-editor` off in Settings.
 *
 * - Markdown in (note.content) / Markdown out (onChange -> EditorArea.handleContentChange, i.e. the exact
 *   same autosave / wordCount / updatedAt / versionHistory path as the legacy editor).
 * - [[ triggers a popup of note titles; clicking a wikilink opens the note (creating it if unresolved).
 * - / at a block start (or after a space) opens the block menu (slashCommands.ts).
 * - Pasted image files are handed to onImageFile (EditorArea validates size and embeds them).
 * - Collaboration: when `collab` is given the editor runs on the Yjs document (extensions from
 *   src/features/sharing/collab.ts). It is remounted when switching between solo and collaborative mode.
 * - The component is keyed by note id by the parent: a pending debounced edit is flushed on unmount so a
 *   quick note switch cannot lose or misroute it (AuraEditor itself drops its timer on unmount).
 */
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./editor.css";
import type { Editor, AnyExtension } from "@tiptap/core";
import type { AuraEditorComments, AuraEditorHandle, SlashState, WikiSuggestState } from "../../editor/AuraEditor";
import { htmlToMarkdown } from "../../core/markdown";
import { Skeleton } from "../../ui";
import { rankTitleSuggestions, type SuggestNote, type Suggestion } from "./wikiSuggest";
import { filterSlashCommands, type SlashCommand, type SlashCommandId } from "./slashCommands";

const AuraEditor = lazy(() => import("../../editor/AuraEditor"));

export interface NoteBodyCollab {
  /** Changes when the collaborative session changes (remounts the editor). */
  key: string;
  extensions: AnyExtension[];
  /** Provider has synced at least once: an empty shared doc can now be seeded from the saved Markdown. */
  synced: boolean;
  /** Seeds the room from the saved Markdown if it is empty (called once per session after sync). */
  seed?: (editor: Editor) => void;
}

export interface NoteBodyEditorProps {
  noteId: string;
  value: string;
  readOnly: boolean;
  /** Candidate notes for [[ suggestions (current workspace). */
  notes: SuggestNote[];
  onChange: (markdown: string) => void;
  onOpenLink: (title: string) => void;
  onEditorReady?: (editor: Editor | null) => void;
  /** "/image" picked: open the image dialog. */
  onRequestImage?: () => void;
  /** Mod-K: open the link editor. */
  onRequestLink?: () => void;
  /** An image file was pasted. */
  onImageFile?: (file: File) => void;
  /** Upload / validation failures when files are pasted or dropped (TipTap uploads them itself). */
  onAttachmentError?: (message: string) => void;
  collab?: NoteBodyCollab | null;
  /** Inline comment highlights + selection "Comment" action, passed through to AuraEditor. */
  comments?: AuraEditorComments;
}

/** Executes a slash command on the TipTap editor after removing the "/query" text. */
export function runSlashCommand(editor: Editor, id: SlashCommandId, range: { from: number; to: number }, hooks: { onImage?: () => void }) {
  const c = editor.chain().focus().deleteRange(range);
  switch (id) {
    case "h1": c.setNode("heading", { level: 1 }).run(); break;
    case "h2": c.setNode("heading", { level: 2 }).run(); break;
    case "h3": c.setNode("heading", { level: 3 }).run(); break;
    case "bullet": c.toggleBulletList().run(); break;
    case "ordered": c.toggleOrderedList().run(); break;
    case "todo": c.toggleTaskList().run(); break;
    case "table": c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break;
    case "code": c.setCodeBlock().run(); break;
    case "quote": c.setBlockquote().run(); break;
    case "divider": c.setHorizontalRule().run(); break;
    case "image": c.run(); hooks.onImage?.(); break;
    // Typing "[[" opens the note-link popup through the normal wikilink trigger.
    case "wikilink": c.insertContent("[[").run(); break;
  }
}

export default function NoteBodyEditor({
  noteId, value, readOnly, notes, onChange, onOpenLink, onEditorReady, onRequestImage, onRequestLink, onImageFile, onAttachmentError, collab, comments,
}: NoteBodyEditorProps) {
  const handle = useRef<AuraEditorHandle>(null);
  const dirty = useRef(false);
  const cb = useRef({ onChange, onOpenLink, value, onEditorReady, onRequestImage, onImageFile });
  cb.current = { onChange, onOpenLink, value, onEditorReady, onRequestImage, onImageFile };
  const [suggest, setSuggest] = useState<WikiSuggestState | null>(null);
  const [slash, setSlash] = useState<SlashState | null>(null);
  const [active, setActive] = useState(0);
  const [editor, setEditor] = useState<Editor | null>(null);

  const options: Suggestion[] = useMemo(
    () => (suggest ? rankTitleSuggestions(notes, suggest.query, noteId) : []),
    [suggest, notes, noteId],
  );
  const commands: SlashCommand[] = useMemo(() => (slash ? filterSlashCommands(slash.query) : []), [slash]);
  useEffect(() => setActive(0), [suggest?.query, slash?.query]);

  const emit = useCallback((md: string) => {
    // TipTap may normalise Markdown while mounting. That must not count as an edit (it would bump
    // updatedAt and add a version just for opening a note), so only emit after a real interaction.
    if (!dirty.current) return;
    dirty.current = false;
    cb.current.onChange(md);
  }, []);

  const onReady = useCallback((ed: Editor | null) => {
    setEditor(ed);
    cb.current.onEditorReady?.(ed);
  }, []);

  // Toolbar buttons, menus and other editor commands change the document without a key or input
  // event on the wrapper. Count a document change made while the editor has focus as a real edit
  // (mount-time normalisation happens unfocused; remote collaboration updates carry y-sync meta).
  useEffect(() => {
    if (!editor) return;
    const onTr = ({ transaction }: { transaction: { docChanged: boolean; getMeta: (k: string) => unknown } }) => {
      if (!transaction.docChanged || transaction.getMeta("y-sync$")) return;
      if (editor.isFocused || editor.view.hasFocus()) dirty.current = true;
    };
    editor.on("transaction", onTr);
    return () => { editor.off("transaction", onTr); };
  }, [editor]);

  // Flush a pending (debounced) edit when this editor unmounts (note switch / mode switch).
  useEffect(() => () => {
    if (!dirty.current) return;
    try {
      const ed = handle.current?.editor;
      if (ed && !ed.isDestroyed) {
        const md = htmlToMarkdown(ed.getHTML());
        if (md !== cb.current.value) cb.current.onChange(md);
      }
    } catch { /* editor already torn down: nothing to flush */ }
  }, []);

  // Collaborative mode: seed an empty shared document from the saved Markdown once the provider synced.
  const seeded = useRef(false);
  useEffect(() => { seeded.current = false; }, [collab?.key]);
  useEffect(() => {
    if (!collab || !collab.synced || !editor || editor.isDestroyed || seeded.current) return;
    seeded.current = true;
    try { collab.seed?.(editor); } catch { /* seeding is best effort; the room may already have content */ }
  }, [collab, editor]);

  const pick = useCallback((s: Suggestion) => {
    if (!suggest) return;
    dirty.current = true; // picking a suggestion is a real edit (the popup swallows the key event before it reaches the wrapper)
    handle.current?.insertWikiLink({ from: suggest.from, to: suggest.to }, s.title);
    setSuggest(null);
  }, [suggest]);

  const pickCommand = useCallback((c: SlashCommand) => {
    const ed = handle.current?.editor;
    if (!slash || !ed) return;
    dirty.current = true;
    const range = { from: slash.from, to: slash.to };
    setSlash(null);
    runSlashCommand(ed, c.id, range, { onImage: () => cb.current.onRequestImage?.() });
  }, [slash]);

  // Keyboard handling for the popups (captured so ProseMirror does not also act on Enter / arrows).
  const popupOpen = (suggest && options.length > 0) || (slash && commands.length > 0);
  useEffect(() => {
    if (!popupOpen) return;
    const n = suggest ? options.length : commands.length;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); setActive((a) => (a + 1) % n); }
      else if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); setActive((a) => (a - 1 + n) % n); }
      else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault(); e.stopPropagation();
        if (suggest) pick(options[Math.min(active, options.length - 1)]);
        else pickCommand(commands[Math.min(active, commands.length - 1)]);
      }
      else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setSuggest(null); setSlash(null); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [popupOpen, suggest, slash, options, commands, active, pick, pickCommand]);

  const markDirty = () => { dirty.current = true; };

  const onPaste = (e: React.ClipboardEvent) => {
    markDirty();
    if (readOnly || !cb.current.onImageFile) return;
    const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
    if (!file) return;
    e.preventDefault();
    e.stopPropagation();
    cb.current.onImageFile(file);
  };

  const anchor = suggest ?? slash;
  const popupStyle: React.CSSProperties | undefined = anchor
    ? { left: Math.max(8, Math.min(anchor.coords.left, window.innerWidth - 328)), top: Math.min(anchor.coords.bottom + 6, window.innerHeight - 330) }
    : undefined;

  return (
    <div
      className="aura-note-editor"
      data-readonly={readOnly ? "true" : "false"}
      onInput={markDirty}
      onKeyDownCapture={markDirty}
      onBeforeInputCapture={markDirty}
      onPasteCapture={onPaste}
      onDropCapture={markDirty}
      onCutCapture={markDirty}
      onClickCapture={(e) => { if ((e.target as HTMLElement).tagName === "INPUT") markDirty(); }}
    >
      <Suspense fallback={<div className="space-y-2" aria-busy="true"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-1/2" /></div>}>
        <AuraEditor
          key={collab?.key ?? "solo"}
          ref={handle}
          value={value}
          readOnly={readOnly}
          onChange={emit}
          onReady={onReady}
          onWikiLinkClick={(target) => cb.current.onOpenLink(target)}
          onWikiSuggest={readOnly ? undefined : setSuggest}
          onSlash={readOnly ? undefined : setSlash}
          onLinkShortcut={onRequestLink}
          extraExtensions={collab?.extensions}
          collaborating={!!collab}
          comments={comments}
          noteId={noteId}
          onAttachmentError={onAttachmentError}
        />
      </Suspense>
      {suggest && options.length > 0 && (
        <div className="aura-wiki-suggest" style={popupStyle} role="listbox" aria-label="Link to a note" onMouseDown={(e) => e.preventDefault()}>
          <div className="hint">Link to a note</div>
          {options.map((o, i) => (
            <button key={`${o.kind}-${o.id ?? o.title}`} type="button" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => pick(o)}>
              <span className="truncate">{o.kind === "create" ? `Create "${o.title}"` : o.title}</span>
            </button>
          ))}
        </div>
      )}
      {!suggest && slash && commands.length > 0 && (
        <div className="aura-wiki-suggest aura-slash-menu" style={popupStyle} role="listbox" aria-label="Insert block" onMouseDown={(e) => e.preventDefault()}>
          <div className="hint">Insert block</div>
          {commands.map((c, i) => (
            <button key={c.id} type="button" role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => pickCommand(c)}>
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{c.label}</span>
                <span className="truncate text-[11px] text-fg-subtle">{c.hint}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
