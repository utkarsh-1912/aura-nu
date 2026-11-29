import React, { useEffect } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthProvider";
import FullScreenLoader from "./FullScreenLoader";
import { hasCompletedOnboarding, needsEmailVerification, resolveAccess, workspaceHome } from "./guards";
import { useRemoteOnboarding } from "./useRemoteOnboarding";
import { prefetchWorkspace } from "./prefetch";
import { safeStorage } from "./storage";

/** The signed-in user's workspace entry path (falls back to the default workspace). */
export function useWorkspaceHome(): string {
  const { user } = useAuth();
  return user ? workspaceHome(safeStorage, user.email) : "/login";
}

/**
 * Wraps auth, onboarding and app routes. Applies `resolveAccess` (src/features/auth/guards.ts):
 * shows the full-screen loader while the session resolves, redirects anonymous users to
 * /login?next=..., and sends signed-in users to verify-email / onboarding / their workspace.
 */
export default function Guard({ children }: { children: React.ReactNode }) {
  const { status, user, ensureLoaded } = useAuth();
  const { pathname, search } = useLocation();

  useEffect(() => {
    ensureLoaded();
  }, [ensureLoaded]);

  const localOnboarded = user ? hasCompletedOnboarding(safeStorage, user.email) : false;
  // No local record (e.g. a new device): ask the account before sending the user to /onboarding.
  const remote = useRemoteOnboarding(status === "authenticated" && user && !needsEmailVerification(user) && !localOnboarded ? user.email : null);
  const onboarded = localOnboarded || remote === "found";
  const home = user ? workspaceHome(safeStorage, user.email) : "/login";
  const decision = remote === "checking" ? ({ type: "loading" } as const) : resolveAccess({ pathname, search, status, user, onboarded, home });

  // While the session resolves on a workspace URL, download the workspace chunk in parallel.
  useEffect(() => {
    if (decision.type === "loading" && pathname.startsWith("/w/")) prefetchWorkspace();
  }, [decision.type, pathname]);

  if (decision.type === "loading") return <FullScreenLoader label={remote === "checking" ? "Loading your workspace" : "Checking your session"} />;
  if (decision.type === "redirect") return <Navigate to={decision.to} replace />;
  return <>{children}</>;
}
