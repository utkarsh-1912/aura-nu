/**
 * Integrations HTTP API.
 *
 * Authenticated (mount at /api/integrations, behind requireAuth):
 *   GET    /                                   -> IntegrationsOverview (connectors + status, my connections)
 *   POST   /connections                        { connectorId, label?, credentials?, config?, orgId? } -> 201 { connection, reveal? }
 *   GET    /connections/:id                    -> { connection }
 *   PATCH  /connections/:id                    { label?, config? } -> { connection }
 *   DELETE /connections/:id                    -> { ok, revoked }
 *   POST   /connections/:id/test               -> { ok, message }
 *   POST   /connections/:id/rotate             -> { connection, reveal }      (signing secret / feed URL)
 *   POST   /connections/:id/actions/:action    { args } [Idempotency-Key] -> ActionResult
 *   GET    /connections/:id/activity           -> { activity }
 *   PUT    /connections/:id/calendar-items     { items } -> { ok, count }   (calendar feed)
 *   GET    /events?after=<ms>                  -> { events, cursor }         (incoming webhook events)
 *   GET    /calendar/upcoming?hours=24         -> UpcomingCalendar           (Google Calendar + Microsoft 365, merged)
 *   POST   /oauth/:connectorId/start           { label?, config?, orgId? } -> { authorizeUrl }
 *
 * Public (mount at /hooks/integrations BEFORE the JSON body parser, so signatures are checked on raw bytes):
 *   POST   /in/:connectionId                   signed incoming webhook -> 202
 *   GET    /ics/:token.ics                     calendar feed
 *   GET    /oauth/callback                     OAuth redirect target
 */
import express, { Router, type Request, type Response } from "express";
import { getUserEmail } from "../auth";
import type { ActionResult, CalendarEvent, CalendarSourceStatus, ConnectionInfo, IntegrationsOverview, RevealOnce, UpcomingCalendar } from "../../src/features/integrations/types";
import { buildIcs, sanitizeItems } from "./connectors/ics";
import { SIGNATURE_HEADER, SecretsUnavailableError, createSecretBox, randomToken, redact, safeEqual, secretValues, sha256Hex, verifySignature, type SecretBox } from "./crypto";
import { HttpError, SsrfError, createHttpClient, type HttpClient, type Resolver } from "./http";
import { STATE_TTL_MS, buildAuthorizeUrl, exchangeCode, refreshTokens, revokeToken } from "./oauth";
import { CONNECTORS, describeConnector, getConnector, missingEnv } from "./registry";
import { IDEM_TTL_MS, RateLimiter, createIntegrationStore, type ConnectionDoc, type IntegrationStore } from "./store";
import { DEFAULT_ENDPOINTS, IntegrationError, type ConnectorContext, type ConnectorDef, type Endpoints, type ResolvedConnection, type Secrets } from "./types";
import type { SqlClient } from "../pg";

export interface IntegrationsDeps {
  dataDir?: string;
  pg?: () => SqlClient | null;
  memory?: boolean;
  store?: IntegrationStore;
  env?: Record<string, string | undefined>;
  production?: boolean;
  /** Org role of a user (null = not a member). Enables org-scoped connections. */
  orgRole?: (orgId: string, email: string) => Promise<string | null>;
  /** Org ids the user belongs to (to list org connections). */
  orgsOf?: (email: string) => Promise<string[]>;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
  now?: () => number;
  /** Tests: inject an HTTP client / endpoints / resolver. */
  http?: HttpClient;
  endpoints?: Partial<Endpoints>;
  resolver?: Resolver;
  /** Dev/tests only (ignored in production): allow private addresses and http. Default: INTEGRATIONS_ALLOW_PRIVATE_NETWORK=1. */
  allowPrivate?: boolean;
  /** Tests only: skip provider host allow-lists for webhook URLs. */
  strictHosts?: boolean;
  /** Where the public router is mounted. */
  publicBasePath?: string;
  /** Client route of the Integrations page (OAuth redirects land there). */
  pagePath?: string;
}

const ID_RE = /^conn_[A-Za-z0-9_-]{8,40}$/;
const ORG_ADMIN_ROLES = new Set(["OrgOwner", "OrgAdmin"]);
const MAX_CONNECTIONS_PER_USER = 50;
const LIMITS = { action: 30, test: 10, incoming: 60, feed: 60, oauthStart: 20, connect: 20, calendar: 20 };
/** Connectors whose list_events feeds GET /calendar/upcoming. */
export const CALENDAR_CONNECTOR_IDS = ["google_calendar", "microsoft365"] as const;
/** Upcoming events are cached per connection and window, so the page and the trigger pump share one provider call. */
const CALENDAR_CACHE_MS = 60_000;
const MAX_MERGED_EVENTS = 200;
const eventStartMs = (e: CalendarEvent) => Date.parse(e.allDay ? `${e.start}T00:00:00Z` : e.start);
const eventEndMs = (e: CalendarEvent) => Date.parse(e.allDay ? `${e.end}T00:00:00Z` : e.end);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strMap = (v: unknown, max = 50): Record<string, string> => {
  if (!isObj(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v).slice(0, max)) if (/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k) && (typeof x === "string" || typeof x === "number")) out[k] = String(x).slice(0, 5000);
  return out;
};

