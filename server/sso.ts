/**
 * Enterprise SSO (SAML / OIDC through Firebase Identity Platform).
 *
 * Firebase does the protocol work: the IdP (Okta, Entra ID, Google Workspace, ...) is registered in the Firebase
 * console as a provider with an id such as `saml.acme` or `oidc.okta`, and the client signs in with
 * `SAMLAuthProvider` / `OAuthProvider`. The resulting Firebase ID token carries `firebase.sign_in_provider`.
 *
 * This module adds what Firebase does not know about: which org owns which email domain, whether that domain
 * was proven (DNS TXT record), and whether the org enforces SSO.
 *
 *  - createSsoStore(...)          per-org config (aura_docs "sso_configs") + domain claims ("sso_domains")
 *  - createSsoPublicRouter(...)   GET /discover?email=  (unauthenticated, rate limited, provider id only)
 *  - createSsoAdminRouter(...)    GET/PUT /:orgId/sso, POST /:orgId/sso/verify-domain, POST /:orgId/sso/test
 *  - createSsoEnforcement(...)    middleware: rejects non-SSO tokens for enforced domains (mount after requireAuth)
 */
import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import express, { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import rateLimit from "express-rate-limit";
import { decodeJwt } from "jose";
import { getUserEmail, resolveIdentity, type AuthConfig } from "./auth";
import type { DocCollection } from "./persist";

export type SsoProviderType = "saml" | "oidc";

export interface SsoDomain {
  domain: string;
  verified: boolean;
  /** Value the org must publish as a DNS TXT record: `aura-sso-verification=<token>`. */
  token: string;
  verifiedAt: string | null;
}

export interface SsoConfig {
  orgId: string;
  enabled: boolean;
  type: SsoProviderType;
  /** Firebase provider id, e.g. `saml.acme` or `oidc.okta`. */
  providerId: string;
  domains: SsoDomain[];
  enforce: boolean;
  /** Last successful "Test sign-in" with this provider id (required before enforce can be turned on). */
  lastTest: { providerId: string; email: string; at: string } | null;
  updatedBy: string;
  updatedAt: string;
}

interface DomainClaim {
  domain: string;
  orgId: string;
  claimedAt: string;
}

export const TXT_PREFIX = "aura-sso-verification=";
const EMAIL_RE = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/;
const DOMAIN_RE = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PROVIDER_RE: Record<SsoProviderType, RegExp> = {
  saml: /^saml\.[A-Za-z0-9._-]{1,60}$/,
  oidc: /^oidc\.[A-Za-z0-9._-]{1,60}$/,
};
/** Consumer mailbox domains can never be claimed by an org. */
const PUBLIC_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "icloud.com",
  "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "gmx.com", "gmx.net", "mail.com", "zoho.com", "yandex.com",
  "fastmail.com", "hey.com", "qq.com", "163.com",
]);

export const emailDomain = (email: string): string | null => {
  const m = EMAIL_RE.exec(String(email ?? "").trim().toLowerCase());
  return m ? m[1] : null;
};
export const providerTypeOf = (providerId: string): SsoProviderType | null =>
  PROVIDER_RE.saml.test(providerId) ? "saml" : PROVIDER_RE.oidc.test(providerId) ? "oidc" : null;

// ── Store ─────────────────────────────────────────────────────────────────────────────────────────

export interface SsoStore {
  get(orgId: string): Promise<SsoConfig | null>;
  set(cfg: SsoConfig): Promise<void>;
  /** Config of the org that verified `domain`, or null. */
  byVerifiedDomain(domain: string): Promise<SsoConfig | null>;
  /** Atomically claims a domain for an org. False if another org already holds it. */
  claim(domain: string, orgId: string): Promise<boolean>;
  release(domain: string, orgId: string): Promise<void>;
}

export function createSsoStore(configs: DocCollection<SsoConfig>, claims: DocCollection<DomainClaim>): SsoStore {
  return {
    get: (orgId) => configs.get(orgId),
    set: (cfg) => configs.set(cfg.orgId, cfg),
    async byVerifiedDomain(domain) {
      const c = await claims.get(domain);
      if (!c) return null;
      const cfg = await configs.get(c.orgId);
      if (!cfg || !cfg.domains.some((d) => d.domain === domain && d.verified)) return null;
      return cfg;
    },
    async claim(domain, orgId) {
      if (await claims.insertIfAbsent(domain, { domain, orgId, claimedAt: new Date().toISOString() })) return true;
      return (await claims.get(domain))?.orgId === orgId;
    },
    async release(domain, orgId) {
      await claims.update(domain, (cur) => (cur && cur.orgId === orgId ? null : cur));
    },
  };
}

