# Graph view

A force-directed graph of notes and the `[[links]]` between them. It is drawn on a canvas and uses no dependencies.

## Pieces

| File | Role |
|---|---|
| `src/features/graph/graphModel.ts` | `buildGraph(notes)` from `LinkIndex` (`src/core/links.ts`): resolved links only, undirected, de-duplicated, trashed notes skipped. Also `localGraph(g, id, depth)`, `searchNodes`, `highlightSet`, `graphStats`. |
| `src/features/graph/forceLayout.ts` | `ForceLayout`: Barnes-Hut quadtree repulsion (O(n log n) per tick; `theta: 0` gives exact O(n^2)), edge springs, gravity, damping, a deterministic seed. Also zoom/pan math (`zoomAt`, `fitTransform`, `toWorld`) and `hitTest`. |
| `src/features/graph/GraphCanvas.tsx` | Canvas renderer. Animates until the layout settles, and runs the layout without animation when `prefers-reduced-motion` is set. Wheel zooms around the pointer, dragging empty space pans, dragging a node moves it, clicking opens the note. Colors come from CSS tokens, so light/dark and Aura modes apply. |
| `src/features/graph/GraphView.tsx` | Full view: "All notes" / "Local graph" (depth 1-3), "Unlinked notes" switch, zoom/fit buttons, title search that highlights matches and their neighbours, and a list of the same notes. |
| `src/features/graph/LocalGraph.tsx` | Small sidebar widget: the note plus neighbours, with a list of them. |
| `src/features/graph/localNotes.ts` | Reads the device's `aura-notes-backup-<email>` copy for the page. |
| `src/pages/GraphPage.tsx` | `/graph?ws=<workspaceId>&note=<id>`. Clicking a note goes to `/w/<ws>/note/<id>`. |

## Limits and accessibility

- `MAX_GRAPH_NODES = 1500`. Above that, the most-linked notes are kept and a notice says how many were left out.
  A layout of 1,000 nodes ticks well within budget in tests.
- The canvas is `aria-hidden`. The keyboard path is the list next to it: each note has an "open" button and a
  "Show local graph for ..." button. Search results are announced with `aria-live`. The zoom buttons have labels.
- Empty states say what is actually true: no notes; notes but no links (with how many notes there are); a local
  graph whose note is missing.
- The page reads notes saved on this device. The server is not queried, so notes that have not synced to this device
  yet do not appear.

## Tests

`tests/graph/graph.test.ts` covers graph building, the cap, local graph, search and highlight, layout determinism and
separation, Barnes-Hut vs exact layout, 1,000 nodes, coincident points, the zoom/fit math, hit testing and
`readLocalNotes`. `tests/graph/render.test.tsx` is a server-render smoke test of the empty states and the list.
