import { describe, it, expect } from "vitest";
import { buildGraph, graphStats, highlightSet, localGraph, searchNodes } from "../../src/features/graph/graphModel";
import { ForceLayout, fitTransform, hitTest, prng, toScreen, toWorld, zoomAt } from "../../src/features/graph/forceLayout";
import { readLocalNotes } from "../../src/features/graph/localNotes";

const notes = [
  { id: "a", title: "Alpha", content: "See [[Beta]] and [[Gamma|g]]. Also [[Missing]]." },
  { id: "b", title: "Beta", content: "Back to [[alpha]]. `[[Gamma]]` in code is ignored." },
  { id: "c", title: "Gamma", content: "Links to [[Delta#Heading]]" },
  { id: "d", title: "Delta", content: "leaf" },
  { id: "e", title: "Lonely", content: "no links" },
  { id: "t", title: "Trashed", content: "[[Alpha]]", isTrashed: true },
];

describe("buildGraph", () => {
  it("uses resolved links only, undirected and de-duplicated, skipping trashed notes", () => {
    const g = buildGraph(notes);
    expect(g.nodes.map((n) => n.id)).toEqual(["a", "b", "c", "d", "e"]);
    const pairs = g.edges.map((e) => [e.source, e.target].sort().join("-")).sort();
    expect(pairs).toEqual(["a-b", "a-c", "c-d"]); // a<->b once, no Missing, no code-span link, no trashed
    expect(g.nodes.find((n) => n.id === "a")!.degree).toBe(2);
    expect(graphStats(g)).toEqual({ notes: 5, links: 3, orphans: 1 });
  });
  it("can hide orphans and caps node count keeping the most-linked", () => {
    expect(buildGraph(notes, { includeOrphans: false }).nodes.some((n) => n.id === "e")).toBe(false);
    const capped = buildGraph(notes, { maxNodes: 2 });
    expect(capped.truncated).toBe(3);
    expect(capped.nodes.map((n) => n.id).sort()).toEqual(["a", "c"]);
    expect(capped.edges).toEqual([{ source: "a", target: "c" }]);
  });
  it("empty input gives an empty graph", () => {
    expect(buildGraph([])).toEqual({ nodes: [], edges: [], truncated: 0 });
  });
});

