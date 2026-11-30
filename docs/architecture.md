# Aura architecture

Status: 2026-11-29. Numbers are measured unless marked *budget* (a target, not a measurement).

## System

```
 Browser (React 19 SPA, offline-first)
 ├─ app shell: index + vendor-react + vendor-icons   (96 kB gzip)
 ├─ lazy routes: marketing pages, auth, workspace, org/admin, studios
 ├─ local store (localStorage / IndexedDB) ── sync engine (src/core/sync*, per-note revs + tombstones)
 │                                               │  HTTPS JSON, Authorization: Bearer <Firebase ID token>
 │                                               ▼
 │                 ┌──────────── Vercel: ONE function  api/index.ts ─────────────┐
 │                 │ server/app.ts  requestContext → compression → helmet →      │
 │                 │   cache policy → per-route body limits → rate limit →       │
 │                 │   wait-for-db → auth → routes                                │
 │                 │   /api/v2/notes (sync)  /api/v2/shares  /api/usage            │
 │                 │   /api/org/*  /api/me/orgs  /api/ai/*  /api/agents/*         │
 │                 │   /api/notes + /api/folders (legacy whole-set, folders)      │
 │                 │   /scim/v2/:orgId (own bearer auth)                           │
 │                 └───────────────┬──────────────────────────────────────────────┘
 │                                 │ node-postgres pool (cached on globalThis), Neon pooled URL
 │                                 ▼
 │                      Neon Postgres (required in production)
 │                                 ▲
 └─ y-websocket ─ wss://collab-host/collab/<roomId> ─┐
                    Always-on Node host: same api/index.ts without VERCEL
                    (http.Server + attachCollabServer, Yjs log in aura_collab_updates)
```

- `api/index.ts` is the only file under `api/` (Vercel Hobby: every file there is a function; max 12). It reads env, starts the cached Postgres connection (`DATABASE_URL`, migrations on connect), builds the app with `createApp()` from `server/app.ts`, and either exports it (Vercel) or listens on `PORT` and attaches the collab host (long-lived Node).
- `server/app.ts` is the composition root; `tests/perf/bench.ts` and `tests/server/app.test.ts` build the same app.
- Loaded on first use, not at module evaluation: `@google/genai` and the AI provider adapters (first `/api/ai*` or `/api/agents/execute` request), `ws` + `yjs` collab host (long-lived host only), `@sentry/node` (only when `SENTRY_DSN` is set, loaded in the background).

## Storage

Production storage is **Neon Postgres** (any Postgres 14+ works). `server/pg.ts` defines one small `SqlClient` interface (`query`, `tx`, `close`) used by every Postgres-backed store, so the same code runs on node-postgres against Neon and on PGlite in tests.

| Data | Production (Postgres) | Development without `DATABASE_URL` |
|---|---|---|
| Notes v2 | `aura_notes` + `aura_note_counters` (`createPgNoteStore`) | `FileNoteStore` under `AURA_DATA_DIR` |
| Legacy notes/folders | `aura_docs` collections `legacy_notes` / `legacy_folders`, id `${email}:${id}` (`server/legacyStore.ts`) | `notes-db_<email>.json` / `folders-db_<email>.json` in cwd |
| Orgs, members, departments | `aura_docs` collections `orgs`, `org_members` (id `${orgId}:${email}`), `departments` (`server/orgStore.ts`) | not available: `503 org_store_unavailable` |
| Org audit log | `aura_audit_logs` (`org_id`, `ts`, `severity`, full record in `data`) | logged only |
| Grants, SCIM, AI policy, preferences, flows, agent runs | `aura_docs` via `PgCollection` (`server/persist.ts`) | file collections under `AURA_DATA_DIR/platform` |
| Usage metering | `aura_usage` (atomic conditional increments) | file collection |
| Collab Yjs log | `aura_collab_updates` (`PgDocStore`) | `COLLAB_DATA_DIR` |

