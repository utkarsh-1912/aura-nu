/** Maps Firebase Auth error codes to short, human messages. Pure; unit-tested. */

export type AuthErrorField = "email" | "password" | "name" | "form";

export interface AuthErrorMessage {
  field: AuthErrorField;
  message: string;
}

const MESSAGES: Record<string, AuthErrorMessage> = {
  "auth/invalid-email": { field: "email", message: "Enter a valid email address." },
  "auth/missing-email": { field: "email", message: "Enter your email address." },
  "auth/user-not-found": { field: "form", message: "Incorrect email or password." },
  "auth/wrong-password": { field: "form", message: "Incorrect email or password." },
  "auth/invalid-credential": { field: "form", message: "Incorrect email or password." },
  "auth/invalid-login-credentials": { field: "form", message: "Incorrect email or password." },
  "auth/missing-password": { field: "password", message: "Enter your password." },
  "auth/weak-password": { field: "password", message: "Choose a stronger password." },
  "auth/password-does-not-meet-requirements": { field: "password", message: "This password does not meet your organization's password policy." },
  "auth/email-already-in-use": { field: "email", message: "An account with this email already exists. Sign in instead." },
  "auth/user-disabled": { field: "form", message: "This account has been disabled. Contact your workspace administrator." },
  "auth/too-many-requests": {
    field: "form",
    message: "Too many attempts. Access is temporarily locked for security; wait a few minutes or reset your password.",
  },
  "auth/quota-exceeded": { field: "form", message: "Too many requests right now. Try again in a few minutes." },
  "auth/network-request-failed": { field: "form", message: "Network error. Check your connection and try again." },
  "auth/popup-closed-by-user": { field: "form", message: "The sign-in window was closed before finishing." },
  "auth/cancelled-popup-request": { field: "form", message: "The sign-in window was closed before finishing." },
  "auth/popup-blocked": { field: "form", message: "Your browser blocked the sign-in window. Allow pop-ups for this site and try again." },
  "auth/account-exists-with-different-credential": {
    field: "form",
    message: "An account with this email already exists with a different sign-in method. Use that method instead.",
  },
  "auth/operation-not-allowed": { field: "form", message: "This sign-in method is not enabled for this deployment. Contact your administrator." },
  "auth/unauthorized-domain": { field: "form", message: "This domain is not authorized for sign-in. An administrator must add it in Firebase Authentication settings." },
  "auth/requires-recent-login": { field: "form", message: "For security, sign in again to continue." },
  "auth/expired-action-code": { field: "form", message: "This link has expired. Request a new one." },
  "auth/invalid-action-code": { field: "form", message: "This link is invalid or was already used. Request a new one." },
  "auth/internal-error": { field: "form", message: "Something went wrong on our side. Try again." },
};

export function authErrorCode(err: unknown): string {
  if (err && typeof err === "object" && "code" in err && typeof (err as any).code === "string") return (err as any).code;
  const msg = err instanceof Error ? err.message : String(err ?? "");
  const m = msg.match(/auth\/[a-z0-9-]+/i);
  return m ? m[0].toLowerCase() : "";
}

export function mapAuthError(err: unknown): AuthErrorMessage {
  const code = authErrorCode(err);
  return MESSAGES[code] ?? { field: "form", message: "Something went wrong. Try again." };
}
