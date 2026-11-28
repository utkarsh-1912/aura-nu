# Overhaul: auth, access & routing (handoff)

## What changed
- Demo/guest user removed: no `onEnterDemo`, no `sandbox@aura.io`, no `aura-user` sessions, no simulated auth. Boot deletes any stale `aura-user` key.
- Session lives in `src/features/auth/AuthProvider.tsx` (`useAuth()`: `status` loading|anonymous|authenticated|unconfigured, `user`, `refreshUser`, `signOut`). Firebase loads with dynamic `import()`: right away on app/auth paths, when the browser is idle on public pages.
- Firebase env config is in `src/features/auth/config.ts` (no SDK import). `src/firebase.ts` still exports `auth` / `isFirebaseConfigured` for existing consumers.
- Access rules are pure functions in `src/features/auth/guards.ts`, tested in `tests/auth-client/guards.test.ts`. They are applied by `<Guard>` (`src/features/auth/Guard.tsx`).
- Routes (App.tsx): `/login`, `/register`, `/forgot-password`, `/verify-email`, `/onboarding`, `/app` and `/w` (go to the workspace home), `/w/:wsId/*`, `/org/*`, `/design` (dev builds only), then `/*` goes to the lazy `MarketingRouter`. `/network-status`, `/privacy` and `/terms` were removed from App (marketing owns them).
- Every route page is `React.lazy`. The loaders are in `src/features/auth/prefetch.ts`.
- Email+password accounts must verify their email before entering the app. Google sign-in is the default provider. GitHub is opt-in via `VITE_AUTH_PROVIDERS="google,github"`. SSO is omitted because no working SSO exists.
- `apiFetch` imports Firebase lazily. With no signed-in user it returns a local 401 and makes no network call. `useNoteSync` syncs only when a Firebase user is signed in.
- Sign-out calls `clearUserCaches()`, clears the Sentry user, then goes to `/`.

## Lead / other engineers
1. **Marketing:** call `prefetchAuth()` from `src/features/auth/prefetch.ts` on hover/focus of the Sign in and Get started CTAs. It is safe in the public chunk. "Open app" can link to `/app`. Delete `src/pages/LandingPage.tsx` and `src/components/LandingPage.tsx`; App no longer imports them. App loads MarketingRouter through `import.meta.glob`. While that module is absent, `/*` redirects to `/login`.
2. **Workspace:** after sign-in, users land on `/w/<aura-active-workspace-id-<email> or "ws-aura-core">/dashboard` (`workspaceHome` in guards.ts). When onboarding has just finished and no workspace exists, WorkspacePage must create the first one from `aura-onboarding-<email>` and accept whatever `wsId` is in the URL (or redirect to the new id).
3. **Onboarding is per device.** It counts as complete if the onboarding record exists or `aura-workspaces-<email>` is non-empty. An existing user on a new device sees onboarding once. Recommendation: persist onboarding server-side.
4. **`main.tsx` error fallback** uses raw hex colors and an emoji. It needs a token-based rewrite (not my file).
5. Add `VITE_FIREBASE_*` and `VITE_AUTH_PROVIDERS` to `.env.example`. Also enable Email/Password and Google in Firebase Console, and add the deploy domain to Firebase's authorized domains.
6. `src/context/AppContext.tsx` is not mounted anywhere. Its default user is now `null`.
