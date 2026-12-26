import { describe, expect, it } from "vitest";
import {
  DEFAULT_WORKSPACE_ID,
  hasCompletedOnboarding,
  isProtectedPath,
  loginRedirect,
  onboardingKey,
  parseOnboarding,
  postAuthDestination,
  readNext,
  resolveAccess,
  sanitizeNext,
  workspaceHome,
  type AccessInput,
  type SessionUser,
} from "../../src/features/auth/guards";
import { mapAuthError } from "../../src/features/auth/errors";
import { checkPassword, isStrongPassword, isValidEmail } from "../../src/features/auth/password";
import { enabledSocialProviders } from "../../src/features/auth/config";

const store = (o: Record<string, string> = {}) => ({ getItem: (k: string) => (k in o ? o[k] : null) });
const verified: SessionUser = { uid: "u1", email: "a@corp.com", emailVerified: true, usesPassword: true };
const unverified: SessionUser = { ...verified, emailVerified: false };
const google: SessionUser = { ...verified, emailVerified: false, usesPassword: false };
const HOME = "/w/ws-1/dashboard";
const base = (o: Partial<AccessInput>): AccessInput => ({ pathname: "/", search: "", status: "anonymous", user: null, onboarded: true, home: HOME, ...o });
const record = JSON.stringify({ workspaceName: "Acme", role: "Product", teamSize: "2-10", useCase: "projects", completedAt: "2026-01-01T00:00:00Z" });

describe("sanitizeNext", () => {
  it("accepts in-app paths with query", () => {
    expect(sanitizeNext("/w/ws-1/note/n1?x=1")).toBe("/w/ws-1/note/n1?x=1");
  });
  it.each(["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", "/login", "/register?next=/w", "/verify-email", "", "w/abc"])("rejects %s", (v) => {
    expect(sanitizeNext(v)).toBeNull();
  });
  it("rejects null and raw control characters", () => {
    expect(sanitizeNext(null)).toBeNull();
    expect(sanitizeNext("/w\n//evil")).toBeNull();
  });
  it("readNext decodes the query param", () => {
    expect(readNext("?next=%2Fw%2Fws-1%2Fdashboard")).toBe("/w/ws-1/dashboard");
    expect(readNext("?next=https%3A%2F%2Fevil.com")).toBeNull();
    expect(readNext("")).toBeNull();
  });
});

describe("paths", () => {
  it("classifies protected paths", () => {
    for (const p of ["/w/x/dashboard", "/org/o1", "/org/o1/admin", "/onboarding", "/design", "/app", "/w", "/inbox", "/meetings", "/graph", "/integrations", "/workflows"]) expect(isProtectedPath(p)).toBe(true);
    for (const p of ["/", "/pricing", "/demo", "/login", "/status", "/organization"]) expect(isProtectedPath(p)).toBe(false);
  });
  it("loginRedirect carries next", () => {
    expect(loginRedirect("/w/ws-1/note/n1", "?q=a")).toBe("/login?next=%2Fw%2Fws-1%2Fnote%2Fn1%3Fq%3Da");
    expect(loginRedirect("/login")).toBe("/login");
  });
});

describe("onboarding + home", () => {
  it("parses the contract record", () => {
    expect(parseOnboarding(record)?.workspaceName).toBe("Acme");
    expect(parseOnboarding("{}")).toBeNull();
    expect(parseOnboarding("not json")).toBeNull();
    expect(parseOnboarding(JSON.stringify({ workspaceName: " ", completedAt: "x" }))).toBeNull();
  });
  it("is onboarded by record or legacy workspaces", () => {
    expect(onboardingKey("a@corp.com")).toBe("aura-onboarding-a@corp.com");
    expect(hasCompletedOnboarding(store({ "aura-onboarding-a@corp.com": record }), "a@corp.com")).toBe(true);
    expect(hasCompletedOnboarding(store({ "aura-workspaces-a@corp.com": JSON.stringify([{ id: "w" }]) }), "a@corp.com")).toBe(true);
    expect(hasCompletedOnboarding(store({ "aura-workspaces-a@corp.com": "[]" }), "a@corp.com")).toBe(false);
    expect(hasCompletedOnboarding(store(), "a@corp.com")).toBe(false);
  });
  it("workspaceHome uses the remembered workspace when safe", () => {
    expect(workspaceHome(store({ "aura-active-workspace-id-a@corp.com": "ws-9" }), "a@corp.com")).toBe("/w/ws-9/dashboard");
    expect(workspaceHome(store({ "aura-active-workspace-id-a@corp.com": "../x" }), "a@corp.com")).toBe(`/w/${DEFAULT_WORKSPACE_ID}/dashboard`);
    expect(workspaceHome(store(), "a@corp.com")).toBe(`/w/${DEFAULT_WORKSPACE_ID}/dashboard`);
  });
});

