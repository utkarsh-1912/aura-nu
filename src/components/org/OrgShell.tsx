import React, { useState } from "react";
import { NavLink, useNavigate } from "react-router-dom";
import { ArrowLeft, Building2 } from "lucide-react";
import { Alert, Button, EmptyState, Field, IconButton, Input, LogoMark, Panel, Skeleton, cn } from "../../ui";
import { describeError, invalidate, isOrgStoreUnavailable, keys, orgApi, useOrg, type OrgResolution } from "./orgApi";

/** The app's primary workspace route (same default App.tsx uses after sign-in). */
export const WORKSPACE_HOME = "/w/ws-aura-core/dashboard";

const NAV = [
  { to: "", label: "Overview", end: true },
  { to: "/admin", label: "Admin" },
  { to: "/agents", label: "Agents" },
  { to: "/workflows", label: "Workflows" },
];

/**
 * Top bar shared by Org Hub, Admin Console, Agent Studio and Workflow Studio:
 * back to workspace, brand, org name and section navigation. 48px, tokens only.
 */
export function OrgTopBar({ orgId, className, children }: { orgId: string | null; className?: string; children?: React.ReactNode }) {
  const navigate = useNavigate();
  const org = useOrg(orgId);
  return (
    <header className={cn("sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4", className)}>
      <IconButton label="Back to workspace" onClick={() => navigate(WORKSPACE_HOME)} className="h-10 w-10 sm:h-8 sm:w-8">
        <ArrowLeft size={16} />
      </IconButton>
      <LogoMark size={20} />
      <span className="hidden max-w-[180px] truncate text-[13px] font-medium text-fg sm:inline">
        {orgId ? (org.data?.name ?? (org.loading ? <InlineSkeleton className="h-3 w-24" /> : "Organisation")) : "Organisation"}
      </span>
      {orgId && (
        <nav aria-label="Organisation sections" className="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto sm:ml-3">
          {NAV.map((n) => (
            <NavLink
              key={n.label}
              to={`/org/${encodeURIComponent(orgId)}${n.to}`}
              end={n.end}
              className={({ isActive }) =>
                cn(
                  "inline-flex h-8 items-center rounded-md px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                  isActive ? "bg-active text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
                )
              }
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
      )}
      {children && <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>}
    </header>
  );
}

/** Span-level skeleton, safe inside <p>/<span> (the shared Skeleton is a div). */
export function InlineSkeleton({ className }: { className?: string }) {
  return <span aria-hidden className={cn("inline-block animate-pulse rounded bg-hover align-middle", className)} />;
}

/** Inline error with retry, consistent copy for 401/403/404/5xx. */
export function ErrorAlert({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const { title, detail } = describeError(error);
  return (
    <Alert tone={isOrgStoreUnavailable(error) ? "warning" : "danger"} title={title} className={className} action={onRetry ? <Button size="sm" onClick={onRetry}>Retry</Button> : undefined}>
      {detail}
    </Alert>
  );
}

/** Real organisation creation (POST /api/org). Shown when the user belongs to no organisation. */
export function CreateOrgPanel({ onCreated }: { onCreated: (orgId: string) => void }) {
  const [name, setName] = useState("");
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [nameErr, setNameErr] = useState<string | undefined>();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setNameErr("Enter a name for your organisation.");
    if (n.length > 120) return setNameErr("Use 120 characters or fewer.");
    setNameErr(undefined);
    setBusy(true);
    setError(null);
    try {
      const org = await orgApi.createOrg(n, domain.trim() || undefined);
      invalidate("/api/usage");
      invalidate(keys.myOrgs());
      onCreated(org.id);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel className="mx-auto w-full max-w-md">
      <form onSubmit={submit} className="flex flex-col gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-hover text-fg-muted" aria-hidden>
            <Building2 size={18} />
          </span>
          <div>
            <h2 className="text-[16px] font-semibold text-fg">Create an organisation</h2>
            <p className="text-[13px] text-fg-muted">You are not a member of an organisation yet. Create one to invite your team and manage access.</p>
          </div>
        </div>
        {error != null && <ErrorAlert error={error} />}
        <Field label="Organisation name" error={nameErr}>
          {(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoComplete="organization" />}
        </Field>
        <Field label="Email domain" hint="Optional, for example example.com">
          {(p) => <Input {...p} value={domain} onChange={(e) => setDomain(e.target.value)} inputMode="url" autoComplete="off" />}
        </Field>
        <p className="text-[12px] text-fg-subtle">You will be the owner. New organisations start on the Team plan.</p>
        <div className="flex justify-end">
          <Button type="submit" variant="primary" loading={busy}>Create organisation</Button>
        </div>
      </form>
    </Panel>
  );
}

/**
 * Renders the loading / no-org / error states for an org resolution, or `children(orgId)` once
 * resolved. Keeps every org page's gating identical.
 */
export function OrgGate({ resolution, children }: { resolution: OrgResolution; children: (orgId: string) => React.ReactNode }) {
  const navigate = useNavigate();
  if (resolution.state === "resolved") return <>{children(resolution.orgId)}</>;
  return (
    <div className="flex min-h-screen flex-col bg-surface text-fg">
      <OrgTopBar orgId={null} />
      <main className="flex flex-1 items-start justify-center px-4 py-12">
        {resolution.state === "loading" && (
          <div className="w-full max-w-md space-y-3" aria-busy="true" aria-label="Loading organisation">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-24 w-full" />
          </div>
        )}
        {resolution.state === "none" && <CreateOrgPanel onCreated={(id) => navigate(`/org/${encodeURIComponent(id)}`, { replace: true })} />}
        {resolution.state === "unavailable" && (
          <div className="w-full max-w-md">
            <Alert tone="warning" title="Organizations need the database (DATABASE_URL) configured" action={<Button size="sm" onClick={resolution.retry}>Retry</Button>}>
              This server is running without its Postgres database, so organizations, members and admin settings are unavailable. Notes and personal features still work.
            </Alert>
          </div>
        )}
        {resolution.state === "error" && (
          <div className="w-full max-w-md">
            <ErrorAlert error={resolution.error} onRetry={resolution.retry} />
          </div>
        )}
      </main>
    </div>
  );
}

export function NotMemberState({ orgId }: { orgId: string }) {
  const navigate = useNavigate();
  return (
    <EmptyState
      icon={<Building2 size={18} />}
      title="Organisation unavailable"
      description={`You are not a member of ${orgId}, or it no longer exists.`}
      action={<Button onClick={() => navigate("/org/new")}>Go to my organisation</Button>}
    />
  );
}
