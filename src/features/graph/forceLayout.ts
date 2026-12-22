/**
 * Force-directed layout without dependencies: Barnes-Hut quadtree for repulsion (O(n log n) per tick), springs for
 * edges, weak gravity to the origin, velocity damping. Deterministic for a given seed so tests and reloads are stable.
 * Pure: no DOM.
 */
import type { GraphData } from "./graphModel";

export interface LayoutNode { id: string; x: number; y: number; vx: number; vy: number; fixed?: boolean }
export interface LayoutOptions {
  repulsion?: number;    // charge strength (default 900)
  springLength?: number; // rest length of an edge (default 60)
  springK?: number;      // spring stiffness (default 0.04)
  gravity?: number;      // pull to origin (default 0.012)
  damping?: number;      // velocity multiplier per tick (default 0.82)
  theta?: number;        // Barnes-Hut opening angle (default 0.8; 0 = exact O(n^2))
  maxStep?: number;      // max displacement per tick (default 30)
  seed?: number;
}

const DEFAULTS: Required<Omit<LayoutOptions, "seed">> = { repulsion: 900, springLength: 60, springK: 0.04, gravity: 0.012, damping: 0.82, theta: 0.8, maxStep: 30 };

/** Small deterministic PRNG (mulberry32). */
export function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Quad {
  x0: number; y0: number; size: number;
  mass: number; cx: number; cy: number;
  body: LayoutNode | null;
  kids: (Quad | null)[] | null;
}

function makeQuad(x0: number, y0: number, size: number): Quad { return { x0, y0, size, mass: 0, cx: 0, cy: 0, body: null, kids: null }; }

function insert(q: Quad, n: LayoutNode, depth = 0): void {
  if (q.mass === 0 && !q.kids) { q.body = n; q.mass = 1; q.cx = n.x; q.cy = n.y; return; }
  if (!q.kids) {
    // Split; coincident points past a depth limit just accumulate mass to avoid infinite recursion.
    if (depth > 24) { q.cx = (q.cx * q.mass + n.x) / (q.mass + 1); q.cy = (q.cy * q.mass + n.y) / (q.mass + 1); q.mass += 1; return; }
    q.kids = [null, null, null, null];
    const old = q.body!; q.body = null;
    place(q, old, depth);
  }
  q.cx = (q.cx * q.mass + n.x) / (q.mass + 1);
  q.cy = (q.cy * q.mass + n.y) / (q.mass + 1);
  q.mass += 1;
  place(q, n, depth);
}

function place(q: Quad, n: LayoutNode, depth: number) {
  const h = q.size / 2;
  const i = (n.x >= q.x0 + h ? 1 : 0) + (n.y >= q.y0 + h ? 2 : 0);
  if (!q.kids![i]) q.kids![i] = makeQuad(q.x0 + (i & 1 ? h : 0), q.y0 + (i & 2 ? h : 0), h);
  insert(q.kids![i]!, n, depth + 1);
}

function repel(q: Quad, n: LayoutNode, theta: number, k: number, f: { x: number; y: number }) {
  if (q.mass === 0 || q.body === n) return;
  let dx = q.cx - n.x, dy = q.cy - n.y;
  let d2 = dx * dx + dy * dy;
  if (!q.kids || (q.size * q.size) / Math.max(d2, 1e-9) < theta * theta) {
    if (d2 < 1e-6) { dx = (n.id < (q.body?.id ?? "") ? -1 : 1) * 0.01; dy = 0.01; d2 = 2e-4; }
    const s = (k * q.mass) / Math.max(d2, 25); // softened so close pairs do not explode
    const d = Math.sqrt(d2);
    f.x -= (dx / d) * s; f.y -= (dy / d) * s;
    return;
  }
  for (const c of q.kids) if (c) repel(c, n, theta, k, f);
}

export class ForceLayout {
  nodes: LayoutNode[];
  private byId = new Map<string, LayoutNode>();
  private edges: [LayoutNode, LayoutNode][] = [];
  private o: Required<Omit<LayoutOptions, "seed">>;
  alpha = 1;

  constructor(graph: GraphData, opts: LayoutOptions = {}, previous?: Map<string, { x: number; y: number }>) {
    this.o = { ...DEFAULTS, ...opts };
    const rnd = prng(opts.seed ?? 1);
    const r = Math.max(50, Math.sqrt(graph.nodes.length) * 30);
    this.nodes = graph.nodes.map((n, i) => {
      const prev = previous?.get(n.id);
      // Phyllotaxis start: even spread, deterministic, no overlap.
      const a = i * 2.399963229728653, rad = r * Math.sqrt((i + 0.5) / Math.max(1, graph.nodes.length));
      const node: LayoutNode = prev ? { id: n.id, x: prev.x, y: prev.y, vx: 0, vy: 0 } : { id: n.id, x: Math.cos(a) * rad + (rnd() - 0.5), y: Math.sin(a) * rad + (rnd() - 0.5), vx: 0, vy: 0 };
      this.byId.set(n.id, node);
      return node;
    });
    // Coincident starting points (e.g. reused positions) get a small deterministic nudge so forces can separate them.
    const taken = new Set<string>();
    for (const p of this.nodes) {
      let key = `${p.x.toFixed(3)},${p.y.toFixed(3)}`;
      while (taken.has(key)) { p.x += (rnd() - 0.5) * 4; p.y += (rnd() - 0.5) * 4; key = `${p.x.toFixed(3)},${p.y.toFixed(3)}`; }
      taken.add(key);
    }
    for (const e of graph.edges) {
      const a = this.byId.get(e.source), b = this.byId.get(e.target);
      if (a && b && a !== b) this.edges.push([a, b]);
    }
  }

