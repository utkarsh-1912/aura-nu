# Handoff: governance (gap 5)

Behaviour: `docs/governance.md`. All code is in `server/governance/**`, `src/components/admin/{RetentionSection,LegalHoldSection,governanceApi}.ts(x)`
and the export action in `src/components/admin/AuditSection.tsx`. `server/syncRoutes.ts` already maps `LegalHoldError` to
`409 LEGAL_HOLD`. No schema change (no SCHEMA_VERSION bump), no new dependencies.

Three files need edits by their owner: `server/app.ts`, `src/pages/AdminConsolePage.tsx`, and optionally `vercel.json`.

## server/app.ts

1. Import (top, with the other server imports):

```ts
import { createGovernance } from "./governance";
```

2. Build it right after `const billing = createBillingRouter({...});` (it must exist before the invite route). `v2Store`
   is declared further down, so the note store is passed as a forwarding object (only called at request time):

```ts
  const governance = createGovernance({
    collection: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg }),
    sql: pg,
    notes: {
      changes: (...a) => v2Store.changes(...a),
      put: (...a) => v2Store.put(...a),
      remove: (...a) => v2Store.remove(...a),
    },
    orgsOf: async (email) => (db.active() ? (await orgs().membershipsOf(email)).map((m) => m.orgId) : []),
    memberEmails: async (orgId) => (await orgs().membersOf(orgId)).map((m) => m.email),
    orgTier: async (orgId) => {
      const x = await orgs().getOrg(orgId);
      return x ? (x.tier === "team" || x.tier === "enterprise" ? x.tier : "personal") : null;
    },
    entitlement: (orgId) => billing.entitlementFor(orgId),
    appendAudit: (e) => orgs().appendAudit(e),
    env,
    log: (msg, meta) => log.warn(msg, meta),
  });
```

3. Cron route, next to the `/hooks/billing` mount (public, outside `/api` auth; the router checks `CRON_SECRET`):

```ts
  app.use("/hooks/cron", (_req, _res, next) => void db.ready().then(() => next(), next), governance.cronRouter);
```

4. Admin routes, next to the other `/api/org/:orgId/*` routes (e.g. after the audit-logs GET):

```ts
  app.use("/api/org/:orgId/governance", orgDb, asAdmin, governance.adminRouter);
```

5. Seat enforcement: insert `governance.seatGuard` into the invite route, after `asAdmin`:

```diff
-  app.post("/api/org/:orgId/invite", orgDb, asAdmin, async (req, res) => {
+  app.post("/api/org/:orgId/invite", orgDb, asAdmin, governance.seatGuard, async (req, res) => {
```

6. Legal hold on hard deletes: wrap the store given to the sync router:

```diff
-  app.use("/api/v2", createSyncRouter(platform.withOwnerRegistration(v2Store)));
+  app.use("/api/v2", createSyncRouter(platform.withOwnerRegistration(governance.guardNotes(v2Store))));
```

7. Other modules: pass `isOnHold: (email) => governance.isOnHold(email)` to the meetings router (`DELETE /:id`,
   `DELETE /:id/audio`) and to the attachments module for their permanent deletes, answering
   `res.status(409).json(legalHoldBody())` (`import { legalHoldBody } from "./governance"`). Not wired by me: those files
   belong to the meetings and attachments tracks.

## src/pages/AdminConsolePage.tsx

```diff
-import { Activity, BarChart3, Building2, CreditCard, Fingerprint, KeyRound, ShieldCheck, Users } from "lucide-react";
+import { Activity, Archive, BarChart3, Building2, CreditCard, Fingerprint, Gavel, KeyRound, ShieldCheck, Users } from "lucide-react";
 ...
 import ScimSection from "../components/admin/ScimSection";
+import RetentionSection from "../components/admin/RetentionSection";
+import LegalHoldSection from "../components/admin/LegalHoldSection";
 ...
-type SectionId = "members" | "departments" | "audit" | "ai-policy" | "sso" | "scim" | "usage" | "billing";
+type SectionId = "members" | "departments" | "audit" | "retention" | "legal-hold" | "ai-policy" | "sso" | "scim" | "usage" | "billing";
 ...
   { id: "audit", label: "Audit log", icon: <Activity size={15} />, group: "Security" },
+  { id: "retention", label: "Data retention", icon: <Archive size={15} />, group: "Compliance" },
+  { id: "legal-hold", label: "Legal hold", icon: <Gavel size={15} />, group: "Compliance" },
   { id: "usage", label: "Usage and plan", icon: <BarChart3 size={15} />, group: "Plan" },
 ...
             {section === "audit" && <AuditSection />}
+            {section === "retention" && <RetentionSection />}
+            {section === "legal-hold" && <LegalHoldSection />}
```

## vercel.json (optional, enables the daily run)

```json
  "crons": [{ "path": "/hooks/cron/retention", "schedule": "0 3 * * *" }]
```

Set `CRON_SECRET` (16+ random characters) in the Vercel project environment; Vercel Cron sends it as
`Authorization: Bearer <CRON_SECRET>`. Hobby allows daily crons only.

## Verified / not verified

- Verified: `npx vitest run tests/governance` (16 tests, PGlite + memory collections) covering policy validation, dry run
  vs purge counts, every data type, cron auth, user / org / cross-org holds, 409 LEGAL_HOLD on the sync DELETE, audit
  export (CSV + JSON, filters, >1,000 rows across keyset pages, audited, plan gate, role gate), seat limits (402 paid,
  409 plan). `tests/sync.test.ts` and `tests/server` still pass. `tsc --noEmit` and ESLint clean for these files.
- Not verified: the mount lines above in the real `server/app.ts` (I may not edit it), the admin UI in a browser
  (needs sign-in + Postgres), and a real Vercel Cron invocation.