export function createIntegrationsRouter(deps: IntegrationsDeps = {}) {
  const env = deps.env ?? process.env;
  const production = deps.production ?? env.NODE_ENV === "production";
  const now = deps.now ?? Date.now;
  const allowPrivate = !production && (deps.allowPrivate ?? env.INTEGRATIONS_ALLOW_PRIVATE_NETWORK === "1");
  const store = deps.store ?? createIntegrationStore({ dataDir: deps.dataDir, pg: deps.pg, memory: deps.memory, now });
  const box: SecretBox = createSecretBox(env);
  const http = deps.http ?? createHttpClient({ allowPrivate, allowInsecure: allowPrivate, resolver: deps.resolver });
  const endpoints: Endpoints = { ...DEFAULT_ENDPOINTS, ...deps.endpoints };
  const limiter = new RateLimiter(now);
  const log = deps.log ?? ((msg, meta) => console.warn(JSON.stringify({ level: "warn", msg, ...meta })));
  const basePath = deps.publicBasePath ?? "/hooks/integrations";
  const pagePath = deps.pagePath ?? "/integrations";
  const publicUrl = (env.AURA_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  const publicUrlOk = /^https:\/\/[^/\s]+$/.test(publicUrl) || (!production && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicUrl));
  const redirectUri = `${publicUrl}${basePath}/oauth/callback`;
  if (!box.available) log("integrations: INTEGRATIONS_ENCRYPTION_KEY is not set; connectors that store credentials are disabled");

  const ctxFor = (extra: Partial<ConnectorContext> = {}): ConnectorContext => ({
    http, env, now, endpoints, allowPrivate, strictHosts: deps.strictHosts ?? true, resolver: deps.resolver, ...extra,
  });

  // ── access ──────────────────────────────────────────────────────────────
  async function roleIn(orgId: string | null, email: string) {
    if (!orgId || !deps.orgRole) return null;
    return deps.orgRole(orgId, email).catch(() => null);
  }
  async function canUse(doc: ConnectionDoc, email: string) {
    return doc.ownerEmail === email || (!!doc.orgId && !!(await roleIn(doc.orgId, email)));
  }
  async function canManage(doc: ConnectionDoc, email: string) {
    if (doc.ownerEmail === email) return true;
    const r = await roleIn(doc.orgId, email);
    return !!r && ORG_ADMIN_ROLES.has(r);
  }
  async function load(id: string, email: string): Promise<ConnectionDoc | null> {
    if (!ID_RE.test(id)) return null;
    const doc = await store.connections.get(id);
    return doc && (await canUse(doc, email)) ? doc : null;
  }
  async function visible(email: string) {
    const mine = await store.connections.all({ ownerEmail: email });
    const orgIds = deps.orgsOf ? await deps.orgsOf(email).catch(() => []) : [];
    const org = orgIds.length ? await store.connections.all({ orgId: { $in: orgIds } }) : [];
    const seen = new Set<string>();
    return [...mine, ...org].filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  }

  function info(id: string, d: ConnectionDoc, manage: boolean): ConnectionInfo {
    const def = getConnector(d.connectorId);
    return {
      id, connectorId: d.connectorId, label: d.label, scope: d.orgId ? "org" : "user", orgId: d.orgId, ownerEmail: d.ownerEmail,
      config: d.config, secretFields: d.secretFields, account: d.account, status: d.status,
      createdAt: d.createdAt, updatedAt: d.updatedAt, lastTest: d.lastTest,
      ...(def?.id === "webhook_in" ? { incomingUrl: `${publicUrlOk ? publicUrl : ""}${basePath}/in/${id}` } : {}),
      canManage: manage,
    };
  }

  // ── secrets / OAuth tokens ──────────────────────────────────────────────
  function openSecrets(id: string, d: ConnectionDoc): Secrets {
    return d.secret ? box.open<Secrets>(d.secret, id) : {};
  }
  function resolved(id: string, d: ConnectionDoc, secrets: Secrets): ResolvedConnection {
    return { id, connectorId: d.connectorId, label: d.label, secrets, config: d.config };
  }
  /** Context with a token getter that refreshes OAuth tokens (and persists them) when they expire within 60 s. */
  function contextFor(id: string, d: ConnectionDoc, def: ConnectorDef, secrets: Secrets): ConnectorContext {
    if (def.auth !== "oauth2") return ctxFor();
    let current = secrets;
    const ctx = ctxFor();
    ctx.accessToken = async () => {
      const exp = Number(current.expiresAt || 0);
      if (!exp || exp - 60_000 > now()) return current.accessToken;
      if (!current.refreshToken) throw new IntegrationError("needs_reauth", `${def.name} access expired; connect again`);
      const t = await refreshTokens(def, ctx, current.refreshToken);
      current = { ...current, accessToken: t.accessToken, refreshToken: t.refreshToken ?? current.refreshToken, expiresAt: String(t.expiresAt ?? "") };
      const sealed = box.seal(current, id);
      await store.connections.update(id, (cur) => (cur ? { ...cur, secret: sealed, status: "active", updatedAt: new Date(now()).toISOString() } : cur));
      await store.log(id, d.ownerEmail, { kind: "refresh", ok: true, message: "Access token refreshed" });
      return current.accessToken;
    };
    return ctx;
  }

  /** Maps any thrown value to {status, code, message}, with secrets removed. */
  function failure(e: unknown, known: string[]): { status: number; code: string; message: string } {
    if (e instanceof IntegrationError) return { status: e.status, code: e.code, message: redact(e.message, known) };
    if (e instanceof SsrfError) return { status: 400, code: "ssrf_blocked", message: redact(e.message, known) };
    if (e instanceof SecretsUnavailableError) return { status: 503, code: e.code, message: e.message };
    if (e instanceof HttpError) return { status: e.code === "timeout" ? 504 : e.code === "bad_url" ? 400 : 502, code: e.code, message: redact(e.message, known) };
    return { status: 502, code: "request_failed", message: redact(String((e as Error)?.message ?? e), known) };
  }

  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => {
    fn(req, res).catch((e) => {
      const f = failure(e, []);
      log("integrations: route failed", { code: f.code, path: req.path });
      if (!res.headersSent) res.status(f.status >= 500 ? f.status : 500).json({ error: f.code });
    });
  };

  // ════════════════════════ authenticated router ═════════════════════════
  const r = Router();
  r.use((req, res, next) => {
    if (!getUserEmail(req)) return void res.status(401).json({ error: "Authentication required" });
    next();
  });

  r.get("/", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const rows = await visible(email);
    const connections = await Promise.all(rows.map(async (x) => info(x.id, x.value, await canManage(x.value, email))));
    const body: IntegrationsOverview = {
      connectors: CONNECTORS.map((c) => describeConnector(c, env, box.available)),
      connections: connections.sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      encryptionConfigured: box.available,
      publicUrlConfigured: publicUrlOk,
    };
    res.json(body);
  }));

  r.post("/connections", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const b = isObj(req.body) ? req.body : {};
    const def = typeof b.connectorId === "string" ? getConnector(b.connectorId) : undefined;
    if (!def) return void res.status(404).json({ error: "unknown_connector" });
    if (def.auth === "oauth2") return void res.status(400).json({ error: "use_oauth", detail: `POST /oauth/${def.id}/start` });
    const missing = missingEnv(def, env, box.available);
    if (missing.length) return void res.status(503).json({ error: "requires_setup", missingEnv: missing });
    if (!limiter.hit(`connect:${email}`, LIMITS.connect)) return void res.status(429).json({ error: "rate_limited" });
    const orgId = typeof b.orgId === "string" && b.orgId ? b.orgId.slice(0, 100) : null;
    if (orgId) {
      if (!deps.orgRole) return void res.status(400).json({ error: "org_scope_unavailable" });
      if (!ORG_ADMIN_ROLES.has((await roleIn(orgId, email)) ?? "")) return void res.status(403).json({ error: "org_admin_required" });
    }
    if ((await store.connections.all({ ownerEmail: email })).length >= MAX_CONNECTIONS_PER_USER) return void res.status(409).json({ error: "connection_limit", limit: MAX_CONNECTIONS_PER_USER });

    const credentials = strMap(b.credentials), config = strMap(b.config);
    const ctx = ctxFor();
    let prepared;
    try {
      prepared = def.prepare ? await def.prepare({ credentials, config }, ctx) : { secrets: {}, config: {}, account: null };
    } catch (e) {
      const f = failure(e, secretValues(credentials));
      return void res.status(f.status === 502 ? 400 : f.status).json({ error: f.code, detail: f.message });
    }
    const id = `conn_${randomToken(12)}`;
    const reveal: RevealOnce = {};
    const secrets: Secrets = { ...prepared.secrets };
    let feedTokenHash: string | undefined;
    if (def.generatesSecret === "signing") secrets.signingSecret = reveal.signingSecret = `whsec_${randomToken(32)}`;
    if (def.generatesSecret === "feed") {
      const token = randomToken(32);
      feedTokenHash = sha256Hex(token);
      reveal.feedUrl = `${publicUrlOk ? publicUrl : ""}${basePath}/ics/${token}.ics`;
    }
    const label = (typeof b.label === "string" && b.label.trim() ? b.label.trim() : def.name).slice(0, 80);
    const known = secretValues(secrets);

    let lastTest: ConnectionDoc["lastTest"] = null;
    if (def.testOnConnect && def.test) {
      const t0 = now();
      try {
        const message = redact(await def.test(resolved(id, { config: prepared.config, connectorId: def.id, label } as ConnectionDoc, secrets), ctx), known);
        lastTest = { at: new Date(now()).toISOString(), ok: true, message };
      } catch (e) {
        const f = failure(e, known);
        log("integrations: credentials rejected on connect", { connector: def.id, code: f.code, durMs: now() - t0 });
        return void res.status(400).json({ error: "credentials_rejected", code: f.code, detail: f.message });
      }
    }
    const ts = new Date(now()).toISOString();
    const doc: ConnectionDoc = {
      ownerEmail: email, orgId, connectorId: def.id, label, config: prepared.config,
      secret: Object.keys(secrets).length ? box.seal(secrets, id) : null,
      secretFields: Object.keys(secrets).filter((k) => k !== "signingSecret"),
      account: prepared.account, status: "active", createdAt: ts, updatedAt: ts, lastTest,
      ...(feedTokenHash ? { feedTokenHash } : {}),
    };
    await store.connections.set(id, doc);
    await store.log(id, email, { kind: "connect", ok: true, message: lastTest ? `Connected; ${lastTest.message}` : "Connected" });
    res.status(201).json({ connection: info(id, doc, true), ...(Object.keys(reveal).length ? { reveal } : {}) });
  }));

  r.get("/connections/:id", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const doc = await load(req.params.id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    res.json({ connection: info(req.params.id, doc, await canManage(doc, email)) });
  }));

  r.patch("/connections/:id", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    if (!(await canManage(doc, email))) return void res.status(403).json({ error: "forbidden" });
    const def = getConnector(doc.connectorId)!;
    const b = isObj(req.body) ? req.body : {};
    const allowed = new Map(def.fields.filter((f) => !f.secret).map((f) => [f.key, f]));
    const cfg = strMap(b.config);
    for (const [k, v] of Object.entries(cfg)) {
      const f = allowed.get(k);
      if (!f) return void res.status(400).json({ error: "invalid_config", detail: `unknown or secret field: ${k}` });
      if (f.maxLength && v.length > f.maxLength) return void res.status(400).json({ error: "invalid_config", detail: `${k} is too long` });
    }
    const label = typeof b.label === "string" && b.label.trim() ? b.label.trim().slice(0, 80) : undefined;
    const next = await store.connections.update(id, (cur) => cur && { ...cur, ...(label ? { label } : {}), config: { ...cur.config, ...cfg }, updatedAt: new Date(now()).toISOString() });
    if (!next) return void res.status(404).json({ error: "not_found" });
    await store.log(id, doc.ownerEmail, { kind: "update", ok: true, message: "Settings updated" });
    res.json({ connection: info(id, next, true) });
  }));

  r.delete("/connections/:id", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    if (!(await canManage(doc, email))) return void res.status(403).json({ error: "forbidden" });
    const def = getConnector(doc.connectorId);
    let revoked = false;
    if (def?.auth === "oauth2" && doc.secret) {
      try {
        const s = openSecrets(id, doc);
        revoked = await revokeToken(def, ctxFor(), s.refreshToken || s.accessToken);
      } catch { /* key missing or provider down: the stored token is deleted below regardless */ }
    }
    await store.removeConnection(id);
    log("integrations: connection removed", { connector: doc.connectorId, revoked });
    res.json({ ok: true, revoked });
  }));

  r.post("/connections/:id/test", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    const def = getConnector(doc.connectorId)!;
    if (!def.test) return void res.status(400).json({ error: "not_testable", detail: `${def.name} has nothing to test` });
    if (!limiter.hit(`test:${id}`, LIMITS.test)) return void res.status(429).json({ error: "rate_limited" });
    const t0 = now();
    let known: string[] = [];
    let ok = false, message = "", status = 200, code: string | undefined;
    try {
      const secrets = openSecrets(id, doc);
      known = secretValues(secrets);
      message = redact(await def.test(resolved(id, doc, secrets), contextFor(id, doc, def, secrets)), known);
      ok = true;
    } catch (e) {
      const f = failure(e, known);
      message = f.message; code = f.code; status = 200; // a failed test is a result, not a server error
    }
    const at = new Date(now()).toISOString();
    await store.connections.update(id, (cur) => cur && {
      ...cur, lastTest: { at, ok, message }, status: ok ? "active" : code === "needs_reauth" ? "needs_reauth" : "error", updatedAt: at,
    });
    await store.log(id, doc.ownerEmail, { kind: "test", ok, message, durationMs: now() - t0 });
    res.status(status).json({ ok, message, ...(code ? { code } : {}) });
  }));

  r.post("/connections/:id/rotate", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    if (!(await canManage(doc, email))) return void res.status(403).json({ error: "forbidden" });
    const def = getConnector(doc.connectorId)!;
    const reveal: RevealOnce = {};
    let patch: Partial<ConnectionDoc> = {};
    if (def.generatesSecret === "signing") {
      const secrets = { ...openSecrets(id, doc), signingSecret: `whsec_${randomToken(32)}` };
      reveal.signingSecret = secrets.signingSecret;
      patch = { secret: box.seal(secrets, id) };
    } else if (def.generatesSecret === "feed") {
      const token = randomToken(32);
      reveal.feedUrl = `${publicUrlOk ? publicUrl : ""}${basePath}/ics/${token}.ics`;
      patch = { feedTokenHash: sha256Hex(token) };
    } else return void res.status(400).json({ error: "nothing_to_rotate" });
    const next = await store.connections.update(id, (cur) => cur && { ...cur, ...patch, updatedAt: new Date(now()).toISOString() });
    await store.log(id, doc.ownerEmail, { kind: "rotate", ok: true, message: def.generatesSecret === "feed" ? "Feed URL rotated; the old URL stopped working" : "Signing secret rotated" });
    res.json({ connection: info(id, next!, true), reveal });
  }));

  r.post("/connections/:id/actions/:action", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc) return void res.status(404).json({ error: "not_found" });
    const def = getConnector(doc.connectorId)!;
    const action = def.actions.find((a) => a.id === req.params.action);
    if (!action) return void res.status(404).json({ error: "unknown_action" });
    const args = isObj(req.body?.args) ? (req.body.args as Record<string, unknown>) : {};
    const key = req.header("idempotency-key");
    if (key !== undefined && (key.length < 8 || key.length > 200)) return void res.status(400).json({ error: "invalid_idempotency_key" });
    if (!limiter.hit(`act:${id}`, LIMITS.action)) return void res.status(429).json({ ok: false, error: "rate_limited" });

    const idemId = key ? sha256Hex(`${email}:${id}:${key}`) : null;
    if (idemId) {
      const fresh = { ownerEmail: email, state: "pending" as const, at: now() };
      if (!(await store.idem.insertIfAbsent(idemId, fresh))) {
        const prev = await store.idem.get(idemId);
        if (prev?.state === "done" && now() - prev.at < IDEM_TTL_MS) return void res.status(prev.status ?? 200).json({ ...prev.response, replayed: true });
        if (prev?.state === "pending" && now() - prev.at < 120_000) return void res.status(409).json({ ok: false, error: "in_progress" });
        await store.idem.set(idemId, fresh);
      }
    }

    const t0 = now();
    let known: string[] = [];
    let out: ActionResult, status = 200, code: string | undefined;
    try {
      const secrets = openSecrets(id, doc);
      known = secretValues(secrets);
      const result = await action.run(args as Record<string, any>, resolved(id, doc, secrets), contextFor(id, doc, def, secrets));
      out = { ok: true, result };
    } catch (e) {
      const f = failure(e, known);
      status = f.status; code = f.code;
      out = { ok: false, error: f.message };
    }
    const durationMs = now() - t0;
    await store.log(id, doc.ownerEmail, { kind: "action", action: action.id, ok: out.ok, status, message: out.ok ? `${action.name} succeeded` : out.error!, durationMs });
    if (code === "needs_reauth") await store.connections.update(id, (cur) => cur && { ...cur, status: "needs_reauth" });
    log("integrations: action", { connector: def.id, action: action.id, ok: out.ok, code, durMs: durationMs });
    // Only definitive outcomes are cached; retryable failures may be retried with the same key.
    if (idemId) {
      if (out.ok || status < 500) await store.idem.set(idemId, { ownerEmail: email, state: "done", at: now(), response: out, status });
      else await store.idem.remove(idemId);
    }
    res.status(status).json({ ...out, ...(code ? { code } : {}) });
  }));

  r.get("/connections/:id/activity", wrap(async (req, res) => {
    const doc = await load(req.params.id, getUserEmail(req));
    if (!doc) return void res.status(404).json({ error: "not_found" });
    res.json({ activity: (await store.activity.get(req.params.id))?.entries ?? [] });
  }));

  r.put("/connections/:id/calendar-items", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const id = req.params.id;
    const doc = await load(id, email);
    if (!doc || doc.connectorId !== "calendar_ics") return void res.status(404).json({ error: "not_found" });
    if (doc.ownerEmail !== email) return void res.status(403).json({ error: "forbidden" });
    if (!Array.isArray(req.body?.items)) return void res.status(400).json({ error: "invalid_items" });
    const items = sanitizeItems(req.body.items);
    await store.calendar.set(id, { ownerEmail: email, items, updatedAt: new Date(now()).toISOString() });
    res.json({ ok: true, count: items.length });
  }));

  r.get("/events", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const after = Number(req.query.after ?? 0);
    if (!Number.isFinite(after) || after < 0) return void res.status(400).json({ error: "invalid_after" });
    const ids = (await visible(email)).filter((x) => x.value.connectorId === "webhook_in").map((x) => x.id);
    if (!ids.length) return void res.json({ events: [], cursor: after });
    const rows = (await store.events.all({ connectionId: { $in: ids } }))
      .filter((x) => x.value.receivedAt >= after)
      .sort((a, b) => a.value.receivedAt - b.value.receivedAt || a.id.localeCompare(b.id))
      .slice(0, 100);
    const events = rows.map((x) => ({ id: x.id, connectionId: x.value.connectionId, receivedAt: x.value.receivedAt, event: x.value.event, payload: x.value.payload }));
    res.json({ events, cursor: events.length ? events[events.length - 1].receivedAt : after });
  }));

  const calCache = new Map<string, { at: number; events: CalendarEvent[] }>();
  r.get("/calendar/upcoming", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const hoursRaw = req.query.hours === undefined ? 24 : Number(req.query.hours);
    if (!Number.isFinite(hoursRaw) || hoursRaw < 1 || hoursRaw > 168) return void res.status(400).json({ error: "invalid_hours", detail: "hours must be between 1 and 168" });
    const hours = Math.round(hoursRaw);
    const from = now();
    const window = { from: new Date(from).toISOString(), to: new Date(from + hours * 3_600_000).toISOString(), hours };
    const connectors = CALENDAR_CONNECTOR_IDS.map((cid) => {
      const def = getConnector(cid)!;
      const missing = missingEnv(def, env, box.available);
      if (!publicUrlOk && !missing.includes("AURA_PUBLIC_URL")) missing.push("AURA_PUBLIC_URL");
      return { connectorId: cid, name: def.name, available: !missing.length, missingEnv: missing };
    });
    const conns = (await visible(email)).filter((x) => (CALENDAR_CONNECTOR_IDS as readonly string[]).includes(x.value.connectorId));
    if (!conns.length) {
      const body: UpcomingCalendar = { status: connectors.some((c) => c.available) ? "not_connected" : "requires_setup", window, events: [], sources: [], connectors };
      return void res.json(body);
    }
    if (calCache.size > 500) for (const [k, v] of calCache) if (from - v.at >= CALENDAR_CACHE_MS) calCache.delete(k);

    const results = await Promise.all(conns.map(async (x): Promise<{ source: CalendarSourceStatus; events: CalendarEvent[] }> => {
      const d = x.value;
      const base = { connectionId: x.id, connectorId: d.connectorId, label: d.label, account: d.account };
      const fail = (code: string, message: string) => ({ source: { ...base, ok: false, code, message, count: 0 }, events: [] });
      const key = `${x.id}:${hours}`;
      const hit = calCache.get(key);
      if (hit && from - hit.at < CALENDAR_CACHE_MS) {
        const events = hit.events.filter((e) => eventEndMs(e) > from);
        return { source: { ...base, ok: true, count: events.length }, events };
      }
      if (d.status === "needs_reauth") return fail("needs_reauth", `${d.label}: access expired. Connect the calendar again on the Integrations page.`);
      if (!limiter.hit(`cal:${x.id}`, LIMITS.calendar)) return fail("rate_limited", "Too many calendar requests; try again in a minute.");
      const def = getConnector(d.connectorId)!;
      const action = def.actions.find((a) => a.id === "list_events")!;
      let known: string[] = [];
      try {
        const secrets = openSecrets(x.id, d);
        known = secretValues(secrets);
        const out = await action.run({ hours }, resolved(x.id, d, secrets), contextFor(x.id, d, def, secrets)) as { events: CalendarEvent[] };
        const events = Array.isArray(out?.events) ? out.events : [];
        calCache.set(key, { at: from, events });
        return { source: { ...base, ok: true, count: events.length }, events };
      } catch (e) {
        const f = failure(e, known);
        if (f.code === "needs_reauth") await store.connections.update(x.id, (cur) => cur && { ...cur, status: "needs_reauth" });
        await store.log(x.id, d.ownerEmail, { kind: "action", action: "list_events", ok: false, status: f.status, message: f.message });
        log("integrations: calendar list failed", { connector: d.connectorId, code: f.code });
        return fail(f.code, f.message);
      }
    }));

    // Merge, sort by start, and drop the same meeting seen through two connections (same title and start).
    const seen = new Set<string>();
    const events = results.flatMap((x) => x.events)
      .sort((a, b) => eventStartMs(a) - eventStartMs(b) || a.id.localeCompare(b.id))
      .filter((e) => { const k = `${e.title.trim().toLowerCase()}|${e.start}`; return seen.has(k) ? false : (seen.add(k), true); })
      .slice(0, MAX_MERGED_EVENTS);
    const sources = results.map((x) => x.source);
    const okCount = sources.filter((x) => x.ok).length;
    const body: UpcomingCalendar = { status: okCount === sources.length ? "ok" : okCount ? "partial" : "error", window, events, sources, connectors };
    res.setHeader("Cache-Control", "private, no-store");
    res.json(body);
  }));

  r.post("/oauth/:connectorId/start", wrap(async (req, res) => {
    const email = getUserEmail(req);
    const def = getConnector(req.params.connectorId);
    if (!def || def.auth !== "oauth2") return void res.status(404).json({ error: "unknown_connector" });
    const missing = missingEnv(def, env, box.available);
    if (!publicUrlOk && !missing.includes("AURA_PUBLIC_URL")) missing.push("AURA_PUBLIC_URL");
    if (missing.length) return void res.status(503).json({ error: "requires_setup", missingEnv: missing });
    if (!limiter.hit(`oauth:${email}`, LIMITS.oauthStart)) return void res.status(429).json({ error: "rate_limited" });
    const b = isObj(req.body) ? req.body : {};
    const orgId = typeof b.orgId === "string" && b.orgId ? b.orgId.slice(0, 100) : null;
    if (orgId) {
      if (!deps.orgRole) return void res.status(400).json({ error: "org_scope_unavailable" });
      if (!ORG_ADMIN_ROLES.has((await roleIn(orgId, email)) ?? "")) return void res.status(403).json({ error: "org_admin_required" });
    }
    const cfgFields = new Set(def.fields.filter((f) => !f.secret).map((f) => f.key));
    const config = Object.fromEntries(Object.entries(strMap(b.config)).filter(([k]) => cfgFields.has(k)).map(([k, v]) => [k, v.slice(0, 300)]));
    const { url, state, verifier } = buildAuthorizeUrl(def, ctxFor(), redirectUri);
    // Browser binding: the callback must come from the browser that started the flow (blocks connecting
    // a victim's provider account into an attacker's Aura account with a forwarded authorize link).
    const bind = randomToken(24);
    await store.oauthStates.set(sha256Hex(state), {
      email, connectorId: def.id, label: (typeof b.label === "string" && b.label.trim() ? b.label.trim() : def.name).slice(0, 80),
      orgId, config, verifier: verifier ? box.seal(verifier, sha256Hex(state)) : null, bindHash: sha256Hex(bind), expiresAt: now() + STATE_TTL_MS,
    });
    res.cookie("aura_oauth_bind", bind, { httpOnly: true, secure: production, sameSite: "lax", path: `${basePath}/oauth`, maxAge: STATE_TTL_MS });
    res.json({ authorizeUrl: url });
  }));

  // ═══════════════════════════ public router ═════════════════════════════
  const pub = Router();
  const backTo = (res: Response, q: Record<string, string>) => {
    const target = `${publicUrlOk ? publicUrl : ""}${pagePath}?${new URLSearchParams(q).toString()}`;
    res.setHeader("Cache-Control", "no-store");
    res.redirect(303, target);
  };
  const cookieOf = (req: Request, name: string) => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === name) return decodeURIComponent(v.join("="));
    }
    return undefined;
  };

  pub.get("/oauth/callback", wrap(async (req, res) => {
    res.clearCookie("aura_oauth_bind", { path: `${basePath}/oauth` });
    const state = typeof req.query.state === "string" ? req.query.state : "";
    if (!state || state.length > 200) return backTo(res, { integration_error: "invalid_state" });
    const sid = sha256Hex(state);
    const st = await store.takeState(sid);
    if (!st || st.expiresAt < now()) return backTo(res, { integration_error: "invalid_state" });
    const bind = cookieOf(req, "aura_oauth_bind");
    if (!bind || !safeEqual(sha256Hex(bind), st.bindHash)) return backTo(res, { integration_error: "browser_mismatch" });
    if (typeof req.query.error === "string") return backTo(res, { integration_error: req.query.error === "access_denied" ? "access_denied" : "provider_error" });
    const def = getConnector(st.connectorId);
    if (!def) return backTo(res, { integration_error: "unknown_connector" });
    const ctx = ctxFor();
    try {
      const verifier = st.verifier ? box.open<string>(st.verifier, sid) : null;
      const tokens = await exchangeCode(def, ctx, String(req.query.code ?? ""), redirectUri, verifier);
      const id = `conn_${randomToken(12)}`;
      const ts = new Date(now()).toISOString();
      const secrets: Secrets = { accessToken: tokens.accessToken, ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}), expiresAt: String(tokens.expiresAt ?? "") };
      const doc: ConnectionDoc = {
        ownerEmail: st.email, orgId: st.orgId, connectorId: def.id, label: st.label, config: st.config,
        secret: box.seal(secrets, id), secretFields: ["accessToken", ...(tokens.refreshToken ? ["refreshToken"] : [])],
        account: tokens.account ?? null, status: "active", createdAt: ts, updatedAt: ts, lastTest: null,
      };
      if (def.test) {
        try {
          const message = redact(await def.test(resolved(id, doc, secrets), contextFor(id, doc, def, secrets)), secretValues(secrets));
          doc.lastTest = { at: ts, ok: true, message };
          doc.account ??= /as (.+)$/.exec(message)?.[1]?.slice(0, 120) ?? null;
        } catch (e) {
          doc.lastTest = { at: ts, ok: false, message: failure(e, secretValues(secrets)).message };
          doc.status = "error";
        }
      }
      await store.connections.set(id, doc);
      await store.log(id, st.email, { kind: "oauth", ok: true, message: `Authorized${doc.account ? ` (${doc.account})` : ""}` });
      backTo(res, { connected: id });
    } catch (e) {
      const f = failure(e, []);
      log("integrations: oauth callback failed", { connector: def.id, code: f.code });
      backTo(res, { integration_error: f.code });
    }
  }));

  pub.get("/ics/:file", wrap(async (req, res) => {
    const m = /^([A-Za-z0-9_-]{43})\.ics$/.exec(req.params.file);
    if (!m) return void res.status(404).type("text/plain").send("Not found");
    if (!limiter.hit(`feed:${m[1].slice(0, 12)}`, LIMITS.feed)) return void res.status(429).type("text/plain").send("Too many requests");
    const hits = await store.connections.all({ feedTokenHash: sha256Hex(m[1]) });
    const hit = hits.find((x) => x.value.connectorId === "calendar_ics");
    if (!hit) return void res.status(404).type("text/plain").send("Not found");
    const cal = await store.calendar.get(hit.id);
    const body = buildIcs(cal?.items ?? [], { name: hit.value.label || "Aura reminders", now: new Date(now()) });
    res.setHeader("Cache-Control", "private, max-age=300");
    res.setHeader("X-Robots-Tag", "noindex");
    res.type("text/calendar; charset=utf-8").send(body);
  }));

  const raw = express.raw({ type: () => true, limit: "256kb" });
  pub.post("/in/:id", (req, res, next) => {
    // The JSON parser must not have consumed the body: the signature covers the exact raw bytes.
    if ((req as any)._body && !Buffer.isBuffer(req.body)) return void res.status(500).json({ error: "misconfigured", detail: "mount the public integrations router before express.json()" });
    raw(req, res, next);
  }, wrap(async (req, res) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return void res.status(404).json({ error: "not_found" });
    if (!limiter.hit(`in:${id}`, LIMITS.incoming) || !limiter.hit(`in-ip:${req.ip}`, LIMITS.incoming * 2)) return void res.status(429).json({ error: "rate_limited" });
    const doc = await store.connections.get(id);
    if (!doc || doc.connectorId !== "webhook_in" || !doc.secret) return void res.status(404).json({ error: "not_found" });
    const body: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const secret = openSecrets(id, doc).signingSecret;
    const v = verifySignature(secret, body, req.header(SIGNATURE_HEADER), now());
    if (v.ok === false) {
      const reason = (v as Extract<typeof v, { ok: false }>).reason;
      await store.log(id, doc.ownerEmail, { kind: "webhook", ok: false, status: 401, message: `Rejected: signature ${reason}` });
      return void res.status(401).json({ error: "invalid_signature", reason });
    }
    const verified = v as Extract<typeof v, { ok: true }>;
    if (!(await store.claimNonce(id, verified.v1))) {
      await store.log(id, doc.ownerEmail, { kind: "webhook", ok: false, status: 409, message: "Rejected: replayed request" });
      return void res.status(409).json({ error: "replay" });
    }
    let payload: unknown;
    try { payload = body.length ? JSON.parse(body.toString("utf8")) : null; } catch { return void res.status(400).json({ error: "invalid_json" }); }
    const evRaw = req.header("x-aura-event") ?? (isObj(payload) && typeof payload.event === "string" ? payload.event : "webhook");
    const event = /^[A-Za-z0-9_.:-]{1,100}$/.test(evRaw) ? evRaw : "webhook";
    const eventId = await store.addEvent({ ownerEmail: doc.ownerEmail, orgId: doc.orgId, connectionId: id, receivedAt: now(), event, payload });
    await store.log(id, doc.ownerEmail, { kind: "webhook", ok: true, status: 202, message: `Received ${event} (${body.length} bytes)` });
    res.status(202).json({ accepted: true, id: eventId });
  }));

  return { router: r, publicRouter: pub, store };
}
