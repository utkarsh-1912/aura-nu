import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { THEME_EVENT, setThemePreference } from "./ui/theme";
import { BrowserRouter, Routes, Route, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import PwaShell from "./features/pwa/PwaShell";
import { captureLaunchIntent } from "./features/pwa/launch";
import { AuthProvider, useAuth } from "./features/auth/AuthProvider";
import Guard, { useWorkspaceHome } from "./features/auth/Guard";
import FullScreenLoader from "./features/auth/FullScreenLoader";
import {
  loadAdminConsolePage,
  loadAgentStudioPage,
  loadAuthPage,
  loadDesignSystemPage,
  loadOnboardingPage,
  loadOrgHubPage,
  loadWorkflowStudioPage,
  loadWorkspacePage,
} from "./features/auth/prefetch";

captureLaunchIntent();

// Every route page is its own chunk. Public pages never pull in Firebase or the workspace.
const AuthPage = lazy(loadAuthPage);
const OnboardingPage = lazy(loadOnboardingPage);
const WorkspacePage = lazy(loadWorkspacePage);
const OrgHubPage = lazy(loadOrgHubPage);
const AdminConsolePage = lazy(loadAdminConsolePage);
const AgentStudioPage = lazy(loadAgentStudioPage);
const WorkflowStudioPage = lazy(loadWorkflowStudioPage);
const DesignSystemPage = lazy(loadDesignSystemPage);

type MarketingProps = { theme: "light" | "dark"; onSetTheme: (t: "light" | "dark" | "system") => void };

// Marketing owns every public page. Resolved through a glob so the app still builds while that
// module is being written; once it exists this is an ordinary lazy chunk.
const marketingModules = import.meta.glob<{ default: React.ComponentType<MarketingProps> }>("./pages/marketing/MarketingRouter.tsx");
const loadMarketing = marketingModules["./pages/marketing/MarketingRouter.tsx"];
const MarketingRouter = loadMarketing ? lazy(loadMarketing) : MarketingUnavailable;

function MarketingUnavailable(_props: MarketingProps) {
  return <Navigate to="/login" replace />;
}

type ThemePref = "light" | "dark" | "system";

function readThemePref(): ThemePref {
  try {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark" || saved === "system") return saved;
  } catch {
    /* storage unavailable */
  }
  return "system";
}

function useThemeController() {
  const [theme, setThemeState] = useState<ThemePref>(readThemePref);
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);

  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!mq) return;
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  const activeTheme: "light" | "dark" = theme === "system" ? (systemDark ? "dark" : "light") : theme;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", activeTheme === "dark");
  }, [activeTheme]);

  // Keep React state in step with changes made elsewhere (account preference sync, other tabs).
  useEffect(() => {
    const onTheme = (e: Event) => {
      const t = (e as CustomEvent<ThemePref>).detail;
      if (t === "light" || t === "dark" || t === "system") setThemeState(t);
    };
    const onStorage = (e: StorageEvent) => { if (e.key === "theme") setThemeState(readThemePref()); };
    window.addEventListener(THEME_EVENT, onTheme);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(THEME_EVENT, onTheme); window.removeEventListener("storage", onStorage); };
  }, []);

  const setTheme = useCallback((t: ThemePref) => {
    setThemeState(t);
    setThemePreference(t); // persists, applies and notifies the account sync immediately
  }, []);

  return { theme, activeTheme, setTheme };
}

function HomeRedirect() {
  return <Navigate to={useWorkspaceHome()} replace />;
}

/** Old standalone addresses (/inbox, /meetings, ...) now open inside the workspace shell. */
function InWorkspace({ page }: { page: string }) {
  const home = useWorkspaceHome();
  const { search } = useLocation();
  const m = home.match(/^\/w\/([^/]+)/);
  return <Navigate to={m ? `/w/${m[1]}/${page}${search}` : home} replace />;
}

/** Org pages take the org id from the URL; "org-aura-main" is only the placeholder the org pages resolve to your org. */
function WithOrgId({ children }: { children: (orgId: string) => React.ReactNode }) {
  const { orgId } = useParams();
  return <>{children(orgId || "org-aura-main")}</>;
}

