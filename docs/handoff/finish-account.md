# Finish: account-synced preferences

> **Storage update (2026-11-30):** the server moved from MongoDB to Neon Postgres (`DATABASE_URL`, pooled URL). MongoDB, mongoose and `MONGODB_URI` mentions below are historical; see docs/architecture.md#storage.

What's synced: the onboarding record, Aura mode, light/dark theme, `aura-flag-*` feature flags and smart folders. A returning user on a new device skips onboarding and gets their setup back.

## Lead to-dos

1. **Mount the router** (required). Add this to `server/app.ts` after `mongoColl` is defined (about line 139), behind the global auth middleware:
   ```ts
   import { createPreferencesRouter, createPreferencesStore } from "./preferences";
   app.use("/api/me", createPreferencesRouter({ store: createPreferencesStore({ dataDir: path.join(o.dataDir, "platform"), mongo: mongoColl }) }));
   ```
   Storage: Mongo `aura_preferences` (`_id` = lower-cased email, no extra index needed), or `AURA_DATA_DIR/platform/preferences` in dev. The default 100 KB body limit is fine, because the router enforces 64 KB itself.
   Optional: add `["get","/api/me/preferences"]` and `["put","/api/me/preferences",{theme:"dark"}]` to `tests/server/unauthenticated.test.ts` once the route is mounted in the harness.
2. **Preferences sync needs no call site.** AuthProvider starts the (ref-counted) sync for verified users. The unused `usePreferencesSync()` hook was removed in the 2026-12 cleanup.
3. **src/App.tsx theme** (recommended). `useThemeController` reads `localStorage.theme` only once, at mount. A synced theme toggles `.dark` directly, but App's state stays stale until reload.
   - Add a listener: `window.addEventListener(THEME_EVENT, e => setThemeState(e.detail))`, with `THEME_EVENT` from `src/ui/theme`.
   - Optionally route `setTheme` through `setThemePreference(t)`.
   - Until then, local theme edits still reach the server within about 5 s (the sync polls).
4. **src/components/OnboardingFlow.tsx** (recommended). Replace the `safeStorage.setItem(onboardingKey…)` and the read-back check with `if (!saveOnboardingRecord(user.email, record)) { ...blocked-storage error... }`, imported from `src/features/auth/onboarding`. That pushes the record to the account at once. Without the change, it's picked up within about 5 s.
5. **src/pages/WorkspacePage.tsx** (recommended). Keep the smart-folder list live when the sync applies server folders: `useEffect(() => subscribeSmartFolders(userEmail, setSmartFolders), [userEmail])`. `subscribeSmartFolders` comes from `src/features/smartFolders/store`.
6. `src/context/AppContext.tsx` also keeps its own `theme` state. Same note as item 3.
