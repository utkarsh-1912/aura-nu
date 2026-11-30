# Overhaul: performance, build & server (handoff for the lead)

> **Storage update (2026-11-30):** the server moved from MongoDB to Neon Postgres (`DATABASE_URL`, pooled URL). MongoDB, mongoose and `MONGODB_URI` mentions below are historical; see docs/architecture.md#storage.

Full design and measurements: docs/architecture.md.

## The lead must do
1. **src/index.css**: delete line 1, the Google Fonts `@import url('https://fonts.googleapis.com/...')`. Fonts are now self-hosted through `@fontsource/inter` and `@fontsource/jetbrains-mono`, imported in src/main.tsx. The family names are unchanged ("Inter", "JetBrains Mono"), so no token edits are needed.
2. **vercel.json** (not owned by anyone on the team): add cache headers for the CDN-served dist:
   ```json
   "headers": [
     { "source": "/assets/(.*)", "headers": [{ "key": "Cache-Control", "value": "public, max-age=31536000, immutable" }] },
     { "source": "/(index.html|sw.js|manifest.webmanifest|offline.html)", "headers": [{ "key": "Cache-Control", "value": "no-cache" }] }
   ]
   ```
3. **Restart the dev server.** api/index.ts now composes from server/app.ts, and the dev server needs the new dependencies `compression` and `@fontsource/*`, which are installed.
4. **tests/auth.test.ts** (not mine) still expects the dev fallback identity `sandbox@aura.io` when no `x-user-email` header is sent (server/auth.ts). Removing that demo identity is a behaviour change to the dev-only path. I left it alone because it would break that test. The owner should decide whether to require the header and update the test. Production never uses it.
5. **Production deploys must set `MONGODB_URI`.** Without it, a long-lived host exits at boot and Vercel returns `503 storage_unavailable`.

## API behaviour changes clients may notice
- **`GET /api/org/:id`, `/members`, `/departments`, `/billing`, `/audit-logs`, `POST /api/org`, `/invite`** and the role/delete routes now return `503 {error:"org_store_unavailable"}` without Mongo. They no longer return fake "Aura Corp" data or echo the input. PATCH role and DELETE member return 404 when nothing matched.
- **`GET /api/org/:id/billing`** returns `{billing:{planId, planName, status:"unmanaged", provider:null, subscription:null, seats, usedSeats, storageUsedGB, storageLimitGB, limits}}`. There is no amount, seatPrice or renewal date. `Billing` in orgApi.ts is all-optional, so this stays type-compatible. The UI should show "No payment provider connected" instead of prices.
- **New `GET /api/me/orgs`** returns `{orgs:[{id,name,role,tier}]}`, sorted by name. It returns 401 when signed out and 503 `org_store_unavailable` without Mongo.
- **`GET/POST /api/agents/runs`** are scoped to the caller and stored per user in the platform store. They were a world-readable global JSON file before. `?orgId=` narrows the result to that org's runs plus the caller's runs that have no org. Users only ever see their own runs.
- **`/api/health`** no longer returns `dbFileSize` or `mongoState`. `database` is now `mongodb`, `json_file`, `connecting` or `unavailable`.
- **Unknown `/api/*` routes** return JSON `404 {error:"not_found"}`. Body-parse errors return 400 `invalid_json`. Oversized bodies return 413 `payload_too_large` (limits are in architecture.md).
- **`/api/agents/execute`** still returns `{fallback:true}` without a provider. The client-side "deterministic planner" it points to is client code that another owner should review as canned content.

## Removed
- DEFAULT_NOTES and DEFAULT_FOLDERS seeds, the offline Spanish/French dictionaries, `getFallbackAiResponse` (it was already unreachable), and the "Aura Corp" org fallback.
- The mock billing payload.
- The production file-storage fallback (dev keeps it).

## Not verified
- No live MongoDB was available. I did not test the indexes, the connection reuse across Vercel invocations, or the Mongo paths of `/api/me/orgs` and the billing derivation. The tests use an injected org source and the file backend.
- I did not check the Vercel deployment itself.
- I did not test brotli/gzip in a browser; the supertest checks gzip only.