describe("postAuthDestination", () => {
  it("orders verify -> onboarding -> next -> home", () => {
    expect(postAuthDestination({ user: unverified, onboarded: true, next: "/org/o1", home: HOME })).toBe("/verify-email?next=%2Forg%2Fo1");
    expect(postAuthDestination({ user: verified, onboarded: false, next: null, home: HOME })).toBe("/onboarding");
    expect(postAuthDestination({ user: verified, onboarded: true, next: "/org/o1", home: HOME })).toBe("/org/o1");
    expect(postAuthDestination({ user: verified, onboarded: true, next: "https://evil.com", home: HOME })).toBe(HOME);
  });
  it("does not require verification for social sign-in", () => {
    expect(postAuthDestination({ user: google, onboarded: true, next: null, home: HOME })).toBe(HOME);
  });
});

describe("resolveAccess", () => {
  it("always renders public pages, even while loading", () => {
    expect(resolveAccess(base({ pathname: "/pricing", status: "loading" }))).toEqual({ type: "render" });
    expect(resolveAccess(base({ pathname: "/", status: "authenticated", user: verified }))).toEqual({ type: "render" });
  });
  it("waits on protected and auth routes while the session resolves", () => {
    expect(resolveAccess(base({ pathname: "/w/ws-1/dashboard", status: "loading" }))).toEqual({ type: "loading" });
    expect(resolveAccess(base({ pathname: "/login", status: "loading" }))).toEqual({ type: "loading" });
  });
  it("sends anonymous or unconfigured users to login with next", () => {
    expect(resolveAccess(base({ pathname: "/w/ws-1/note/n1" }))).toEqual({ type: "redirect", to: "/login?next=%2Fw%2Fws-1%2Fnote%2Fn1" });
    expect(resolveAccess(base({ pathname: "/onboarding", status: "unconfigured" }))).toEqual({ type: "redirect", to: "/login?next=%2Fonboarding" });
  });
  it("renders auth pages for anonymous and unconfigured users", () => {
    expect(resolveAccess(base({ pathname: "/login" }))).toEqual({ type: "render" });
    expect(resolveAccess(base({ pathname: "/register", status: "unconfigured" }))).toEqual({ type: "render" });
  });
  it("redirects signed-in users away from login to next or home", () => {
    expect(resolveAccess(base({ pathname: "/login", search: "?next=%2Forg%2Fo1", status: "authenticated", user: verified }))).toEqual({ type: "redirect", to: "/org/o1" });
    expect(resolveAccess(base({ pathname: "/register/", status: "authenticated", user: verified }))).toEqual({ type: "redirect", to: HOME });
  });
  it("gates unverified password users", () => {
    expect(resolveAccess(base({ pathname: "/w/ws-1/dashboard", status: "authenticated", user: unverified }))).toEqual({
      type: "redirect",
      to: "/verify-email?next=%2Fw%2Fws-1%2Fdashboard",
    });
    expect(resolveAccess(base({ pathname: "/verify-email", status: "authenticated", user: unverified }))).toEqual({ type: "render" });
    expect(resolveAccess(base({ pathname: "/verify-email", status: "authenticated", user: verified }))).toEqual({ type: "redirect", to: HOME });
    expect(resolveAccess(base({ pathname: "/verify-email" }))).toEqual({ type: "redirect", to: "/login" });
  });
  it("routes users without onboarding to /onboarding and back", () => {
    expect(resolveAccess(base({ pathname: "/org/o1", status: "authenticated", user: verified, onboarded: false }))).toEqual({ type: "redirect", to: "/onboarding?next=%2Forg%2Fo1" });
    expect(resolveAccess(base({ pathname: "/onboarding", status: "authenticated", user: verified, onboarded: false }))).toEqual({ type: "render" });
    expect(resolveAccess(base({ pathname: "/onboarding", status: "authenticated", user: verified, onboarded: true }))).toEqual({ type: "redirect", to: HOME });
    expect(resolveAccess(base({ pathname: "/w/ws-1/dashboard", status: "authenticated", user: verified }))).toEqual({ type: "render" });
  });
});

describe("auth errors, password rules, providers", () => {
  it("maps Firebase codes to human text", () => {
    expect(mapAuthError({ code: "auth/too-many-requests" }).message).toMatch(/Too many attempts/);
    expect(mapAuthError({ code: "auth/invalid-credential" })).toEqual({ field: "form", message: "Incorrect email or password." });
    expect(mapAuthError(new Error("Firebase: Error (auth/email-already-in-use).")).field).toBe("email");
    expect(mapAuthError({ code: "auth/something-new" }).message).toBe("Something went wrong. Try again.");
  });
  it("enforces password rules", () => {
    expect(isStrongPassword("short")).toBe(false);
    expect(isStrongPassword("Longenough12!")).toBe(true);
    expect(checkPassword("abcdefghij").filter((r) => r.ok).map((r) => r.id)).toEqual(["length"]);
    expect(isValidEmail("a@corp.com")).toBe(true);
    expect(isValidEmail("a@corp")).toBe(false);
  });
  it("parses enabled social providers", () => {
    expect(enabledSocialProviders(undefined)).toEqual(["google"]);
    expect(enabledSocialProviders("google, github")).toEqual(["google", "github"]);
    expect(enabledSocialProviders("none")).toEqual([]);
  });
});