describe("localGraph, search, highlight", () => {
  const g = buildGraph(notes);
  it("collects neighbours within depth", () => {
    expect(localGraph(g, "a", 1).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(localGraph(g, "a", 2).nodes.map((n) => n.id)).toEqual(["a", "b", "c", "d"]);
    expect(localGraph(g, "e", 2).nodes.map((n) => n.id)).toEqual(["e"]);
    expect(localGraph(g, "zzz").nodes).toEqual([]);
  });
  it("searches titles case-insensitively and highlights matches plus neighbours", () => {
    expect([...searchNodes(g, "gam")]).toEqual(["c"]);
    expect(searchNodes(g, "  ").size).toBe(0);
    expect([...highlightSet(g, searchNodes(g, "gamma"))].sort()).toEqual(["a", "c", "d"]);
  });
});

describe("ForceLayout", () => {
  it("is deterministic, separates nodes and keeps linked nodes closer than unlinked ones", () => {
    const g = buildGraph(notes);
    const l1 = new ForceLayout(g, { seed: 7 }); l1.run(400);
    const l2 = new ForceLayout(g, { seed: 7 }); l2.run(400);
    expect(l1.positions()).toEqual(l2.positions());
    const d = (x: string, y: string) => Math.hypot(l1.get(x)!.x - l1.get(y)!.x, l1.get(x)!.y - l1.get(y)!.y);
    for (const p of l1.nodes) for (const q of l1.nodes) if (p !== q) expect(d(p.id, q.id)).toBeGreaterThan(5);
    expect(d("c", "d")).toBeLessThan(d("d", "e"));
    for (const p of l1.nodes) { expect(Number.isFinite(p.x)).toBe(true); expect(Number.isFinite(p.y)).toBe(true); }
  });
  it("Barnes-Hut approximates the exact O(n^2) layout and handles 1000 nodes quickly", () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ id: `n${i}`, title: `N${i}`, content: i ? `[[N${Math.floor(prng(i)() * i)}]]` : "" }));
    const g = buildGraph(many);
    expect(g.nodes.length).toBe(1000);
    const t0 = performance.now();
    const l = new ForceLayout(g, { seed: 1 });
    for (let i = 0; i < 30; i++) l.tick();
    expect(performance.now() - t0).toBeLessThan(5000);
    for (const p of l.nodes) expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    const small = buildGraph(notes);
    const bh = new ForceLayout(small, { seed: 3, theta: 0.5 }); bh.run(300);
    const ex = new ForceLayout(small, { seed: 3, theta: 0 }); ex.run(300);
    const span = (l: ForceLayout) => { const b = l.bounds(); return Math.max(b.maxX - b.minX, b.maxY - b.minY); };
    expect(Math.abs(span(bh) - span(ex)) / span(ex)).toBeLessThan(0.35);
  });
  it("coincident nodes do not produce NaN; previous positions are reused", () => {
    const g = { nodes: [{ id: "x", title: "x", degree: 0 }, { id: "y", title: "y", degree: 0 }], edges: [], truncated: 0 };
    const prev = new Map([["x", { x: 0, y: 0 }], ["y", { x: 0, y: 0 }]]);
    const l = new ForceLayout(g, {}, prev);
    l.run(50);
    expect(Number.isFinite(l.get("x")!.x)).toBe(true);
    expect(l.get("x")!.x).not.toBe(l.get("y")!.x);
    expect(new ForceLayout({ nodes: [], edges: [], truncated: 0 }).tick()).toBe(0);
  });
});

describe("view transform and hit testing", () => {
  it("zoomAt keeps the anchor fixed and clamps", () => {
    const t = { x: 10, y: 20, k: 1 };
    const at = { x: 100, y: 50 };
    const z = zoomAt(t, 2, at);
    expect(toScreen(z, toWorld(t, at))).toEqual(at);
    expect(zoomAt(t, 1000, at).k).toBe(6);
    expect(zoomAt(t, 0.00001, at).k).toBe(0.1);
  });
  it("fitTransform centers the bounds", () => {
    const f = fitTransform({ minX: -50, minY: -50, maxX: 50, maxY: 50 }, 400, 300);
    expect(toScreen(f, { x: 0, y: 0 })).toEqual({ x: 200, y: 150 });
  });
  it("hitTest returns the nearest node within the radius", () => {
    const nodes = [{ id: "a", x: 0, y: 0, vx: 0, vy: 0 }, { id: "b", x: 10, y: 0, vx: 0, vy: 0 }];
    expect(hitTest(nodes, { x: 8, y: 1 }, 5)?.id).toBe("b");
    expect(hitTest(nodes, { x: 50, y: 50 }, 5)).toBeNull();
  });
});

describe("readLocalNotes", () => {
  it("reads and sanitises the device copy", () => {
    const store = new Map([
      ["aura-notes-backup-u@x.com", JSON.stringify([{ id: "1", title: "T", content: "[[U]]", workspaceId: "w1" }, { id: 2 }, null, { id: "3", isTrashed: true }])],
      ["aura-active-workspace-id-u@x.com", "w1"],
    ]);
    const r = readLocalNotes("u@x.com", { getItem: (k) => store.get(k) ?? null });
    expect(r.activeWorkspaceId).toBe("w1");
    expect(r.notes).toEqual([
      { id: "1", title: "T", content: "[[U]]", workspaceId: "w1", isTrashed: false },
      { id: "3", title: "", content: "", workspaceId: "", isTrashed: true },
    ]);
    expect(readLocalNotes("", null).notes).toEqual([]);
    expect(readLocalNotes("u@x.com", { getItem: () => "{broken" }).notes).toEqual([]);
  });
});
