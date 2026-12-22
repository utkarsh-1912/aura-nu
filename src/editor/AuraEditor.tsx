/**
 * AuraEditor: TipTap v3 rich-text editor with Markdown as the storage format.
 * Mounted by src/features/editor/NoteBodyEditor.tsx (the default note editor; flag `aura-flag-tiptap-editor`).
 *
 * - value: Markdown. onChange(markdown) fires (debounced) on user edits only.
 * - [[wikilinks]] / ![[embeds]] are Link marks carrying data-wikilink attrs; clicking
 *   one calls onWikiLinkClick(target, heading) instead of navigating.
 * - Typing `[[query` calls onWikiSuggest({query, from, to, coords}); call
 *   ref.insertWikiLink(range, title) to complete it. onWikiSuggest(null) = dismissed.
 * - Typing `/query` at a block start (or after a space) calls onSlash({query, from, to, coords}).
 * - Find / replace lives in ./findReplaceExtension (commands setFindQuery, findStep, replaceCurrent, ...).
 * - Collaboration: pass `extraExtensions` (e.g. Collaboration + CollaborationCaret) and `collaborating`.
 *   StarterKit's undo/redo is then disabled (Yjs provides its own) and `value` only seeds an empty doc.
 *   The parent must remount (key) the editor when switching between solo and collaborative mode.
 * - Inline comments: CommentHighlights (src/features/comments) is always registered. Pass `comments` to show
 *   anchored threads as highlights (click -> comments.onThreadClick) and, with comments.onCommentSelection, a
 *   floating "Comment" button over a non-empty selection (also Mod-Alt-M) that hands back the captured anchor.
 *   Highlights are decorations only: they never change the document, autosave or undo history.
 * - Underline is disabled on purpose: Markdown has no underline, so it would be lost on save.
 * - Content in/out is sanitised by markdownToHtml / htmlToMarkdown.
 */
import { Attachment } from "./extensions/attachment";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import { Extension, type AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import { markdownToHtml, htmlToMarkdown } from "../core/markdown";
import { detectSlashTrigger } from "../features/editor/slashCommands";
import { FindReplace } from "./findReplaceExtension";
import { CommentHighlights, selectionAnchor, type HighlightAnchor } from "../features/comments/CommentHighlights";
import type { CommentAnchor } from "../features/comments/model";

export interface AuraEditorComments {
  /** Open anchored threads to highlight (CommentsPanel's onAnchorsChange). */
  anchors?: HighlightAnchor[];
  /** Thread emphasised in the editor (the one selected in the panel). */
  activeThreadId?: string | null;
  /** Highlighted text was clicked. */
  onThreadClick?: (threadId: string) => void;
  /** Enables the selection "Comment" action; receives the anchor of the selected text. */
  onCommentSelection?: (anchor: CommentAnchor) => void;
}

export interface WikiSuggestState { query: string; from: number; to: number; coords: { left: number; top: number; bottom: number } }
export type SlashState = WikiSuggestState;

export interface AuraEditorProps {
  /** Note the editor shows; uploaded attachments are linked to it. */
  noteId?: string;
  /** Upload / validation failures from the attachment node. */
  onAttachmentError?: (message: string) => void;
  value: string;
  onChange?: (markdown: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  debounceMs?: number;
  className?: string;
  onWikiLinkClick?: (target: string, heading?: string) => void;
  onWikiSuggest?: (state: WikiSuggestState | null) => void;
  onSlash?: (state: SlashState | null) => void;
  /** Mod-K pressed inside the editor (open the link UI). */
  onLinkShortcut?: () => void;
  /** Called with the editor once it exists (and with null on teardown). */
  onReady?: (editor: Editor | null) => void;
  /** Extra TipTap extensions (collaboration). Read once at mount. */
  extraExtensions?: AnyExtension[];
  /** True when extraExtensions provide collaborative editing (disables local undo history). */
  collaborating?: boolean;
  /** Inline comment highlights and the selection "Comment" action. */
  comments?: AuraEditorComments;
}
export interface AuraEditorHandle {
  editor: Editor | null;
  insertWikiLink(range: { from: number; to: number }, title: string): void;
  focus(): void;
  /** Anchor of the current selection, or null when it is empty / whitespace only. */
  selectionCommentAnchor(): CommentAnchor | null;
}

const attr = (key: string, name: string) => ({
  default: null as string | null,
  parseHTML: (el: HTMLElement) => el.getAttribute(name),
  renderHTML: (a: Record<string, unknown>) => (a[key] ? { [name]: String(a[key]) } : {}),
});

/** Link mark that keeps wikilink metadata so it round-trips to [[...]]. */
const WikiLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      dataWikilink: attr("dataWikilink", "data-wikilink"),
      dataEmbed: attr("dataEmbed", "data-embed"),
      dataHeading: attr("dataHeading", "data-heading"),
      dataAlias: attr("dataAlias", "data-alias"),
    };
  },
}).configure({ openOnClick: false, autolink: true, protocols: ["mailto", "tel"] });