/** Convenience: the store on the shared collection factory (Postgres aura_docs in production). */
export function ssoStoreFromFactory(collection: <T extends object>(name: string) => DocCollection<T>): SsoStore {
  return createSsoStore(collection<SsoConfig>("sso_configs"), collection<DomainClaim>("sso_domains"));
}

// ── Token claims ──────────────────────────────────────────────────────────────────────────────────

/**
 * `firebase.sign_in_provider` of the caller's bearer token. Only call AFTER requireAuth verified that same token
 * (this decodes, it does not verify). Returns null without a bearer token (dev header auth).
 */
export function signInProviderOf(req: Request): string | null {
  const h = req.headers.authorization;
  if (!h || !/^Bearer\s+/i.test(h)) return null;
  try {
    const p = decodeJwt(h.replace(/^Bearer\s+/i, "").trim()) as { firebase?: { sign_in_provider?: unknown }; email?: unknown };
    const v = p.firebase?.sign_in_provider;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

// ── Public discovery ─────────────────────────────────────────────────────────────────────────────

export interface SsoPublicDeps {
  store: SsoStore;
  /** Requests per minute per IP (default 20). 0 disables (tests). */
  perMinute?: number;
}

const NOT_CONFIGURED = { error: "SSO is not configured for this email domain.", code: "SSO_NOT_CONFIGURED" };

/**
 * Mount BEFORE the /api auth middleware: `app.use("/api/sso", createSsoPublicRouter(...))`.
 * Answers only for enabled configs on VERIFIED domains and returns only the provider id: no org id, name or
 * enforcement flag. Unknown, unverified and disabled domains get the identical 404.
 */
export function createSsoPublicRouter(deps: SsoPublicDeps): Router {
  const r = Router();
  const perMinute = deps.perMinute ?? 20;
  if (perMinute > 0) {
    r.use(rateLimit({ windowMs: 60_000, limit: perMinute, standardHeaders: true, legacyHeaders: false, message: { error: "Too many requests.", code: "RATE_LIMITED" } }));
  }
  r.get("/discover", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const domain = emailDomain(typeof req.query.email === "string" ? req.query.email : "");
    if (!domain) return void res.status(400).json({ error: "Enter a valid work email.", code: "INVALID_EMAIL" });
    try {
      const cfg = await deps.store.byVerifiedDomain(domain);
      if (!cfg || !cfg.enabled || !providerTypeOf(cfg.providerId)) return void res.status(404).json(NOT_CONFIGURED);
      res.json({ providerId: cfg.providerId });
    } catch {
      res.status(503).json({ error: "SSO lookup is unavailable.", code: "SSO_UNAVAILABLE" });
    }
  });
  return r;
}

// ── Admin ────────────────────────────────────────────────────────────────────────────────────────

export interface SsoAdminDeps {
  store: SsoStore;
  /** Org access checker for OrgOwner/OrgAdmin, e.g. requireOrgRole(ORG_ADMINS, orgDeps) from server/app.ts. */
  access: RequestHandler;
  /** Verifies the "Test sign-in" ID token (same config as requireAuth). */
  authConfig: () => AuthConfig;
  /** Injectable DNS TXT resolver (tests). */
  resolveTxt?: (domain: string) => Promise<string[][]>;
  audit?: (orgId: string, email: string, action: string, meta?: Record<string, unknown>) => void;
  now?: () => Date;
}

class BadRequest extends Error {}

const publicView = (cfg: SsoConfig | null, orgId: string) => ({
  config: cfg ?? { orgId, enabled: false, type: "saml", providerId: "", domains: [], enforce: false, lastTest: null, updatedBy: "", updatedAt: "" },
  txtRecordPrefix: TXT_PREFIX,
  configured: !!cfg && cfg.enabled && cfg.domains.some((d) => d.verified),
});

function parseDomains(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 20) throw new BadRequest("domains must be a list of at most 20 domains");
  const out = new Set<string>();
  for (const raw of v) {
    const d = typeof raw === "string" ? raw.trim().toLowerCase().replace(/^@/, "") : "";
    if (!DOMAIN_RE.test(d)) throw new BadRequest(`"${String(raw).slice(0, 80)}" is not a valid domain`);
    if (PUBLIC_DOMAINS.has(d)) throw new BadRequest(`${d} is a public email provider and cannot be used for SSO`);
    out.add(d);
  }
  return [...out];
}

/**
 * Mount under the authenticated org API: `app.use("/api/org", orgDb, createSsoAdminRouter(...))`.
 * Routes: GET /:orgId/sso, PUT /:orgId/sso, POST /:orgId/sso/verify-domain {domain}, POST /:orgId/sso/test {idToken}.
 */
