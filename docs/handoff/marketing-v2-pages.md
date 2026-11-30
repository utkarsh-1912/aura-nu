# Marketing v2: Enterprise, Security, Pricing, Contact, Status, 404, Legal

> **Storage update (2026-11-30):** the server moved from MongoDB to Neon Postgres (`DATABASE_URL`, pooled URL). MongoDB, mongoose and `MONGODB_URI` mentions below are historical; see docs/architecture.md#storage.

Owner: pages engineer. Files: `src/pages/marketing/{EnterprisePage,SecurityPage,PricingPage,ContactPage,StatusPage,NotFoundPage}.tsx`,
`src/pages/marketing/legal/**`. All pages use the floating-workspace look (canvas, `PANEL_CLASS` panels, 3px colored top bars).

## Uses from the foundation
`Section`, `PANEL_CLASS`, `FaqList` (Pricing), `PageHero`, `SectionHeading`, `CheckList`, `LinkButton`, `CtaBand`, `Eyebrow`, `Container`.

## Local components that could be promoted
- `BarCard` (Enterprise) / `ControlCard` (Security): panel card with a 3px colored top bar by tone (`accent|success|warning|danger|neutral`), matching the app's board NoteCard. Duplicated; a shared `BarCard` primitive would remove that.
- Pricing comparison table is local: `ComparisonTable` has no row groups or a "Coming soon" cell, and highlights the first value column (Personal), which is not wanted here. Adding `groups` and a `soon` value would let Pricing use it.
- Enterprise `ArchitectureDiagram` (token-only node/edge grid; list fallback below md).
- Status `HealthPill` style (dot + soft tone background) differs from foundation `StatusPill` (neutral only).

## Claims checked against code
- Audit log only records AI policy changes, SCIM token create/revoke, SCIM provisioning and deprovisioning (`server/platform.ts`). Member invites, role changes, removals and department creation in `server/app.ts` are NOT audited. The old pages said "administrative actions are recorded"; the new copy says what is recorded. Recommend adding audit calls there.
- Plan limits: only `aiActionsPerMonth` is enforced server-side. Workspaces/members are not enforced; departments are gated client-side only. Pricing says so in the FAQ.
- `storageLimitGB` is not enforced or metered, so Pricing does not show storage. `canUseAdvancedAI` is not wired (`requireAdvancedAI` is never set), so it is not shown.
- `TIER_PRICES` exists in `src/lib/tierPermissions.ts` (12/9, 49/39) but no prices are set. It is not used on the marketing site. Consider removing it so nobody shows it by mistake.
- Status page bug fixed: it required a `mongoState` field that `/api/health` no longer returns, so it always showed "Fallback storage". It now reads `database` (`mongodb|json_file|connecting|unavailable`).
- No org-wide sharing policy exists. "Sharing controls" means per-note grants with roles and expiry, signed links (at most 90 days), and revocation on deprovisioning.

## Legal: known inaccuracies (for legal review, text NOT changed)
Privacy and Terms now show: "This document is being revised; some statements may not reflect the current product."
- Terms §1: "5MB quota". No such quota; plan definitions list 1 GB / 50 GB / unlimited storage, and none of it is enforced.
- Privacy §4: "AI processing policy (Gemini API)" and "built-in Gemini Assistant". AI is optional and supports OpenAI-compatible self-hosted endpoints and local models too, under a workspace AI policy.
- Privacy intro: "zero-compromise encryption architecture". Only notes the user locks are encrypted on the device. Other content is stored readable by the server.
- Privacy §2: "access is isolated strictly to your authenticated email session". Notes can be shared with others and seen by organisation features.
- Privacy §3: "isolated WebSocket/HTTPS streams" to reconcile data. Sync is HTTPS; WebSocket is only for live co-editing.
- Privacy §5: `security@aura.io` is hard-coded and may not be a real mailbox. The site uses `VITE_CONTACT_EMAIL`.
- Privacy §1: omits data the product does store: share grants, audit log entries, AI usage counters, workflow run records, SCIM directory data.
- Terms §2: "passkey hashes". Not verified that passkeys exist.
- Both: "Aura Next" / "Aura Inc." naming, and the "Last updated July 6, 2026" date.
