# Handoff: Enterprise SSO + Ask your workspace

Owner files: `server/sso.ts`, `server/askRoutes.ts`, `server/ask/*`, `src/features/sso/*`, `src/features/ask/*`, the SSO entry in `src/components/AuthFlow.tsx`, the `aura_ask_embeddings` table in `server/pg.ts` (SCHEMA_VERSION 2 → 3), `tests/sso/*`, `tests/ask/*`, `docs/sso.md`.

Nothing is mounted yet. The lead adds the lines below.

## server/app.ts

Imports:

```ts
import { createSsoAdminRouter, createSsoEnforcement, createSsoPublicRouter, ssoStoreFromFactory } from "./sso";
import { createAskRouter } from "./askRoutes";
import { lazyAskAiRouter } from "./ask/providers";
import { MemoryEmbeddingCache, PgEmbeddingCache } from "./ask/embeddingCache";
```

1) **Before** the `/api` auth middleware (right after `app.use(["/api", "/scim"], waitForDb);`):

```ts
const ssoStore = ssoStoreFromFactory(createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg }));
app.use("/api/sso", createSsoPublicRouter({ store: ssoStore }));
```

You must also let discovery through the auth middleware. Change the skip in the `/api` auth `app.use` to:

```ts
if (req.path === "/health" || req.path === "/sso/discover") return next();
```

The public router answers first, but the auth `app.use` is registered on `/api` and would otherwise run for this path.

2) **Directly after** the `/api` auth middleware:

```ts
app.use("/api", createSsoEnforcement({
  store: ssoStore,
  exemptEmails: (env.AURA_SSO_BREAK_GLASS_EMAILS ?? "").split(","),
  skipPaths: ["/health", "/sso/discover"],
}));
```

3) Next to the other org admin routes, after `asAdmin` is defined:

```ts
app.use("/api/org", orgDb, createSsoAdminRouter({
  store: ssoStore, access: asAdmin, authConfig: o.authConfig ?? readAuthConfig,
  audit: (orgId, email, action, meta) => orgStore()?.appendAudit({ orgId, userEmail: email, action, resource: "sso", metadata: meta }).catch(() => undefined),
}));
```

Note: `orgDb` on `/api/org` also runs for the existing `/api/org/*` routes, which already use it, so this changes nothing for them.

4) Ask. Mount it after `v2Store` exists. The quota gate must come first:

```ts
app.use("/api/ask", platform.aiGuard);
const askMemCache = new MemoryEmbeddingCache();
app.use("/api/ask", createAskRouter({
  notes: v2Store,
  getAiRouter: lazyAskAiRouter(env),
  resolvePolicy: (email) => platform.resolvePolicy(email),
  meter: platform.aiMeter,
  embeddingCache: () => (db.sql() ? new PgEmbeddingCache(db.sql()!) : askMemCache),
}));
```

Optionally add `"/api/ask"` to the AI rate-limit and body-limit path lists in `server/httpPerf.ts`. Ask already has its own limits: 20 requests/min per user, and questions of at most 2000 characters, which fit in the 100 KB default body limit.

## Client

- **Admin console** (org admin page, OrgOwner/OrgAdmin only):

  ```tsx
  import { SsoSettingsSection } from "../features/sso";
  <SsoSettingsSection orgId={org.id} />
  ```

- **AI panel mode** (AiPanel.tsx):

  ```tsx
  import { AskPanel } from "../features/ask";
  <AskPanel
    onOpenCitation={(s) => { onSelectNote(s.noteId); /* then scroll to s.startLine..s.endLine or find s.quote */ }}
    onSaveAsNote={({ title, content }) => createNote({ title, content })}
    scope={{ workspaceIds: [activeWorkspaceId] }}
  />
  ```

- **Omnibox**: open the AI panel in Ask mode with `<AskPanel initialQuestion={query} ... />`. It asks right away.
- **SSO on the sign-in screen**: set `VITE_AUTH_PROVIDERS=google,sso` (the list must include `sso`).
- **Handling `SSO_REQUIRED`**: `isSsoRequired(status, body)` from `src/features/sso` detects the 403. A global handler could sign the user out and show "Your organization requires SSO".

## Env vars

- `VITE_AUTH_PROVIDERS` (client): include `sso`.
- `AURA_SSO_BREAK_GLASS_EMAILS` (server, optional): comma-separated list of emails exempt from enforcement.
- Ask uses the existing `AURA_LLM_BASE_URL` / `AURA_LLM_API_KEY` / `AURA_LLM_MODEL` / `AURA_EMBED_MODEL` / `GEMINI_API_KEY` and `AURA_AI_POLICY`.

## Ask behaviour

- Ask loads every live note of the caller through `changes(email, 0, …)`, capped at 5000. Trashed notes, notes with `isLocked`, and notes whose content is a vault envelope or ciphertext JSON are removed before retrieval. They never reach BM25, embeddings or a provider.
- BM25 always runs. Vectors are added when a permitted provider can embed. Chunk vectors are cached in `aura_ask_embeddings` keyed by (user, note, provider, model, chunk index) and checked against note revision and text hash. Each request embeds at most 128 missing chunks, BM25 candidates first.
- A vector-only hit needs cosine ≥ 0.45. If nothing passes, Ask returns `"No relevant notes found"` and makes no generation call.
- Note text and titles are wrapped by `wrapUntrusted` (nonce tags). After generation, `[n]` markers that do not point to a retrieved source are removed. Citations carry `noteId`, `title`, a verbatim `quote`, `heading` and the line range.
- Errors: `AI_UNAVAILABLE` 503 (no provider), `POLICY_BLOCKED` 403, quota 429 (`quota_exceeded` from aiGuard, `QUOTA_EXCEEDED` from the meter), `RATE_LIMITED` 429, `ASK_FAILED` 500. Errors raised before streaming are JSON and include `sources`. Errors after streaming starts arrive as SSE `event: error`.
- SSE event order: `sources`, then `delta`*, then `done` (cleaned answer + citations) or `error`.
- Metering: aiGuard counts one action per POST, and that includes a "no results" answer. Tokens are recorded through `platform.aiMeter`.

## Unverified

- No real Okta, Entra or Google Workspace tenant and no live Firebase Identity Platform project was used. `testSsoSignIn` (secondary Firebase app) and the popup → redirect fallback have not run in a browser.
- `SAMLAuthProvider` accounts may hit `auth/account-exists-with-different-credential` for users who already have a password account with the same email. Firebase account linking is not implemented.
- The 0.45 vector threshold was tuned only on the test hashing embedder. Re-check it against the real embedding model.
- AskPanel and SsoSettingsSection have not been rendered in a browser. Only the pure client modules have tests.