  get(id: string) { return this.byId.get(id); }

  /** One simulation step. Returns the mean displacement (for convergence checks). */
  tick(): number {
    const { repulsion, springLength, springK, gravity, damping, theta, maxStep } = this.o;
    const n = this.nodes.length;
    if (n === 0) return 0;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of this.nodes) { if (p.x < minX) minX = p.x; if (p.y < minY) minY = p.y; if (p.x > maxX) maxX = p.x; if (p.y > maxY) maxY = p.y; }
    const size = Math.max(maxX - minX, maxY - minY, 1) + 1;
    const root = makeQuad(minX - 0.5, minY - 0.5, size);
    for (const p of this.nodes) insert(root, p);

    const fx = new Float64Array(n), fy = new Float64Array(n);
    const index = new Map<LayoutNode, number>();
    this.nodes.forEach((p, i) => index.set(p, i));
    const f = { x: 0, y: 0 };
    this.nodes.forEach((p, i) => {
      f.x = 0; f.y = 0;
      repel(root, p, theta, repulsion, f);
      fx[i] = f.x - p.x * gravity;
      fy[i] = f.y - p.y * gravity;
    });
    for (const [a, b] of this.edges) {
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
      const s = springK * (d - springLength);
      const ux = (dx / d) * s, uy = (dy / d) * s;
      const ia = index.get(a)!, ib = index.get(b)!;
      fx[ia] += ux; fy[ia] += uy; fx[ib] -= ux; fy[ib] -= uy;
    }
    let moved = 0;
    this.nodes.forEach((p, i) => {
      if (p.fixed) { p.vx = 0; p.vy = 0; return; }
      p.vx = (p.vx + fx[i] * this.alpha) * damping;
      p.vy = (p.vy + fy[i] * this.alpha) * damping;
      const sp = Math.hypot(p.vx, p.vy);
      if (sp > maxStep) { p.vx = (p.vx / sp) * maxStep; p.vy = (p.vy / sp) * maxStep; }
      p.x += p.vx; p.y += p.vy;
      moved += Math.hypot(p.vx, p.vy);
    });
    this.alpha = Math.max(0.02, this.alpha * 0.985);
    return moved / n;
  }

  /** Runs up to `maxTicks` or until mean displacement < epsilon. Returns ticks run. */
  run(maxTicks = 300, epsilon = 0.05): number {
    for (let i = 0; i < maxTicks; i++) if (this.tick() < epsilon) return i + 1;
    return maxTicks;
  }

  /** Re-energise (after dragging or data changes). */
  reheat(alpha = 0.6) { this.alpha = Math.max(this.alpha, alpha); }

  bounds() {
    if (!this.nodes.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of this.nodes) { minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y); }
    return { minX, minY, maxX, maxY };
  }

  positions(): Map<string, { x: number; y: number }> { return new Map(this.nodes.map((p) => [p.id, { x: p.x, y: p.y }])); }
}

// ── View transform (zoom / pan) ──────────────────────────────────────────────

export interface ViewTransform { x: number; y: number; k: number }
export const MIN_ZOOM = 0.1, MAX_ZOOM = 6;

export const toScreen = (t: ViewTransform, p: { x: number; y: number }) => ({ x: p.x * t.k + t.x, y: p.y * t.k + t.y });
export const toWorld = (t: ViewTransform, s: { x: number; y: number }) => ({ x: (s.x - t.x) / t.k, y: (s.y - t.y) / t.k });

/** Zoom by `factor` keeping the screen point `at` fixed. */
export function zoomAt(t: ViewTransform, factor: number, at: { x: number; y: number }): ViewTransform {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, t.k * factor));
  const w = toWorld(t, at);
  return { k, x: at.x - w.x * k, y: at.y - w.y * k };
}

/** Transform that fits the bounds into a width x height viewport with padding. */
export function fitTransform(b: { minX: number; minY: number; maxX: number; maxY: number }, width: number, height: number, pad = 40): ViewTransform {
  const w = Math.max(1, b.maxX - b.minX), h = Math.max(1, b.maxY - b.minY);
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.min((width - pad * 2) / w, (height - pad * 2) / h, 2)));
  return { k, x: width / 2 - ((b.minX + b.maxX) / 2) * k, y: height / 2 - ((b.minY + b.maxY) / 2) * k };
}

/** Nearest node within `radius` world units of the world point, or null. */
export function hitTest(nodes: LayoutNode[], p: { x: number; y: number }, radius: number): LayoutNode | null {
  let best: LayoutNode | null = null, bd = radius * radius;
  for (const n of nodes) {
    const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
    if (d <= bd) { bd = d; best = n; }
  }
  return best;
}
