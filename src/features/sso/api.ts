/**
 * SSO client helpers. Pure (no firebase import) so they are unit-testable and cheap to import.
 *
 *  - isSsoEnabled(): "Continue with SSO" is shown only when VITE_AUTH_PROVIDERS lists "sso" (set it once at least
 *    one org has a SAML/OIDC provider in Firebase Identity Platform).
 *  - discoverSso(email): public GET /api/sso/discover; returns the provider id for a verified domain.
 *  - admin calls for GET/PUT /api/org/:orgId/sso, verify-domain and test.
 */
export type SsoProviderType = "saml" | "oidc";

const env: Record<string, string | undefined> = ((import.meta as any).env ?? {}) as Record<string, string | undefined>;

export function isSsoEnabled(raw: string | undefined = env.VITE_AUTH_PROVIDERS): boolean {
  return (raw ?? "").split(",").map((s) => s.trim().toLowerCase()).includes("sso");
}

export function providerTypeOf(providerId: string): SsoProviderType | null {
  if (/^saml\.[A-Za-z0-9._-]{1,60}$/.test(providerId)) return "saml";
  if (/^oidc\.[A-Za-z0-9._-]{1,60}$/.test(providerId)) return "oidc";
  return null;
}

export type DiscoverResult =
  | { ok: true; providerId: string; type: SsoProviderType }
  | { ok: false; code: "INVALID_EMAIL" | "SSO_NOT_CONFIGURED" | "RATE_LIMITED" | "SSO_UNAVAILABLE"; message: string };

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function discoverSso(email: string, fetchFn: FetchFn = (i, init) => fetch(i, init)): Promise<DiscoverResult> {
  const e = email.trim().toLowerCase();
  const domain = /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(e)?.[1];
  if (!domain) return { ok: false, code: "INVALID_EMAIL", message: "Enter your work email address." };
  let res: Response;
  try {
    res = await fetchFn(`/api/sso/discover?email=${encodeURIComponent(e)}`, { headers: { Accept: "application/json" } });
  } catch {
    return { ok: false, code: "SSO_UNAVAILABLE", message: "Network error. Check your connection and try again." };
  }
  const body = (await res.json().catch(() => ({}))) as { providerId?: unknown };
  if (res.ok && typeof body.providerId === "string") {
    const type = providerTypeOf(body.providerId);
    if (type) return { ok: true, providerId: body.providerId, type };
  }
  if (res.status === 400) return { ok: false, code: "INVALID_EMAIL", message: "Enter your work email address." };
  if (res.status === 404) {
    return {
      ok: false,
      code: "SSO_NOT_CONFIGURED",
      message: `Single sign-on is not set up for ${domain}. Sign in another way, or ask your administrator to configure SSO.`,
    };
  }
  if (res.status === 429) return { ok: false, code: "RATE_LIMITED", message: "Too many attempts. Wait a minute and try again." };
  return { ok: false, code: "SSO_UNAVAILABLE", message: "Single sign-on is unavailable right now. Try again shortly." };
}

/** Firebase errors specific to SAML/OIDC sign-in, mapped to admin-actionable text. Falls back to null. */
export function ssoFirebaseError(code: string): string | null {
  switch (code) {
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return "This SSO provider is not enabled in Firebase Authentication. An administrator must enable it.";
    case "auth/invalid-provider-id":
    case "auth/argument-error":
      return "The SSO provider id is not registered in Firebase. Check the provider id in your SSO settings.";
    case "auth/account-exists-with-different-credential":
      return "An account with this email already uses another sign-in method. Sign in with it once, then ask your administrator to link SSO.";
    case "auth/user-disabled":
      return "This account has been disabled. Contact your workspace administrator.";
    case "auth/unauthorized-domain":
      return "This site is not an authorized domain in Firebase Authentication settings.";
    default:
      return null;
  }
}

// ── Admin API ──────────────────────────────────────────────────────────────────────────────────────

export interface SsoDomainView {
  domain: string;
  verified: boolean;
  token: string;
  verifiedAt: string | null;
}
export interface SsoConfigView {
  orgId: string;
  enabled: boolean;
  type: SsoProviderType;
  providerId: string;
  domains: SsoDomainView[];
  enforce: boolean;
  lastTest: { providerId: string; email: string; at: string } | null;
  updatedBy: string;
  updatedAt: string;
}
export interface SsoSettingsResponse {
  config: SsoConfigView;
  txtRecordPrefix: string;
  configured: boolean;
}
export class SsoApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit, fetchFn?: FetchFn): Promise<T> {
  const f: FetchFn = fetchFn ?? (async (i, o) => (await import("../../lib/apiClient")).apiFetch(i, o));
  const res = await f(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof body?.error === "string" ? body.error : res.status === 403 ? "Only organization owners and admins can manage SSO." : "Request failed.";
    throw new SsoApiError(msg, res.status, typeof body?.code === "string" ? body.code : undefined);
  }
  return body as T;
}

const base = (orgId: string) => `/api/org/${encodeURIComponent(orgId)}/sso`;

export const ssoAdminApi = {
  get: (orgId: string, f?: FetchFn) => call<SsoSettingsResponse>(base(orgId), undefined, f),
  save: (orgId: string, body: { type: SsoProviderType; providerId: string; domains: string[]; enabled: boolean; enforce: boolean }, f?: FetchFn) =>
    call<SsoSettingsResponse>(base(orgId), { method: "PUT", body: JSON.stringify(body) }, f),
  verifyDomain: (orgId: string, domain: string, f?: FetchFn) =>
    call<SsoSettingsResponse>(`${base(orgId)}/verify-domain`, { method: "POST", body: JSON.stringify({ domain }) }, f),
  test: (orgId: string, idToken: string, f?: FetchFn) =>
    call<SsoSettingsResponse & { ok: true; email: string; providerId: string }>(`${base(orgId)}/test`, { method: "POST", body: JSON.stringify({ idToken }) }, f),
};

/** True when an API response is the server-side enforcement rejection (403 SSO_REQUIRED). */
export function isSsoRequired(status: number, body: unknown): body is { code: "SSO_REQUIRED"; providerId: string; error: string } {
  return status === 403 && !!body && typeof body === "object" && (body as { code?: unknown }).code === "SSO_REQUIRED";
}
