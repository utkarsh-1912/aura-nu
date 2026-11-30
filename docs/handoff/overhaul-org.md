# Overhaul: Org Hub, Admin Console, Agent Studio, Workflow Studio

> **Storage update (2026-11-30):** the server moved from MongoDB to Neon Postgres (`DATABASE_URL`, pooled URL). MongoDB, mongoose and `MONGODB_URI` mentions below are historical; see docs/architecture.md#storage.

## Done (owned files)
- New `src/components/org/orgApi.ts`: typed client for /api/org/*, /api/usage; in-memory stale-while-revalidate cache keyed by request path (30s fresh, in-flight dedupe, `invalidate(prefix)`); `useResolvedOrgId()` (route param, else `/api/usage.orgId`, else "none").
- New `src/components/org/OrgShell.tsx`: shared `OrgTopBar`, `OrgGate` (loading / create-org via POST /api/org / error), `ErrorAlert` (401/403/404/501/503/5xx copy), `InlineSkeleton`.
- New `src/components/admin/*`: Members, Departments, Audit log, AI policy, SCIM tokens, Usage & plan, Billing sections on the real APIs.
- Org Hub / Admin Console / Agent Studio / Workflow Studio rewritten on PageHeader, DataTable, Sheet, Alert; all mock data removed.
- MOCK AI removed: `lazyAiClient()` is always the real client; `isLiveAi()` returns true (kept for compatibility).
- `BUILT_IN_AGENTS` counters reset to 0; stored built-ins get legacy counters stripped on load; run stats now derived from recorded runs. Emoji removed from agent output/folder icons.
- `TIER_COLORS` now uses tokens; added `TIER_BADGE_TONE`.

## Requests for other owners
- server/api (api/index.ts):
  - GET /api/org/:orgId without Mongo returns fabricated `{ name: "Aura Corp", seats: 100, usedSeats: 42 }`; should return 503/404 instead.
  - GET /api/org/:orgId/billing returns hard-coded mock billing; should return 501 `{ error: "billing_not_configured" }` until a provider is wired (UI already handles it).
  - GET /api/agents/runs is not scoped to the caller (returns every user's runs, including ones with no orgId). Scope by `getUserEmail(req)` and org membership. The client filters by userEmail meanwhile.
  - POST /api/org/:orgId/departments has no tier check and no name validation; defaults icon to an emoji and color to hex.
  - There is no endpoint to list the caller's orgs; the UI uses `/api/usage.orgId` (one org only).
- App.tsx: `/org/:orgId` routes may still pass placeholder `orgId="org-aura-main"`; pages read the route param and ignore placeholders ("org-aura-main", "new", "default"). `/org/new` resolves to the user's org or the create flow. Linking "Organisation" from the workspace to `/org/new` is enough.
- src/ui: `Skeleton` is a `<div>` and cannot be used inside `Stat`'s `<p>`; consider a span variant (local `InlineSkeleton` in OrgShell for now). A `RadioGroup` card component would replace the hand-rolled one in AiPolicySection.

## Follow-up (robustness)
- Placeholder org ids (`org-aura-main`, `new`, `default`) now resolve via GET /api/me/orgs (first membership); `[]` shows the create-org flow.
- 503 `org_store_unavailable` shows "Organizations need the database (MONGODB_URI) configured" instead of a generic error.
- 5xx alerts show the server's `detail`/`error` and the `X-Request-Id` header.
- Agent Studio no longer requires an org: personal scope, real notes, runs from /api/agents/runs (filtered to the caller).
