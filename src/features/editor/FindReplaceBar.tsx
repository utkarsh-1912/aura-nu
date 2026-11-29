/**
 * Find / replace bar for both editors.
 * - TipTap: drives the auraFind extension (highlights, "n of m", next / previous, replace, replace all).
 *   State is read from editor.storage.auraFind, so this file does not import ProseMirror.
 * - Legacy Markdown editor: counts matches in the Markdown source; Replace swaps the first match,
 *   Replace all swaps every match. Highlighting is done by the legacy renderer from `onQueryChange`.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Editor } from "@tiptap/core";
import { CaseSensitive, ChevronDown, ChevronUp, Replace, ReplaceAll, Search, WholeWord, X } from "lucide-react";
import { IconButton, cn } from "../../ui";
import { findMatches, replaceAll, replaceNth, type FindOptions } from "./findReplace";

interface FindStorage { query: string; total: number; current: number }

type Props = {
  readOnly?: boolean;
  onClose: () => void;
  onQueryChange?: (q: string) => void;
  /** Focus the replace field on open (Ctrl+H). */
  startWithReplace?: boolean;
} & (
  | { kind: "tiptap"; editor: Editor | null }
  | { kind: "markdown"; text: string; onReplaceText: (next: string) => void }
);

function useFindStorage(editor: Editor | null): FindStorage {
  const [s, setS] = useState<FindStorage>({ query: "", total: 0, current: 0 });
  useEffect(() => {
    if (!editor) return;
    const read = () => {
      const st = (editor.storage as unknown as Record<string, FindStorage | undefined>).auraFind;
      if (st) setS({ query: st.query, total: st.total, current: st.current });
    };
    read();
    editor.on("transaction", read);
    return () => { editor.off("transaction", read); };
  }, [editor]);
  return s;
}

export default function FindReplaceBar(props: Props) {
  const { readOnly, onClose, onQueryChange, startWithReplace } = props;
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [showReplace, setShowReplace] = useState(!!startWithReplace);
  const [opts, setOpts] = useState<FindOptions>({ caseSensitive: false, wholeWord: false });
  const [notice, setNotice] = useState("");
  const findRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const editor = props.kind === "tiptap" ? props.editor : null;
  const tip = useFindStorage(editor);

  useEffect(() => {
    if (startWithReplace) { setShowReplace(true); setTimeout(() => replaceRef.current?.focus(), 0); }
    else setTimeout(() => findRef.current?.select(), 0);
  }, [startWithReplace]);

  // Push the query to the engine.
  useEffect(() => {
    onQueryChange?.(query);
    if (editor && !editor.isDestroyed) editor.commands.setFindQuery(query, opts);
    setNotice("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, opts.caseSensitive, opts.wholeWord, editor]);

  // Clear highlights when the bar closes.
  useEffect(() => () => {
    onQueryChange?.("");
    if (editor && !editor.isDestroyed) editor.commands.clearFind();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  const mdText = props.kind === "markdown" ? props.text : "";
  const mdCount = useMemo(() => (props.kind === "markdown" ? findMatches(mdText, query, opts).length : 0), [props.kind, mdText, query, opts]);

  const total = props.kind === "tiptap" ? tip.total : mdCount;
  const current = props.kind === "tiptap" ? tip.current : 0;
  const status = !query ? "" : total === 0 ? "No results" : props.kind === "tiptap" ? `${current + 1} of ${total}` : `${total} ${total === 1 ? "match" : "matches"}`;

  const step = (dir: 1 | -1) => { if (editor) editor.commands.findStep(dir); };
  const doReplace = () => {
    if (readOnly || !query || total === 0) return;
    if (props.kind === "tiptap") { editor?.commands.replaceCurrent(replacement); return; }
    props.onReplaceText(replaceNth(props.text, query, replacement, 0, opts).text);
  };
  const doReplaceAll = () => {
    if (readOnly || !query || total === 0) return;
    const n = total;
    if (props.kind === "tiptap") editor?.commands.replaceAllMatches(replacement);
    else props.onReplaceText(replaceAll(props.text, query, replacement, opts).text);
    setNotice(`Replaced ${n} ${n === 1 ? "match" : "matches"}`);
  };

  const close = () => { onClose(); if (editor && !editor.isDestroyed) editor.commands.focus(); };
  const onFindKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  };
  const onReplaceKey = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") { e.preventDefault(); if (e.ctrlKey || e.metaKey) doReplaceAll(); else doReplace(); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
  };

  const field = "min-w-0 flex-1 bg-transparent border-none outline-none focus:ring-0 text-[13px] text-fg placeholder:text-fg-subtle";
  const toggle = (on?: boolean) => cn(on && "!bg-accent-soft !text-accent");

  return (
    <div className="flex flex-col border-b border-line bg-panel px-3 sm:px-4 text-[13px] select-none" role="search" aria-label="Find in note">
      <div className="flex h-10 items-center gap-1.5">
        {!readOnly && (
          <IconButton size="sm" label={showReplace ? "Hide replace" : "Show replace"} aria-expanded={showReplace} onClick={() => setShowReplace((v) => !v)}>
            {showReplace ? <ChevronDown size={13} /> : <Replace size={13} />}
          </IconButton>
        )}
        <Search size={13} className="shrink-0 text-fg-subtle" aria-hidden />
        <input ref={findRef} type="text" aria-label="Find" placeholder="Find in note" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onFindKey} className={field} />
        <span className="shrink-0 tabular-nums text-[12px] text-fg-muted" role="status" aria-live="polite">{notice || status}</span>
        <IconButton size="sm" label="Match case" aria-pressed={!!opts.caseSensitive} className={toggle(opts.caseSensitive)} onClick={() => setOpts((o) => ({ ...o, caseSensitive: !o.caseSensitive }))}><CaseSensitive size={14} /></IconButton>
        <IconButton size="sm" label="Whole word" aria-pressed={!!opts.wholeWord} className={toggle(opts.wholeWord)} onClick={() => setOpts((o) => ({ ...o, wholeWord: !o.wholeWord }))}><WholeWord size={14} /></IconButton>
        {props.kind === "tiptap" && (
          <>
            <IconButton size="sm" label="Previous match (Shift+Enter)" disabled={total === 0} onClick={() => step(-1)}><ChevronUp size={13} /></IconButton>
            <IconButton size="sm" label="Next match (Enter)" disabled={total === 0} onClick={() => step(1)}><ChevronDown size={13} /></IconButton>
          </>
        )}
        <IconButton size="sm" label="Close find (Esc)" onClick={close}><X size={13} /></IconButton>
      </div>
      {showReplace && !readOnly && (
        <div className="flex h-10 items-center gap-1.5 border-t border-line">
          <span className="w-7 shrink-0" aria-hidden />
          <Replace size={13} className="shrink-0 text-fg-subtle" aria-hidden />
          <input ref={replaceRef} type="text" aria-label="Replace with" placeholder="Replace with" value={replacement} onChange={(e) => setReplacement(e.target.value)} onKeyDown={onReplaceKey} className={field} />
          <IconButton size="sm" label={props.kind === "tiptap" ? "Replace (Enter)" : "Replace first match (Enter)"} disabled={total === 0} onClick={doReplace}><Replace size={14} /></IconButton>
          <IconButton size="sm" label="Replace all (Ctrl+Enter)" disabled={total === 0} onClick={doReplaceAll}><ReplaceAll size={14} /></IconButton>
        </div>
      )}
    </div>
  );
}