export function createSsoAdminRouter(deps: SsoAdminDeps): Router {
  const r = Router();
  r.use(express.json({ limit: "32kb" }));
  const now = deps.now ?? (() => new Date());
  const resolveTxt = deps.resolveTxt ?? ((d: string) => dns.resolveTxt(d));
  const fail = (res: Response, e: unknown) => {
    if (e instanceof BadRequest) return void res.status(400).json({ error: e.message, code: "INVALID_REQUEST" });
    res.status(500).json({ error: "SSO settings could not be saved.", code: "SSO_UNAVAILABLE" });
  };

  r.get("/:orgId/sso", deps.access, async (req, res) => {
    try {
      res.json(publicView(await deps.store.get(req.params.orgId), req.params.orgId));
    } catch (e) {
      fail(res, e);
    }
  });

  r.put("/:orgId/sso", deps.access, async (req, res) => {
    const { orgId } = req.params;
    const email = getUserEmail(req);
    try {
      const b = req.body ?? {};
      const type = b.type === "saml" || b.type === "oidc" ? (b.type as SsoProviderType) : null;
      if (!type) throw new BadRequest("type must be saml or oidc");
      const providerId = typeof b.providerId === "string" ? b.providerId.trim() : "";
      if (!PROVIDER_RE[type].test(providerId)) throw new BadRequest(`providerId must look like ${type}.your-idp (as shown in the Firebase console)`);
      const domains = parseDomains(b.domains);
      const enabled = b.enabled !== false;
      const enforce = b.enforce === true;

      const prev = await deps.store.get(orgId);
      const prevByDomain = new Map((prev?.domains ?? []).map((d) => [d.domain, d]));
      const next: SsoDomain[] = domains.map((d) => prevByDomain.get(d) ?? { domain: d, verified: false, token: randomBytes(16).toString("hex"), verifiedAt: null });
      const providerChanged = !!prev && prev.providerId !== providerId;
      const lastTest = providerChanged ? null : prev?.lastTest ?? null;

      if (enforce) {
        if (!enabled) throw new BadRequest("Enable SSO before enforcing it");
        if (!next.some((d) => d.verified)) return void res.status(409).json({ error: "Verify at least one domain before enforcing SSO.", code: "SSO_DOMAIN_UNVERIFIED" });
        if (!lastTest || lastTest.providerId !== providerId) {
          return void res.status(409).json({ error: "Run a successful Test sign-in with this provider before enforcing SSO.", code: "SSO_TEST_REQUIRED" });
        }
      }

      // Domains removed from the list give up their claim.
      for (const d of prev?.domains ?? []) if (!domains.includes(d.domain) && d.verified) await deps.store.release(d.domain, orgId);

      const cfg: SsoConfig = { orgId, enabled, type, providerId, domains: next, enforce, lastTest, updatedBy: email, updatedAt: now().toISOString() };
      await deps.store.set(cfg);
      deps.audit?.(orgId, email, "sso.config.updated", { type, providerId, domains, enabled, enforce });
      res.json(publicView(cfg, orgId));
    } catch (e) {
      fail(res, e);
    }
  });

  r.post("/:orgId/sso/verify-domain", deps.access, async (req, res) => {
    const { orgId } = req.params;
    try {
      const domain = typeof req.body?.domain === "string" ? req.body.domain.trim().toLowerCase() : "";
      const cfg = await deps.store.get(orgId);
      const entry = cfg?.domains.find((d) => d.domain === domain);
      if (!cfg || !entry) return void res.status(404).json({ error: "Add the domain and save before verifying it.", code: "SSO_DOMAIN_UNKNOWN" });
      if (!entry.verified) {
        let records: string[][] = [];
        try {
          records = await resolveTxt(domain);
        } catch {
          records = [];
        }
        const expected = `${TXT_PREFIX}${entry.token}`;
        if (!records.some((parts) => parts.join("").trim() === expected)) {
          return void res.status(422).json({ error: `TXT record ${expected} was not found on ${domain}. DNS changes can take a while to propagate.`, code: "SSO_TXT_NOT_FOUND" });
        }
        if (!(await deps.store.claim(domain, orgId))) {
          return void res.status(409).json({ error: `${domain} is already verified by another organization.`, code: "SSO_DOMAIN_TAKEN" });
        }
        const at = now().toISOString();
        cfg.domains = cfg.domains.map((d) => (d.domain === domain ? { ...d, verified: true, verifiedAt: at } : d));
        await deps.store.set(cfg);
        deps.audit?.(orgId, getUserEmail(req), "sso.domain.verified", { domain });
      }
      res.json(publicView(cfg, orgId));
    } catch (e) {
      fail(res, e);
    }
  });

  /** "Test sign-in": the admin signs in with the IdP in a secondary Firebase app and posts that ID token here. */
  r.post("/:orgId/sso/test", deps.access, async (req, res) => {
    const { orgId } = req.params;
    try {
      const idToken = typeof req.body?.idToken === "string" ? req.body.idToken : "";
      const cfg = await deps.store.get(orgId);
      if (!cfg) return void res.status(404).json({ error: "Save the SSO settings first.", code: "SSO_NOT_CONFIGURED" });
      if (!idToken) throw new BadRequest("idToken is required");
      const who = await resolveIdentity({ headers: { authorization: `Bearer ${idToken}` } } as Request, deps.authConfig());
      if (!who.ok) return void res.status(401).json({ error: "The test sign-in token could not be verified.", code: "SSO_TEST_FAILED" });
      const provider = (decodeJwt(idToken) as { firebase?: { sign_in_provider?: string } }).firebase?.sign_in_provider ?? null;
      if (provider !== cfg.providerId) {
        return void res.status(422).json({ error: `Signed in with ${provider ?? "an unknown provider"}, expected ${cfg.providerId}.`, code: "SSO_TEST_FAILED" });
      }
      const dom = emailDomain(who.email);
      if (!dom || !cfg.domains.some((d) => d.domain === dom)) {
        return void res.status(422).json({ error: `The IdP returned ${who.email}, which is not in this organization's SSO domains.`, code: "SSO_TEST_FAILED" });
      }
      cfg.lastTest = { providerId: cfg.providerId, email: who.email, at: now().toISOString() };
      await deps.store.set(cfg);
      deps.audit?.(orgId, getUserEmail(req), "sso.test.succeeded", { providerId: cfg.providerId, testEmail: who.email });
      res.json({ ok: true, email: who.email, providerId: provider, ...publicView(cfg, orgId) });
    } catch (e) {
      fail(res, e);
    }
  });

  return r;
}

