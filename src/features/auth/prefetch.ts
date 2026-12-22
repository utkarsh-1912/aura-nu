/**
 * Route chunk loaders, shared by App's React.lazy() routes and by prefetch calls so a prefetch
 * warms exactly the chunk the route will render. Safe to import from public pages: it pulls in
 * nothing until a loader is called.
 */
export const loadAuthPage = () => import("../../pages/AuthPage");
export const loadOnboardingPage = () => import("../../pages/OnboardingPage");
export const loadWorkspacePage = () => import("../../pages/WorkspacePage");
export const loadOrgHubPage = () => import("../../pages/OrgHubPage");
export const loadAdminConsolePage = () => import("../../pages/AdminConsolePage");
export const loadAgentStudioPage = () => import("../../pages/AgentStudioPage");
export const loadWorkflowStudioPage = () => import("../../pages/WorkflowStudioPage");
export const loadIntegrationsPage = () => import("../../pages/IntegrationsPage");
export const loadMeetingsPage = () => import("../../pages/MeetingsPage");
export const loadDesignSystemPage = () => import("../../pages/DesignSystemPage");

const started = new Map<() => Promise<unknown>, Promise<unknown>>();

function warm(loader: () => Promise<unknown>): void {
  if (started.has(loader)) return;
  const p = loader().catch(() => {
    // Network blip: allow a later retry; the route itself will surface a real failure.
    started.delete(loader);
  });
  started.set(loader, p);
}

/** Warm the sign-in / sign-up chunk (call on hover/focus of "Sign in" or "Get started" CTAs). */
export function prefetchAuth(): void {
  warm(loadAuthPage);
}

/** Warm the workspace chunk (call on auth success or when a sign-in submit starts). */
export function prefetchWorkspace(): void {
  warm(loadWorkspacePage);
}

export function prefetchOnboarding(): void {
  warm(loadOnboardingPage);
}
