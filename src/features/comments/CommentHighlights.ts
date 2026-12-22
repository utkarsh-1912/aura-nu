/**
 * TipTap extension that marks the text ranges anchored comment threads refer to, plus helpers to build an
 * anchor from the current selection ("Add comment").
 *
 * Anchors are matched against the document's plain text (text blocks joined by "\n", inline atoms as one
 * placeholder character), using the same `locateAnchor` the panel uses, so the highlight and the panel agree.
 * Highlights are decorations only: they never change the document, so they do not affect autosave,
 * undo history or collaboration. Positions are recomputed whenever anchors are set and mapped through edits.
 *
 * Usage (the lead wires this into AuraEditor's extension list):
 *   CommentHighlights.configure({ onClickThread: (threadId) => openPanelAt(threadId) })
 *   editor.commands.setCommentAnchors(threads.filter(t => t.anchor && !t.resolved).map(t => ({ threadId: t.id, anchor: t.anchor! })), activeId)
 *   const anchor = selectionAnchor(editor)   // null when the selection is empty
 */
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { captureAnchor, locateAnchor, type CommentAnchor } from "./model";

export interface HighlightAnchor {
  threadId: string;
  anchor: CommentAnchor;
}

/** Plain text of a document plus a map from text offset to document position. */
export interface DocTextIndex {
  text: string;
  /** posAt[i] = document position of text[i]; newline separators map to the end of the previous block. */
  posAt: number[];
}

export function docTextIndex(doc: PMNode): DocTextIndex {
  let text = "";
  const posAt: number[] = [];
  let first = true;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (!first) {
      text += "\n";
      posAt.push(pos);
    }
    first = false;
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const t = child.text ?? "";
        for (let i = 0; i < t.length; i++) posAt.push(start + i);
        text += t;
      } else {
        posAt.push(start);
        text += "￼";
      }
    });
    return false;
  });
  return { text, posAt };
}

/** Text offset of the first character at or after document position `pos`. */
export function offsetAt(index: DocTextIndex, pos: number): number {
  let lo = 0;
  let hi = index.posAt.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (index.posAt[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Document range of an anchor, or null when its quote is no longer in the document. */
export function anchorRange(index: DocTextIndex, anchor: CommentAnchor): { from: number; to: number } | null {
  const hit = locateAnchor(index.text, anchor);
  if (!hit || hit.to <= hit.from) return null;
  const from = index.posAt[hit.from];
  const to = index.posAt[hit.to - 1];
  return from === undefined || to === undefined ? null : { from, to: to + 1 };
}

/** Anchor for a document selection [from, to). Null for an empty or whitespace-only selection. */
export function anchorForRange(doc: PMNode, from: number, to: number): CommentAnchor | null {
  const index = docTextIndex(doc);
  return captureAnchor(index.text, offsetAt(index, from), offsetAt(index, to));
}

/** Anchor for the editor's current selection (the "Add comment" action). */
export function selectionAnchor(editor: Editor): CommentAnchor | null {
  const { from, to, empty } = editor.state.selection;
  if (empty) return null;
  return anchorForRange(editor.state.doc, from, to);
}

/** Plain text of the editor document, for CommentsPanel's `documentText` prop. */
export function editorPlainText(editor: Editor): string {
  return docTextIndex(editor.state.doc).text;
}

export const commentHighlightsKey = new PluginKey<DecorationSet>("auraCommentHighlights");

const BASE_STYLE =
  "background-color: color-mix(in srgb, var(--color-warning) 18%, transparent); border-bottom: 2px solid color-mix(in srgb, var(--color-warning) 70%, transparent); border-radius: 2px; cursor: pointer;";
const ACTIVE_STYLE =
  "background-color: color-mix(in srgb, var(--color-warning) 34%, transparent); border-bottom: 2px solid var(--color-warning); border-radius: 2px; cursor: pointer;";

export function buildDecorations(doc: PMNode, anchors: HighlightAnchor[], activeThreadId: string | null): DecorationSet {
  if (!anchors.length) return DecorationSet.empty;
  const index = docTextIndex(doc);
  const decos: Decoration[] = [];
  for (const a of anchors) {
    const range = anchorRange(index, a.anchor);
    if (!range) continue;
    const active = a.threadId === activeThreadId;
    decos.push(
      Decoration.inline(range.from, range.to, {
        class: active ? "aura-comment-anchor aura-comment-anchor-active" : "aura-comment-anchor",
        style: active ? ACTIVE_STYLE : BASE_STYLE,
        "data-comment-thread": a.threadId,
      }),
    );
  }
  return DecorationSet.create(doc, decos);
}

type Meta = { anchors: HighlightAnchor[]; active: string | null };

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    auraCommentHighlights: {
      /** Replaces the highlighted anchors (pass open, anchored threads) and the emphasised thread. */
      setCommentAnchors: (anchors: HighlightAnchor[], activeThreadId?: string | null) => ReturnType;
    };
  }
}

export interface CommentHighlightsOptions {
  /** Called when the user clicks highlighted text. */
  onClickThread?: (threadId: string) => void;
}

export const CommentHighlights = Extension.create<CommentHighlightsOptions>({
  name: "auraCommentHighlights",

  addOptions() {
    return { onClickThread: undefined };
  },

  addCommands() {
    return {
      setCommentAnchors: (anchors, activeThreadId = null) => ({ tr, dispatch }) => {
        if (dispatch) dispatch(tr.setMeta(commentHighlightsKey, { anchors, active: activeThreadId } satisfies Meta).setMeta("addToHistory", false));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    return [
      new Plugin<DecorationSet>({
        key: commentHighlightsKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, old) {
            const meta = tr.getMeta(commentHighlightsKey) as Meta | undefined;
            if (meta) return buildDecorations(tr.doc, meta.anchors, meta.active);
            return tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
          },
        },
        props: {
          decorations(state) {
            return commentHighlightsKey.getState(state);
          },
          handleClick(_view, _pos, event) {
            const el = (event.target as HTMLElement | null)?.closest?.("[data-comment-thread]");
            const id = el?.getAttribute("data-comment-thread");
            if (id && options.onClickThread) {
              options.onClickThread(id);
              return false; // keep normal caret placement
            }
            return false;
          },
        },
      }),
    ];
  },
});
