/**
 * Canvas renderer for a note graph: runs ForceLayout in animation frames (stops when settled), wheel/pinch-free
 * zoom with the mouse wheel and +/- keys, drag to pan, drag a node to move it, click a node to open it.
 * Colors come from the design tokens (CSS variables), so light/dark and Aura modes apply.
 * The canvas is aria-hidden; the keyboard path is the list beside it (GraphView / LocalGraph).
 */
import React, { useCallback, useEffect, useImperativeHandle, useRef } from "react";
import { ForceLayout, fitTransform, hitTest, toWorld, zoomAt, type LayoutNode, type ViewTransform } from "./forceLayout";
import type { GraphData } from "./graphModel";

export interface GraphCanvasHandle { zoom: (factor: number) => void; fit: () => void }

export interface GraphCanvasProps {
  graph: GraphData;
  /** Emphasised ids (search matches + neighbours); others are dimmed when non-empty. */
  highlight?: Set<string>;
  /** Exact search matches (drawn with a ring). */
  matches?: Set<string>;
  focusId?: string | null;
  centerId?: string | null;
  onOpen: (id: string) => void;
  onHover?: (id: string | null) => void;
  /** Show labels at all zoom levels (small graphs, local graph). */
  alwaysLabel?: boolean;
  className?: string;
  maxTicks?: number;
}

function token(name: string, fallback: string): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch { return fallback; }
}

const radiusOf = (degree: number) => 3 + Math.min(9, Math.sqrt(degree) * 2);

