# Handoff: workflows completion (area = flows)

> **Storage update (2026-11-30):** the server moved from MongoDB to Neon Postgres (`DATABASE_URL`, pooled URL). MongoDB, mongoose and `MONGODB_URI` mentions below are historical; see docs/architecture.md#storage.

## What changed
- **Server** `server/flowsStore.ts` + `server/flowsRoutes.ts`: `createFlowsRouter(deps)` gives per-user `/api/flows` CRUD with a version history (20 max), `rev` optimistic concurrency (409 `rev_conflict` returns the server copy), structural validation, size limits (graph 90 KB, run 120 KB, steps 400 KB, 200 flows), and run history (`PUT /runs/:id` upsert, `GET /runs?flowId&limit&before` newest first with a cursor, `GET`/`DELETE /runs/:id`, 300 runs per user retention). Storage uses `server/persist.ts`: Mongo `aura_flows`, `aura_flow_runs`, `aura_flow_steps` when connected, file collections in dev. Tests are in `tests/server/flows.test.ts` and cover 401, cross-user isolation, the file backend, pagination and retention.
- **Client sync**: `FlowLibrary.sync(api)` and `SyncedRunStore` keep localStorage as an offline cache. Old flows with no `rev` are uploaded once. On a conflict the server copy wins and the local edits become a disabled "(conflicted copy)" flow. `FlowSync` runs the sync with a debounce, on the `online` event, and retries every 60 s. `session.ts` keeps one library, run store and MCP manager per user per tab, shared by Studio and `useFlowTriggers`. Runs that came from another device are read-only and are never resumed on this one.
- **Triggers**: when the app opens, each schedule flow that missed runs gets one catch-up run. The run is marked `trigger.catchUp` and `missed`, and history shows a "Caught up" badge. Fires that are skipped (rate limit, kill switch, loop protection, queue full) are recorded as `cancelled` runs with `trigger.skipped`. Schedule baselines are stored per device in `aura-flow-sched-<email>` and are cleared while a flow is disabled or paused.
- **MCP**: `src/flow/mcpHttp.ts` is a JSON-RPC client over Streamable HTTP. It handles JSON or SSE replies, a 20 s timeout, a 256 KB cap, https only (http only for localhost), and wraps all output in an untrusted fence. `features/flows/mcpServers.ts` holds the config in `aura-mcp-servers-<email>`. The token lives in memory, or in the desktop keychain, and never in localStorage. Action nodes can name `mcp:<server>/<tool>`, and each flow's `policy.allowedTools` must list the tool. The default approval is "always". Studio has a More, then "MCP servers" dialog for register, test, remove and per-flow allow.
- **Personal scope**: `/org/:orgId/workflows` with no org (or the placeholder `org-aura-main`) shows a "Personal" header instead of the org bar. Flows are per user in both cases.

## Lead to-dos (shared files)
1. `server/app.ts`, after the `/api` auth middleware (next to the agent-runs routes):
   ```ts
   import { createFlowsRouter } from "./flowsRoutes";
   app.use("/api/flows", createFlowsRouter({ dataDir: path.join(o.dataDir, "platform"), mongo: mongoColl }));
   ```
   Until this is mounted, clients keep working offline-only and show "Offline".
2. `server/db.ts` `PLATFORM_INDEXES`: `aura_flows {ownerEmail:1}`, `aura_flow_runs {ownerEmail:1, flowId:1, startedAt:-1}`, `aura_flow_steps {ownerEmail:1}`.
3. `src/App.tsx`: add `<Route path="/workflows" element={<Guard><WorkflowStudioPage userEmail={email} activeTheme={activeTheme} /></Guard>} />`. Then add a "Workflows" link in the workspace Sidebar for every signed-in user, pointing to `/workflows`. `WorkspacePage` `onStartWorkflow` can point there too.
4. Still pending from wiring-flows.md: the `useFlowTriggers(...)` line in WorkspacePage. Without it, triggers, catch-up and skipped-fire records only happen while that hook runs.

## Not verified
- Not checked in a browser (no dev server in this session), and not tested against live Mongo.
- MCP calls are made from the browser, so the MCP server must allow CORS.
- Catch-up is per device, so two devices can each catch up once.