function AppRoutes() {
  const navigate = useNavigate();
  const { user, signOut } = useAuth();
  const { theme, activeTheme, setTheme } = useThemeController();
  const email = user?.email ?? "";
  const orgId = "org-aura-main"; // placeholder for /org without an id; resolved to the user's org by the org pages

  const handleSignOut = useCallback(async () => {
    await signOut();
    navigate("/", { replace: true });
  }, [signOut, navigate]);

  const authPage = (flow: "login" | "register" | "forgot" | "verify") => (
    <Guard>
      <AuthPage theme={activeTheme} initialFlow={flow} onBackToLanding={() => navigate("/")} />
    </Guard>
  );

  const appRoutes = (
      <>
        <Route path="/login" element={authPage("login")} />
        <Route path="/register" element={authPage("register")} />
        <Route path="/forgot-password" element={authPage("forgot")} />
        <Route path="/verify-email" element={authPage("verify")} />
        <Route
          path="/onboarding"
          element={
            <Guard>
              <OnboardingPage theme={activeTheme} onComplete={(to) => navigate(to, { replace: true })} />
            </Guard>
          }
        />
        <Route path="/app" element={<Guard><HomeRedirect /></Guard>} />
        <Route path="/w" element={<Guard><HomeRedirect /></Guard>} />
        <Route
          path="/w/:wsId/*"
          element={
            <Guard>
              <WorkspacePage userEmail={email} theme={theme} setTheme={setTheme} activeTheme={activeTheme} onSignOut={handleSignOut} />
            </Guard>
          }
        />
        <Route path="/org" element={<Guard><Navigate to={`/org/${orgId}`} replace /></Guard>} />
        <Route
          path="/org/:orgId"
          element={
            <Guard>
              <WithOrgId>
                {(id) => (
                  <OrgHubPage
                    theme={activeTheme}
                    orgId={id}
                    userEmail={email}
                    onNavigateToAdmin={() => navigate(`/org/${id}/admin`)}
                    onNavigateToWorkspace={(wsId) => navigate(`/w/${wsId}/dashboard`)}
                  />
                )}
              </WithOrgId>
            </Guard>
          }
        />
        <Route
          path="/org/:orgId/admin"
          element={
            <Guard>
              <WithOrgId>
                {(id) => <AdminConsolePage theme={activeTheme} orgId={id} userEmail={email} onNavigateBack={() => navigate(`/org/${id}`)} />}
              </WithOrgId>
            </Guard>
          }
        />
        <Route path="/org/:orgId/agents" element={<Guard><AgentStudioPage userEmail={email} activeTheme={activeTheme} /></Guard>} />
        <Route path="/org/:orgId/workflows" element={<Guard><WorkflowStudioPage userEmail={email} activeTheme={activeTheme} /></Guard>} />
        <Route path="/workflows" element={<Guard><WorkflowStudioPage userEmail={email} activeTheme={activeTheme} /></Guard>} />
        <Route path="/integrations" element={<Guard><InWorkspace page="integrations" /></Guard>} />
        <Route path="/meetings" element={<Guard><InWorkspace page="meetings" /></Guard>} />
        <Route path="/inbox" element={<Guard><InWorkspace page="inbox" /></Guard>} />
        <Route path="/graph" element={<Guard><InWorkspace page="graph" /></Guard>} />
        {import.meta.env.DEV && (
          <Route
            path="/design"
            element={
              <Guard>
                <DesignSystemPage theme={activeTheme} onToggleTheme={() => setTheme(activeTheme === "dark" ? "light" : "dark")} />
              </Guard>
            }
          />
        )}
      </>
  );

  return (
    <Suspense fallback={<FullScreenLoader />}>
      <Routes>
        {appRoutes}
        <Route
          path="/*"
          element={
            <Suspense fallback={<div className="min-h-screen bg-surface" />}>
              <MarketingRouter theme={activeTheme} onSetTheme={setTheme} />
            </Suspense>
          }
        />
      </Routes>
    </Suspense>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <PwaShell />
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
