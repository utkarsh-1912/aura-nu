/**
 * Compact local graph for a note sidebar: the note and its neighbours (1 hop by default) on a small canvas, plus a
 * keyboard-accessible list of the same neighbours. Mount: <LocalGraph noteId={note.id} notes={notes} onOpenNote={open} />.
 */
import React, { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronRight, Network } from "lucide-react";
import type { LinkIndex, LinkNote } from "../../core/links";
import { GraphCanvas } from "./GraphCanvas";
import { buildGraph, localGraph } from "./graphModel";

export interface LocalGraphProps {
  noteId: string;
  notes: LinkNote[];
  onOpenNote: (id: string) => void;
  /** Reuse an existing index (e.g. useNoteIndexes().link) instead of re-parsing all notes. */
  index?: LinkIndex;
  depth?: number;
  height?: number;
  /** Link to the full graph page, e.g. () => navigate(`/graph?note=${id}`). */
  onOpenFullGraph?: () => void;
  /** Collapsible footer row under the editor (matches "Linked notes"); closed by default. */
  collapsible?: boolean;
  /** Docked into a host status bar: a compact toggle here, the open graph rendered into `target`. */
  dock?: { open: boolean; onToggle: () => void; target: HTMLElement | null };
}

export function LocalGraph({ noteId, notes, onOpenNote, index, depth = 1, height = 180, onOpenFullGraph, collapsible, dock }: LocalGraphProps) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = dock ? dock.open : ownOpen;
  const setOpen = (v: boolean) => (dock ? dock.onToggle() : setOwnOpen(v));
  const graph = useMemo(() => localGraph(buildGraph(notes, { index }), noteId, depth), [notes, index, noteId, depth]);
  const neighbours = graph.nodes.filter((n) => n.id !== noteId).sort((a, b) => a.title.localeCompare(b.title));

  const body = neighbours.length === 0 ? (
    <p className="text-[12px] text-fg-muted">No links to or from this note yet. Type [[ to link another note.</p>
  ) : (
    <>
      <div className="relative overflow-hidden rounded-lg border border-line bg-surface" style={{ height }}>
        <GraphCanvas graph={graph} centerId={noteId} onOpen={(id) => id !== noteId && onOpenNote(id)} alwaysLabel className="absolute inset-0" maxTicks={300} />
      </div>
      <ul className="space-y-0.5">
        {neighbours.map((n) => (
          <li key={n.id}>
            <button type="button" onClick={() => onOpenNote(n.id)}
              className="w-full truncate rounded-md px-2 py-1 text-left text-[12px] text-fg hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent">
              {n.title}
            </button>
          </li>
        ))}
      </ul>
    </>
  );

  if (dock) {
    return (
      <>
        <button
          type="button"
          aria-expanded={open}
          aria-label={`Local graph: ${neighbours.length} linked`}
          onClick={() => setOpen(!open)}
          className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[12px] hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent ${open ? "bg-active text-fg" : ""}`}
        >
          <Network size={13} aria-hidden />
          <span className="tabular-nums">{neighbours.length} linked</span>
        </button>
        {open && dock.target && createPortal(
          <section aria-label="Local graph" className="space-y-2 pt-2 select-none">
            {onOpenFullGraph && (
              <div className="flex justify-end">
                <button type="button" onClick={onOpenFullGraph} className="text-[12px] text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent">Open full graph</button>
              </div>
            )}
            {body}
          </section>,
          dock.target,
        )}
      </>
    );
  }

  if (collapsible) {
    const Chevron = open ? ChevronDown : ChevronRight;
    return (
      <section aria-label="Local graph" className="shrink-0 border-t border-line bg-surface select-none">
        <div className="flex h-10 items-center gap-2 px-4 sm:h-8 sm:px-6">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-[12px] font-medium text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          >
            <Chevron size={13} aria-hidden />
            <Network size={13} aria-hidden />
            <span>Local graph</span>
            <span className="tabular-nums text-fg-subtle">{neighbours.length} linked</span>
          </button>
          {onOpenFullGraph && (
            <button type="button" onClick={onOpenFullGraph} className="shrink-0 text-[12px] text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent">Open graph</button>
          )}
        </div>
        {open && <div className="space-y-2 px-4 pb-3 sm:px-6">{body}</div>}
      </section>
    );
  }

  return (
    <section aria-label="Local graph" className="space-y-2">
      <div className="flex items-center gap-2 text-[12px] font-medium text-fg-muted">
        <Network size={13} aria-hidden />
        <span>Local graph</span>
        <span className="tabular-nums text-fg-subtle">{neighbours.length} linked</span>
        {onOpenFullGraph && (
          <button type="button" onClick={onOpenFullGraph} className="ml-auto text-[12px] text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent">Open graph</button>
        )}
      </div>
      {body}
    </section>
  );
}

export default LocalGraph;
