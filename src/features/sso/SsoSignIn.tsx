import React, { useState } from "react";
import { KeyRound } from "lucide-react";
import { auth } from "../../firebase";
import { Alert, Button, Field, Input } from "../../ui";
import { authErrorCode, mapAuthError } from "../auth/errors";
import { prefetchWorkspace } from "../auth/prefetch";
import { discoverSso, ssoFirebaseError } from "./api";
import { signInWithSso } from "./signIn";

/**
 * "Continue with SSO" for the sign-in / sign-up screens. Render only when isSsoEnabled() (AuthFlow does).
 * Collapsed: one button. Expanded: work email -> discovery -> IdP popup (redirect if the popup is blocked).
 */
export function SsoSignIn({ initialEmail = "", disabled }: { initialEmail?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!open) {
    return (
      <Button
        variant="secondary"
        size="lg"
        className="w-full"
        disabled={disabled}
        leadingIcon={<KeyRound size={16} aria-hidden />}
        onClick={() => {
          setEmail((e) => e || initialEmail);
          setOpen(true);
        }}
      >
        Continue with SSO
      </Button>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !auth) return;
    setError("");
    setBusy(true);
    try {
      const found = await discoverSso(email);
      if (found.ok === false) {
        setError((found as Extract<typeof found, { ok: false }>).message);
        return;
      }
      prefetchWorkspace();
      await signInWithSso(auth, (found as Extract<typeof found, { ok: true }>).providerId, email.trim());
      // The route guard redirects once the session updates.
    } catch (err) {
      const code = authErrorCode(err);
      if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return;
      setError(ssoFirebaseError(code) ?? mapAuthError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={submit} className="space-y-3 rounded-lg border border-line bg-sidebar p-3" aria-label="Sign in with single sign-on">
      <Field label="Work email" hint="We will send you to your organization's identity provider.">
        {(p) => (
          <Input
            {...p}
            size="lg"
            type="email"
            inputMode="email"
            autoComplete="email"
            autoFocus
            value={email}
            onChange={(ev) => setEmail(ev.target.value)}
            placeholder="name@company.com"
          />
        )}
      </Field>
      {error && <Alert tone="danger" title={error} />}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="lg" className="flex-1" loading={busy} disabled={disabled}>
          Continue
        </Button>
        <Button
          variant="ghost"
          size="lg"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            setError("");
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
