import React, { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Check, Eye, EyeOff, Mail } from "lucide-react";

/** GitHub mark (lucide-react 1.x no longer ships brand logos). */
function GithubMark({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
    </svg>
  );
}
import {
  GithubAuthProvider,
  GoogleAuthProvider,
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  updateProfile,
  type AuthProvider as FirebaseProvider,
  type User,
} from "firebase/auth";
import { auth } from "../firebase";
import { Alert, Button, Checkbox, Field, IconButton, Input, Logo, Separator, cn } from "../ui";
import { useAuth } from "../features/auth/AuthProvider";
import { enabledSocialProviders, isFirebaseConfigured, missingFirebaseEnv, type SocialProvider } from "../features/auth/config";
import { authErrorCode, mapAuthError, type AuthErrorField } from "../features/auth/errors";
import { readNext } from "../features/auth/guards";
import { checkPassword, isStrongPassword, isValidEmail } from "../features/auth/password";
import { prefetchOnboarding, prefetchWorkspace } from "../features/auth/prefetch";
import { SsoSignIn } from "../features/sso/SsoSignIn";
import { isSsoEnabled } from "../features/sso/api";

export type AuthFlowKind = "login" | "register" | "forgot" | "verify";

interface AuthFlowProps {
  theme: "light" | "dark";
  onBackToLanding: () => void;
  initialFlow?: AuthFlowKind;
}

const PATH_TO_FLOW: Record<string, AuthFlowKind> = {
  "/login": "login",
  "/register": "register",
  "/forgot-password": "forgot",
  "/verify-email": "verify",
};

const RESEND_COOLDOWN_S = 60;
const LOCKOUT_S = 60;

type Errors = Partial<Record<AuthErrorField, string>>;

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden fill="currentColor">
      <path d="M21.35 11.1H12v2.98h5.35c-.23 1.4-1.66 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.96S8.78 6.26 12 6.26c1.83 0 3.06.78 3.76 1.45l2.57-2.47C16.68 3.7 14.55 2.75 12 2.75 6.9 2.75 2.75 6.9 2.75 12S6.9 21.25 12 21.25c5.34 0 8.88-3.75 8.88-9.04 0-.6-.07-1.06-.15-1.51Z" />
    </svg>
  );
}

function useCountdown(): [number, (s: number) => void] {
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= now) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [until, now]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return [left, (s: number) => {
    const n = Date.now();
    setNow(n);
    setUntil(n + s * 1000);
  }];
}

async function sendVerification(user: User) {
  try {
    await sendEmailVerification(user, { url: `${window.location.origin}/verify-email` });
  } catch (err) {
    // A continue URL on a domain not authorized in Firebase is rejected; send the plain link instead.
    if (authErrorCode(err) === "auth/unauthorized-continue-uri" || authErrorCode(err) === "auth/invalid-continue-uri") {
      await sendEmailVerification(user);
    } else {
      throw err;
    }
  }
}