**Connection.** `DATABASE_URL` must be Neon's **pooled** connection string (host contains `-pooler`, `sslmode=require`). Serverless instances then share Neon's PgBouncer instead of each holding direct connections. Each instance keeps a small node-postgres pool (`PG_POOL_SIZE`, default 5) cached on `globalThis`, so warm invocations reuse it. Idle-client errors (Neon scale-to-zero) are swallowed by the pool and the next query reconnects. The long-lived host closes the pool on `SIGTERM`/`SIGINT`.

**Migrations.** `migrate()` in `server/pg.ts` applies `SCHEMA` (all `CREATE ... IF NOT EXISTS`) inside one transaction under `pg_advisory_xact_lock`, on the first connect of every process (`server/db.ts`). It is idempotent and safe under concurrent cold starts. Applied versions are recorded in `aura_schema`; bump `SCHEMA_VERSION` when adding statements. `waitForDb` holds `/api` and `/scim` requests until connect + migrate settled.

**Transactions.** Multi-row writes run in one transaction: org creation (org + owner membership), invites (all or none; an existing member answers `409`), legacy whole-set replace (per-user advisory lock, destructive-sync guard re-checked inside the transaction), `PgCollection.update` (`SELECT ... FOR UPDATE`). Transaction-scoped advisory locks work through Neon's transaction-mode pooler; session-level features (`LISTEN`, session advisory locks, prepared statements across transactions) must not be used.

Production with no `DATABASE_URL`: the boot logs `FATAL: DATABASE_URL is not set...`. A long-lived host then exits with code 1. On Vercel every `/api` and `/scim` request returns `503 storage_unavailable`. A failed connect or migration behaves the same way. There is never a silent fallback to local files. In development a missing or unreachable `DATABASE_URL` uses the file backend; `/api/health` reports `database: "postgres" | "json_file" | "connecting" | "unavailable"`.

### Indexes

All defined in `SCHEMA` (`server/pg.ts`):
- `aura_docs (collection, id)` primary key plus a `jsonb_path_ops` GIN index on `value`: every `DocCollection.all(filter)` is a containment (`@>`) query, so member lookups by `{orgId}`, `{email}`, `{orgId, id}`, grants by `{grantees}`, SCIM by `{orgId, userNameLc}` and so on use it.
- `aura_notes (user_email, id)` primary key, `(user_email, seq)` for the changes feed; `aura_note_counters (user_email)`.
- `aura_collab_updates (room, seq)`; `aura_usage (tenant, period)`.
- `aura_audit_logs (org_id, ts DESC)` and `(org_id, severity, ts DESC)` for the newest-first, severity-filtered, paginated admin view.

These have not been checked with `EXPLAIN` against a populated Neon database.

### Tests

`createTestPostgres()` starts PGlite (real Postgres compiled to WASM, in process, an empty database per call with the schema applied). `tests/pg/*` and `tests/server/app.test.ts` run real queries against it: org routes, `/api/me/orgs`, audit logs, legacy routes. No Docker or network is needed. The file backend keeps its own tests.

## HTTP behaviour

