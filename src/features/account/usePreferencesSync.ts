import { useEffect } from "react";
import { useAuth } from "../auth/AuthProvider";
import { needsEmailVerification } from "../auth/guards";
import { startPreferencesSync } from "./preferences";

/**
 * React hook: syncs account preferences while a verified user is signed in; a no-op when signed out.
 * AuthProvider already runs the same (ref-counted) sync, so the app needs no other call site.
 */
export function usePreferencesSync(): void {
  const { status, user } = useAuth();
  const email = status === "authenticated" && user && !needsEmailVerification(user) ? user.email : null;
  useEffect(() => (email ? startPreferencesSync(email) : undefined), [email]);
}
