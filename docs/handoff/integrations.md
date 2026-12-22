# Handoff: integrations

Owner files are done (see `docs/integrations.md`). The lead needs to make these edits in shared files, which this work did
not touch. Tests for everything below the wiring are in `tests/integrations/**` (local in-test HTTP/SMTP servers only, no network).

## 1. server/app.ts: mount the router

Add the import:

```ts
import { createIntegrationsRouter } from "./integrations";
```

Build it near the top of `createApp` (after `const app = express();` and the `orgStore`/`orgs` helpers exist), and mount the
**public** router BEFORE `mountBodyParsers(app);` (line ~89). The incoming-webhook signature covers the raw body; the router
answers 500 `misconfigured` if the JSON parser ran first.

```ts
  const integrations = createIntegrationsRouter({
    dataDir: path.join(o.dataDir, "platform"),
    pg,
    env,
    production: o.production,
    orgRole: (orgId, email) => (db.active() ? orgs().roleOf(orgId, email) : Promise.resolve(null)),
    orgsOf: async (email) => (db.active() ? (await orgs().membershipsOf(email)).map((m) => m.orgId) : []),
    log: (msg, meta) => log.warn(msg, meta),
  });
  // Public: signed incoming webhooks, ICS feeds, OAuth callback. No /api auth; raw body.
  app.use("/hooks/integrations", (_req, _res, next) => void db.ready().then(() => next(), next), integrations.publicRouter);
  mountBodyParsers(app);
```

(The inline wait mirrors `waitForDb`, which is defined further down in `createApp`.)

Then, next to `app.use("/api/flows", ...)` (behind the `/api` auth middleware):

```ts
  app.use("/api/integrations", integrations.router);
```

## 2. server/httpPerf.ts: body limit

Note exports can be larger than the 100 KB default. Add to `BODY_LIMITS`:

```ts
  { paths: ["/api/integrations"], limit: "1mb" },
```

## 3. Hosting

- `vercel.json`: rewrite `/hooks/(.*)` to the API function like `/api/(.*)`, so the public routes reach Express.
- Set `INTEGRATIONS_ENCRYPTION_KEY` (required) and `AURA_PUBLIC_URL` in production; OAuth client ids/secrets when the apps
  are registered. Add them to `.env.example` (documented in `docs/integrations.md`).

## 4. src/App.tsx: route

```tsx
const IntegrationsPage = lazy(() => import("./pages/IntegrationsPage"));
// ...
<Route path="/integrations" element={<Guard><IntegrationsPage /></Guard>} />
```

The OAuth callback redirects to `/integrations?connected=<id>` or `?integration_error=<code>` (change `pagePath` in the
router deps if the route differs).

## 5. Navigation

`src/components/Sidebar.tsx` (next to the Workflow Studio item, ~line 743):

```tsx
{ id: "integrations", label: "Integrations", icon: <Plug size={14} />, onSelect: () => navigate("/integrations") },
```

(`import { Plug } from "lucide-react"`). `src/components/org/OrgShell.tsx` nav list: `{ to: "/integrations", label: "Integrations" }`.

## 6. Editor "Send to..." menu

In the note editor toolbar / note menu:

```tsx
import { SendToMenu } from "../features/integrations/SendToMenu";
// ...
<SendToMenu note={{ id: note.id, title: note.title, content: note.content }} onOpenIntegrations={() => navigate("/integrations")} />
```

It uses `apiFetch` by default and only lists working connections with note-capable actions.

## 7. Workflows

- Once at app start (for example in `WorkspacePage` next to `useFlowTriggers`):
  ```ts
  import { installIntegrationRunner } from "../features/integrations/runner";
  useEffect(() => { void installIntegrationRunner(); }, []);
  ```
  Without it the integration tools fail with "integrations are not available in this environment" (never silently).
- Webhook trigger: in `src/features/flows/useFlowTriggers.ts`, after the runtime/engine are built:
  ```ts
  import { useWebhookTriggers, matchWebhookFlows } from "../integrations/webhookTriggers";
  import { createIntegrationsApi } from "../integrations/api";
  const integrationsApi = useMemo(() => createIntegrationsApi(apiFetch), []);
  useWebhookTriggers({
    api: integrationsApi, userEmail, enabled,
    onEvent: async (ev) => {
      if (rt.library.isKilled()) return;
      for (const f of matchWebhookFlows(rt.library.list(), ev)) {
        await rt.runtime.start(f.graph, { payload: { event: ev.event, connectionId: ev.connectionId, data: ev.payload as Record<string, unknown> } },
          { startedBy: "trigger:webhook", trigger: { kind: "webhook" } });
      }
    },
  });
  ```
- Calendar feed publishing (WorkspacePage, where `reminders` state lives):
  ```ts
  useCalendarFeedSync({ api: integrationsApi, userEmail, reminders, enabled: !!userEmail });
  ```
- Node inspector: for the `webhook` trigger, offer `connectionId` and `event` config fields (values from
  `GET /api/integrations`, connector `webhook_in`).
- `src/flow/schema.ts`: consider adding the six `integration_*` tools to `WRITE_TOOLS` so the critic-before-writes policy
  covers them, and excluding them from `defaultPolicy()`'s allow-list if new flows should opt in explicitly (they are
  always approval-gated either way). The executor's gate reason text says "triggered by untrusted note content"; for these
  tools it should read "sends data outside Aura".

## 8. Legacy

`src/types.ts` `WorkspaceIntegration` (`status: "Connected" | "Disconnected"`) and `Workspace.integrations` are unused by this
feature (they are always `[]`). Remove them in the cleanup pass; the real model is `ConnectionInfo` in
`src/features/integrations/types.ts`.

## Promote to src/ui (optional)

`CopyField` in `IntegrationsPage.tsx` (read-only input + copy button) is a candidate shared component.
