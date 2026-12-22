/**
 * Personal access tokens (PATs) for the public REST API (/api/v1) and the MCP endpoint (/api/mcp).
 *
 * Format: `aura_pat_<id>_<secret>`
 *   - id      16 hex chars, public, the DocCollection key (lookup without a hash index)
 *   - secret  43 base64url chars (32 random bytes)
 *
 * Only a hash is stored:
 *   - "hmac-sha256": HMAC-SHA256(AURA_API_TOKEN_SECRET, full token) when the server secret is set (>= 32 chars).
 *   - "sha256-salt": SHA-256(per-token salt + ":" + full token) otherwise.
 * The plaintext token is returned exactly once, from create(). Verification is constant-time.
 *
 * Also here: scope checks, per-token fixed-window rate limiting, throttled last-used tracking, audit hooks and the
 * express middleware that authenticates `Authorization: Bearer aura_pat_...` requests.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type NextFunction, type Request, type RequestHandler, type Response } from "express";
import { getUserEmail } from "../auth";
import type { DocCollection } from "../persist";

export const API_SCOPES = ["notes:read", "notes:write", "search", "flows:run"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export const SCOPE_DESCRIPTIONS: Record<ApiScope, string> = {
  "notes:read": "Read notes and folders",
  "notes:write": "Create, update, append to and trash notes",
  search: "Full-text search and Ask over notes",
  "flows:run": "Run workflows (reserved; no endpoint uses it yet)",
};

export const TOKEN_PREFIX = "aura_pat_";
const TOKEN_RE = /^aura_pat_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;
const MAX_ACTIVE_TOKENS = 50;
const MAX_EXPIRY_DAYS = 365;
const LAST_USED_THROTTLE_MS = 60_000;

export type TokenAlg = "hmac-sha256" | "sha256-salt";

/** Stored record (flat JSON, no reserved "_" keys). Never contains the plaintext token. */
export interface TokenRecord {
  id: string;
  email: string;
  name: string;
  scopes: ApiScope[];
  alg: TokenAlg;
  hash: string;
  salt?: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export type TokenStatus = "active" | "revoked" | "expired";

/** What the API and the UI see. */
export interface TokenView {
  id: string;
  name: string;
  /** Display-only identifier, e.g. "aura_pat_0123abcd4567ef89_…". */
  prefix: string;
  scopes: ApiScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: TokenStatus;
}

export interface PatIdentity {
  tokenId: string;
  email: string;
  scopes: ApiScope[];
}

export type AuditAction = "api_token.created" | "api_token.revoked" | "api_token.auth_failed" | "api.note.created" | "api.note.updated" | "api.note.trashed" | "api.note.restored";

export interface AuditEvent {
  action: AuditAction;
  email: string | null;
  tokenId: string | null;
  meta?: Record<string, unknown>;
}

export interface TokenServiceOptions {
  collection: DocCollection<TokenRecord>;
  /** AURA_API_TOKEN_SECRET. When >= 32 chars, hashes are HMACs keyed by it. */
  serverSecret?: string;
  /** Requests per minute per token across REST + MCP (default 120, 0 disables). */
  perMinute?: number;
  /** Allow tokens without an expiry (default true). */
  allowNoExpiry?: boolean;
  audit?: (e: AuditEvent) => void;
  now?: () => number;
}

export class TokenError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export type VerifyResult =
  | { ok: true; identity: PatIdentity }
  | { ok: false; reason: "malformed" | "unknown" | "revoked" | "expired" };

const isScope = (s: unknown): s is ApiScope => typeof s === "string" && (API_SCOPES as readonly string[]).includes(s);

export function statusOf(r: Pick<TokenRecord, "revokedAt" | "expiresAt">, now: number): TokenStatus {
  if (r.revokedAt) return "revoked";
  if (r.expiresAt && Date.parse(r.expiresAt) <= now) return "expired";
  return "active";
}

export function toView(r: TokenRecord, now: number): TokenView {
  return {
    id: r.id, name: r.name, prefix: `${TOKEN_PREFIX}${r.id}_…`, scopes: [...r.scopes], createdAt: r.createdAt,
    expiresAt: r.expiresAt, lastUsedAt: r.lastUsedAt, revokedAt: r.revokedAt, status: statusOf(r, now),
  };
}

/** True for `Authorization: Bearer aura_pat_...` (any casing of "Bearer"). Does not validate the token. */
export function isPatRequest(req: Pick<Request, "headers">): boolean {
  const a = req.headers.authorization;
  return typeof a === "string" && /^Bearer\s+aura_pat_/i.test(a);
}

/**
 * The exact skip server/app.ts needs in its /api Firebase middleware: PAT requests to /api/v1/* and /api/mcp
 * authenticate through this module instead, and the OpenAPI document is public. `path` is relative to the /api
 * mount (req.path inside app.use("/api", ...)). PAT headers on any other /api route still go to Firebase (and fail).
 */
export function bypassFirebaseAuth(req: Pick<Request, "headers" | "path">): boolean {
  if (req.path === "/v1/openapi.json") return true;
  const scoped = req.path === "/v1" || req.path.startsWith("/v1/") || req.path === "/mcp" || req.path.startsWith("/mcp/");
  return scoped && isPatRequest(req);
}

export class TokenService {
  private col: DocCollection<TokenRecord>;
  private secret: string | null;
  private perMinute: number;
  private allowNoExpiry: boolean;
  private now: () => number;
  private auditFn?: (e: AuditEvent) => void;
  private windows = new Map<string, { start: number; count: number }>();
  private touched = new Map<string, number>();

