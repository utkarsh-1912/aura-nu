/**
 * Find / replace for the TipTap editor. Matching uses the same pure logic as the legacy editor
 * (src/features/editor/findReplace.ts), run per text block so matches never span paragraphs.
 *
 * State lives in a ProseMirror plugin and is driven by meta transactions; matches are shown with inline
 * decorations (.aura-find-match / .aura-find-current). Replacements are normal transactions, so they are
 * undoable and flow through onUpdate (autosave) and collaboration like any other edit.
 */
import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { findMatches, stepMatch, type FindOptions } from "../features/editor/findReplace";

export interface FindRange { from: number; to: number }
export interface FindState { query: string; opts: FindOptions; matches: FindRange[]; current: number }

export const findReplaceKey = new PluginKey<FindState>("auraFindReplace");
const EMPTY: FindState = { query: "", opts: {}, matches: [], current: 0 };

/** Document positions of every match (text blocks only; inline atoms count as one placeholder char). */
export function findInDoc(doc: PMNode, query: string, opts: FindOptions): FindRange[] {
  if (!query) return [];
  const out: FindRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Build the block text with a map from string offset -> doc position.
    let text = "";
    const map: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const t = child.text ?? "";
        for (let i = 0; i < t.length; i++) map.push(start + i);
        text += t;
      } else {
        map.push(start);
        text += "￼";
      }
    });
    for (const m of findMatches(text, query, opts)) {
      const from = map[m.index];
      const to = map[m.index + m.length - 1] + 1;
      if (from != null && to != null) out.push({ from, to });
    }
    return false;
  });
  return out;
}

function nearestIndex(matches: FindRange[], pos: number): number {
  const i = matches.findIndex((m) => m.to >= pos);
  return i < 0 ? 0 : i;
}

type Meta = { type: "set"; query: string; opts: FindOptions } | { type: "go"; index: number } | { type: "clear" };

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    auraFind: {
      setFindQuery: (query: string, opts?: FindOptions) => ReturnType;
      findStep: (dir: 1 | -1) => ReturnType;
      replaceCurrent: (replacement: string) => ReturnType;
      replaceAllMatches: (replacement: string) => ReturnType;
      clearFind: () => ReturnType;
    };
  }
}

export function getFindState(state: EditorState): FindState {
  return findReplaceKey.getState(state) ?? EMPTY;
}

function revealCurrent(editor: Editor) {
  const st = getFindState(editor.state);
  const m = st.matches[st.current];
  if (!m) return;
  try {
    const { node } = editor.view.domAtPos(m.from);
    const el = (node.nodeType === 1 ? node : node.parentElement) as HTMLElement | null;
    el?.scrollIntoView?.({ block: "center", behavior: "auto" });
  } catch { /* view not mounted */ }
}

/** Mirrors the plugin state into editor.storage.auraFind so UI can read it without importing ProseMirror. */
export interface FindStorage { query: string; total: number; current: number }

export const FindReplace = Extension.create<Record<string, never>, FindStorage>({
  name: "auraFind",

  addStorage() {
    return { query: "", total: 0, current: 0 };
  },

  onTransaction({ transaction }) {
    const st = findReplaceKey.getState(this.editor.state);
    if (!st) return;
    if (!transaction.getMeta(findReplaceKey) && !transaction.docChanged) return;
    this.storage.query = st.query;
    this.storage.total = st.matches.length;
    this.storage.current = st.matches.length ? st.current : 0;
  },

  addCommands() {
    return {
      setFindQuery: (query, opts = {}) => ({ tr, dispatch }) => {
        if (dispatch) dispatch(tr.setMeta(findReplaceKey, { type: "set", query, opts } satisfies Meta));
        return true;
      },
      findStep: (dir) => ({ state, tr, dispatch }) => {
        const st = getFindState(state);
        if (!st.matches.length) return false;
        const index = stepMatch(st.current, st.matches.length, dir);
        if (dispatch) dispatch(tr.setMeta(findReplaceKey, { type: "go", index } satisfies Meta));
        queueMicrotask(() => revealCurrent(this.editor));
        return true;
      },
      replaceCurrent: (replacement) => ({ state, tr, dispatch }) => {
        const st = getFindState(state);
        const m = st.matches[st.current];
        if (!m) return false;
        if (dispatch) {
          if (replacement) tr.insertText(replacement, m.from, m.to);
          else tr.delete(m.from, m.to);
          tr.setSelection(TextSelection.create(tr.doc, m.from + replacement.length));
          dispatch(tr);
        }
        return true;
      },
      replaceAllMatches: (replacement) => ({ state, tr, dispatch }) => {
        const st = getFindState(state);
        if (!st.matches.length) return false;
        if (dispatch) {
          for (let i = st.matches.length - 1; i >= 0; i--) {
            const m = st.matches[i];
            if (replacement) tr.insertText(replacement, m.from, m.to);
            else tr.delete(m.from, m.to);
          }
          dispatch(tr);
        }
        return true;
      },
      clearFind: () => ({ tr, dispatch }) => {
        if (dispatch) dispatch(tr.setMeta(findReplaceKey, { type: "clear" } satisfies Meta));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findReplaceKey,
        state: {
          init: () => EMPTY,
          apply(tr, prev, _old, next) {
            const meta = tr.getMeta(findReplaceKey) as Meta | undefined;
            if (meta?.type === "clear") return EMPTY;
            if (meta?.type === "set") {
              const matches = findInDoc(next.doc, meta.query, meta.opts);
              return { query: meta.query, opts: meta.opts, matches, current: nearestIndex(matches, next.selection.from) };
            }
            if (meta?.type === "go") return { ...prev, current: meta.index };
            if (tr.docChanged && prev.query) {
              const matches = findInDoc(next.doc, prev.query, prev.opts);
              return { ...prev, matches, current: Math.min(prev.current, Math.max(0, matches.length - 1)) };
            }
            return prev;
          },
        },
        props: {
          decorations(state) {
            const st = findReplaceKey.getState(state);
            if (!st || !st.matches.length) return null;
            return DecorationSet.create(
              state.doc,
              st.matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === st.current ? "aura-find-match aura-find-current" : "aura-find-match" })),
            );
          },
        },
      }),
    ];
  },
});

export default FindReplace;
