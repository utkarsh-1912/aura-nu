/**
 * OAuth 2.0 authorization-code flow with state (single use, 10 minute expiry, bound to the user) and PKCE S256
 * where the provider supports it (Google, Microsoft). Slack's v2 flow is used with state + client secret.
 * Token endpoints are called server-side only; tokens are stored encrypted with the connection.
 */
import { pkcePair, randomToken } from "./crypto";
import { IntegrationError, providerError, type ConnectorContext, type ConnectorDef, type Endpoints } from "./types";

export const STATE_TTL_MS = 10 * 60_000;

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** ms epoch */
  expiresAt?: number;
  scope?: string;
  account?: string | null;
}

interface ProviderEndpoints {
  authorize(ep: Endpoints, env: ConnectorContext["env"]): string;
  token(ep: Endpoints, env: ConnectorContext["env"]): string;
  revoke?(ep: Endpoints): string;
  extra: Record<string, string>;
  /** Slack: bot scopes go in `scope`, joined with commas. */
  scopeSep: string;
}

const tenantOf = (env: ConnectorContext["env"]) => {
  const t = (env.MICROSOFT_OAUTH_TENANT || "common").trim();
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(t)) throw new IntegrationError("misconfigured", "MICROSOFT_OAUTH_TENANT is invalid", 500);
  return t;
};

export const PROVIDERS: Record<"google" | "slack" | "microsoft", ProviderEndpoints> = {
  google: {
    authorize: (ep) => `${ep.googleAccounts}/o/oauth2/v2/auth`,
    token: (ep) => `${ep.googleOAuth}/token`,
    revoke: (ep) => `${ep.googleOAuth}/revoke`,
    extra: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    scopeSep: " ",
  },
  slack: {
    authorize: (ep) => `${ep.slack}/oauth/v2/authorize`,
    token: (ep) => `${ep.slack}/api/oauth.v2.access`,
    extra: {},
    scopeSep: ",",
  },
  microsoft: {
    authorize: (ep, env) => `${ep.microsoftLogin}/${tenantOf(env)}/oauth2/v2.0/authorize`,
    token: (ep, env) => `${ep.microsoftLogin}/${tenantOf(env)}/oauth2/v2.0/token`,
    extra: { response_mode: "query", prompt: "select_account" },
    scopeSep: " ",
  },
};

export function oauthClient(def: ConnectorDef, env: ConnectorContext["env"]) {
  const o = def.oauth;
  if (!o) throw new IntegrationError("not_oauth", `${def.name} does not use OAuth`);
  const clientId = env[o.clientIdEnv]?.trim();
  const clientSecret = env[o.clientSecretEnv]?.trim();
  if (!clientId || !clientSecret) throw new IntegrationError("requires_setup", `${def.name} requires ${o.clientIdEnv} and ${o.clientSecretEnv} on the server`, 503);
  return { ...o, clientId, clientSecret, endpoints: PROVIDERS[o.provider] };
}

/** Builds the provider authorize URL. The caller stores {state -> verifier, user, connector} server-side. */
export function buildAuthorizeUrl(def: ConnectorDef, ctx: ConnectorContext, redirectUri: string) {
  const c = oauthClient(def, ctx.env);
  const state = randomToken(32);
  const pkce = c.pkce ? pkcePair() : null;
  const u = new URL(c.endpoints.authorize(ctx.endpoints, ctx.env));
  u.searchParams.set("client_id", c.clientId);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("scope", c.scopes.join(c.endpoints.scopeSep));
  u.searchParams.set("state", state);
  if (pkce) { u.searchParams.set("code_challenge", pkce.challenge); u.searchParams.set("code_challenge_method", "S256"); }
  for (const [k, v] of Object.entries(c.endpoints.extra)) u.searchParams.set(k, v);
  return { url: u.toString(), state, verifier: pkce?.verifier ?? null };
}

async function tokenRequest(def: ConnectorDef, ctx: ConnectorContext, form: Record<string, string>): Promise<TokenSet> {
  const c = oauthClient(def, ctx.env);
  const res = await ctx.http.request({
    method: "POST", url: c.endpoints.token(ctx.endpoints, ctx.env),
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, ...form }).toString(),
    timeoutMs: 15_000,
  });
  const j = res.json() as any;
  if (res.status < 200 || res.status >= 300 || !j || j.ok === false) {
    const err = String(j?.error ?? "");
    if (err === "invalid_grant") throw new IntegrationError("needs_reauth", `${def.name} authorization expired or was revoked; connect again`, 400);
    throw providerError(def.name, res.status >= 300 ? res.status : 400, err || undefined);
  }
  // Slack: bot token at top level; Google/Microsoft: standard fields.
  const accessToken = String(j.access_token ?? "");
  if (!accessToken) throw new IntegrationError("rejected", `${def.name} returned no access token`);
  const expiresIn = Number(j.expires_in);
  return {
    accessToken,
    refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : undefined,
    expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? ctx.now() + expiresIn * 1000 : undefined,
    scope: typeof j.scope === "string" ? j.scope : undefined,
    account: j.team?.name ? `Slack: ${String(j.team.name).slice(0, 100)}` : null,
  };
}

export function exchangeCode(def: ConnectorDef, ctx: ConnectorContext, code: string, redirectUri: string, verifier: string | null) {
  if (!code || code.length > 2048) throw new IntegrationError("invalid_code", "missing or invalid authorization code");
  return tokenRequest(def, ctx, { grant_type: "authorization_code", code, redirect_uri: redirectUri, ...(verifier ? { code_verifier: verifier } : {}) });
}

export async function refreshTokens(def: ConnectorDef, ctx: ConnectorContext, refreshToken: string): Promise<TokenSet> {
  const t = await tokenRequest(def, ctx, { grant_type: "refresh_token", refresh_token: refreshToken });
  return { ...t, refreshToken: t.refreshToken ?? refreshToken }; // Google keeps the old refresh token valid
}

/** Best-effort token revocation on disconnect (Google only exposes a revoke endpoint here). */
export async function revokeToken(def: ConnectorDef, ctx: ConnectorContext, token: string): Promise<boolean> {
  const p = def.oauth ? PROVIDERS[def.oauth.provider] : null;
  if (!p?.revoke) return false;
  const res = await ctx.http.request({ method: "POST", url: p.revoke(ctx.endpoints), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }).toString(), timeoutMs: 8000 }).catch(() => null);
  return !!res && res.status === 200;
}
