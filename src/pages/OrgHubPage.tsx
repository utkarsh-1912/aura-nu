import React from "react";
import { useNavigate } from "react-router-dom";
import { Activity, Bot, Layers, Shield, UserPlus, Users, Workflow, ChevronRight } from "lucide-react";
import { Avatar, Badge, Button, DataTable, EmptyState, Panel, Progress, Skeleton } from "../ui";
import { MoreMenu, StatStrip } from "../components/org/PageBar";
import type { Column } from "../ui";
import { TIER_LABELS } from "../lib/tierPermissions";
import { ErrorAlert, InlineSkeleton, OrgGate, OrgTopBar } from "../components/org/OrgShell";
import {
  ApiError, ROLE_LABEL, formatLimit, formatRelative, keys, orgApi, useDepartments, useMembers, useOrg,
  useResolvedOrgId, useResource, useUsage, type AuditLog, type Department, type OrgMember,
} from "../components/org/orgApi";

export interface OrgHubPageProps {
  theme: "light" | "dark";
  orgId: string;
  userEmail: string;
  onNavigateToAdmin: () => void;
  onNavigateToWorkspace: (wsId: string) => void;
}

const PREVIEW_ROWS = 6;

export default function OrgHubPage({ orgId: propOrgId, userEmail }: OrgHubPageProps) {
  const resolution = useResolvedOrgId(propOrgId);
  return <OrgGate resolution={resolution}>{(orgId) => <OrgHub orgId={orgId} userEmail={userEmail} />}</OrgGate>;
}

function OrgHub({ orgId, userEmail }: { orgId: string; userEmail: string }) {
  const navigate = useNavigate();
  const base = `/org/${encodeURIComponent(orgId)}`;
  const org = useOrg(orgId);
  const members = useMembers(orgId);
  const departments = useDepartments(orgId);
  const usage = useUsage(orgId);
  // Audit log is admin-only; members get 403 and the panel explains instead of failing.
  const activity = useResource(keys.audit(orgId, 1, 8), () => orgApi.auditLogs(orgId, 1, 8));

  const me = members.data?.find((m) => m.email.toLowerCase() === userEmail.toLowerCase());
  const isAdmin = me ? me.orgRole === "OrgOwner" || me.orgRole === "OrgAdmin" : false;
  const notFound = org.error instanceof ApiError && org.error.status === 404;

  if (notFound) {
    return (
      <div className="min-h-screen bg-surface text-fg">
        <OrgTopBar orgId={null} />
        <main className="mx-auto max-w-xl px-3 py-6">
          <ErrorAlert error={org.error} />
          <div className="mt-4 flex justify-end">
            <Button onClick={() => navigate("/org/new", { replace: true })}>Go to my organisation</Button>
          </div>
        </main>
      </div>
    );
  }

  const tier = org.data?.tier ?? usage.data?.tier;
  const limit = usage.data?.limits.aiActionsPerMonth;
  const used = usage.data?.usage.actions ?? 0;

  const memberCols: Column<OrgMember>[] = [
    {
      key: "name",
      header: "Member",
      render: (m) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar name={m.displayName || m.email} size={24} />
          <div className="min-w-0">
            <p className="truncate text-[13px] font-medium text-fg">{m.displayName || m.email.split("@")[0]}</p>
            <p className="truncate text-[12px] text-fg-muted">{m.email}</p>
          </div>
        </div>
      ),
    },
    { key: "role", header: "Role", render: (m) => <Badge tone={m.orgRole === "OrgOwner" || m.orgRole === "OrgAdmin" ? "accent" : "neutral"}>{ROLE_LABEL[m.orgRole] ?? m.orgRole}</Badge> },
    { key: "joined", header: "Joined", hideOnMobile: true, render: (m) => <span className="text-fg-muted">{formatRelative(m.joinedAt)}</span> },
  ];

  const deptCols: Column<Department>[] = [
    { key: "name", header: "Department", render: (d) => <span className="font-medium">{d.name}</span> },
    { key: "lead", header: "Lead", hideOnMobile: true, render: (d) => <span className="text-fg-muted">{d.leadEmail || "-"}</span> },
    { key: "members", header: "Members", align: "right", render: (d) => d.memberCount ?? 0 },
  ];

  const memberCount = members.data?.length;
  const deptCount = departments.data?.length;

  return (
    <div className="min-h-screen bg-surface text-fg">
      <OrgTopBar orgId={orgId} />
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-3 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold text-fg">{org.data?.name ?? "Organisation"}</h1>
            {org.data && <p className="truncate text-[12px] text-fg-muted">{[tier && `${TIER_LABELS[tier]} plan`, org.data.domain].filter(Boolean).join(" · ")}</p>}
          </div>
          {isAdmin && (
            <Button variant="primary" size="sm" leadingIcon={<UserPlus size={14} />} onClick={() => navigate(`${base}/admin?section=members&invite=1`)} className="max-md:h-10">
              Invite members
            </Button>
          )}
          <MoreMenu
            label="Organisation actions"
            items={[
              { id: "admin", label: "Admin console", icon: <Shield size={13} />, onSelect: () => navigate(`${base}/admin`) },
              ...(isAdmin ? [{ id: "audit", label: "Audit log", icon: <Activity size={13} />, onSelect: () => navigate(`${base}/admin?section=audit`) }] : []),
            ]}
          />
        </div>

        {org.error != null && <ErrorAlert error={org.error} onRetry={org.reload} />}

        <StatStrip
          items={[
            { label: "Members", value: memberCount ?? <InlineSkeleton className="h-4 w-10" /> },
            { label: "Departments", value: deptCount ?? <InlineSkeleton className="h-4 w-10" /> },
            { label: "Plan", value: tier ? TIER_LABELS[tier] : <InlineSkeleton className="h-4 w-20" /> },
            {
              label: "AI actions this month",
              value: usage.data ? (
                <>{used.toLocaleString()}<span className="text-[12px] font-normal text-fg-subtle"> / {formatLimit(limit ?? -1)}</span></>
              ) : usage.error ? <span className="text-[13px] font-normal text-fg-muted">Unavailable</span> : <Skeleton className="h-5 w-16" />,
              extra: usage.data && limit !== undefined && limit > 0
                ? <Progress className="mt-1" value={used} max={limit} label="AI actions used" tone={used / limit > 0.9 ? "danger" : used / limit > 0.75 ? "warning" : "accent"} />
                : undefined,
            },
          ]}
        />

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="flex flex-col gap-4 xl:col-span-8">
            <section aria-labelledby="hub-members" className="space-y-2">
              <SectionTitle id="hub-members" title="Members" onMore={() => navigate(`${base}/admin?section=members`)} moreLabel="Manage" />
              {members.error != null ? (
                <ErrorAlert error={members.error} onRetry={members.reload} />
              ) : (
                <DataTable
                  caption="Organisation members"
                  columns={memberCols}
                  rows={(members.data ?? []).slice(0, PREVIEW_ROWS)}
                  rowKey={(m) => m.id}
                  loading={members.loading}
                  empty={<EmptyState icon={<Users size={18} />} title="No members yet" description="Invite your team from the admin console." />}
                />
              )}
              {(memberCount ?? 0) > PREVIEW_ROWS && (
                <p className="text-[12px] text-fg-muted">Showing {PREVIEW_ROWS} of {memberCount}.</p>
              )}
            </section>

            <section aria-labelledby="hub-depts" className="space-y-2">
              <SectionTitle id="hub-depts" title="Departments" onMore={() => navigate(`${base}/admin?section=departments`)} moreLabel="Manage" />
              {departments.error != null ? (
                <ErrorAlert error={departments.error} onRetry={departments.reload} />
              ) : (
                <DataTable
                  caption="Departments"
                  columns={deptCols}
                  rows={departments.data ?? []}
                  rowKey={(d) => d.id}
                  loading={departments.loading}
                  empty={<EmptyState icon={<Layers size={18} />} title="No departments" description="Group members into departments from the admin console." />}
                />
              )}
            </section>
          </div>

          <aside className="flex flex-col gap-4 xl:col-span-4">
            <section aria-labelledby="hub-tools" className="space-y-2">
              <h2 id="hub-tools" className="flex h-7 items-center text-[13px] font-semibold text-fg">Automation</h2>
              <Panel className="divide-y divide-line">
                <ToolLink icon={<Bot size={16} />} title="Agent Studio" description="Configure agents, autonomy and approvals." onClick={() => navigate(`${base}/agents`)} />
                <ToolLink icon={<Workflow size={16} />} title="Workflow Studio" description="Build and test automated workflows." onClick={() => navigate(`${base}/workflows`)} />
              </Panel>
            </section>

            <section aria-labelledby="hub-activity" className="space-y-2">
              <SectionTitle id="hub-activity" title="Recent activity" onMore={isAdmin ? () => navigate(`${base}/admin?section=audit`) : undefined} moreLabel="Audit log" />
              <ActivityList state={activity} />
            </section>
          </aside>
        </div>
      </main>
    </div>
  );
}