export default function AuthFlow({ onBackToLanding, initialFlow = "login" }: AuthFlowProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, refreshUser, signOut } = useAuth();
  const flow: AuthFlowKind = PATH_TO_FLOW[location.pathname.replace(/\/$/, "")] ?? initialFlow;
  const next = readNext(location.search);
  const nextQuery = next ? `?next=${encodeURIComponent(next)}` : "";
  const providers = useMemo(() => enabledSocialProviders(), []);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [busy, setBusy] = useState<null | "form" | SocialProvider | "resend" | "check">(null);
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<string>("");
  const [lockLeft, startLock] = useCountdown();
  const [resendLeft, startResend] = useCountdown();

  // Reset transient state when switching between sign-in / sign-up / reset.
  useEffect(() => {
    setErrors({});
    setNotice("");
    setPassword("");
    setShowPassword(false);
  }, [flow]);

  const fail = (err: unknown) => {
    const mapped = mapAuthError(err);
    if (authErrorCode(err) === "auth/too-many-requests") startLock(LOCKOUT_S);
    setErrors({ [mapped.field]: mapped.message });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth || busy || lockLeft > 0) return;
    setNotice("");
    const errs: Errors = {};
    if (!isValidEmail(email)) errs.email = "Enter a valid email address.";
    if (flow === "login" && !password) errs.password = "Enter your password.";
    if (flow === "register") {
      if (!name.trim()) errs.name = "Enter your name.";
      if (!isStrongPassword(password)) errs.password = "Password does not meet the requirements below.";
      if (!acceptTerms) errs.form = "Accept the Terms of Service and Privacy Policy to continue.";
    }
    setErrors(errs);
    if (Object.keys(errs).length) return;

    setBusy("form");
    try {
      if (flow === "login") {
        prefetchWorkspace();
        await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
        await signInWithEmailAndPassword(auth, email.trim(), password);
        // The route guard redirects once the session updates.
      } else if (flow === "register") {
        prefetchOnboarding();
        await setPersistence(auth, browserLocalPersistence);
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: name.trim() });
        await sendVerification(cred.user);
        await refreshUser().catch(() => null);
      } else if (flow === "forgot") {
        await sendPasswordResetEmail(auth, email.trim());
        setNotice(`If an account exists for ${email.trim()}, a password reset link is on its way. Check your inbox and spam folder.`);
        startResend(RESEND_COOLDOWN_S);
      }
    } catch (err) {
      // Reset requests must not reveal whether an account exists.
      if (flow === "forgot" && authErrorCode(err) === "auth/user-not-found") {
        setNotice(`If an account exists for ${email.trim()}, a password reset link is on its way.`);
      } else {
        fail(err);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleSocial = async (p: SocialProvider) => {
    if (!auth || busy) return;
    setErrors({});
    setBusy(p);
    prefetchWorkspace();
    const provider: FirebaseProvider = p === "google" ? new GoogleAuthProvider() : new GithubAuthProvider();
    if (provider instanceof GoogleAuthProvider) provider.setCustomParameters({ prompt: "select_account" });
    try {
      await setPersistence(auth, browserLocalPersistence);
      await signInWithPopup(auth, provider);
    } catch (err) {
      if (authErrorCode(err) === "auth/popup-blocked") {
        await signInWithRedirect(auth, provider).catch(fail);
      } else if (authErrorCode(err) !== "auth/popup-closed-by-user" && authErrorCode(err) !== "auth/cancelled-popup-request") {
        fail(err);
      }
    } finally {
      setBusy(null);
    }
  };

  const handleResendVerification = async () => {
    if (!auth?.currentUser || resendLeft > 0) return;
    setBusy("resend");
    setErrors({});
    try {
      await sendVerification(auth.currentUser);
      setNotice(`Verification email sent to ${auth.currentUser.email}.`);
      startResend(RESEND_COOLDOWN_S);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCheckVerified = async () => {
    setBusy("check");
    setErrors({});
    setNotice("");
    try {
      const fresh = await refreshUser();
      if (fresh && !fresh.emailVerified) setErrors({ form: "Your email is not verified yet. Open the link in the email we sent, then try again." });
      // When verified, the route guard moves on to onboarding or the workspace.
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  const handleUseOtherAccount = async () => {
    await signOut();
    navigate("/login", { replace: true });
  };

  const copy: Record<AuthFlowKind, { title: string; subtitle: string }> = {
    login: { title: "Sign in to Aura", subtitle: "Welcome back. Sign in to your workspace." },
    register: { title: "Create your account", subtitle: "Set up a workspace for you and your team." },
    forgot: { title: "Reset your password", subtitle: "Enter your account email and we will send you a reset link." },
    verify: { title: "Verify your email", subtitle: "Confirm your address to finish creating your account." },
  };

  const showSocial = (flow === "login" || flow === "register") && providers.length > 0;
  // SSO entry only when this deployment lists "sso" in VITE_AUTH_PROVIDERS (an org has a SAML/OIDC provider).
  const showSso = (flow === "login" || flow === "register") && isSsoEnabled();
  const rules = checkPassword(password);

  let body: React.ReactNode;
  if (!isFirebaseConfigured || !auth) {
    const missing = missingFirebaseEnv();
    body = (
      <Alert tone="warning" title="Authentication is not configured">
        <p>
          Sign-in is disabled because this deployment has no Firebase project configured. An administrator must set these environment variables
          and rebuild:
        </p>
        <ul className="mt-2 space-y-1 font-mono text-[12px] text-fg">
          {(missing.length ? missing : ["VITE_FIREBASE_API_KEY", "VITE_FIREBASE_AUTH_DOMAIN", "VITE_FIREBASE_PROJECT_ID", "VITE_FIREBASE_APP_ID"]).map((k) => (
            <li key={k}>{k}</li>
          ))}
        </ul>
        <p className="mt-2">Then enable the Email/Password provider (and Google, if used) in Firebase Authentication.</p>
      </Alert>
    );
  } else if (flow === "verify") {
    body = (
      <div className="space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-line bg-sidebar px-3.5 py-3">
          <Mail size={16} className="mt-0.5 shrink-0 text-fg-muted" aria-hidden />
          <p className="text-[13px] text-fg-muted">
            We sent a verification link to <span className="font-medium text-fg">{user?.email ?? "your email"}</span>. Open it, then continue here.
          </p>
        </div>
        {notice && <Alert tone="success" title={notice} />}
        {errors.form && <Alert tone="danger" title={errors.form} />}
        <Button variant="primary" size="lg" className="w-full" loading={busy === "check"} onClick={handleCheckVerified}>
          I have verified my email
        </Button>
        <Button variant="secondary" size="lg" className="w-full" loading={busy === "resend"} disabled={resendLeft > 0} onClick={handleResendVerification}>
          {resendLeft > 0 ? `Resend email in ${resendLeft}s` : "Resend verification email"}
        </Button>
        <p className="text-center text-[12px] text-fg-muted">
          Wrong address?{" "}
          <button type="button" onClick={handleUseOtherAccount} className="font-medium text-accent hover:underline">
            Use a different account
          </button>
        </p>
      </div>
    );
  } else {
    body = (
      <div className="space-y-5">
        {(showSocial || showSso) && (
          <>
            <div className="space-y-2">
              {providers.includes("google") && (
                <Button variant="secondary" size="lg" className="w-full" loading={busy === "google"} disabled={!!busy} leadingIcon={<GoogleMark />} onClick={() => handleSocial("google")}>
                  Continue with Google
                </Button>
              )}
              {providers.includes("github") && (
                <Button variant="secondary" size="lg" className="w-full" loading={busy === "github"} disabled={!!busy} leadingIcon={<GithubMark size={16} />} onClick={() => handleSocial("github")}>
                  Continue with GitHub
                </Button>
              )}
              {showSso && <SsoSignIn initialEmail={email} disabled={!!busy} />}
            </div>
            <div className="flex items-center gap-3" aria-hidden>
              <Separator className="flex-1" />
              <span className="text-[11px] uppercase tracking-wide text-fg-subtle">or</span>
              <Separator className="flex-1" />
            </div>
          </>
        )}

        <form noValidate onSubmit={handleSubmit} className="space-y-4">
          {flow === "register" && (
            <Field label="Full name" error={errors.name}>
              {(p) => <Input {...p} size="lg" autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />}
            </Field>
          )}
          <Field label={flow === "register" ? "Work email" : "Email"} error={errors.email}>
            {(p) => (
              <Input {...p} size="lg" type="email" inputMode="email" autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" />
            )}
          </Field>
          {flow !== "forgot" && (
            <div className="space-y-1.5">
              <Field label="Password" error={errors.password}>
                {(p) => (
                  <Input
                    {...p}
                    size="lg"
                    type={showPassword ? "text" : "password"}
                    autoComplete={flow === "register" ? "new-password" : "current-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    trailing={
                      <IconButton label={showPassword ? "Hide password" : "Show password"} size="sm" variant="ghost" onClick={() => setShowPassword((v) => !v)}>
                        {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      </IconButton>
                    }
                  />
                )}
              </Field>
              {flow === "login" && (
                <div className="flex items-center justify-between pt-1">
                  <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in" />
                  <Link to={`/forgot-password${nextQuery}`} className="text-[12px] font-medium text-accent hover:underline">
                    Forgot password?
                  </Link>
                </div>
              )}
              {flow === "register" && (
                <ul className="grid grid-cols-1 gap-1 pt-1 sm:grid-cols-2" aria-label="Password requirements">
                  {rules.map((r) => (
                    <li key={r.id} className={cn("flex items-center gap-1.5 text-[12px]", r.ok ? "text-success" : "text-fg-subtle")}>
                      <Check size={12} aria-hidden className={r.ok ? "opacity-100" : "opacity-40"} />
                      <span>{r.label}</span>
                      <span className="sr-only">{r.ok ? "(met)" : "(not met)"}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          {flow === "register" && (
            <div className="text-[12px] text-fg-muted">
              <Checkbox checked={acceptTerms} onChange={setAcceptTerms} label="I agree to the Terms of Service and Privacy Policy" />
              <p className="mt-1 pl-6">
                Read the{" "}
                <Link to="/terms" className="text-accent hover:underline">Terms</Link> and{" "}
                <Link to="/privacy" className="text-accent hover:underline">Privacy Policy</Link>.
              </p>
            </div>
          )}

          {notice && <Alert tone="success" title="Check your email">{notice}</Alert>}
          {errors.form && <Alert tone="danger" title={errors.form} />}

          <Button
            type="submit"
            variant="primary"
            size="lg"
            className="w-full"
            loading={busy === "form"}
            disabled={!!busy || lockLeft > 0 || (flow === "forgot" && resendLeft > 0)}
            onMouseEnter={flow === "login" ? prefetchWorkspace : undefined}
          >
            {lockLeft > 0
              ? `Try again in ${lockLeft}s`
              : flow === "login"
                ? "Sign in"
                : flow === "register"
                  ? "Create account"
                  : resendLeft > 0
                    ? `Send again in ${resendLeft}s`
                    : "Send reset link"}
          </Button>
        </form>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-surface text-fg">
      <header className="flex h-14 items-center justify-between px-4 sm:px-6">
        <Link to="/" aria-label="Aura home" onClick={(e) => { e.preventDefault(); onBackToLanding(); }}>
          <Logo size={24} />
        </Link>
        {flow === "login" && (
          <p className="text-[13px] text-fg-muted">
            New to Aura?{" "}
            <Link to={`/register${nextQuery}`} className="font-medium text-accent hover:underline">Create an account</Link>
          </p>
        )}
        {flow === "register" && (
          <p className="text-[13px] text-fg-muted">
            Have an account?{" "}
            <Link to={`/login${nextQuery}`} className="font-medium text-accent hover:underline">Sign in</Link>
          </p>
        )}
      </header>

      <main className="flex flex-1 items-start justify-center px-4 pb-12 pt-8 sm:items-center sm:pt-0">
        <div className="w-full max-w-[400px]">
          <div className="rounded-lg border border-line bg-panel p-6 shadow-soft sm:p-8">
            <h1 className="text-[20px] font-semibold tracking-tight">{copy[flow].title}</h1>
            <p className="mb-6 mt-1 text-[13px] text-fg-muted">{copy[flow].subtitle}</p>
            {body}
          </div>
          {flow === "forgot" && (
            <Link to={`/login${nextQuery}`} className="mt-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
              <ArrowLeft size={14} aria-hidden /> Back to sign in
            </Link>
          )}
        </div>
      </main>

      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 pb-6 text-[12px] text-fg-subtle">
        <Link to="/terms" className="hover:text-fg">Terms</Link>
        <Link to="/privacy" className="hover:text-fg">Privacy</Link>
        <Link to="/security" className="hover:text-fg">Security</Link>
        <Link to="/status" className="hover:text-fg">Status</Link>
      </footer>
    </div>
  );
}
