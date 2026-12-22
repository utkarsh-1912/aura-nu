/**
 * Compact local graph for a note sidebar: the note and its neighbours (1 hop by default) on a small canvas, plus a
 * keyboard-accessible list of the same neighbours. Mount: <LocalGraph noteId={note.id} notes={notes} onOpenNote={open} />.
 */
import React, { useMemo } from "react";
import { Network } from "lucide-react";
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
}

export function LocalGraph({ noteId, notes, onOpenNote, index, depth = 1, height = 180, onOpenFullGraph }: LocalGraphProps) {
  const graph = useMemo(() => localGraph(buildGraph(notes, { index }), noteId, depth), [notes, index, noteId, depth]);
  const neighbours = graph.nodes.filter((n) => n.id !== noteId).sort((a, b) => a.title.localeCompare(b.title));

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
      {neighbours.length === 0 ? (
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
      )}
    </section>
  );
}

export default LocalGraph;
