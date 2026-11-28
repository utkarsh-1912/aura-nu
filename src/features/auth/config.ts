/**
 * Firebase client configuration, read from Vite env. This module must stay free of `firebase/*`
 * imports so public (marketing) chunks can check configuration without pulling in the SDK.
 */
const env: Record<string, string | undefined> = ((import.meta as any).env ?? {}) as Record<string, string | undefined>;

export const FIREBASE_ENV_VARS = [
  "VITE_FIREBASE_API_KEY",
  "VITE_FIREBASE_AUTH_DOMAIN",
  "VITE_FIREBASE_PROJECT_ID",
  "VITE_FIREBASE_APP_ID",
] as const;

export const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: env.VITE_FIREBASE_APP_ID,
};

const PLACEHOLDERS = new Set(["", "YOUR_API_KEY", "MY_FIREBASE_API_KEY"]);

/** True only when the minimum Firebase web config is present and not a placeholder. */
export const isFirebaseConfigured = !!(
  firebaseConfig.apiKey &&
  !PLACEHOLDERS.has(firebaseConfig.apiKey) &&
  firebaseConfig.authDomain &&
  firebaseConfig.projectId
);

/** Env var names that are missing, for the "Authentication is not configured" notice. */
export function missingFirebaseEnv(): string[] {
  return FIREBASE_ENV_VARS.filter((k) => !env[k] || PLACEHOLDERS.has(String(env[k])));
}

export type SocialProvider = "google" | "github";

/**
 * Social providers offered on the auth screens. Defaults to Google; add GitHub only once it is
 * enabled in Firebase Console (VITE_AUTH_PROVIDERS="google,github"). "none" hides all of them.
 */
export function enabledSocialProviders(raw: string | undefined = env.VITE_AUTH_PROVIDERS): SocialProvider[] {
  const list = (raw ?? "google").split(",").map((s) => s.trim().toLowerCase());
  const out: SocialProvider[] = [];
  if (list.includes("google")) out.push("google");
  if (list.includes("github")) out.push("github");
  return out;
}