- **Compression:** brotli at quality 4 when offered, otherwise gzip. Bodies of 1 KiB or more are compressed. SSE (`text/event-stream`) is never compressed.
- **Caching:** API GETs send `Cache-Control: private, no-cache` and `Vary: Authorization, X-User-Email, X-Aura-Org, Accept-Encoding`. They also get a weak ETag, and a matching `If-None-Match` returns 304. Non-GET requests send `no-store`, and `/api/health` sends `no-store`.
- **Static files** (long-lived host, `serveDist`): `/assets/*` (hashed) get `public, max-age=31536000, immutable`. `index.html`, `sw.js`, `manifest.webmanifest`, `offline.html` and the SPA fallback get `no-cache`. On Vercel the CDN serves `dist/`, so the same headers belong in `vercel.json` (see the handoff).
- **Observability:** each request gets an `X-Request-Id` (a valid incoming one is propagated) and a `Server-Timing` header such as `db-connect;dur=0.0, auth;dur=0.4, store;dur=12.1, total;dur=13.0`. Logs are structured JSON lines, one access-log line per request: `{ts, level, msg, reqId, method, path, status, durMs}`. `AURA_LOG_LEVEL` controls verbosity.
- **Body limits:** `/api/notes` 10 MB, `/api/v2/notes` 2 MB, `/api/ai*` and `/api/agents*` 1 MB, `/api/folders` 512 KB, everything else 100 KB. An oversized body returns `413 {error:"payload_too_large"}`.
- **Rate limits:** `/api` 300/min, AI 30/min and `/scim` 600/min. The counters are in memory and per process. On Vercel that means they are per instance and reset on cold start, so they are abuse damping, not a guarantee. A boot warning says so. To share counters, pass `rateLimit.store` (any express-rate-limit `Store`, for example Redis or Upstash) to `createApp`. Hard AI quotas come from persisted metering (`platform.aiGuard`), not the limiter.

## Client build

- **Vite config:** target `es2022`, CSS code splitting, no modulepreload polyfill. Vendor chunks: `vendor-react`, `vendor-firebase`, `vendor-editor` (tiptap/prosemirror), `vendor-collab` (yjs; not emitted today because no client code imports yjs), `vendor-flow` (@xyflow), `vendor-motion`, `vendor-icons`, `vendor-sentry`. These cache independently of app deploys.
- **Server-only guard:** `aura:forbid-server-only` fails the build if `@google/genai`, `pg`, `@electric-sql/pglite`, `express`, `@sentry/node`, `ws`, `jose`, `helmet` or `compression` is imported from client code.
- **Sentry in the browser:** loaded only when `VITE_SENTRY_DSN` is set, and only after idle. The root error boundary is a local component in `src/main.tsx`.
- **Fonts:** self-hosted with `@fontsource/inter` (400–700) and `@fontsource/jetbrains-mono` (400/500), with `font-display: swap` and unicode-range subsets. There is no third-party stylesheet.
- **Checks:** `npm run analyze` writes `dist/stats.html` (treemap) and `dist/stats.json`, then runs the budget check. `npm run perf:budget` runs `tests/perf/bundleBudget.mjs` against `dist/`.

Measured initial JS (gzip level 9, KiB; static import closure, see `tests/perf/bundleBudget.mjs`):

| | before (single bundle) | after |
|---|---|---|
| App shell (index.html) | 499.3 | 95.9 |
| Marketing home (shell + MarketingRouter + HomePage) | 499.3 | 102.0 *(budget 200)* |
| Workspace (shell + WorkspacePage closure) | 499.3 | 321.8 *(budget 400)* |
| + opening the first note (editor chunk, lazy) | (in AuraEditor, +150) | +150.2 |
| All JS | 645.7 | 694.2 |
| Entry CSS | 20.4 | 30.0 |

The "after" numbers include route and panel splitting done by other engineers, as well as the vendor chunking and lazy Sentry added here. The two were not measured separately.

## Latency budget per interaction (*budget*, p95)

| Interaction | Budget | Notes |
|---|---|---|
| Marketing first paint, 4G | < 1.5 s | ~102 KiB JS, fonts swap |
| Workspace interactive, warm cache | < 1.0 s | local store renders before network |
| Keystroke to local save | < 16 ms | never waits on network |
| Autosave PUT `/api/v2/notes/:id` server time | < 100 ms | `Server-Timing: store` |
| Incremental sync GET `changes?since=<cursor>` | < 50 ms | 304 when unchanged |
| Collab update fan-out (same region) | < 100 ms | always-on host |
| Vercel cold start (module eval) | < 2 s | measured ~1.2–2.5 s on this machine (see below) |
| AI action | provider-bound | streamed where the route supports it |