  constructor(o: TokenServiceOptions) {
    this.col = o.collection;
    this.secret = o.serverSecret && o.serverSecret.length >= 32 ? o.serverSecret : null;
    this.perMinute = o.perMinute ?? 120;
    this.allowNoExpiry = o.allowNoExpiry ?? true;
    this.now = o.now ?? (() => Date.now());
    this.auditFn = o.audit;
  }

  audit(e: AuditEvent) {
    try {
      this.auditFn?.(e);
    } catch {
      /* audit sinks must never break the request */
    }
  }

  private hashOf(token: string, alg: TokenAlg, salt?: string): string {
    if (alg === "hmac-sha256") {
      if (!this.secret) throw new TokenError(500, "token_secret_missing", "Token secret is not configured");
      return createHmac("sha256", this.secret).update(token).digest("hex");
    }
    return createHash("sha256").update(`${salt ?? ""}:${token}`).digest("hex");
  }

  async create(email: string, input: { name?: unknown; scopes?: unknown; expiresInDays?: unknown }): Promise<{ token: string; view: TokenView }> {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 80) throw new TokenError(400, "invalid_name", "name is required (1-80 characters)");
    if (!Array.isArray(input.scopes) || !input.scopes.length || !input.scopes.every(isScope)) {
      throw new TokenError(400, "invalid_scopes", `scopes must be a non-empty list of: ${API_SCOPES.join(", ")}`);
    }
    const scopes = API_SCOPES.filter((s) => (input.scopes as string[]).includes(s));
    let expiresAt: string | null = null;
    if (input.expiresInDays === null || input.expiresInDays === undefined) {
      if (!this.allowNoExpiry) throw new TokenError(400, "expiry_required", "expiresInDays is required on this server");
    } else {
      const d = input.expiresInDays;
      if (typeof d !== "number" || !Number.isInteger(d) || d < 1 || d > MAX_EXPIRY_DAYS) {
        throw new TokenError(400, "invalid_expiry", `expiresInDays must be an integer from 1 to ${MAX_EXPIRY_DAYS}, or null`);
      }
      expiresAt = new Date(this.now() + d * 86_400_000).toISOString();
    }
    const now = this.now();
    const mine = await this.col.all({ email });
    if (mine.filter((t) => statusOf(t.value, now) === "active").length >= MAX_ACTIVE_TOKENS) {
      throw new TokenError(409, "too_many_tokens", `At most ${MAX_ACTIVE_TOKENS} active tokens per user. Revoke unused tokens first.`);
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const id = randomBytes(8).toString("hex");
      const token = `${TOKEN_PREFIX}${id}_${randomBytes(32).toString("base64url")}`;
      const alg: TokenAlg = this.secret ? "hmac-sha256" : "sha256-salt";
      const salt = alg === "sha256-salt" ? randomBytes(16).toString("hex") : undefined;
      const rec: TokenRecord = {
        id, email, name, scopes, alg, hash: this.hashOf(token, alg, salt), ...(salt ? { salt } : {}),
        createdAt: new Date(now).toISOString(), expiresAt, lastUsedAt: null, revokedAt: null,
      };
      if (await this.col.insertIfAbsent(id, rec)) {
        this.audit({ action: "api_token.created", email, tokenId: id, meta: { name, scopes, expiresAt } });
        return { token, view: toView(rec, now) };
      }
    }
    throw new TokenError(500, "token_create_failed", "Could not allocate a token id");
  }