function SectionTitle({ id, title, onMore, moreLabel }: { id: string; title: string; onMore?: () => void; moreLabel: string }) {
  return (
    <div className="flex h-7 items-center justify-between">
      <h2 id={id} className="text-[13px] font-semibold text-fg">{title}</h2>
      {onMore && <Button size="sm" variant="ghost" trailingIcon={<ChevronRight size={14} />} onClick={onMore}>{moreLabel}</Button>}
    </div>
  );
}

function ToolLink({ icon, title, description, onClick }: { icon: React.ReactNode; title: string; description: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-center gap-3 px-3 py-2 text-left transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted" aria-hidden>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] font-medium text-fg">{title}</span>
        <span className="block truncate text-[12px] text-fg-muted">{description}</span>
      </span>
      <ChevronRight size={14} className="text-fg-subtle" aria-hidden />
    </button>
  );
}

function ActivityList({ state }: { state: { data?: { logs: AuditLog[] }; error: unknown; loading: boolean; reload: () => Promise<void> } }) {
  if (state.error instanceof ApiError && state.error.status === 403) {
    return <Panel className="px-3 py-2 text-[13px] text-fg-muted">The audit trail is visible to owners and admins.</Panel>;
  }
  if (state.error != null) return <ErrorAlert error={state.error} onRetry={state.reload} />;
  if (state.loading) {
    return (
      <Panel className="space-y-2 p-3" aria-busy="true">
        {[0, 1, 2].map((i) => <Skeleton key={i} className="h-8 w-full" />)}
      </Panel>
    );
  }
  const logs = state.data?.logs ?? [];
  if (logs.length === 0) return <Panel><EmptyState className="py-6" title="No activity yet" description="Admin actions such as invites and policy changes appear here." /></Panel>;
  return (
    <Panel>
      <ul className="divide-y divide-line">
        {logs.map((l) => (
          <li key={l.id} className="flex items-start gap-2.5 px-3 py-2">
            <Avatar name={l.userEmail} size={22} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] text-fg">
                <span className="font-medium">{l.userEmail.split("@")[0]}</span> <span className="font-mono text-[12px] text-fg-muted">{l.action}</span>
              </p>
              <p className="truncate text-[11px] text-fg-subtle">{l.resource} · {formatRelative(l.timestamp)}</p>
            </div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
