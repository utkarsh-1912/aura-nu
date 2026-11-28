import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import { firebaseConfig, isFirebaseConfigured } from "./features/auth/config";

/**
 * Firebase SDK bootstrap. Import this only from authenticated app code or lazily
 * (`import("./firebase")`); public pages must not pull it into their chunk.
 * When the env vars are missing, `auth` is null and the auth screens show a setup notice.
 */
let auth: Auth | null = null;

if (isFirebaseConfigured) {
  try {
    const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
    auth = getAuth(app);
  } catch (error) {
    console.error("Failed to initialize Firebase SDK:", error);
  }
}

export { auth, isFirebaseConfigured };