  async list(email: string): Promise<TokenView[]> {
    const now = this.now();
    return (await this.col.all({ email }))
      .map((t) => toView(t.value, now))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id));
  }

  /** Revokes the caller's own token. Returns null when no such token belongs to the caller. */
  async revoke(email: string, id: string): Promise<TokenView | null> {
    if (!/^[0-9a-f]{16}$/.test(id)) return null;
    const cur = await this.col.get(id);
    if (!cur || cur.email !== email) return null;
    const ts = new Date(this.now()).toISOString();
    const next = await this.col.update(id, (r) => (r ? { ...r, revokedAt: r.revokedAt ?? ts } : null));
    if (!next) return null;
    if (!cur.revokedAt) this.audit({ action: "api_token.revoked", email, tokenId: id, meta: { name: cur.name } });
    this.windows.delete(id);
    return toView(next, this.now());
  }

  async verify(raw: string): Promise<VerifyResult> {
    const m = TOKEN_RE.exec(raw.trim());
    if (!m) return { ok: false, reason: "malformed" };
    const rec = await this.col.get(m[1]);
    if (!rec) return { ok: false, reason: "unknown" };
    let expected: Buffer;
    try {
      expected = Buffer.from(this.hashOf(raw.trim(), rec.alg, rec.salt), "hex");
    } catch {
      return { ok: false, reason: "unknown" }; // HMAC token but the server secret was removed
    }
    const actual = Buffer.from(rec.hash, "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return { ok: false, reason: "unknown" };
    const status = statusOf(rec, this.now());
    if (status !== "active") return { ok: false, reason: status };
    this.touch(rec.id);
    return { ok: true, identity: { tokenId: rec.id, email: rec.email, scopes: rec.scopes.filter(isScope) } };
  }

  /** Records last use at most once a minute per token per instance; failures are ignored. */
  private touch(id: string) {
    const now = this.now();
    if (now - (this.touched.get(id) ?? 0) < LAST_USED_THROTTLE_MS) return;
    this.touched.set(id, now);
    if (this.touched.size > 10_000) this.touched.delete(this.touched.keys().next().value as string);
    const ts = new Date(now).toISOString();
    void this.col.update(id, (r) => (r ? { ...r, lastUsedAt: ts } : null)).catch(() => undefined);
  }

  /** Fixed one-minute window per token (per instance). */
  rateLimit(tokenId: string): { allowed: boolean; limit: number; remaining: number; resetSeconds: number } {
    if (this.perMinute <= 0) return { allowed: true, limit: 0, remaining: 0, resetSeconds: 0 };
    const now = this.now();
    let w = this.windows.get(tokenId);
    if (!w || now - w.start >= 60_000) {
      w = { start: now, count: 0 };
      this.windows.set(tokenId, w);
      if (this.windows.size > 10_000) this.windows.delete(this.windows.keys().next().value as string);
    }
    w.count += 1;
    const resetSeconds = Math.max(1, Math.ceil((w.start + 60_000 - now) / 1000));
    return { allowed: w.count <= this.perMinute, limit: this.perMinute, remaining: Math.max(0, this.perMinute - w.count), resetSeconds };
  }
}

export function hasScope(id: PatIdentity | undefined, scope: ApiScope): boolean {
  return !!id && id.scopes.includes(scope);
}

export function getPat(req: Request): PatIdentity | undefined {
  return (req as any).pat as PatIdentity | undefined;
}

export type AuthErrorResponder = (res: Response, status: number, code: string, message: string) => void;

