# Handoff: public REST API v1 + MCP server + personal access tokens

Status: built and tested in isolation (supertest against routers wired with memory stores and PGlite). **Not mounted**:
`server/app.ts`, `server/httpPerf.ts` and `src/components/SettingsModal.tsx` were left untouched. Apply the lines below.

User docs: `docs/api.md`, `docs/mcp.md`.

## Files

| File | What |
|---|---|
| `server/publicApi/tokens.ts` | `TokenService` (create / list / revoke / verify, hash-only storage, per-token rate limit, last-used, audit hook), `requirePat` middleware, `bypassFirebaseAuth`, `createTokenAdminRouter` |
| `server/publicApi/notesService.ts` | Note logic shared by REST and MCP (visibility rules, revisions, cursors, folders, search, Ask) |
| `server/publicApi/router.ts` | `createPublicApiRouter(deps)` for `/api/v1` |
| `server/publicApi/openapi.ts` | OpenAPI 3.1 document |
| `server/mcp/protocol.ts`, `server/mcp/tools.ts`, `server/mcp/router.ts` | MCP JSON-RPC core, tools, `createMcpRouter(deps)` for `/api/mcp` |
| `src/features/developer/*` | `DeveloperSettingsSection` (token table, create dialog, copy-once dialog, MCP/REST snippets), API client |
| `tests/publicApi/*`, `tests/mcp/*` | 29 tests (incl. `appWiring.test.ts`, which reproduces the app.ts composition with the real Firebase middleware and the skip below) |

## 1. server/app.ts

### Imports (top of file)

```ts
import { TokenService, bypassFirebaseAuth, createTokenAdminRouter, type TokenRecord } from "./publicApi/tokens";
import { createPublicApiRouter } from "./publicApi/router";
import { createMcpRouter } from "./mcp/router";
import type { FolderRow } from "./publicApi/notesService";
```

### The Firebase skip (required)

`/api/v1` and `/api/mcp` sit under the `/api` Firebase middleware. A `Bearer aura_pat_...` header would be rejected
there as an invalid Firebase token. Change the existing skip line in the auth middleware from

```ts
    if (req.path === "/health" || req.path === "/sso/discover") return next();
```

to

```ts
    if (req.path === "/health" || req.path === "/sso/discover" || bypassFirebaseAuth(req)) return next();
```

`bypassFirebaseAuth` returns true only for (a) `GET /v1/openapi.json` and (b) requests to `/v1`, `/v1/*`, `/mcp`,
`/mcp/*` whose `Authorization` header starts with `Bearer aura_pat_`. A PAT sent to any other `/api` route still goes to
Firebase and fails, so no other route can ever run without an identity. The PAT routers then authenticate with their own
`requirePat` middleware and set `req.userEmail`. Requests to `/v1` without a PAT go through Firebase as before and then
get `401` from `requirePat` (Firebase sessions are not accepted on v1).

The SSO enforcement middleware needs no change: it runs before `requirePat`, sees no identity and passes. Tokens can only
be minted through `/api/developer/tokens`, which is behind Firebase + SSO enforcement.

### Mount (after `legacyRoutes("folders");`, because it reuses `legacyPg` / `readLegacy`)

```ts
  // ── Public API v1 + MCP (personal access tokens; own auth, see bypassFirebaseAuth above) ──
  const apiTokens = new TokenService({
    collection: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })<TokenRecord>("api_tokens"),
    serverSecret: env.AURA_API_TOKEN_SECRET,
    perMinute: Number(env.AURA_API_RATE_PER_MINUTE ?? 120),
    audit: (e) => log.info("audit", { audit: e.action, by: e.email, resource: e.tokenId ? `api_token:${e.tokenId}` : undefined, ...e.meta }),
  });
  if (o.production && (!env.AURA_API_TOKEN_SECRET || env.AURA_API_TOKEN_SECRET.length < 32)) {
    log.warn("AURA_API_TOKEN_SECRET is unset or shorter than 32 chars: API tokens are stored as salted SHA-256 instead of HMAC");
  }
  const publicApiDeps = {
    tokens: apiTokens,
    notes: platform.withOwnerRegistration(v2Store),
    folders: async (email: string) => {
      const store = legacyPg();
      return (store ? await store.list("folders", email) : await readLegacy("folders", email)) as FolderRow[];
    },
    ask: {
      getAiRouter: lazyAskAiRouter(env),
      resolvePolicy: (email: string) => platform.resolvePolicy(email),
      meter: platform.aiMeter,
      embeddingCache: () => (db.sql() ? new PgEmbeddingCache(db.sql()!) : askMemCache),
    },
  };
  app.use("/api/developer/tokens", createTokenAdminRouter({ tokens: apiTokens }));
  app.use("/api/v1", createPublicApiRouter({ ...publicApiDeps, publicOrigin: env.AURA_PUBLIC_ORIGIN || undefined }));
  app.use("/api/mcp", createMcpRouter({
    ...publicApiDeps,
    allowedOrigins: (env.AURA_MCP_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  }));
```