// ── Enforcement ──────────────────────────────────────────────────────────────────────────────────

export interface SsoEnforcementDeps {
  store: SsoStore;
  /** Break-glass accounts that may always use any provider (e.g. from AURA_SSO_BREAK_GLASS_EMAILS). */
  exemptEmails?: string[];
  /** Domain -> config cache TTL (default 30 s). Admin changes take effect within this window on other instances. */
  cacheTtlMs?: number;
  /** Paths (relative to the mount point) that are never checked. */
  skipPaths?: string[];
  now?: () => number;
}

/**
 * Rejects sign-ins that bypass SSO. Mount AFTER requireAuth on /api. For a caller whose email domain is verified by an
 * org with `enabled && enforce`, the token's `firebase.sign_in_provider` must equal that org's provider id;
 * password, google.com, anonymous and header-only (dev) identities get 403 SSO_REQUIRED.
 */
export function createSsoEnforcement(deps: SsoEnforcementDeps): RequestHandler {
  const ttl = deps.cacheTtlMs ?? 30_000;
  const now = deps.now ?? (() => Date.now());
  const exempt = new Set((deps.exemptEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean));
  const skip = new Set(deps.skipPaths ?? ["/health"]);
  const cache = new Map<string, { at: number; cfg: SsoConfig | null }>();

  const lookup = async (domain: string) => {
    const hit = cache.get(domain);
    if (hit && now() - hit.at < ttl) return hit.cfg;
    const cfg = await deps.store.byVerifiedDomain(domain);
    cache.set(domain, { at: now(), cfg });
    if (cache.size > 5000) cache.delete(cache.keys().next().value as string);
    return cfg;
  };

  return async (req: Request, res: Response, next: NextFunction) => {
    if (skip.has(req.path)) return next();
    const email = getUserEmail(req);
    if (!email || exempt.has(email)) return next();
    const domain = emailDomain(email);
    if (!domain) return next();
    let cfg: SsoConfig | null;
    try {
      cfg = await lookup(domain);
    } catch {
      // Fail closed: an enforced org must not be bypassed because the store is briefly unreachable.
      return void res.status(503).json({ error: "Sign-in policy could not be verified.", code: "SSO_UNAVAILABLE" });
    }
    if (!cfg || !cfg.enabled || !cfg.enforce) return next();
    const provider = signInProviderOf(req);
    if (provider === cfg.providerId) return next();
    res.status(403).json({
      error: "Your organization requires single sign-on. Sign in with SSO to continue.",
      code: "SSO_REQUIRED",
      providerId: cfg.providerId,
    });
  };
}
