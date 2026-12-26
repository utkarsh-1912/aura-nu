/**
 * Pure routing / access rules for the auth layer. No React, no Firebase, no globals: every input
 * is passed in so the rules are unit-tested in tests/auth-client.
 */

export type AuthStatus = "loading" | "anonymous" | "authenticated" | "unconfigured";

export interface SessionUser {
  uid: string;
  email: string;
  displayName?: string;
  photoURL?: string;
  emailVerified: boolean;
  /** True for email+password accounts, which must verify their address before entering the app. */
  usesPassword: boolean;
}

export interface KeyValueReader {
  getItem(key: string): string | null;
}

export type AccessDecision = { type: "render" } | { type: "loading" } | { type: "redirect"; to: string };

/** Workspace id used when the user has no remembered active workspace yet. */
export const DEFAULT_WORKSPACE_ID = "ws-aura-core";

export const AUTH_PATHS = ["/login", "/register", "/forgot-password"] as const;
export const VERIFY_PATH = "/verify-email";
export const ONBOARDING_PATH = "/onboarding";

const PROTECTED_PREFIXES = ["/w/", "/org/"];
// App pages outside /w and /org must also wait for the session (they redirect into the workspace shell).
const PROTECTED_EXACT = [ONBOARDING_PATH, "/design", "/w", "/org", "/app", "/inbox", "/meetings", "/graph", "/integrations", "/workflows"];

function stripTrailingSlash(p: string): string {
  return p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p;
}

export function isAuthPath(pathname: string): boolean {
  return (AUTH_PATHS as readonly string[]).includes(stripTrailingSlash(pathname));
}

export function isProtectedPath(pathname: string): boolean {
  const p = stripTrailingSlash(pathname);
  return PROTECTED_EXACT.includes(p) || PROTECTED_PREFIXES.some((pre) => p.startsWith(pre));
}

/**
 * Accepts only same-origin, in-app paths as a post-login target. Rejects absolute / protocol-relative
 * URLs, backslash tricks and the auth screens themselves (which would loop).
 */
export function sanitizeNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let next = raw.trim();
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  // eslint-disable-next-line no-control-regex -- rejects control characters in untrusted redirect paths
  if (/[\u0000-\u001f]/.test(next)) return null;
  if (/^\/+[a-z][a-z0-9+.-]*:/i.test(next)) return null;
  const pathOnly = next.split(/[?#]/)[0];
  if (isAuthPath(pathOnly) || stripTrailingSlash(pathOnly) === VERIFY_PATH) return null;
  if (next.length > 2048) next = next.slice(0, 2048);
  return next;
}

/** `?next=` value from a search string, sanitised. */
export function readNext(search: string): string | null {
  try {
    return sanitizeNext(new URLSearchParams(search).get("next"));
  } catch {
    return null;
  }
}

function withNext(path: string, next: string | null): string {
  return next ? `${path}?next=${encodeURIComponent(next)}` : path;
}

/** Where an unauthenticated visitor of `pathname + search` is sent. */
export function loginRedirect(pathname: string, search = ""): string {
  return withNext("/login", sanitizeNext(pathname + search));
}

export function onboardingKey(email: string): string {
  return `aura-onboarding-${email}`;
}

export interface OnboardingRecord {
  workspaceName: string;
  role: string;
  teamSize: string;
  useCase: string;
  completedAt: string;
}

export function parseOnboarding(raw: string | null): OnboardingRecord | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== "object") return null;
    const { workspaceName, role, teamSize, useCase, completedAt } = v as Record<string, unknown>;
    if (typeof workspaceName !== "string" || !workspaceName.trim()) return null;
    if (typeof completedAt !== "string" || !completedAt) return null;
    return {
      workspaceName,
      role: typeof role === "string" ? role : "",
      teamSize: typeof teamSize === "string" ? teamSize : "",
      useCase: typeof useCase === "string" ? useCase : "",
      completedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Onboarded = an onboarding record exists, or (accounts that predate onboarding) the user already
 * has workspaces stored on this device.
 */
export function hasCompletedOnboarding(store: KeyValueReader, email: string): boolean {
  if (parseOnboarding(store.getItem(onboardingKey(email)))) return true;
  try {
    const ws = JSON.parse(store.getItem(`aura-workspaces-${email}`) || "null");
    return Array.isArray(ws) && ws.length > 0;
  } catch {
    return false;
  }
}

/** The signed-in user's workspace entry point. */
export function workspaceHome(store: KeyValueReader, email: string): string {
  const saved = store.getItem(`aura-active-workspace-id-${email}`);
  const id = saved && /^[\w-]{1,128}$/.test(saved) ? saved : DEFAULT_WORKSPACE_ID;
  return `/w/${id}/dashboard`;
}

export function needsEmailVerification(user: SessionUser): boolean {
  return user.usesPassword && !user.emailVerified;
}

/** Where a freshly authenticated user goes: verify email, then onboarding, then `next` or home. */
export function postAuthDestination(opts: { user: SessionUser; onboarded: boolean; next: string | null; home: string }): string {
  const next = sanitizeNext(opts.next);
  if (needsEmailVerification(opts.user)) return withNext(VERIFY_PATH, next);
  if (!opts.onboarded) return withNext(ONBOARDING_PATH, next);
  return next ?? opts.home;
}

export interface AccessInput {
  pathname: string;
  search: string;
  status: AuthStatus;
  user: SessionUser | null;
  onboarded: boolean;
  home: string;
}

/** Decide what a route should do given the current session. Public paths always render. */
export function resolveAccess(i: AccessInput): AccessDecision {
  const path = stripTrailingSlash(i.pathname);
  const authed = i.status === "authenticated" && !!i.user;

  if (isAuthPath(path)) {
    if (i.status === "loading") return { type: "loading" };
    if (authed) return { type: "redirect", to: postAuthDestination({ user: i.user!, onboarded: i.onboarded, next: readNext(i.search), home: i.home }) };
    return { type: "render" };
  }

  if (path === VERIFY_PATH) {
    if (i.status === "loading") return { type: "loading" };
    if (!authed) return { type: "redirect", to: "/login" };
    if (!needsEmailVerification(i.user!)) {
      return { type: "redirect", to: postAuthDestination({ user: i.user!, onboarded: i.onboarded, next: readNext(i.search), home: i.home }) };
    }
    return { type: "render" };
  }

  if (!isProtectedPath(path)) return { type: "render" };

  if (i.status === "loading") return { type: "loading" };
  if (!authed) return { type: "redirect", to: loginRedirect(i.pathname, i.search) };

  const user = i.user!;
  if (needsEmailVerification(user)) return { type: "redirect", to: withNext(VERIFY_PATH, sanitizeNext(i.pathname + i.search)) };

  if (path === ONBOARDING_PATH) {
    return i.onboarded ? { type: "redirect", to: readNext(i.search) ?? i.home } : { type: "render" };
  }
  if (!i.onboarded) return { type: "redirect", to: withNext(ONBOARDING_PATH, sanitizeNext(i.pathname + i.search)) };
  return { type: "render" };
}