export const GraphCanvas = React.forwardRef<GraphCanvasHandle, GraphCanvasProps>(function GraphCanvas(
  { graph, highlight, matches, focusId, centerId, onOpen, onHover, alwaysLabel, className, maxTicks = 600 },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const layoutRef = useRef<ForceLayout | null>(null);
  const viewRef = useRef<ViewTransform>({ x: 0, y: 0, k: 1 });
  const sizeRef = useRef({ w: 300, h: 200 });
  const frameRef = useRef<number | null>(null);
  const ticksRef = useRef(0);
  const fittedRef = useRef(false);
  const hoverRef = useRef<string | null>(null);
  const dragRef = useRef<{ mode: "pan" | "node"; node?: LayoutNode; sx: number; sy: number; moved: boolean; start: ViewTransform } | null>(null);
  const propsRef = useRef({ highlight, matches, focusId, centerId, alwaysLabel, graph });
  propsRef.current = { highlight, matches, focusId, centerId, alwaysLabel, graph };

  const draw = useCallback(() => {
    const c = canvasRef.current, layout = layoutRef.current;
    if (!c || !layout) return;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const { w, h } = sizeRef.current;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const { highlight: hl, matches: mt, focusId: fid, centerId: cid, alwaysLabel: al, graph: g } = propsRef.current;
    const t = viewRef.current;
    const col = {
      line: token("--c-line-strong", "#d0d0d8"), node: token("--c-fg-subtle", "#8b8f98"), accent: token("--c-accent", "#5b64d6"),
      fg: token("--c-fg", "#1b1c1f"), muted: token("--c-fg-muted", "#5f636b"), bg: token("--c-surface", "#ffffff"),
    };
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * t.k, 0, 0, dpr * t.k, dpr * t.x, dpr * t.y);
    const dim = !!hl && hl.size > 0;
    const degree = new Map(g.nodes.map((n) => [n.id, n.degree]));
    const hover = hoverRef.current;

    ctx.lineWidth = 1 / t.k;
    for (const e of g.edges) {
      const a = layout.get(e.source), b = layout.get(e.target);
      if (!a || !b) continue;
      const on = !dim || (hl!.has(e.source) && hl!.has(e.target));
      const touchesHover = hover && (e.source === hover || e.target === hover);
      ctx.globalAlpha = touchesHover ? 0.9 : on ? 0.55 : 0.12;
      ctx.strokeStyle = touchesHover ? col.accent : col.line;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
    for (const p of layout.nodes) {
      const r = radiusOf(degree.get(p.id) ?? 0);
      const special = p.id === cid || p.id === fid || p.id === hover || mt?.has(p.id);
      ctx.globalAlpha = !dim || hl!.has(p.id) ? 1 : 0.2;
      ctx.fillStyle = special ? col.accent : col.node;
      ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
      if (mt?.has(p.id) || p.id === fid) {
        ctx.strokeStyle = col.accent; ctx.lineWidth = 2 / t.k;
        ctx.beginPath(); ctx.arc(p.x, p.y, r + 3 / t.k, 0, Math.PI * 2); ctx.stroke();
        ctx.lineWidth = 1 / t.k;
      }
    }
    // Labels: in screen space so text stays crisp and readable at any zoom.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = "12px Inter, system-ui, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const showAll = al || t.k >= 1.1 || g.nodes.length <= 40;
    const titles = new Map(g.nodes.map((n) => [n.id, n.title]));
    for (const p of layout.nodes) {
      const important = p.id === cid || p.id === fid || p.id === hover || mt?.has(p.id);
      if (!showAll && !important) continue;
      if (dim && !hl!.has(p.id) && !important) continue;
      const sx = p.x * t.k + t.x, sy = p.y * t.k + t.y + radiusOf(degree.get(p.id) ?? 0) * t.k + 3;
      if (sx < -100 || sx > w + 100 || sy < -20 || sy > h + 20) continue;
      const label = (titles.get(p.id) ?? "").slice(0, 40);
      ctx.globalAlpha = 0.85; ctx.fillStyle = col.bg;
      const tw = ctx.measureText(label).width;
      ctx.fillRect(sx - tw / 2 - 2, sy - 1, tw + 4, 15);
      ctx.globalAlpha = 1; ctx.fillStyle = important ? col.fg : col.muted;
      ctx.fillText(label, sx, sy);
    }
    ctx.globalAlpha = 1;
  }, []);

  const loop = useCallback(() => {
    frameRef.current = null;
    const layout = layoutRef.current;
    if (!layout) return;
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce && ticksRef.current === 0) { ticksRef.current = layout.run(maxTicks); }
    let moved = 0;
    if (!reduce) for (let i = 0; i < 3; i++) { moved = layout.tick(); ticksRef.current++; }
    if (!fittedRef.current && (reduce || ticksRef.current > 60)) {
      viewRef.current = fitTransform(layout.bounds(), sizeRef.current.w, sizeRef.current.h);
      fittedRef.current = true;
    }
    draw();
    if (!reduce && ticksRef.current < maxTicks && (moved > 0.05 || dragRef.current)) frameRef.current = requestAnimationFrame(loop);
  }, [draw, maxTicks]);

  const kick = useCallback(() => { if (frameRef.current === null) frameRef.current = requestAnimationFrame(loop); }, [loop]);

  // Rebuild the layout when the graph changes (keeping known positions).
  useEffect(() => {
    const prev = layoutRef.current?.positions();
    layoutRef.current = new ForceLayout(graph, {}, prev);
    ticksRef.current = 0;
    if (!prev || prev.size === 0) fittedRef.current = false;
    if (!fittedRef.current) viewRef.current = fitTransform(layoutRef.current.bounds(), sizeRef.current.w, sizeRef.current.h);
    kick();
  }, [graph, kick]);

  useEffect(() => { draw(); }, [highlight, matches, focusId, centerId, alwaysLabel, draw]);

  // Size to container.
  useEffect(() => {
    const wrap = wrapRef.current, c = canvasRef.current;
    if (!wrap || !c) return;
    const resize = () => {
      const r = wrap.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      sizeRef.current = { w: Math.max(50, r.width), h: Math.max(50, r.height) };
      c.width = Math.round(sizeRef.current.w * dpr); c.height = Math.round(sizeRef.current.h * dpr);
      c.style.width = `${sizeRef.current.w}px`; c.style.height = `${sizeRef.current.h}px`;
      draw();
    };
    resize();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(wrap);
    return () => ro?.disconnect();
  }, [draw]);

  useEffect(() => () => { if (frameRef.current !== null) cancelAnimationFrame(frameRef.current); }, []);

  useImperativeHandle(ref, () => ({
    zoom: (factor: number) => { viewRef.current = zoomAt(viewRef.current, factor, { x: sizeRef.current.w / 2, y: sizeRef.current.h / 2 }); draw(); },
    fit: () => { if (layoutRef.current) viewRef.current = fitTransform(layoutRef.current.bounds(), sizeRef.current.w, sizeRef.current.h); draw(); },
  }), [draw]);

  // Wheel zoom needs a non-passive listener to prevent page scroll.
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      viewRef.current = zoomAt(viewRef.current, Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top });
      draw();
    };
    c.addEventListener("wheel", onWheel, { passive: false });
    return () => c.removeEventListener("wheel", onWheel);
  }, [draw]);

  const pointAt = (e: React.PointerEvent) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const nodeAt = (s: { x: number; y: number }) => {
    const layout = layoutRef.current;
    if (!layout) return null;
    return hitTest(layout.nodes, toWorld(viewRef.current, s), 12 / viewRef.current.k + 4);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = pointAt(e);
    const node = nodeAt(s);
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragRef.current = { mode: node ? "node" : "pan", node: node ?? undefined, sx: s.x, sy: s.y, moved: false, start: { ...viewRef.current } };
    if (node) node.fixed = true;
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const s = pointAt(e);
    const d = dragRef.current;
    if (!d) {
      const n = nodeAt(s);
      const id = n?.id ?? null;
      if (id !== hoverRef.current) { hoverRef.current = id; onHover?.(id); e.currentTarget.style.cursor = id ? "pointer" : "grab"; draw(); }
      return;
    }
    if (Math.abs(s.x - d.sx) + Math.abs(s.y - d.sy) > 3) d.moved = true;
    if (d.mode === "pan") {
      viewRef.current = { ...d.start, x: d.start.x + (s.x - d.sx), y: d.start.y + (s.y - d.sy) };
      draw();
    } else if (d.node) {
      const w = toWorld(viewRef.current, s);
      d.node.x = w.x; d.node.y = w.y;
      layoutRef.current?.reheat(0.3);
      ticksRef.current = Math.min(ticksRef.current, maxTicks - 120);
      kick();
      draw();
    }
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.node) d.node.fixed = false;
    if (!d.moved && d.node) onOpen(d.node.id);
  };

  return (
    <div ref={wrapRef} className={className ?? "relative h-full w-full"}>
      <canvas
        ref={canvasRef}
        aria-hidden
        className="block touch-none select-none"
        style={{ cursor: "grab" }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { if (dragRef.current?.node) dragRef.current.node.fixed = false; dragRef.current = null; }}
        onPointerLeave={() => { if (!dragRef.current && hoverRef.current) { hoverRef.current = null; onHover?.(null); draw(); } }}
      />
    </div>
  );
});