/** `{ error: { code, message } }`, the public API error shape. */
export const restError: AuthErrorResponder = (res, status, code, message) => void res.status(status).json({ error: { code, message } });

/**
 * Authenticates `Authorization: Bearer aura_pat_...`. On success sets req.pat and req.userEmail (so getUserEmail
 * works downstream) and applies the per-token rate limit. Firebase identities are NOT accepted here.
 */
export function requirePat(tokens: TokenService, respond: AuthErrorResponder = restError): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const challenge = (err?: string) => res.setHeader("WWW-Authenticate", `Bearer realm="aura"${err ? `, error="${err}"` : ""}`);
    const a = req.headers.authorization;
    if (typeof a !== "string" || !/^Bearer\s+/i.test(a)) {
      challenge();
      return respond(res, 401, "unauthenticated", "Send a personal access token: Authorization: Bearer aura_pat_...");
    }
    let result: VerifyResult;
    try {
      result = await tokens.verify(a.replace(/^Bearer\s+/i, ""));
    } catch {
      return respond(res, 503, "auth_unavailable", "Token verification is temporarily unavailable");
    }
    if ("reason" in result) {
      challenge("invalid_token");
      const msg = result.reason === "revoked" ? "This token has been revoked" : result.reason === "expired" ? "This token has expired" : "Invalid token";
      if (result.reason === "revoked" || result.reason === "expired") tokens.audit({ action: "api_token.auth_failed", email: null, tokenId: null, meta: { reason: result.reason } });
      return respond(res, 401, result.reason === "revoked" ? "token_revoked" : result.reason === "expired" ? "token_expired" : "invalid_token", msg);
    }
    const identity = (result as { identity: PatIdentity }).identity;
    const rl = tokens.rateLimit(identity.tokenId);
    if (rl.limit) {
      res.setHeader("RateLimit-Limit", String(rl.limit));
      res.setHeader("RateLimit-Remaining", String(rl.remaining));
      res.setHeader("RateLimit-Reset", String(rl.resetSeconds));
    }
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.resetSeconds));
      return respond(res, 429, "rate_limited", `Rate limit of ${rl.limit} requests per minute for this token exceeded`);
    }
    (req as any).pat = identity;
    (req as any).userEmail = identity.email;
    next();
  };
}

/**
 * Token management for the signed-in user (Firebase session). Mount behind the /api auth middleware, e.g. at
 * /api/developer/tokens. PAT-authenticated requests are refused: a token can never mint or revoke tokens.
 *
 *   GET    /       -> { tokens: TokenView[], scopes }
 *   POST   /       { name, scopes, expiresInDays|null } -> 201 { token, tokenInfo }   (token shown once)
 *   DELETE /:id    -> { tokenInfo }
 */
export function createTokenAdminRouter(deps: { tokens: TokenService }): Router {
  const r = Router();
  r.use((req, res, next) => {
    if (getPat(req) || isPatRequest(req)) return restError(res, 403, "forbidden", "Personal access tokens cannot manage tokens; sign in to Aura instead");
    if (!getUserEmail(req)) return restError(res, 401, "unauthenticated", "Authentication required");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  const fail = (res: Response, e: unknown) => {
    if (e instanceof TokenError) return restError(res, e.status, e.code, e.message);
    restError(res, 500, "internal_error", "Token operation failed");
  };
  r.get("/", async (req, res) => {
    try {
      res.json({ tokens: await deps.tokens.list(getUserEmail(req)), scopes: API_SCOPES.map((id) => ({ id, description: SCOPE_DESCRIPTIONS[id] })) });
    } catch (e) {
      fail(res, e);
    }
  });
  r.post("/", async (req, res) => {
    try {
      const b = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const out = await deps.tokens.create(getUserEmail(req), { name: b.name, scopes: b.scopes, expiresInDays: b.expiresInDays });
      res.status(201).json({ token: out.token, tokenInfo: out.view });
    } catch (e) {
      fail(res, e);
    }
  });
  r.delete("/:id", async (req, res) => {
    try {
      const v = await deps.tokens.revoke(getUserEmail(req), req.params.id);
      if (!v) return restError(res, 404, "not_found", "Token not found");
      res.json({ tokenInfo: v });
    } catch (e) {
      fail(res, e);
    }
  });
  return r;
}
