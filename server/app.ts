import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Server } from "node:http";
import express, { type NextFunction, type Request, type RequestHandler, type Response, type Router } from "express";
import helmet from "helmet";
import { requireAuth, getUserEmail, readAuthConfig, type AuthConfig } from "./auth";
import { requireOrgRole, ANY_MEMBER, ORG_ADMINS, BILLING } from "./orgAccess";
import { FileNoteStore, createMongoNoteStore, type NoteStore } from "./noteStore";
import { createSyncRouter } from "./syncRoutes";
import { isDestructiveSync } from "../src/core/sync";
import { createAiRouter } from "./ai/router";
import { AiRouter } from "../src/ai/router";
import type { AiPolicy, AiProvider } from "../src/ai/types";
import { createPlatform } from "./platform";
import { createPreferencesRouter, createPreferencesStore } from "./preferences";
import { createSharedNoteRouter } from "./sharesRoutes";
import { createFlowsRouter } from "./flowsRoutes";
import { parseDefaultPolicy } from "./aiPolicy";
import type { OrgDirectory } from "./tenancy";
import { createCollectionFactory } from "./persist";
import { getTierPermissions } from "../src/lib/tierPermissions";
import type { DbHandle } from "./db";
import { createModels } from "./models";
import { addTiming, captureException, logger as defaultLogger, requestContext, timed, type Logger } from "./observability";
import { apiCachePolicy, compressionMiddleware, jsonErrorHandler, mountBodyParsers, mountRateLimits, serveDist, type RateLimitOptions } from "./httpPerf";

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
  /** File-backend root (dev only; production requires MongoDB). */
  dataDir: string;
  /** Directory of the legacy per-user JSON files for /api/notes and /api/folders in dev. */
  legacyDir?: string;
  authConfig?: () => AuthConfig;
  env?: NodeJS.ProcessEnv;
  log?: Logger;
  accessLog?: boolean;
  rateLimit?: RateLimitOptions;
  /** Override the caller's org list (tests); defaults to the Mongo membership + org records. */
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
  const m = createModels(db.mongoose);
  const app = express();

  app.set("trust proxy", 1);
  app.set("etag", "weak"); // JSON GETs get an ETag; Express answers 304 on If-None-Match (req.fresh)
  app.disable("x-powered-by");

  app.use(requestContext(log, { accessLog: o.accessLog ?? true }));
  app.use(compressionMiddleware());
  // CSP is left to the hosting layer for now; other helmet defaults apply.
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(["/api", "/scim"], apiCachePolicy);
  mountBodyParsers(app);
  mountRateLimits(app, { serverless: o.serverless, log, ...o.rateLimit });

  // Cold start on serverless: hold API requests until the (cached) Mongo connect attempt settled, so the
  // first requests never fall through to the file backend. Resolved promise => no cost when warm.
  const waitForDb: RequestHandler = (req, res, next) => {
    if (req.path === "/health") return next();
    const t = performance.now();
    db.ready().then(() => {
      addTiming("db-connect", performance.now() - t);
      if (db.mode() === "unavailable") return void res.status(503).json({ error: "storage_unavailable", detail: "MongoDB is not configured or unreachable" });
      next();
    }, next);
  };
  app.use(["/api", "/scim"], waitForDb);

  // Authentication: everything under /api except the health probe requires a verified identity.
  const authMiddleware = requireAuth(o.authConfig ?? readAuthConfig);
  app.use("/api", (req, res, next) => {
    if (req.path === "/health") return next();
    const t = performance.now();
    void authMiddleware(req, res, (err?: unknown) => {
      addTiming("auth", performance.now() - t);
      next(err as any);
    });
  });

  // ── Org authorisation + platform services ─────────────────────────────────
  const orgDeps = {
    getRole: async (orgId: string, email: string) => {
      const mem: any = await m.OrgMember.findOne({ orgId, email: email.toLowerCase() }).lean();
      return mem ? mem.orgRole : null;
    },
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
      const ms: any[] = await m.OrgMember.find({ email }).lean();
      if (!ms.length) return [];
      const orgs: any[] = await m.Org.find({ id: { $in: ms.map((x) => x.orgId) } }, { id: 1, tier: 1 }).lean();
      const tierOf = new Map(orgs.map((x) => [x.id, x.tier]));
      return ms.filter((x) => tierOf.has(x.orgId)).map((x) => ({ orgId: x.orgId, tier: tierOfOrg(tierOf.get(x.orgId)), role: x.orgRole }));
    },
    orgTier: async (orgId) => {
      const x: any = await m.Org.findOne({ id: orgId }, { tier: 1 }).lean();
      return x ? tierOfOrg(x.tier) : null;
    },
    memberEmails: async (orgId) => ((await m.OrgMember.find({ orgId }, { email: 1 }).lean()) as any[]).map((x) => String(x.email).toLowerCase()),
    removeMember: async (orgId, email) => {
      // Owners are immutable here, same rule as DELETE /api/org/:orgId/member/:memberId.
      const r: any = await m.OrgMember.deleteOne({ orgId, email, isOwner: { $ne: true } });
      return (r?.deletedCount ?? 0) > 0;
    },
  };
  const defaultAiPolicy: AiPolicy = parseDefaultPolicy(env.AURA_AI_POLICY);
  const mongoColl = (name: string) => (db.active() ? (db.mongoose.connection.collection(`aura_${name}`) as any) : null);
  const platform = createPlatform({
    dataDir: path.join(o.dataDir, "platform"),
    mongo: mongoColl,
    production: o.production,
    orgs: orgDirectory,
    shareSecret: env.SHARE_LINK_SECRET,
    defaultAiPolicy,
    scimBaseUrl: env.SCIM_BASE_URL || undefined,
    audit: (orgId, email, action, resource, meta) => {
      if (db.active() && orgId) {
        m.AuditLog.create({ id: `audit-${crypto.randomUUID()}`, orgId, userEmail: email, action, resource, metadata: meta }).catch(() => undefined);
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
    store: createPreferencesStore({ dataDir: path.join(o.dataDir, "platform"), mongo: mongoColl }),
  }));

  // GET /api/me/orgs: the caller's memberships, straight from the membership store (no inference from /api/usage).
  const listMyOrgs = o.myOrgs ?? (async (email: string): Promise<MyOrg[]> => {
    const ms: any[] = await m.OrgMember.find({ email: email.toLowerCase() }, { orgId: 1, orgRole: 1 }).lean();
    if (!ms.length) return [];
    const orgs: any[] = await m.Org.find({ id: { $in: ms.map((x) => x.orgId) } }, { id: 1, name: 1, tier: 1 }).lean();
    const byId = new Map(orgs.map((x) => [x.id, x]));
    return ms
      .filter((x) => byId.has(x.orgId))
      .map((x) => ({ id: x.orgId, name: String(byId.get(x.orgId).name), role: x.orgRole, tier: tierOfOrg(byId.get(x.orgId).tier) as MyOrg["tier"] }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
  app.get("/api/me/orgs", async (req, res) => {
    const email = getUserEmail(req);
    if (!email) return res.status(401).json({ error: "Authentication required" });
    if (!o.myOrgs && !db.active()) return res.status(503).json({ error: "org_store_unavailable", detail: "Organizations require MongoDB (set MONGODB_URI)" });
    try {
      res.json({ orgs: await timed("store", () => listMyOrgs(email)) });
    } catch (err) {
      fail(res, "Failed to list organizations")(err);
    }
  });

  // ── Org admin API (MongoDB only: there is no file-backed org directory) ───
  const orgDb: RequestHandler = (_req, res, next) =>
    db.active() ? next() : void res.status(503).json({ error: "org_store_unavailable", detail: "Organizations require MongoDB (set MONGODB_URI)" });

  app.get("/api/org/:orgId", orgDb, asMember, (req, res) => {
    m.Org.findOne({ id: req.params.orgId }).lean()
      .then((org: any) => (org ? res.json({ org }) : res.status(404).json({ error: "Org not found" })))
      .catch(fail(res, "Failed to fetch org"));
  });

  app.post("/api/org", orgDb, async (req, res) => {
    const { name, domain, tier } = req.body ?? {};
    const ownerEmail = getUserEmail(req); // identity comes from the token, never the body
    if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ error: "Valid org name required" });
    const id = `org-${crypto.randomUUID()}`;
    const safeTier = ["personal", "team"].includes(tier) ? tier : "team"; // enterprise is granted via billing, not self-service
    try {
      const org = new m.Org({ id, name: name.trim(), domain, tier: safeTier, ownerId: ownerEmail, ownerEmail });
      await org.save();
      await new m.OrgMember({ id: `member-${crypto.randomUUID()}`, orgId: id, email: ownerEmail, orgRole: "OrgOwner", isOwner: true }).save();
      return res.status(201).json({ org: org.toObject() });
    } catch (err) {
      fail(res, "Failed to create org")(err);
    }
  });

  app.get("/api/org/:orgId/members", orgDb, asMember, (req, res) => {
    m.OrgMember.find({ orgId: req.params.orgId }).lean().then((members: any[]) => res.json({ members }), fail(res, "Failed to fetch members"));
  });

  app.post("/api/org/:orgId/invite", orgDb, asAdmin, async (req, res) => {
    const { orgId } = req.params;
    const { emails, role } = req.body ?? {};
    if (!Array.isArray(emails) || emails.length === 0 || emails.length > 100 || !emails.every((e: unknown) => typeof e === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) {
      return res.status(400).json({ error: "emails must be a list of 1-100 valid addresses" });
    }
    const inviteRole = ["OrgAdmin", "BillingAdmin", "DeptLead", "Member"].includes(role) ? role : "Member"; // admins may not mint owners
    try {
      const created = await Promise.all(
        (emails as string[]).map(async (email) => {
          const mem = new m.OrgMember({ id: `member-${crypto.randomUUID()}`, orgId, email: email.toLowerCase(), orgRole: inviteRole });
          await mem.save();
          return mem.toObject();
        }),
      );
      return res.status(201).json({ invited: created });
    } catch (err) {
      fail(res, "Failed to invite members")(err);
    }
  });

  app.patch("/api/org/:orgId/member/:memberId/role", orgDb, asAdmin, async (req, res) => {
    const { orgId, memberId } = req.params;
    const { role } = req.body ?? {};
    if (!["OrgAdmin", "BillingAdmin", "DeptLead", "Member"].includes(role)) return res.status(400).json({ error: "Invalid role" });
    try {
      // Owners are immutable here; ownership transfer needs its own flow.
      const r: any = await m.OrgMember.updateOne({ orgId, id: memberId, isOwner: { $ne: true } }, { $set: { orgRole: role } });
      if (!r?.matchedCount) return res.status(404).json({ error: "Member not found" });
      return res.json({ success: true, memberId, role });
    } catch (err) {
      fail(res, "Failed to update member role")(err);
    }
  });

  app.delete("/api/org/:orgId/member/:memberId", orgDb, asAdmin, async (req, res) => {
    try {
      const r: any = await m.OrgMember.deleteOne({ orgId: req.params.orgId, id: req.params.memberId, isOwner: { $ne: true } });
      if (!r?.deletedCount) return res.status(404).json({ error: "Member not found" });
      return res.json({ success: true });
    } catch (err) {
      fail(res, "Failed to remove member")(err);
    }
  });

  app.get("/api/org/:orgId/departments", orgDb, asMember, (req, res) => {
    m.Dept.find({ orgId: req.params.orgId }).lean().then((departments: any[]) => res.json({ departments }), fail(res, "Failed to fetch departments"));
  });

  app.post("/api/org/:orgId/departments", orgDb, asAdmin, async (req, res) => {
    const { name, icon, color, leadEmail } = req.body ?? {};
    if (typeof name !== "string" || !name.trim() || name.length > 120) return res.status(400).json({ error: "Valid department name required" });
    try {
      const dept = new m.Dept({ id: `dept-${crypto.randomUUID()}`, orgId: req.params.orgId, name: name.trim(), icon: icon || "🏢", color: color || "#6366f1", leadEmail });
      await dept.save();
      return res.status(201).json({ department: dept.toObject() });
    } catch (err) {
      fail(res, "Failed to create department")(err);
    }
  });

  app.get("/api/org/:orgId/audit-logs", orgDb, asAdmin, async (req, res) => {
    const page = Math.max(1, parseInt((req.query.page as string) || "1") || 1);
    const limit = Math.min(200, Math.max(1, parseInt((req.query.limit as string) || "50") || 50));
    const severity = req.query.severity;
    const filter: Record<string, unknown> = { orgId: req.params.orgId };
    if (typeof severity === "string" && ["info", "warning", "critical"].includes(severity)) filter.severity = severity;
    try {
      const [logs, total] = await Promise.all([
        m.AuditLog.find(filter).sort({ timestamp: -1 }).skip((page - 1) * limit).limit(limit).lean(),
        m.AuditLog.countDocuments(filter),
      ]);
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
      const [org, usedSeats]: [any, number] = await Promise.all([
        m.Org.findOne({ id: req.params.orgId }).lean(),
        m.OrgMember.countDocuments({ orgId: req.params.orgId }),
      ]);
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

  // ── Per-note sync API (v2): Mongo when connected, otherwise (dev) atomic per-user files ──
  const fileNoteStore = o.production ? null : new FileNoteStore(o.dataDir);
  const mongoNoteStore = createMongoNoteStore(db.mongoose);
  const pick = () => (db.active() || !fileNoteStore ? mongoNoteStore : fileNoteStore);
  const v2Store: NoteStore = {
    changes: (...a) => timed("store", () => pick().changes(...a)),
    put: (...a) => timed("store", () => pick().put(...a)),
    remove: (...a) => timed("store", () => pick().remove(...a)),
  };
  // withOwnerRegistration records a note's owner on first PUT (the root of share/collab authorisation).
  app.use("/api/v2", createSyncRouter(platform.withOwnerRegistration(v2Store)));
  // Grantee access to shared notes: GET /api/v2/shares/note/:key/content, POST /api/v2/shares/with-me/leave.
  app.use("/api/v2/shares", createSharedNoteRouter({ grants: platform.grants, access: platform.accessChecker, notes: v2Store }));

  // ── Legacy whole-set REST (folders still use it). Dev without Mongo: per-user JSON files. ──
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

  const legacyRoutes = (kind: "notes" | "folders", Model: any) => {
    app.get(`/api/${kind}`, async (req, res) => {
      const email = getUserEmail(req);
      try {
        const rows = db.active() ? await timed("store", () => Model.find({ userEmail: email }, { _id: 0, __v: 0, userEmail: 0 }).lean()) : await readLegacy(kind, email);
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
        const existingIds: string[] = db.active()
          ? await Model.find({ userEmail: email }).distinct("id")
          : (await readLegacy(kind, email)).map((n: any) => n.id);
        if (isDestructiveSync(existingIds, incomingIds)) {
          return res.status(409).json({ error: `Refusing destructive sync: payload would delete most or all stored ${kind}.` });
        }
        if (db.active()) {
          await timed("store", async () => {
            await Model.deleteMany({ userEmail: email, id: { $nin: incomingIds } });
            if (rows.length) {
              await Model.bulkWrite(rows.map((row: any) => ({
                updateOne: { filter: { userEmail: email, id: row.id }, update: { $set: { ...row, userEmail: email } }, upsert: true },
              })), { ordered: false });
            }
          });
        } else {
          await writeLegacy(kind, email, rows);
        }
        res.json({ success: true, count: rows.length });
      } catch (err) {
        fail(res, `Failed to save ${kind}`)(err);
      }
    });
  };
  legacyRoutes("notes", m.Note);
  legacyRoutes("folders", m.Folder);

  app.get("/api/health", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: "online",
      database: db.mode() === "mongodb" ? "mongodb" : db.mode() === "file" ? "json_file" : db.mode(),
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

  // ── Agent run audit records: per user, persisted in the platform store (Mongo aura_agent_runs). ──
  // Per-user workflows + run history (behind /api auth). Clients fall back to local-only when this is absent.
  app.use("/api/flows", createFlowsRouter({ dataDir: path.join(o.dataDir, "platform"), mongo: mongoColl }));

  const agentRuns = createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), mongo: mongoColl })<{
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
    await db.ready(); // choose the doc store once, after we know whether MongoDB is up
    const [{ attachCollabServer }, { FileDocStore, MongoDocStore }] = await Promise.all([import("./collab/server"), import("./collab/docStore")]);
    const origins = (env.COLLAB_ALLOWED_ORIGINS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (!origins.length && o.production) log.warn("COLLAB_ALLOWED_ORIGINS is not set: any Origin may open a collab socket (auth is still required)");
    return attachCollabServer(server, {
      store: db.active()
        ? new MongoDocStore(db.mongoose.connection.collection("aura_collab_updates") as any)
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
