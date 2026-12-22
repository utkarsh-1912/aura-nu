# Handoff: local models + graph view (gaps 6, 7)

The files listed below were not edited: `src/App.tsx`, `Sidebar.tsx`, `EditorArea.tsx`, `SettingsModal.tsx`,
`AiPanel.tsx` and `WorkspacePage.tsx`. Apply these lines when mounting. Docs: `docs/local-models.md`, `docs/graph.md`.

## 1. Route: `src/App.tsx`

```tsx
const GraphPage = lazy(() => import("./pages/GraphPage"));
// inside appRoutes, next to /inbox and /meetings:
<Route path="/graph" element={<Guard><GraphPage /></Guard>} />
```

## 2. Nav: `src/components/Sidebar.tsx` (the list that has inbox / meetings / integrations, around line 749)

```tsx
import { Network } from "lucide-react";
{ id: "graph", label: "Graph", icon: <Network size={14} />, onSelect: () => navigate(`/graph?ws=${activeWorkspaceId}`) },
```

## 3. Settings section: `src/components/SettingsModal.tsx`

```tsx
const ModelManagerSection = lazy(() => import("../features/models/ModelManagerSection"));
// NAV: add to the same group as "developer" (TabType gets "local-models"):
{ id: "local-models", label: "Local models", icon: Cpu },   // import { Cpu } from "lucide-react"
// body:
{activeTab === "local-models" && (
  <Suspense fallback={<div className="flex items-center gap-2 py-6 text-[13px] text-fg-muted"><Spinner size={14} /> Loading</div>}>
    <ModelManagerSection policy={aiPolicy} />
  </Suspense>
)}
```

`aiPolicy` is the resolved policy from `/api/ai/usage` (`usageData.aiPolicy` in AiPanel). If SettingsModal does not
have it, omit the prop; the only thing lost is the "local-only" notice.

## 4. Local sidebar graph: `src/components/EditorArea.tsx`, next to `<BacklinksPanel ...>` (around line 3063)

```tsx
import { LocalGraph } from "../features/graph/LocalGraph";
<LocalGraph noteId={note.id} notes={extras.workspaceNotes ?? []} index={extras.indexes.link as any}
  onOpenNote={extras.openNote} onOpenFullGraph={() => navigate(`/graph?ws=${note.workspaceId}&note=${note.id}`)} />
```

`indexes.link` is the NoteIndexer's LinkIndex. If its type is not `LinkIndex`, drop the `index` prop and the component
builds its own index.

## 5. AI panel routing: `src/components/AiPanel.tsx` (needed so local-only is enforced on the client)

```tsx
import { useLocalAi } from "../features/models/useLocalAi";
const localAi = useLocalAi(usageData?.aiPolicy);

// at the top of runQuickAction's try block, before apiFetch("/api/ai/action"):
const route = localAi.route(note.isLocked ? "locked" : "normal");
if (route.target === "blocked") { fail-or-answer with route.reason; return; }        // never fall through to the server
if (route.target === "local") {
  const { result } = await localAi.runQuickAction(action as QuickActionId, note.content, { language: options.language });
  // continue with the existing tags/folders/answer handling, using `result`
}
```

Use the same check in `sendChat` (with `localAi.createAsk()` for Ask-style questions) and in the Ask panel
(`src/features/ask/useAsk.ts`). Until this is wired, the server still refuses cloud calls under `local-only`, but the
client shows a policy error instead of running on the device.

## Files

- `src/ai/adapters/localRuntime.ts`, `src/ai/localClient.ts`
- `src/features/models/{modelManager.ts,ModelManagerSection.tsx,useLocalAi.ts}`
- `src/features/graph/{graphModel.ts,forceLayout.ts,GraphCanvas.tsx,GraphView.tsx,LocalGraph.tsx,localNotes.ts}`
- `src/pages/GraphPage.tsx`
- `models/catalog.json`, `models/catalog.schema.json`, `models/catalog.ts`
- Tests: `tests/ai/{localRuntime,localClient}.test.ts`, `tests/ai/catalog.test.ts` (one assertion updated),
  `tests/models/{modelManager.test.ts,render.test.tsx}`, `tests/graph/{graph.test.ts,render.test.tsx}`

## Not verified

Nothing has been run against a real Ollama or LM Studio install, or in a browser. The no-cors CORS heuristic, Chrome
Private Network Access behavior and canvas interaction have not been checked by hand. The fake HTTP servers follow
the documented API shapes.
