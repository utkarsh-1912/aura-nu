/**
 * Graph data for the graph view: nodes are notes, edges are resolved [[links]] from LinkIndex (src/core/links.ts).
 * Pure functions; no React, no DOM.
 */
import { LinkIndex, normalizeTitle, type LinkNote } from "../../core/links";

export interface GraphNode { id: string; title: string; degree: number }
export interface GraphEdge { source: string; target: string }
export interface GraphData { nodes: GraphNode[]; edges: GraphEdge[]; truncated: number }

/** Above this the full O(n log n) layout still works, but drawing and hit-testing get sluggish on laptops. */
export const MAX_GRAPH_NODES = 1500;

export function buildIndex(notes: LinkNote[]): LinkIndex {
  const idx = new LinkIndex();
  for (const n of notes) if (!n.isTrashed) idx.upsert(n);
  return idx;
}

/**
 * Builds the graph from notes. Edges are undirected for layout and de-duplicated (A->B and B->A is one edge).
 * When there are more notes than `maxNodes`, the most-linked notes are kept and `truncated` says how many were left out.
 */
export function buildGraph(notes: LinkNote[], opts: { index?: LinkIndex; maxNodes?: number; includeOrphans?: boolean } = {}): GraphData {
  const live = notes.filter((n) => !n.isTrashed);
  const idx = opts.index ?? buildIndex(live);
  const liveIds = new Set(live.map((n) => n.id));
  const seen = new Set<string>();
  const edges: GraphEdge[] = [];
  const degree = new Map<string, number>();
  for (const e of idx.edges()) {
    if (!liveIds.has(e.from) || !liveIds.has(e.to)) continue;
    const key = e.from < e.to ? `${e.from}\u0000${e.to}` : `${e.to}\u0000${e.from}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ source: e.from, target: e.to });
    degree.set(e.from, (degree.get(e.from) ?? 0) + 1);
    degree.set(e.to, (degree.get(e.to) ?? 0) + 1);
  }
  let nodes: GraphNode[] = live
    .filter((n) => opts.includeOrphans !== false || degree.has(n.id))
    .map((n) => ({ id: n.id, title: n.title.trim() || "Untitled", degree: degree.get(n.id) ?? 0 }));
  const max = opts.maxNodes ?? MAX_GRAPH_NODES;
  let truncated = 0;
  if (nodes.length > max) {
    nodes = [...nodes].sort((a, b) => b.degree - a.degree || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
    truncated = nodes.length - max;
    nodes = nodes.slice(0, max);
  }
  const keep = new Set(nodes.map((n) => n.id));
  return { nodes: nodes.sort((a, b) => a.id.localeCompare(b.id)), edges: edges.filter((e) => keep.has(e.source) && keep.has(e.target)), truncated };
}

/** Neighbourhood of `centerId` within `depth` hops (undirected), as a subgraph. Empty when the note is not in the graph. */
export function localGraph(g: GraphData, centerId: string, depth = 1): GraphData {
  if (!g.nodes.some((n) => n.id === centerId)) return { nodes: [], edges: [], truncated: 0 };
  const adj = adjacency(g);
  const dist = new Map<string, number>([[centerId, 0]]);
  let frontier = [centerId];
  for (let d = 1; d <= Math.max(0, depth); d++) {
    const next: string[] = [];
    for (const id of frontier) for (const nb of adj.get(id) ?? []) if (!dist.has(nb)) { dist.set(nb, d); next.push(nb); }
    frontier = next;
  }
  const nodes = g.nodes.filter((n) => dist.has(n.id));
  const edges = g.edges.filter((e) => dist.has(e.source) && dist.has(e.target));
  return { nodes, edges, truncated: 0 };
}

export function adjacency(g: GraphData): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const n of g.nodes) adj.set(n.id, new Set());
  for (const e of g.edges) { adj.get(e.source)?.add(e.target); adj.get(e.target)?.add(e.source); }
  return adj;
}

/** Case-insensitive title match; returns matching node ids (empty query = no matches). */
export function searchNodes(g: GraphData, query: string): Set<string> {
  const q = normalizeTitle(query);
  if (!q) return new Set();
  return new Set(g.nodes.filter((n) => normalizeTitle(n.title).includes(q)).map((n) => n.id));
}

/** Node ids to emphasise: the matches plus their direct neighbours. */
export function highlightSet(g: GraphData, matches: Set<string>): Set<string> {
  if (!matches.size) return new Set();
  const adj = adjacency(g);
  const out = new Set(matches);
  for (const id of matches) for (const nb of adj.get(id) ?? []) out.add(nb);
  return out;
}

export function graphStats(g: GraphData) {
  const orphans = g.nodes.filter((n) => n.degree === 0).length;
  return { notes: g.nodes.length, links: g.edges.length, orphans };
}
