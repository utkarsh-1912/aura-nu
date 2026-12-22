/**
 * Firebase SAML / OIDC sign-in. Provider ids come from Firebase Identity Platform (Authentication > Sign-in method),
 * e.g. `saml.acme` or `oidc.okta`.
 */
import { deleteApp, initializeApp } from "firebase/app";
import {
  OAuthProvider,
  SAMLAuthProvider,
  browserLocalPersistence,
  getAuth,
  inMemoryPersistence,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type AuthProvider,
} from "firebase/auth";
import { firebaseConfig } from "../auth/config";
import { authErrorCode } from "../auth/errors";
import { providerTypeOf } from "./api";

export function buildSsoProvider(providerId: string, email?: string): AuthProvider {
  const type = providerTypeOf(providerId);
  if (type === "saml") return new SAMLAuthProvider(providerId);
  if (type === "oidc") {
    const p = new OAuthProvider(providerId);
    if (email) p.setCustomParameters({ login_hint: email });
    p.addScope("email");
    return p;
  }
  throw Object.assign(new Error("Invalid SSO provider id"), { code: "auth/invalid-provider-id" });
}

/** Popup first; if the browser blocks it (common after an async lookup), fall back to a full-page redirect. */
export async function signInWithSso(auth: Auth, providerId: string, email?: string): Promise<"popup" | "redirect"> {
  const provider = buildSsoProvider(providerId, email);
  await setPersistence(auth, browserLocalPersistence);
  try {
    await signInWithPopup(auth, provider);
    return "popup";
  } catch (err) {
    if (authErrorCode(err) === "auth/popup-blocked") {
      await signInWithRedirect(auth, provider);
      return "redirect";
    }
    throw err;
  }
}

/**
 * "Test sign-in" for admins: signs in with the IdP in a throwaway secondary Firebase app (in-memory persistence),
 * so the admin's own session is untouched. Returns the test identity's ID token for POST /api/org/:id/sso/test.
 */
export async function testSsoSignIn(providerId: string, email?: string): Promise<{ idToken: string; email: string | null; signInProvider: string | null }> {
  const app = initializeApp(firebaseConfig, `aura-sso-test-${Date.now()}`);
  try {
    const auth = getAuth(app);
    await setPersistence(auth, inMemoryPersistence);
    const cred = await signInWithPopup(auth, buildSsoProvider(providerId, email));
    const res = await cred.user.getIdTokenResult();
    const idToken = res.token;
    await signOut(auth).catch(() => undefined);
    return { idToken, email: cred.user.email, signInProvider: res.signInProvider ?? null };
  } finally {
    await deleteApp(app).catch(() => undefined);
  }
}
