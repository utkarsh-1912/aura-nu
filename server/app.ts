import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from "express";
import helmet from "helmet";
import { requireAuth, getUserEmail, readAuthConfig, type AuthConfig } from "./auth";
import { requireOrgRole, ANY_MEMBER, ORG_ADMINS, BILLING } from "./orgAccess";
import { FileNoteStore, createPgNoteStore, type NoteStore } from "./noteStore";
import { createSyncRouter } from "./syncRoutes";
import { isDestructiveSync } from "../src/core/sync";
import type { SqlClient } from "./pg";
import { createAiRouter } from "./ai/router";
import { AiRouter } from "../src/ai/router";
import type { AiPolicy, AiProvider } from "../src/ai/types";
import { createPlatform } from "./platform";
import { createPreferencesRouter, createPreferencesStore } from "./preferences";
import { createSharedNoteRouter } from "./sharesRoutes";
import { createFlowsRouter } from "./flowsRoutes";
import { parseDefaultPolicy } from "./aiPolicy";
import type { OrgDirectory } from "./tenancy";
import { createCollectionFactory, PgCollection } from "./persist";
import { getTierPermissions } from "../src/lib/tierPermissions";
import type { DbHandle } from "./db";
import { DuplicateMemberError, orgStoreFor, type Org, type OrgStore, type Severity } from "./orgStore";
import { createBillingRouter } from "./billing";
import { createGovernance } from "./governance";
import { TokenService, bypassFirebaseAuth, createTokenAdminRouter, type TokenRecord } from "./publicApi/tokens";
import { createPublicApiRouter } from "./publicApi/router";
import { createMcpRouter } from "./mcp/router";
import type { FolderRow } from "./publicApi/notesService";
import { DestructiveSyncError, PgLegacyStore } from "./legacyStore";
import { addTiming, captureException, logger as defaultLogger, requestContext, timed, type Logger } from "./observability";
import { apiCachePolicy, compressionMiddleware, jsonErrorHandler, mountBodyParsers, mountRateLimits, serveDist, type RateLimitOptions } from "./httpPerf";
import { createSsoAdminRouter, createSsoEnforcement, createSsoPublicRouter, ssoStoreFromFactory } from "./sso";
import { createAskRouter } from "./askRoutes";
import { lazyAskAiRouter } from "./ask/providers";
import { MemoryEmbeddingCache, PgEmbeddingCache } from "./ask/embeddingCache";
import { createCommentsRouter, createCommentStore } from "./comments";
import { createIntegrationsRouter } from "./integrations";
import { buildSttProviders, createMeetingsRouter } from "./meetings";
import { createAttachmentStorage, createAttachmentsRouter } from "./attachments";

/**
 * Composition root for the HTTP API. api/index.ts (Vercel function + long-lived Node host) and
 * tests/perf/bench.ts both build the app through here, so what is measured is what ships.
 *
 * Heavy, optional modules are loaded on first use, never at module evaluation:
 *  - @google/genai (legacy /api/ai/action + /api/agents/execute) and the AI provider adapters
 *  - the collaboration WebSocket host (ws + yjs), only on the long-lived Node host
 *  - @sentry/node (see observability.initSentryLazy)
 */
export interface AppOptions {
  production: boolean;
  /** True on Vercel: no WebSockets, no static hosting, per-instance memory. */
  serverless: boolean;
  db: DbHandle;
  /** File-backend root (dev only; production requires Postgres). */
  dataDir: string;
  /** Directory of the legacy per-user JSON files for /api/notes and /api/folders in dev. */
  legacyDir?: string;
  authConfig?: () => AuthConfig;
  env?: NodeJS.ProcessEnv;
  log?: Logger;
  accessLog?: boolean;
  rateLimit?: RateLimitOptions;
  /** Override the caller's org list (tests); defaults to the Postgres membership + org records. */
  myOrgs?: (email: string) => Promise<MyOrg[]>;
}

export interface MyOrg {
  id: string;
  name: string;
  role: string;
  tier: "personal" | "team" | "enterprise";
}

const GEMINI_MODEL = "gemini-3.5-flash";