export const AuraEditor = forwardRef<AuraEditorHandle, AuraEditorProps>(function AuraEditor(props, ref) {
  const { value, onChange, readOnly = false, placeholder = "Start writing, or type / for blocks", debounceMs = 250, className } = props;
  const lastEmitted = useRef<string>(value);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cb = useRef(props);
  cb.current = props;
  const collaborating = !!props.collaborating;

  // Floating "Comment" button over a selection (comments.onCommentSelection).
  const [commentAt, setCommentAt] = useState<{ left: number; top: number } | null>(null);
  const [docEpoch, setDocEpoch] = useState(0);
  const updateCommentButton = useCallback((ed: Editor) => {
    if (!cb.current.comments?.onCommentSelection || !ed.isFocused) return setCommentAt(null);
    const { from, to, empty } = ed.state.selection;
    if (empty || !ed.state.doc.textBetween(from, to, " ").trim()) return setCommentAt(null);
    try {
      const a = ed.view.coordsAtPos(from);
      const b = ed.view.coordsAtPos(to);
      setCommentAt(commentButtonPosition(a, b, { width: window.innerWidth, height: window.innerHeight }));
    } catch { setCommentAt(null); }
  }, []);

  // Extensions are fixed for the editor's lifetime (the parent remounts to change mode).
  const extensions = useMemo<AnyExtension[]>(() => {
    const Shortcuts = Extension.create({
      name: "auraShortcuts",
      addKeyboardShortcuts() {
        return {
          "Mod-k": () => { cb.current.onLinkShortcut?.(); return !!cb.current.onLinkShortcut; },
          "Mod-Alt-m": ({ editor: ed }) => {
            const onSel = cb.current.comments?.onCommentSelection;
            const anchor = onSel ? selectionAnchor(ed) : null;
            if (!onSel || !anchor) return false;
            onSel(anchor);
            return true;
          },
        };
      },
    });
    return [
      // StarterKit v3 already bundles Link; disable it so our WikiLink replaces it.
      StarterKit.configure(collaborating ? { link: false, underline: false, undoRedo: false } : { link: false, underline: false }),
      WikiLink,
      Image.configure({ inline: false, allowBase64: true }),
      Attachment.configure({ getNoteId: () => cb.current.noteId, onError: (m: string) => cb.current.onAttachmentError?.(m) }),
      Placeholder.configure({ placeholder }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow, TableHeader, TableCell,
      FindReplace,
      CommentHighlights.configure({ onClickThread: (id) => cb.current.comments?.onThreadClick?.(id) }),
      Shortcuts,
      ...(props.extraExtensions ?? []),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const editor = useEditor({
    extensions,
    // In collaborative mode the Yjs document is the source of truth; NoteBodyEditor seeds it if empty.
    content: collaborating ? undefined : markdownToHtml(value),
    editable: !readOnly,
    editorProps: {
      attributes: { class: className ?? "aura-editor prose max-w-none focus:outline-none", "aria-label": "Note body", role: "textbox", "aria-multiline": "true" },
      handleDOMEvents: {
        click: (_view, ev) => {
          const a = (ev.target as HTMLElement | null)?.closest?.("a[data-wikilink]") as HTMLElement | null;
          if (!a) return false;
          ev.preventDefault();
          cb.current.onWikiLinkClick?.(a.getAttribute("data-wikilink") ?? "", a.getAttribute("data-heading") ?? undefined);
          return true;
        },
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const md = htmlToMarkdown(ed.getHTML());
        lastEmitted.current = md;
        cb.current.onChange?.(md);
      }, debounceMs);
    },
    onSelectionUpdate: ({ editor: ed }) => { reportTriggers(ed, cb.current); updateCommentButton(ed); },
    onBlur: () => setCommentAt(null),
  });

  // ── Inline comments ──
  useEffect(() => {
    if (!commentAt) return;
    const hide = () => setCommentAt(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => { window.removeEventListener("scroll", hide, true); window.removeEventListener("resize", hide); };
  }, [commentAt]);
  const anchors = props.comments?.anchors;
  const activeThread = props.comments?.activeThreadId ?? null;
  const anchorsSig = useMemo(() => JSON.stringify((anchors ?? []).map((a) => [a.threadId, a.anchor.quote, a.anchor.offset ?? null])), [anchors]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setCommentAnchors(anchors ?? [], activeThread);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, anchorsSig, activeThread, docEpoch]);
  const commentSelection = () => {
    const onSel = cb.current.comments?.onCommentSelection;
    const anchor = editor ? selectionAnchor(editor) : null;
    setCommentAt(null);
    if (onSel && anchor) onSel(anchor);
  };

  // Also check triggers after content updates (typing doesn't always move selection events first).
  useEffect(() => {
    if (!editor) return;
    const h = () => reportTriggers(editor, cb.current);
    editor.on("update", h);
    return () => { editor.off("update", h); };
  }, [editor]);

  useEffect(() => {
    cb.current.onReady?.(editor ?? null);
    return () => { cb.current.onReady?.(null); };
  }, [editor]);

  // External value changes (e.g. switching notes, sync, version restore) -> replace content without
  // echoing onChange. Skipped while collaborating: remote edits arrive through Yjs, not `value`.
  useEffect(() => {
    if (!editor || collaborating || value === lastEmitted.current) return;
    lastEmitted.current = value;
    editor.commands.setContent(markdownToHtml(value), { emitUpdate: false });
    setDocEpoch((n) => n + 1); // a replaced document loses mapped highlights: rebuild them
  }, [value, editor, collaborating]);

  useEffect(() => { editor?.setEditable(!readOnly); }, [readOnly, editor]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  useImperativeHandle(ref, () => ({
    editor,
    focus: () => { editor?.commands.focus(); },
    selectionCommentAnchor: () => (editor ? selectionAnchor(editor) : null),
    insertWikiLink: (range, title) => {
      editor?.chain().focus().insertContentAt(range, {
        type: "text", text: title,
        marks: [{ type: "link", attrs: { href: "#", dataWikilink: title } }],
      }).insertContent(" ").run();
    },
  }), [editor]);

  return (
    <>
      <EditorContent editor={editor} />
      {commentAt && props.comments?.onCommentSelection && (
        <button
          type="button"
          className="fixed z-40 inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-raised px-2.5 text-[12px] font-medium text-fg shadow-pop hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
          style={{ left: commentAt.left, top: commentAt.top }}
          title="Comment on selection (Ctrl+Alt+M)"
          // Keep the editor selection: do not take focus on press.
          onMouseDown={(e) => e.preventDefault()}
          onClick={commentSelection}
        >
          <MessageSquarePlus size={14} aria-hidden />
          Comment
        </button>
      )}
    </>
  );
});

/**
 * Viewport position of the floating "Comment" button for a selection from `a` to `b` (coordsAtPos results):
 * centred above the selection's first line, flipped below when there is no room, clamped to the viewport.
 */
export function commentButtonPosition(
  a: { left: number; top: number; bottom: number },
  b: { left: number; top: number; bottom: number },
  viewport: { width: number; height: number },
  size = { width: 104, height: 32, gap: 8 },
): { left: number; top: number } {
  const sameLine = Math.abs(a.top - b.top) < 4;
  const centre = sameLine ? (a.left + b.left) / 2 : a.left;
  const left = Math.max(8, Math.min(centre - size.width / 2, viewport.width - size.width - 8));
  const above = a.top - size.height - size.gap;
  const top = above >= 8 ? above : Math.min(b.bottom + size.gap, viewport.height - size.height - 8);
  return { left: Math.round(left), top: Math.round(top) };
}

function reportTriggers(ed: Editor, p: Pick<AuraEditorProps, "onWikiSuggest" | "onSlash">) {
  if (!p.onWikiSuggest && !p.onSlash) return;
  const { from, empty } = ed.state.selection;
  const none = () => { p.onWikiSuggest?.(null); p.onSlash?.(null); };
  if (!empty) return none();
  const $from = ed.state.doc.resolve(from);
  if ($from.parent.type.spec.code) return none();
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
  const coords = () => {
    const c = ed.view.coordsAtPos(from);
    return { left: c.left, top: c.top, bottom: c.bottom };
  };
  try {
    const wiki = /\[\[([^\]\n]{0,80})$/.exec(before);
    if (wiki) {
      p.onSlash?.(null);
      p.onWikiSuggest?.({ query: wiki[1], from: from - wiki[0].length, to: from, coords: coords() });
      return;
    }
    p.onWikiSuggest?.(null);
    const slash = p.onSlash ? detectSlashTrigger(before) : null;
    if (slash) p.onSlash?.({ query: slash.query, from: from - (before.length - slash.offset), to: from, coords: coords() });
    else p.onSlash?.(null);
  } catch {
    none();
  }
}

export default AuraEditor;