Measured in-process numbers (loopback, dev file backend, 300 requests, concurrency 8, same machine and back-to-back; the machine was shared, so expect ±30% noise):

| Endpoint | before p50 / p95 ms | after p50 / p95 ms | wire bytes before → after |
|---|---|---|---|
| GET /api/health | 8.1 / 11.4 | 7.9 / 14.7 | 281 → 249 |
| GET changes, 200 notes | 61.0 / 80.5 | 57.4 / 72.2 | 290,002 → 1,546 (brotli; synthetic repetitive text compresses far better than real notes) |
| GET changes, If-None-Match | 34.0 / 40.6 (304) | 39.4 / 62.7 (304) | 0 → 0 |
| GET changes, empty delta | 22.5 / 27.8 | 19.2 / 23.4 | 41 → 41 |
| PUT note | 67.1 / 78.8 | 65.4 / 89.9 | 1,459 → 257 |
| GET /api/folders | 8.9 / 13.6 | 6.1 / 10.3 | 14 → 14 |
| GET /api/usage | 7.9 / 13.2 | 6.2 / 12.4 | 254 → 254 |

On loopback, server latency is within noise. The gain is in bytes on the wire, which matters on real networks. The dev file store dominates the changes and PUT timings (it reads the whole user file per call). Production uses Neon Postgres, which was not benchmarked here.

Server module evaluation (esbuild bundle, `VERCEL=1`, 5 interleaved runs): before 4.4–16.3 s (median 6.2 s), after 1.2–2.5 s (median 1.5 s). RSS went from 114–118 MB to 77–82 MB. The main saving is that `@sentry/node` (~2.2 s to require on this disk) and `@google/genai` (~0.3 s) are no longer loaded at boot. With `SENTRY_DSN` set, Sentry still loads, but after boot.

## Deployment shape

- **Vercel:** `vercel.json` rewrites `/api/*` to `api/index.ts`, the single function. Static `dist/` is served from the CDN. No WebSockets.
- **Collab host:** an always-on Node process (Fly, Render, a VM, etc.) running `npm run build && NODE_ENV=production npm start` (or `tsx api/index.ts`) with `COLLAB_ALLOWED_ORIGINS` set. It serves the same API and `/collab/<room>`. Point the client's collab URL at it.
- **Neon Postgres:** one project in the same region as both (for example `aws-us-east-2` next to Vercel `iad1`). Use the pooled connection string as `DATABASE_URL`. Pool size `PG_POOL_SIZE` (default 5) per instance, idle clients close after 30 s. Scale-to-zero adds a cold-start reconnect of a few hundred ms to the first request after idle.

## Environment

See `.env.example`.
- **Required in production:** `DATABASE_URL` (Neon pooled connection string), `FIREBASE_PROJECT_ID`, `VITE_FIREBASE_*`.
- **Optional:** `SENTRY_DSN`, `VITE_SENTRY_DSN`, `AURA_LOG_LEVEL`, `PORT`, `PG_POOL_SIZE`, `GEMINI_API_KEY`, `AURA_LLM_*`, `AURA_EMBED_MODEL`, `AURA_AI_POLICY`, `SHARE_LINK_SECRET` (16+ chars, enables share links), `COLLAB_ALLOWED_ORIGINS`, `SCIM_BASE_URL`, `VITE_AUTH_PROVIDERS`, `VITE_CONTACT_EMAIL`.
- **Development only:** `AURA_DATA_DIR`, `COLLAB_DATA_DIR`, `AURA_RATE_LIMIT_DISABLED=1` (ignored in production).

## Billing

No payment provider is integrated. `GET /api/org/:id/billing` returns plan facts from the org record and tier limits: `planId`, `planName`, `seats`, `usedSeats` (member count), `storageLimitGB` and `limits`. It also returns `status:"unmanaged"`, `provider:null` and `subscription:null`. It never returns prices or renewal dates.
