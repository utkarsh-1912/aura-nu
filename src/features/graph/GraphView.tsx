/**
 * Graph view of notes and their [[links]]: canvas graph (zoom, pan, drag, click to open), title search with
 * highlight, global or local (N hops around one note) mode, and a keyboard-accessible list of the same notes.
 */
import React, { useDeferredValue, useMemo, useRef, useState } from "react";
import { Crosshair, Maximize2, Minus, Network, Plus, Search } from "lucide-react";
import { Alert, Badge, Button, EmptyState, IconButton, Input, Segmented, Select, Switch, cn } from "../../ui";
import type { LinkNote } from "../../core/links";
import { GraphCanvas, type GraphCanvasHandle } from "./GraphCanvas";
import { MAX_GRAPH_NODES, buildGraph, graphStats, highlightSet, localGraph, searchNodes } from "./graphModel";

export interface GraphViewProps {
  notes: LinkNote[];
  onOpenNote: (id: string) => void;
  /** Start in local mode around this note. */
  initialCenterId?: string | null;
  maxNodes?: number;
}

type Mode = "all" | "local";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default function GraphView({ notes, onOpenNote, initialCenterId, maxNodes = MAX_GRAPH_NODES }: GraphViewProps) {
  const [mode, setMode] = useState<Mode>(initialCenterId ? "local" : "all");
  const [centerId, setCenterId] = useState<string | null>(initialCenterId ?? null);
  const [depth, setDepth] = useState(1);
  const [showOrphans, setShowOrphans] = useState(true);
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);
  const canvas = useRef<GraphCanvasHandle | null>(null);

  const full = useMemo(() => buildGraph(notes, { maxNodes, includeOrphans: showOrphans }), [notes, maxNodes, showOrphans]);
  const withOrphans = useMemo(() => (showOrphans ? full : buildGraph(notes, { maxNodes })), [notes, maxNodes, showOrphans, full]);
  const graph = useMemo(() => (mode === "local" && centerId ? localGraph(withOrphans, centerId, depth) : full), [mode, centerId, depth, full, withOrphans]);
  const matches = useMemo(() => searchNodes(graph, deferredQuery), [graph, deferredQuery]);
  const highlight = useMemo(() => highlightSet(graph, matches), [graph, matches]);
  const stats = graphStats(full);
  const liveCount = notes.filter((n) => !n.isTrashed).length;

  const listed = useMemo(() => {
    const base = deferredQuery.trim() ? graph.nodes.filter((n) => matches.has(n.id)) : graph.nodes;
    return [...base].sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title)).slice(0, 300);
  }, [graph, matches, deferredQuery]);

  const centerTitle = centerId ? withOrphans.nodes.find((n) => n.id === centerId)?.title ?? notes.find((n) => n.id === centerId)?.title : null;
  const hoverTitle = hover ? graph.nodes.find((n) => n.id === hover)?.title : null;

  if (liveCount === 0) {
    return <EmptyState icon={<Network size={18} />} title="No notes yet" description="Create notes and link them with [[Note title]] to see how your ideas connect." />;
  }

  const focusLocal = (id: string) => { setCenterId(id); setMode("local"); };

  return (
    <div className="flex h-full min-h-0 flex-col md:flex-row">
      <div className="relative flex min-h-[320px] flex-1 flex-col border-b border-line md:border-b-0 md:border-r">
        <div className="flex min-h-10 flex-wrap items-center gap-2 border-b border-line px-2 py-1 sm:px-3">
          <Segmented<Mode> size="sm" value={mode} onChange={(m) => { if (m === "local" && !centerId) setCenterId(listed[0]?.id ?? null); setMode(m); }}
            items={[{ id: "all", label: "All notes" }, { id: "local", label: "Local graph" }]} />
          {mode === "local" && (
            <>
              <span className="max-w-[200px] truncate text-[12px] text-fg-muted">around <span className="font-medium text-fg">{centerTitle ?? "pick a note"}</span></span>
              <label className="flex items-center gap-1.5 text-[12px] text-fg-muted">
                Depth
                <Select aria-label="Depth" value={String(depth)} onChange={(e) => setDepth(Number(e.target.value))} className="!h-7 w-16">
                  {[1, 2, 3].map((d) => <option key={d} value={d}>{d}</option>)}
                </Select>
              </label>
            </>
          )}
          {mode === "all" && (
            <label className="flex items-center gap-2 text-[12px] text-fg-muted">
              <Switch label="Show unlinked notes" checked={showOrphans} onChange={setShowOrphans} />
              Unlinked notes
            </label>
          )}
          <div className="ml-auto flex items-center gap-1">
            <IconButton label="Zoom in" size="sm" onClick={() => canvas.current?.zoom(1.25)}><Plus size={14} /></IconButton>
            <IconButton label="Zoom out" size="sm" onClick={() => canvas.current?.zoom(0.8)}><Minus size={14} /></IconButton>
            <IconButton label="Fit to view" size="sm" onClick={() => canvas.current?.fit()}><Maximize2 size={14} /></IconButton>
          </div>
        </div>
        {full.truncated > 0 && mode === "all" && (
          <Alert tone="info" className="m-2" title={`Showing the ${maxNodes} most-linked notes`}>
            {full.truncated} more notes are left out to keep the graph responsive. Search or use the local graph to explore them.
          </Alert>
        )}
        <div className="relative min-h-0 flex-1">
          {graph.nodes.length === 0 ? (
            <EmptyState
              icon={<Network size={18} />}
              title={mode === "local" ? "This note is not in the graph" : "No linked notes yet"}
              description={mode === "local" ? "Pick another note from the list." : `You have ${liveCount} note${liveCount === 1 ? "" : "s"} but none link to each other. Type [[ in a note to link it to another.`}
              action={mode === "all" && !showOrphans ? <Button size="sm" variant="secondary" onClick={() => setShowOrphans(true)}>Show unlinked notes</Button> : undefined}
            />
          ) : (
            <GraphCanvas
              ref={canvas}
              graph={graph}
              highlight={highlight}
              matches={matches}
              centerId={mode === "local" ? centerId : null}
              onOpen={onOpenNote}
              onHover={setHover}
              alwaysLabel={mode === "local"}
              className="absolute inset-0"
            />
          )}
          {hoverTitle && (
            <div className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-line bg-raised px-2 py-1 text-[12px] text-fg shadow-pop">{hoverTitle}</div>
          )}
        </div>
      </div>

      <aside aria-label="Notes in the graph" className="flex max-h-[50vh] w-full shrink-0 flex-col md:max-h-none md:w-72">
        <div className="space-y-1.5 border-b border-line p-2">
          <label className="relative block">
            <span className="sr-only">Search notes in the graph</span>
            <Search size={13} aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search note titles" className="pl-7" />
          </label>
          <p className="text-[12px] text-fg-muted" aria-live="polite">
            {deferredQuery.trim()
              ? `${matches.size} match${matches.size === 1 ? "" : "es"}`
              : `${plural(stats.notes, "note")} · ${plural(stats.links, "link")}${stats.orphans ? ` · ${stats.orphans} unlinked` : ""}`}
          </p>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-1">
          {listed.length === 0 && <li className="px-3 py-4 text-[12px] text-fg-muted">No notes match.</li>}
          {listed.map((n) => (
            <li key={n.id} className={cn("group flex items-center gap-1 rounded-md pr-1 hover:bg-hover", (n.id === centerId && mode === "local") && "bg-accent-soft")}
              onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)}>
              <button type="button" onClick={() => onOpenNote(n.id)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] text-fg focus-visible:outline-2 focus-visible:outline-accent">
                <span className="truncate">{n.title}</span>
                <Badge tone="neutral" className="ml-auto shrink-0 tabular-nums">{n.degree}<span className="sr-only"> links</span></Badge>
              </button>
              <IconButton label={`Show local graph for ${n.title}`} size="sm" onClick={() => focusLocal(n.id)}><Crosshair size={13} /></IconButton>
            </li>
          ))}
        </ul>
      </aside>
    </div>
  );
}
