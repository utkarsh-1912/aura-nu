import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { isFirebaseConfigured } from "./config";
import { isAuthPath, isProtectedPath, needsEmailVerification, VERIFY_PATH, type AuthStatus, type SessionUser } from "./guards";
import { prefetchWorkspace } from "./prefetch";
import { safeStorage } from "./storage";
import { setSentryUser, clearSentryUser } from "../../sentry";
import { clearUserCaches } from "../../mobile/swRegister";

/**
 * Session state for the whole app. The Firebase SDK is loaded with dynamic import() so public pages
 * paint without it: on public paths it loads when the browser is idle, on auth/app paths at once.
 */

interface AuthContextValue {
  status: AuthStatus;
  user: SessionUser | null;
  configured: boolean;
  /** Start loading Firebase now (idempotent). Called by guarded routes. */
  ensureLoaded: () => void;
  /** Re-read the current user from Firebase (after email verification or profile change). */
  refreshUser: () => Promise<SessionUser | null>;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Keys from the removed demo/guest mode; deleted on boot so no stale guest session survives. */
const LEGACY_KEYS = ["aura-user"];

export function toSessionUser(u: User | null): SessionUser | null {
  if (!u || !u.email) return null;
  return {
    uid: u.uid,
    email: u.email,
    displayName: u.displayName || undefined,
    photoURL: u.photoURL || undefined,
    emailVerified: u.emailVerified,
    usesPassword: u.providerData.some((p) => p.providerId === "password"),
  };
}

type FirebaseModules = { auth: import("firebase/auth").Auth | null; sdk: typeof import("firebase/auth") };
let modulesPromise: Promise<FirebaseModules> | null = null;

/** Lazily load the Firebase app + auth SDK once. Shared with the auth screens. */
export function loadFirebaseAuth(): Promise<FirebaseModules> {
  if (!modulesPromise) {
    modulesPromise = Promise.all([import("../../firebase"), import("firebase/auth")]).then(([fb, sdk]) => ({ auth: fb.auth, sdk }));
    modulesPromise.catch(() => {
      modulesPromise = null;
    });
  }
  return modulesPromise;
}

function isPublicPath(pathname: string): boolean {
  return !isProtectedPath(pathname) && !isAuthPath(pathname) && pathname !== VERIFY_PATH && pathname !== "/app";
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>(isFirebaseConfigured ? "loading" : "unconfigured");
  const [user, setUser] = useState<SessionUser | null>(null);
  const started = useRef(false);
  const prevEmail = useRef<string | null>(null);

  const ensureLoaded = useCallback(() => {
    if (started.current || !isFirebaseConfigured) return;
    started.current = true;
    loadFirebaseAuth()
      .then(({ auth, sdk }) => {
        if (!auth) {
          setStatus("unconfigured");
          return;
        }
        sdk.onAuthStateChanged(auth, (fbUser) => {
          const next = toSessionUser(fbUser);
          setUser(next);
          setStatus(next ? "authenticated" : "anonymous");
        });
      })
      .catch((err) => {
        console.error("Could not load authentication:", err);
        started.current = false;
        setStatus("anonymous");
      });
  }, []);

  // Boot: drop legacy guest keys; load Firebase now on app/auth paths, at idle on public pages.
  useEffect(() => {
    for (const k of LEGACY_KEYS) safeStorage.removeItem(k);
    if (!isFirebaseConfigured) return;
    if (!isPublicPath(window.location.pathname)) {
      ensureLoaded();
      return;
    }
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(ensureLoaded, { timeout: 4000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = window.setTimeout(ensureLoaded, 1500);
    return () => window.clearTimeout(t);
  }, [ensureLoaded]);

  // Per-user side effects: error-reporting identity, cache isolation on account switch, chunk warm-up.
  useEffect(() => {
    const cur = user?.email ?? null;
    if (prevEmail.current && cur !== prevEmail.current) clearUserCaches();
    prevEmail.current = cur;
    if (cur) {
      setSentryUser(cur);
      prefetchWorkspace();
    } else if (status === "anonymous") {
      clearSentryUser();
    }
  }, [user?.email, status]);

  // Account-synced preferences (src/features/account/preferences.ts): runs only while a verified user is
  // signed in. Loaded on demand so public pages do not download the sync engine.
  const syncEmail = status === "authenticated" && user && !needsEmailVerification(user) ? user.email : null;
  useEffect(() => {
    if (!syncEmail) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    import("../account/preferences")
      .then((m) => {
        if (!cancelled) stop = m.startPreferencesSync(syncEmail);
      })
      .catch((err) => console.warn("Preference sync unavailable:", err));
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [syncEmail]);

  const refreshUser = useCallback(async () => {
    const { auth } = await loadFirebaseAuth();
    const cur = auth?.currentUser;
    if (!cur) return null;
    await cur.reload();
    const fresh = auth?.currentUser ?? null;
    // Refresh the ID token so the server sees the new email_verified claim.
    if (fresh?.emailVerified) await fresh.getIdToken(true);
    const next = toSessionUser(fresh);
    setUser(next);
    setStatus(next ? "authenticated" : "anonymous");
    return next;
  }, []);

  const signOut = useCallback(async () => {
    try {
      const { auth, sdk } = await loadFirebaseAuth();
      if (auth) await sdk.signOut(auth);
    } catch (err) {
      console.error("Sign-out failed:", err);
    }
    clearUserCaches();
    clearSentryUser();
    void import("../account/remote").then((m) => m.resetRemoteOnboarding()).catch(() => undefined);
    for (const k of LEGACY_KEYS) safeStorage.removeItem(k);
    setUser(null);
    setStatus(isFirebaseConfigured ? "anonymous" : "unconfigured");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ status, user, configured: isFirebaseConfigured, ensureLoaded, refreshUser, signOut }),
    [status, user, ensureLoaded, refreshUser, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