Notes:
- `platform.withOwnerRegistration(v2Store)` records the owner of API-created notes (same as the sync router), so sharing
  and collab authorisation keep working for them.
- Tokens persist in `aura_docs` collection `api_tokens` (Postgres) or `<dataDir>/platform/api_tokens` (dev file backend).
  No schema change.
- `/api/v1/ask` and the MCP `ask_workspace` tool call `platform.aiMeter.check` themselves; they are not behind
  `platform.aiGuard`. To apply the same guard, add `app.use(["/api/v1/ask"], platform.aiGuard)` before the mount. Do NOT
  put aiGuard in front of `/api/mcp` (it would meter every tool call).
- To write token events into the org audit log instead of the app log, replace the `audit` callback with one that looks up
  `orgs().membershipsOf(e.email)` and calls `orgStore()?.appendAudit(...)` per org, like `platform`'s audit hook.

## 2. server/httpPerf.ts (body limit)

The app parses JSON before the routers with a 100 KB default. Note bodies can be larger; add to `BODY_LIMITS`:

```ts
  { paths: ["/api/v1", "/api/mcp"], limit: "2mb" }, // public API + MCP: one note per request
```

## 3. Settings mount (src/components/SettingsModal.tsx)

```tsx
// top, next to ImportPanel
const DeveloperSettingsSection = lazy(() => import("../features/developer/DeveloperSettingsSection"));
// lucide import: add CodeXml

type TabType = "account" | "workspace" | "appearance" | "editor" | "security" | "ai" | "storage" | "shortcuts" | "developer";

// NAV, "Account" group, after Security:
    { id: "developer", label: "Developer", icon: CodeXml },

// body, next to the other tabs:
          {activeTab === "developer" && (
            <Suspense fallback={<div className="flex items-center gap-2 py-6 text-[13px] text-fg-muted"><Spinner size={14} /> Loading</div>}>
              <DeveloperSettingsSection />
            </Suspense>
          )}
```

`DeveloperSettingsSection` has both a named and a default export; props: optional `origin` (defaults to
`window.location.origin`; pass the API origin if the app and API are on different hosts).

## Environment variables

| Var | Default | Purpose |
|---|---|---|
| `AURA_API_TOKEN_SECRET` | unset | >= 32 chars: token hashes are HMAC-SHA256 keyed by it. Unset: SHA-256 with a per-token salt. Rotating or removing it invalidates HMAC tokens (they fail as `invalid_token`). |
| `AURA_API_RATE_PER_MINUTE` | `120` | Requests per minute per token (REST + MCP). `0` disables. Per instance. |
| `AURA_PUBLIC_ORIGIN` | request host | Origin written into the OpenAPI `servers` entry. |
| `AURA_MCP_ALLOWED_ORIGINS` | unset | Comma-separated browser origins allowed on `/api/mcp`; unset allows any (PAT still required). |

## Verification

- `npx vitest run tests/publicApi tests/mcp`: 29 tests green (memory stores + PGlite for the Postgres path).
- `npx tsc --noEmit` reports nothing for these files.
- Not verified: the mount in the real `server/app.ts` (not edited), the UI in a browser (component type-checks, not
  rendered), and real MCP clients (Claude Desktop / Cursor) against a deployed host. The protocol follows the
  Streamable HTTP spec for stateless JSON responses; test with `npx @modelcontextprotocol/inspector` after mounting.

## Follow-ups

- Per-id note lookup in `NoteStore` (today `get` scans the change feed, capped at 5,000 notes, like Ask).
- Notes shared with the token owner (via `platform.grants`) are not exposed in v1.
- `flows:run` scope is defined but no endpoint uses it yet.
- OAuth 2.1 authorization for MCP (so clients can connect without pasting a PAT).
- Distributed rate-limit store (the per-token limiter is in memory per instance).