export function createApp(o: AppOptions) {
  const env = o.env ?? process.env;
  const log = o.log ?? defaultLogger;
  const { db } = o;
  const pg = () => db.sql();
  const orgStore = orgStoreFor(pg);
  /** Callers run behind the orgDb gate (or check db.active()), so the store exists. */
  const orgs = (): OrgStore => {
    const s = orgStore();
    if (!s) throw new Error("org store unavailable: Postgres is not connected");
    return s;
  };
  const NO_ORG_STORE = { error: "org_store_unavailable", detail: "Organizations require Postgres (set DATABASE_URL)" };
  const app = express();

  app.set("trust proxy", 1);
  app.set("etag", "weak"); // JSON GETs get an ETag; Express answers 304 on If-None-Match (req.fresh)
  app.disable("x-powered-by");

  app.use(requestContext(log, { accessLog: o.accessLog ?? true }));
  app.use(compressionMiddleware());
  // CSP is left to the hosting layer for now; other helmet defaults apply.
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(["/api", "/scim"], apiCachePolicy);

  // Integrations. The public router (signed incoming webhooks, ICS feeds, OAuth callbacks) needs the raw body,
  // so it is mounted before the JSON parsers and outside the /api auth middleware.
  const integrations = createIntegrationsRouter({
    dataDir: path.join(o.dataDir, "platform"),
    pg,
    env,
    production: o.production,
    orgRole: (orgId, email) => (db.active() ? orgs().roleOf(orgId, email) : Promise.resolve(null)),
    orgsOf: async (email) => (db.active() ? (await orgs().membershipsOf(email)).map((m) => m.orgId) : []),
    log: (msg, meta) => log.warn(msg, meta),
  });
  app.use("/hooks/integrations", (_req, _res, next) => void db.ready().then(() => next(), next), integrations.publicRouter);

  // Billing (Stripe). Off (503 BILLING_NOT_CONFIGURED, "Contact sales") until STRIPE_SECRET_KEY is set.
  const billing = createBillingRouter({
    env,
    dataDir: path.join(o.dataDir, "platform"),
    pg,
    usedSeats: (orgId) => (db.active() ? orgs().countMembers(orgId) : Promise.resolve(1)),
    // Stripe is the source of truth; mirror tier + seats onto the org so every existing tier check follows it.
    onEntitlementChange: async (orgId, e) => {
      const sql = db.sql();
      if (!sql) return;
      await new PgCollection<Org>(sql, "orgs").update(orgId, (cur) =>
        cur ? { ...cur, tier: e.tier, seats: e.seats ?? cur.seats, updatedAt: new Date().toISOString() } : null);
    },
    log: (msg, meta) => log.warn(msg, meta),
  });
  // Public, raw body (Stripe signs the exact bytes), outside /api auth.
  app.use("/hooks/billing", (_req, _res, next) => void db.ready().then(() => next(), next), billing.webhookRouter);

  // Governance: retention, legal hold, audit export, seat limits. v2Store is declared later, so notes forward lazily.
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
  // Daily retention run (Vercel Cron); the router checks CRON_SECRET.
  app.use("/hooks/cron", (_req, _res, next) => void db.ready().then(() => next(), next), governance.cronRouter);
  mountBodyParsers(app);
  mountRateLimits(app, { serverless: o.serverless, log, ...o.rateLimit });

  // Cold start on serverless: hold API requests until the (cached) Postgres connect + migrate attempt settled, so the
  // first requests never fall through to the file backend. Resolved promise => no cost when warm.
  const waitForDb: RequestHandler = (req, res, next) => {
    if (req.path === "/health") return next();
    const t = performance.now();
    db.ready().then(() => {
      addTiming("db-connect", performance.now() - t);
      if (db.mode() === "unavailable") return void res.status(503).json({ error: "storage_unavailable", detail: "Postgres is not configured or unreachable (DATABASE_URL)" });
      next();
    }, next);
  };
  app.use(["/api", "/scim"], waitForDb);

  // SSO domain discovery is public (it answers before sign-in) and reveals only a provider id.
  const ssoStore = ssoStoreFromFactory(createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg }));
  app.use("/api/sso", createSsoPublicRouter({ store: ssoStore }));

  // Authentication: everything under /api except the health probe requires a verified identity.
  const authMiddleware = requireAuth(o.authConfig ?? readAuthConfig);
  app.use("/api", (req, res, next) => {
    if (req.path === "/health" || req.path === "/sso/discover" || bypassFirebaseAuth(req)) return next();
    const t = performance.now();
    void authMiddleware(req, res, (err?: unknown) => {
      addTiming("auth", performance.now() - t);
      next(err as any);
    });
  });

  // Enforce-SSO: reject password/Google sign-ins for domains whose org requires SSO.
  app.use("/api", createSsoEnforcement({
    store: ssoStore,
    exemptEmails: (env.AURA_SSO_BREAK_GLASS_EMAILS ?? "").split(","),
    skipPaths: ["/health", "/sso/discover"],
  }));

  // ── Org authorisation + platform services ─────────────────────────────────
  const orgDeps = {
    getRole: (orgId: string, email: string) => orgs().roleOf(orgId, email),
    available: () => db.active(),
    production: o.production,
  };
  const asMember = requireOrgRole(ANY_MEMBER, orgDeps);
  const asAdmin = requireOrgRole(ORG_ADMINS, orgDeps);
  const asBilling = requireOrgRole(BILLING, orgDeps);

  const tierOfOrg = (t: unknown) => (t === "team" || t === "enterprise" ? t : "personal");
  const orgDirectory: OrgDirectory = {
    available: () => db.active(),
    memberships: async (email) => {
      const ms = await orgs().membershipsOf(email);
      if (!ms.length) return [];
      const tierOf = new Map((await orgs().orgsByIds(ms.map((x) => x.orgId))).map((x) => [x.id, x.tier]));
      return ms.filter((x) => tierOf.has(x.orgId)).map((x) => ({ orgId: x.orgId, tier: tierOfOrg(tierOf.get(x.orgId)), role: x.orgRole }));
    },
    orgTier: async (orgId) => {
      const x = await orgs().getOrg(orgId);
      return x ? tierOfOrg(x.tier) : null;
    },
    memberEmails: async (orgId) => (await orgs().membersOf(orgId)).map((x) => String(x.email).toLowerCase()),
    // Owners are immutable here, same rule as DELETE /api/org/:orgId/member/:memberId.
    removeMember: (orgId, email) => orgs().removeByEmail(orgId, email),
  };
  const defaultAiPolicy: AiPolicy = parseDefaultPolicy(env.AURA_AI_POLICY);
  const platform = createPlatform({
    dataDir: path.join(o.dataDir, "platform"),
    pg,
    production: o.production,
    orgs: orgDirectory,
    shareSecret: env.SHARE_LINK_SECRET,
    defaultAiPolicy,
    scimBaseUrl: env.SCIM_BASE_URL || undefined,
    audit: (orgId, email, action, resource, meta) => {
      const store = orgId ? orgStore() : null;
      if (store && orgId) {
        store.appendAudit({ orgId, userEmail: email, action, resource, metadata: meta }).catch((error) => log.warn("audit write failed", { error }));
      } else {
        log.info("audit", { audit: action, resource, orgId, by: email });
      }
    },
    log: (msg, error) => log.error(msg, { error }),
  });
  if (!env.SHARE_LINK_SECRET || env.SHARE_LINK_SECRET.length < 16) {
    log.warn("SHARE_LINK_SECRET is unset or shorter than 16 chars: share-link endpoints are disabled (user-to-user shares still work)");
  }

  // SCIM has its own per-org bearer auth, so it lives OUTSIDE the /api auth middleware.
  platform.mountPublic(app);
  // Quota gate for every AI entry point (new router, legacy action, agent planner). Must precede those routes.
  app.use(["/api/ai", "/api/agents/execute"], platform.aiGuard);
  // Shares, usage, AI policy and SCIM token administration.
  platform.mountAuthed(app, { asMember, asAdmin });

  const fail = (res: Response, msg: string) => (err: unknown) => {
    captureException(err, msg, log);
    res.status(500).json({ error: msg });
  };
  // Account-synced preferences (onboarding, Aura mode, theme, flags, smart folders). Behind the /api auth middleware.
  app.use("/api/me", createPreferencesRouter({
    store: createPreferencesStore({ dataDir: path.join(o.dataDir, "platform"), pg }),
  }));

  // GET /api/me/orgs: the caller's memberships, straight from the membership store (no inference from /api/usage).
  const listMyOrgs = o.myOrgs ?? (async (email: string): Promise<MyOrg[]> => {
    const ms = await orgs().membershipsOf(email);
    if (!ms.length) return [];
    const byId = new Map((await orgs().orgsByIds(ms.map((x) => x.orgId))).map((x) => [x.id, x]));
    return ms
      .filter((x) => byId.has(x.orgId))
      .map((x) => ({ id: x.orgId, name: String(byId.get(x.orgId)!.name), role: x.orgRole, tier: tierOfOrg(byId.get(x.orgId)!.tier) as MyOrg["tier"] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  app.get("/api/me/orgs", async (req, res) => {
    const email = getUserEmail(req);
    if (!email) return res.status(401).json({ error: "Authentication required" });
    if (!o.myOrgs && !db.active()) return res.status(503).json(NO_ORG_STORE);
    try {
      res.json({ orgs: await timed("store", () => listMyOrgs(email)) });
    } catch (err) {
      fail(res, "Failed to list organizations")(err);
    }
  });

  // ── Org admin API (Postgres only: there is no file-backed org directory) ───
  const orgDb: RequestHandler = (_req, res, next) => (db.active() ? next() : void res.status(503).json(NO_ORG_STORE));

  app.use("/api/org", orgDb, createSsoAdminRouter({
    store: ssoStore,
    access: asAdmin,
    authConfig: o.authConfig ?? readAuthConfig,
    audit: (orgId, email, action, meta) =>
      void orgStore()?.appendAudit({ orgId, userEmail: email, action, resource: "sso", metadata: meta }).catch(() => undefined),
  }));

  app.get("/api/org/:orgId", orgDb, asMember, (req, res) => {
    orgs().getOrg(req.params.orgId)
      .then((org) => (org ? res.json({ org }) : res.status(404).json({ error: "Org not found" })))
      .catch(fail(res, "Failed to fetch org"));
  });

  app.post("/api/org", orgDb, async (req, res) => {
    const { name, domain, tier } = req.body ?? {};
    const ownerEmail = getUserEmail(req); // identity comes from the token, never the body
    if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ error: "Valid org name required" });
    // Enterprise is granted via billing, never self-service. With billing configured, Team is bought too.
    const safeTier = billing.configured ? "personal" : ["personal", "team"].includes(tier) ? tier : "team";
    try {
      const org = await orgs().createOrg({ name: name.trim(), domain: typeof domain === "string" ? domain : undefined, tier: safeTier, ownerEmail });
      return res.status(201).json({ org });
    } catch (err) {
      fail(res, "Failed to create org")(err);
    }
  });

  app.get("/api/org/:orgId/members", orgDb, asMember, (req, res) => {
    orgs().membersOf(req.params.orgId).then((members) => res.json({ members }), fail(res, "Failed to fetch members"));
  });

  app.post("/api/org/:orgId/invite", orgDb, asAdmin, governance.seatGuard, async (req, res) => {
    const { orgId } = req.params;
    const { emails, role } = req.body ?? {};
    if (!Array.isArray(emails) || emails.length === 0 || emails.length > 100 || !emails.every((e: unknown) => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
      return res.status(400).json({ error: "emails must be a list of 1-100 valid addresses" });
    }
    const inviteRole = ["OrgAdmin", "BillingAdmin", "DeptLead", "Member"].includes(role) ? role : "Member"; // admins may not mint owners
    try {
      const created = await orgs().invite(orgId, emails as string[], inviteRole);
      return res.status(201).json({ invited: created });
    } catch (err) {
      // The old {orgId,email} unique index rejected existing members with a 500; now the invite is atomic (nothing is created) and says why.
      if (err instanceof DuplicateMemberError) return res.status(409).json({ error: "Failed to invite members", detail: `${err.email} is already a member` });
      fail(res, "Failed to invite members")(err);
    }
  });

  app.patch("/api/org/:orgId/member/:memberId/role", orgDb, asAdmin, async (req, res) => {
    const { orgId, memberId } = req.params;
    const { role } = req.body ?? {};
    if (!["OrgAdmin", "BillingAdmin", "DeptLead", "Member"].includes(role)) return res.status(400).json({ error: "Invalid role" });
    try {
      // Owners are immutable here; ownership transfer needs its own flow.
      if (!(await orgs().setRole(orgId, memberId, role))) return res.status(404).json({ error: "Member not found" });
      return res.json({ success: true, memberId, role });
    } catch (err) {
      fail(res, "Failed to update member role")(err);
    }
  });

  app.delete("/api/org/:orgId/member/:memberId", orgDb, asAdmin, async (req, res) => {
    try {
      if (!(await orgs().removeById(req.params.orgId, req.params.memberId))) return res.status(404).json({ error: "Member not found" });
      return res.json({ success: true });
    } catch (err) {
      fail(res, "Failed to remove member")(err);
    }
  });

  app.get("/api/org/:orgId/departments", orgDb, asMember, (req, res) => {
    orgs().departmentsOf(req.params.orgId).then((departments) => res.json({ departments }), fail(res, "Failed to fetch departments"));
  });

  app.post("/api/org/:orgId/departments", orgDb, asAdmin, async (req, res) => {
    const { name, icon, color, leadEmail } = req.body ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ error: "Valid department name required" });
    try {
      const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      const department = await orgs().createDepartment(req.params.orgId, { name: name.trim(), icon: str(icon), color: str(color), leadEmail: str(leadEmail) });
      return res.status(201).json({ department });
    } catch (err) {
      fail(res, "Failed to create department")(err);
    }
  });

  app.get("/api/org/:orgId/audit-logs", orgDb, asAdmin, async (req, res) => {
    const page = Math.max(1, parseInt((req.query.page as string) || "1") || 1);
    const limit = Math.min(200, Math.max(1, parseInt((req.query.limit as string) || "50") || 50));
    const severity = req.query.severity;
    const sev = typeof severity === "string" && ["info", "warning", "critical"].includes(severity) ? (severity as Severity) : undefined;
    try {
      const { logs, total } = await orgs().auditLogs(req.params.orgId, { severity: sev, page, limit });
      return res.json({ logs, total, page, limit });
    } catch (err) {
      fail(res, "Failed to fetch audit logs")(err);
    }
  });

  // Plan facts derived from the org record and the tier limits. No payment provider is integrated, so there is
  // no price, invoice or renewal date to report: `subscription` is null until one is (see docs/architecture.md).
  const PLAN_NAMES: Record<string, string> = { personal: "Personal", team: "Team", enterprise: "Enterprise" };
  app.get("/api/org/:orgId/billing", orgDb, asBilling, async (req, res) => {
    try {
      const [org, usedSeats] = await Promise.all([orgs().getOrg(req.params.orgId), orgs().countMembers(req.params.orgId)]);
      if (!org) return res.status(404).json({ error: "Org not found" });
      const tier = tierOfOrg(org.tier);
      const limits = getTierPermissions(tier as any);
      return res.json({
        billing: {
          planId: tier, planName: PLAN_NAMES[tier], status: "unmanaged", provider: null, subscription: null,
          seats: org.seats ?? null, usedSeats, storageUsedGB: org.storageUsedGB ?? 0, storageLimitGB: limits.storageLimitGB, limits,
        },
      });
    } catch (err) {
      fail(res, "Failed to fetch billing")(err);
    }
  });
  app.use("/api/org/:orgId/billing", orgDb, asBilling, billing.router);
  app.use("/api/org/:orgId/governance", orgDb, asAdmin, governance.adminRouter);

  // ── Per-note sync API (v2): Postgres when connected, otherwise (dev) atomic per-user files ──
  const fileNoteStore = o.production ? null : new FileNoteStore(o.dataDir);
  let pgNotes: { sql: SqlClient; store: NoteStore } | null = null;
  const pick = (): NoteStore => {
    const sql = db.sql();
    if (sql) {
      if (!pgNotes || pgNotes.sql !== sql) pgNotes = { sql, store: createPgNoteStore(sql) };
      return pgNotes.store;
    }
    if (fileNoteStore) return fileNoteStore;
    throw new Error("storage_unavailable: Postgres is not connected"); // production: waitForDb answers 503 first
  };
  const v2Store: NoteStore = {
    changes: (...a) => timed("store", () => pick().changes(...a)),
    put: (...a) => timed("store", () => pick().put(...a)),
    remove: (...a) => timed("store", () => pick().remove(...a)),
  };
  // withOwnerRegistration records a note's owner on first PUT (the root of share/collab authorisation).
  app.use("/api/v2", createSyncRouter(platform.withOwnerRegistration(governance.guardNotes(v2Store))));
  // Grantee access to shared notes: GET /api/v2/shares/note/:key/content, POST /api/v2/shares/with-me/leave.
  app.use("/api/v2/shares", createSharedNoteRouter({ grants: platform.grants, access: platform.accessChecker, notes: v2Store }));

  // Threaded comments (role-checked against the same grants as sharing).
  app.use("/api/v2/comments", createCommentsRouter({
    store: createCommentStore(createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })),
    grants: platform.grants,
    access: platform.accessChecker,
  }));

  // Attachments: upload (raw body, <= 4 MB, below Vercel's request cap), streamed download for owners and share
  // grantees, delete. Bytes go to Vercel Blob when BLOB_READ_WRITE_TOKEN is set, otherwise Postgres.
  const attachments = createAttachmentsRouter({
    meta: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })("attachments"),
    storage: createAttachmentStorage({ env, pg, dataDir: path.join(o.dataDir, "platform"), production: o.production }),
    access: platform.accessChecker,
    grants: platform.grants,
    limits: { quotaBytes: (Number(env.AURA_ATTACHMENT_QUOTA_MB) || 1024) * 1024 * 1024 },
    // Legal hold blocks permanent deletes of a held user's files.
    canDelete: async (doc) => ((await governance.isOnHold(doc.ownerEmail)) ? "LEGAL_HOLD: this account is under legal hold" : true),
    audit: (email, action, resource, meta) => log.info("audit", { audit: action, resource, by: email, ...meta }),
    log: (msg, error) => log.error(msg, { error }),
  });
  app.use("/api/attachments", attachments);

  // Ask your workspace: quota gate first, then retrieval + cited answers.
  app.use("/api/ask", platform.aiGuard);
  const askMemCache = new MemoryEmbeddingCache();
  app.use("/api/ask", createAskRouter({
    notes: v2Store,
    getAiRouter: lazyAskAiRouter(env),
    resolvePolicy: (email) => platform.resolvePolicy(email),
    meter: platform.aiMeter,
    embeddingCache: () => (db.sql() ? new PgEmbeddingCache(db.sql()!) : askMemCache),
  }));

  // Bot-free meeting capture. Quota gate on the two AI endpoints only; chunk uploads and reads are not metered.
  app.use(["/api/meetings/:id/transcribe", "/api/meetings/:id/note"], platform.aiGuard);
  const meetingStt = buildSttProviders(env);
  app.use("/api/meetings", createMeetingsRouter({
    collection: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg }),
    resolvePolicy: (email) => platform.resolvePolicy(email),
    stt: () => meetingStt,
    getAiRouter: lazyAskAiRouter(env),
    meter: platform.aiMeter,
    // Serverless functions have a short time limit: transcribe fewer ~30 s chunks per call there.
    ...(o.serverless ? { maxChunksPerCall: 2 } : {}),
    audit: (email, action, resource, meta) => log.info("audit", { audit: action, resource, by: email, ...meta }),
    isOnHold: (email) => governance.isOnHold(email),
    log: (msg, error) => log.error(msg, { error }),
  }));

  // ── Legacy whole-set REST (folders still use it). Postgres when connected; dev without it: per-user JSON files. ──
  let pgLegacy: { sql: SqlClient; store: PgLegacyStore } | null = null;
  const legacyPg = (): PgLegacyStore | null => {
    const sql = db.sql();
    if (!sql) return null;
    if (!pgLegacy || pgLegacy.sql !== sql) pgLegacy = { sql, store: new PgLegacyStore(sql) };
    return pgLegacy.store;
  };
  const legacyDir = o.legacyDir ?? process.cwd();
  const suffixOf = (email: string) => {
    const s = email.trim().toLowerCase().replace(/[^a-z0-9]/g, "-");
    return s ? `_${s}` : "";
  };
  const legacyFile = (kind: "notes" | "folders", email: string) => path.join(legacyDir, `${kind}-db${suffixOf(email)}.json`);
  const readLegacy = async (kind: "notes" | "folders", email: string): Promise<any[]> => {
    try {
      return JSON.parse(await fs.promises.readFile(legacyFile(kind, email), "utf-8"));
    } catch (e: any) {
      if (e?.code !== "ENOENT") log.error(`legacy ${kind} read failed`, { error: e });
      return [];
    }
  };
  const writeLegacy = async (kind: "notes" | "folders", email: string, rows: unknown[]) => {
    const f = legacyFile(kind, email);
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(rows), "utf-8");
    await fs.promises.rename(tmp, f);
  };

  const legacyRoutes = (kind: "notes" | "folders") => {
    app.get(`/api/${kind}`, async (req, res) => {
      const email = getUserEmail(req);
      try {
        const store = legacyPg();
        const rows = store ? await timed("store", () => store.list(kind, email)) : await readLegacy(kind, email);
        res.json({ [kind]: rows });
      } catch (err) {
        fail(res, `Failed to fetch ${kind}`)(err);
      }
    });

    app.post(`/api/${kind}`, async (req, res) => {
      const email = getUserEmail(req);
      const rows = req.body?.[kind];
      if (!Array.isArray(rows)) return res.status(400).json({ error: `Invalid ${kind} data` });
      const incomingIds = rows.map((n: any) => n?.id).filter((i: unknown): i is string => typeof i === "string");
      try {
        // Safety net: this endpoint replaces the whole set, so refuse wholesale deletions.
        // On Postgres the guard is re-checked inside the replace transaction (DestructiveSyncError).
        const store = legacyPg();
        if (store) {
          await timed("store", () => store.replace(kind, email, rows));
        } else {
          const existingIds = (await readLegacy(kind, email)).map((n: any) => n.id);
          if (isDestructiveSync(existingIds, incomingIds)) throw new DestructiveSyncError();
          await writeLegacy(kind, email, rows);
        }
        res.json({ success: true, count: rows.length });
      } catch (err) {
        if (err instanceof DestructiveSyncError) {
          return res.status(409).json({ error: `Refusing destructive sync: payload would delete most or all stored ${kind}.` });
        }
        fail(res, `Failed to save ${kind}`)(err);
      }
    });
  };
  legacyRoutes("notes");
  legacyRoutes("folders");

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
  app.use("/api/v1/ask", platform.aiGuard);
  app.use("/api/v1", createPublicApiRouter({ ...publicApiDeps, publicOrigin: env.AURA_PUBLIC_ORIGIN || undefined }));
  app.use("/api/mcp", createMcpRouter({
    ...publicApiDeps,
    allowedOrigins: (env.AURA_MCP_ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  }));

  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "online",
      database: db.mode() === "postgres" ? "postgres" : db.mode() === "file" ? "json_file" : db.mode(),
      geminiStatus: !!env.GEMINI_API_KEY,
      nodeEnv: env.NODE_ENV || "development",
      uptime: process.uptime(),
      memoryUsage: process.memoryUsage(),
      timestamp: Date.now(),
    });
  });

  // ── Gemini (legacy single-action endpoint + agent planner). SDK is imported on first use. ──
  let defaultGenAi: Promise<any> | null = null;
  const genAi = async (userKey?: unknown): Promise<any | null> => {
    const key = typeof userKey === "string" && userKey.trim() ? userKey.trim() : null;
    if (key) return new (await import("@google/genai")).GoogleGenAI({ apiKey: key });
    if (!env.GEMINI_API_KEY) return null;
    defaultGenAi ??= import("@google/genai").then(({ GoogleGenAI }) => new GoogleGenAI({ apiKey: env.GEMINI_API_KEY! }));
    return defaultGenAi;
  };

  const SYSTEM = "You are a highly sophisticated, minimalist AI writing assistant built into Aura Next (an enterprise productivity app). Provide clear, beautiful markdown outputs. Avoid fluff, unnecessary warnings, or repeating yourself. Keep answers crisp and highly structured.";
  const PROMPTS: Record<string, (c: string, lang?: string, q?: string) => string> = {
    summarize: (c) => `Analyze the following note and provide an elegant, high-level summary with a bulleted list of 3-5 key take-aways. Under the takeaways, include a 1-sentence TL;DR.\n\nNote Content:\n"""\n${c}\n"""`,
    rewrite: (c) => `Rewrite the following note to make it look professional, polished, and ready for an executive-level enterprise audience. Maintain all original facts but greatly improve style, professional terminology, and structure. Return only the rewritten note in elegant markdown format.\n\nOriginal Note:\n"""\n${c}\n"""`,
    improve: (c) => `Proofread and improve the following writing. Correct spelling, grammar, and phrasing errors, and refine the prose for clarity and maximum impact. Highlight any major structural changes. Return only the improved markdown text.\n\nOriginal Writing:\n"""\n${c}\n"""`,
    translate: (c, lang) => `Translate the following note content elegantly into the language: "${lang || "Spanish"}". Maintain all original markdown headers, list formatting, checklist items, and tables perfectly. Return only the translated markdown.\n\nContent:\n"""\n${c}\n"""`,
    "action-items": (c) => `Analyze the note content and extract a clean list of actionable items or tasks. Formulate each task clearly with a markdown checklist style (e.g. - [ ] Task name). Group them if appropriate.\n\nNote Content:\n"""\n${c}\n"""`,
    "meeting-summary": (c) => `Structure the following raw notes into structured, professional Meeting Minutes. Ensure it has sections for: Title, Date, Attendees, Discussion Points, Key Decisions, and Action Items. Format with clean, elegant markdown headers and lists.\n\nRaw Notes:\n"""\n${c}\n"""`,
    checklist: (c) => `Generate a step-by-step launch or progress checklist for the topic/subject specified in this note. Be highly comprehensive, practical, and split into clear project phases.\n\nNote/Subject:\n"""\n${c}\n"""`,
    tags: (c) => `Analyze the note content below and suggest 3 to 5 smart, highly relevant tags. Return your answer as a JSON array of strings ONLY. No markdown wrappers, just raw JSON. Example: ["Product", "Strategy", "Q3"].\n\nNote Content:\n"""\n${c}\n"""`,
    folders: (c) => `Analyze the note content and suggest a single, highly appropriate folder category name for it (e.g. "Finance", "Personal", "Strategy", "Development"). Return your answer as a JSON object of format {"suggestedFolder": "CategoryName"} ONLY. No markdown wrappers.\n\nNote Content:\n"""\n${c}\n"""`,
    chat: (c, _l, q) => `The user has a question/query: "${q || "Help me organize this"}"\n\nHere is the current active note content for context:\n"""\n${c || "(Empty Note)"}\n"""\n\nAnswer the user query concisely, helpfully, and with elegant markdown in the context of their note.`,
  };

  app.post("/api/ai/action", async (req, res) => {
    const { action, content, language, userQuery } = req.body ?? {};
    const build = PROMPTS[action];
    if (!build) return res.status(400).json({ error: `Unsupported AI action: ${action}` });
    if (!content && action !== "chat") return res.status(400).json({ error: "Content is required for AI actions." });
    try {
      const ai = await genAi(req.headers["x-gemini-api-key"]);
      if (!ai) return res.status(503).json({ error: "No AI provider is configured on this server.", code: "AI_UNAVAILABLE" });
      const response: any = await timed<any>("ai", () => ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: build(content, language, userQuery),
        config: {
          systemInstruction: action === "action-items" ? SYSTEM + " Focus strictly on extracting checklist items and assignable actions." : SYSTEM,
          temperature: 0.2,
          ...(action === "tags" || action === "folders" ? { responseMimeType: "application/json" } : {}),
        },
      }));
      res.locals.meterTokens?.(response.usageMetadata?.promptTokenCount ?? 0, response.usageMetadata?.candidatesTokenCount ?? 0);
      res.json({ result: response.text });
    } catch (error) {
      captureException(error, "gemini action failed", log);
      res.status(502).json({ error: "The AI provider request failed.", code: "AI_UPSTREAM_ERROR" });
    }
  });

  // ── Agent run audit records: per user, persisted in the platform store (Postgres aura_docs "agent_runs"). ──
  // Per-user workflows + run history (behind /api auth). Clients fall back to local-only when this is absent.
  app.use("/api/flows", createFlowsRouter({ dataDir: path.join(o.dataDir, "platform"), pg }));
  app.use("/api/integrations", integrations.router);

  const agentRuns = createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })<{
    ownerEmail: string; orgId: string | null; runId: string; createdAt: number; run: Record<string, unknown>;
  }>("agent_runs");
  const MAX_RUNS_PER_USER = 100;

  app.get("/api/agents/runs", async (req, res) => {
    const email = getUserEmail(req);
    const orgId = typeof req.query.orgId === "string" ? req.query.orgId : undefined;
    try {
      const rows = await timed("store", () => agentRuns.all({ ownerEmail: email }));
      const runs = rows
        .map((r) => r.value)
        .filter((v) => !orgId || !v.orgId || v.orgId === orgId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map((v) => v.run);
      res.json({ runs });
    } catch (err) {
      fail(res, "Failed to list agent runs")(err);
    }
  });

  app.post("/api/agents/runs", async (req, res) => {
    const run = req.body?.run;
    if (!run || typeof run !== "object" || typeof run.id !== "string" || !run.id || run.id.length > 128) {
      return res.status(400).json({ error: "Valid agent run payload required" });
    }
    const email = getUserEmail(req);
    try {
      const key = `${email}:${run.id}`;
      await agentRuns.update(key, (cur) => ({
        ownerEmail: email, orgId: typeof run.orgId === "string" ? run.orgId : null, runId: run.id, createdAt: cur?.createdAt ?? Date.now(), run,
      }));
      const mine = await agentRuns.all({ ownerEmail: email });
      if (mine.length > MAX_RUNS_PER_USER) {
        const old = mine.sort((a, b) => b.value.createdAt - a.value.createdAt).slice(MAX_RUNS_PER_USER);
        await Promise.all(old.map((r) => agentRuns.remove(r.id)));
      }
      res.json({ success: true, run });
    } catch (err) {
      fail(res, "Failed to save agent run")(err);
    }
  });

  // Gemini multi-step agent planner. Without a provider the client is told to use its local planner.
  app.post("/api/agents/execute", async (req, res) => {
    const { agent, goal, activeNote, workspaceNotesSample, userApiKey } = req.body ?? {};
    let ai: any;
    try {
      ai = await genAi(userApiKey);
    } catch {
      ai = null;
    }
    if (!ai) return res.json({ fallback: true, reason: "No Gemini API key configured; using client-side deterministic agent planner." });
    try {
      const tools = agent?.allowedTools || ["search_workspace", "create_note", "update_note", "organize_folders_tags", "extract_tasks_and_reminders", "compliance_dlp_scan"];
      const systemPrompt = `${agent?.systemPrompt || "You are an enterprise autonomous agent in Aura Next."}\n\nYou have access to these tools: ${tools.join(", ")}.\nReturn a JSON object with:\n- "thoughts": array of strings (your step-by-step reasoning)\n- "toolCalls": array of objects with { "toolName": string, "rationale": string, "arguments": object }\n- "finalSummary": markdown string summarizing the findings and actions taken.`;
      const contextSummary = (Array.isArray(workspaceNotesSample) ? workspaceNotesSample : [])
        .slice(0, 8)
        .map((n: any) => `- [${n.id}] "${n.title}" (Folder: ${n.folder}, Tags: ${(n.tags || []).join(", ")}): ${(n.content || "").slice(0, 220)}`)
        .join("\n");
      const prompt = `User Goal: "${goal || "Execute primary agent objective"}"\n\nActive Note: ${activeNote ? `[${activeNote.id}] "${activeNote.title}"\n${(activeNote.content || "").slice(0, 800)}` : "None"}\n\nWorkspace Notes Context:\n${contextSummary}`;
      const response: any = await timed<any>("ai", () => ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: prompt,
        config: { systemInstruction: systemPrompt, temperature: 0.2, responseMimeType: "application/json" },
      }));
      res.locals.meterTokens?.(response.usageMetadata?.promptTokenCount ?? 0, response.usageMetadata?.candidatesTokenCount ?? 0);
      res.json({ fallback: false, plan: JSON.parse(response.text || "{}") });
    } catch (err) {
      log.warn("agent planner failed, client falls back", { err: (err as Error)?.message });
      res.json({ fallback: true, reason: "Gemini call failed; falling back to client-side deterministic execution." });
    }
  });

  // ── Provider-agnostic AI API (/api/ai/chat|complete|embed|models). Built on first request. ──
  let aiRouter: Promise<Router> | null = null;
  const buildAiRouter = async (): Promise<Router> => {
    const providers: AiProvider[] = [];
    if (env.AURA_LLM_BASE_URL) {
      const { OpenAiCompatibleProvider } = await import("../src/ai/adapters/openaiCompatible");
      providers.push(new OpenAiCompatibleProvider({
        id: "self-host", baseUrl: env.AURA_LLM_BASE_URL, apiKey: env.AURA_LLM_API_KEY, locality: "self-host",
        defaultModel: env.AURA_LLM_MODEL, defaultEmbeddingModel: env.AURA_EMBED_MODEL,
      }) as AiProvider);
    }
    if (env.GEMINI_API_KEY) {
      const { GeminiProvider } = await import("../src/ai/adapters/gemini");
      providers.push(new GeminiProvider({ apiKey: env.GEMINI_API_KEY }) as AiProvider);
    }
    return createAiRouter({
      router: new AiRouter({ providers }),
      // Strictest of AURA_AI_POLICY and the per-org policies. Client input is ignored.
      resolvePolicy: (email) => platform.resolvePolicy(email),
      meter: platform.aiMeter,
    });
  };
  app.use("/api/ai", (req: Request, res: Response, next: NextFunction) => {
    aiRouter ??= buildAiRouter().catch((e) => {
      aiRouter = null;
      throw e;
    });
    aiRouter.then((r) => r(req, res, next), next);
  });

  /** Long-lived Node host only: static dist hosting with cache headers (call after all API routes). */
  const mountStatic = (distPath: string) => serveDist(app, distPath);

  /** Long-lived Node host only: attach the realtime collaboration WebSocket host. Imports ws/yjs lazily. */
  async function startCollab(server: Server) {
    await db.ready(); // choose the doc store once, after we know whether Postgres is up
    const [{ attachCollabServer }, { FileDocStore, PgDocStore }] = await Promise.all([import("./collab/server"), import("./collab/docStore")]);
    const origins = (env.COLLAB_ALLOWED_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!origins.length && o.production) log.warn("COLLAB_ALLOWED_ORIGINS is not set: any Origin may open a collab socket (auth is still required)");
    const sql = db.sql();
    return attachCollabServer(server, {
      store: sql
        ? new PgDocStore(sql)
        : new FileDocStore(env.COLLAB_DATA_DIR || path.join(process.cwd(), ".collab-data")),
      access: platform.accessChecker,
      // Live edits are written back to the owner's note (debounced; never from an empty/unseeded room).
      persist: {
        onPersist: (await import("./collab/writeback")).createNoteWriteback({ grants: platform.grants, notes: v2Store, log: (m, meta) => log.warn(m, meta) }),
        debounceMs: 5000,
      },
      allowedOrigins: origins.length ? origins : undefined,
      log: (event, meta) => log.warn("collab", { event, ...(meta && typeof meta === "object" ? meta : { meta }) }),
    });
  }

  /** Must be called after mountStatic (if any): JSON 404 for unknown /api routes + JSON error handler. */
  const finalize = () => {
    app.use(["/api", "/scim"], (_req, res) => void res.status(404).json({ error: "not_found" }));
    app.use(jsonErrorHandler(log));
  };

  return { app, platform, startCollab, mountStatic, finalize };
}
