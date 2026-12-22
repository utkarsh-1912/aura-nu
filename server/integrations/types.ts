import type { ConnectorActionInfo, ConnectorAuth, ConnectorCategory, ConnectorField, IntegrationActionId } from "../../src/features/integrations/types";
import type { HttpClient, Resolver } from "./http";

export type { IntegrationActionId };

/** Error whose message is safe to show the user (already free of secrets). */
export class IntegrationError extends Error {
  constructor(readonly code: string, message: string, readonly status = 400, readonly retryable = false) {
    super(message);
  }
}

/** Fixed API hosts. Overridable only by tests (ConnectorContext.endpoints). */
export const DEFAULT_ENDPOINTS = {
  github: "https://api.github.com",
  linear: "https://api.linear.app",
  notion: "https://api.notion.com",
  resend: "https://api.resend.com",
  googleDrive: "https://www.googleapis.com",
  googleUpload: "https://www.googleapis.com",
  googleCalendar: "https://www.googleapis.com",
  googleOAuth: "https://oauth2.googleapis.com",
  googleAccounts: "https://accounts.google.com",
  slack: "https://slack.com",
  microsoftGraph: "https://graph.microsoft.com",
  microsoftLogin: "https://login.microsoftonline.com",
};
export type Endpoints = typeof DEFAULT_ENDPOINTS;

export interface ConnectorContext {
  http: HttpClient;
  env: Record<string, string | undefined>;
  now: () => number;
  endpoints: Endpoints;
  /** Dev/tests: allow private addresses and http. Never true in production. */
  allowPrivate: boolean;
  /** Enforce provider host allow-lists on webhook URLs (false only in tests that point at a local server). */
  strictHosts: boolean;
  resolver?: Resolver;
  /** OAuth connectors: returns a valid access token, refreshing it when needed. */
  accessToken?: () => Promise<string>;
}

export interface Secrets { [k: string]: string }

export interface PreparedConnection {
  secrets: Secrets;
  config: Record<string, string>;
  /** Short non-secret label of the account or endpoint ("hooks.slack.com", "octocat"). */
  account: string | null;
}

export interface ResolvedConnection {
  id: string;
  connectorId: string;
  label: string;
  secrets: Secrets;
  config: Record<string, string>;
}

export interface OAuthProviderConfig {
  provider: "google" | "slack" | "microsoft";
  clientIdEnv: string;
  clientSecretEnv: string;
  scopes: string[];
  pkce: boolean;
}

export interface ActionDef extends ConnectorActionInfo {
  run(args: Record<string, any>, conn: ResolvedConnection, ctx: ConnectorContext): Promise<unknown>;
}

export interface ConnectorDef {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  auth: ConnectorAuth;
  fields: ConnectorField[];
  actions: ActionDef[];
  triggers?: { id: "webhook"; name: string; description: string }[];
  /** Env vars required before the connector is offered (OAuth client credentials etc.). */
  envVars?: string[];
  setup: string[];
  docsUrl?: string;
  oauth?: OAuthProviderConfig;
  /** Generates its own secrets (signing secret, feed token) instead of taking them from the user. */
  generatesSecret?: "signing" | "feed";
  /** Validates user input; returns the secrets to encrypt and the config to store. */
  prepare?(input: { credentials: Record<string, string>; config: Record<string, string> }, ctx: ConnectorContext): Promise<PreparedConnection>;
  /** Real check against the provider. Webhook connectors post a labelled test message. */
  test?(conn: ResolvedConnection, ctx: ConnectorContext): Promise<string>;
  /** Run test() before saving a new connection and refuse credentials the provider rejects. */
  testOnConnect?: boolean;
}

// ── helpers shared by connectors ─────────────────────────────────────────

export const field = (key: string, label: string, o: Partial<ConnectorField> = {}): ConnectorField => ({
  key, label, type: "text", required: true, secret: false, ...o,
});

export function str(args: Record<string, any>, key: string, max: number, required = true): string {
  const v = args[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new IntegrationError("invalid_args", `${key} is required`);
    return "";
  }
  if (typeof v !== "string" && typeof v !== "number") throw new IntegrationError("invalid_args", `${key} must be a string`);
  const s = String(v);
  if (s.length > max) throw new IntegrationError("invalid_args", `${key} is longer than ${max} characters`);
  return s;
}

/** Maps a provider HTTP error to a safe IntegrationError (provider message is redacted by the caller's layer). */
export function providerError(provider: string, status: number, detail?: string): IntegrationError {
  const d = detail ? `: ${detail.slice(0, 300)}` : "";
  if (status === 401 || status === 403) return new IntegrationError("unauthorized", `${provider} rejected the credentials (${status})${d}`, 400);
  if (status === 404) return new IntegrationError("not_found", `${provider} could not find the target (404)${d}`, 400);
  if (status === 429) return new IntegrationError("rate_limited", `${provider} rate limit reached (429)`, 429, true);
  if (status >= 500) return new IntegrationError("upstream_error", `${provider} is unavailable (${status})`, 502, true);
  if (status >= 300 && status < 400) return new IntegrationError("redirect", `${provider} answered with a redirect (${status}); redirects are not followed`, 400);
  return new IntegrationError("rejected", `${provider} rejected the request (${status})${d}`, 400);
}

export async function jsonCall(ctx: ConnectorContext, provider: string, req: { method?: string; url: string; headers?: Record<string, string>; body?: unknown; form?: Record<string, string> }) {
  const headers: Record<string, string> = { ...(req.headers ?? {}) };
  let body: string | undefined;
  if (req.form) { body = new URLSearchParams(req.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
  else if (req.body !== undefined) { body = JSON.stringify(req.body); headers["content-type"] ??= "application/json"; }
  const res = await ctx.http.request({ method: req.method ?? (body ? "POST" : "GET"), url: req.url, headers, body });
  const data = res.json();
  if (res.status < 200 || res.status >= 300) {
    const msg = data && typeof data === "object" ? String((data as any).message ?? (data as any).error?.message ?? (data as any).error_description ?? (data as any).error ?? "") : "";
    throw providerError(provider, res.status, msg);
  }
  return data as any;
}
