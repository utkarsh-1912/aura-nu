import React, { useEffect, useMemo, useRef, useState } from "react";
import { Info, Search, Trash2, UserPlus, Users } from "lucide-react";
import { Avatar, Badge, Button, DataTable, Dialog, EmptyState, Field, Input, Select, Sheet, Textarea } from "../../ui";
import { MoreMenu } from "../org/PageBar";
import type { Column } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import {
  ASSIGNABLE_ROLES, ROLE_LABEL, describeError, formatDate, formatRelative, invalidate, keys, orgApi, useDepartments, useMembers,
  type OrgMember, type OrgRole,
} from "../org/orgApi";
import { DetailRow, SectionHeader, parseEmails, useAdmin } from "./common";

export default function MembersSection({ openInvite = false }: { openInvite?: boolean }) {
  const { orgId, userEmail, canManage, toast } = useAdmin();
  const members = useMembers(orgId);
  const departments = useDepartments(orgId);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | OrgRole>("all");
  const [inviteOpen, setInviteOpen] = useState(false);
  // ?invite=1 opens the sheet once the caller's role is known to allow it.
  const autoOpened = useRef(false);
  useEffect(() => {
    if (openInvite && canManage && !autoOpened.current) { autoOpened.current = true; setInviteOpen(true); }
  }, [openInvite, canManage]);
  const [detail, setDetail] = useState<OrgMember | null>(null);
  const [toRemove, setToRemove] = useState<OrgMember | null>(null);
  const [removing, setRemoving] = useState(false);
  const [pendingRole, setPendingRole] = useState<string | null>(null);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (members.data ?? [])
      .filter((m) => roleFilter === "all" || m.orgRole === roleFilter)
      .filter((m) => !q || m.email.toLowerCase().includes(q) || (m.displayName ?? "").toLowerCase().includes(q))
      .sort((a, b) => Number(!!b.isOwner) - Number(!!a.isOwner) || a.email.localeCompare(b.email));
  }, [members.data, query, roleFilter]);

  const isSelf = (m: OrgMember) => m.email.toLowerCase() === userEmail.toLowerCase();
  const editable = (m: OrgMember) => canManage && !m.isOwner && m.orgRole !== "OrgOwner";

  const changeRole = async (m: OrgMember, role: OrgRole) => {
    const before = members.data ?? [];
    members.mutate(before.map((x) => (x.id === m.id ? { ...x, orgRole: role } : x)));
    setPendingRole(m.id);
    try {
      await orgApi.changeRole(orgId, m.id, role);
      toast(`${m.email} is now ${ROLE_LABEL[role]}`);
      invalidate(keys.members(orgId));
    } catch (e) {
      members.mutate(before);
      toast(describeError(e).title, "error");
    } finally {
      setPendingRole(null);
    }
  };

  const remove = async () => {
    if (!toRemove) return;
    setRemoving(true);
    try {
      await orgApi.removeMember(orgId, toRemove.id);
      members.mutate((members.data ?? []).filter((x) => x.id !== toRemove.id));
      toast(`Removed ${toRemove.email}`);
      setToRemove(null);
      setDetail(null);
      invalidate(keys.members(orgId));
    } catch (e) {
      toast(describeError(e).title, "error");
    } finally {
      setRemoving(false);
    }
  };

  const deptName = (id: string) => departments.data?.find((d) => d.id === id)?.name ?? id;

  const columns: Column<OrgMember>[] = [
    {
      key: "member",
      header: "Member",
      render: (m) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <Avatar name={m.displayName || m.email} size={26} />
          <div className="min-w-0">
            <p className="truncate font-medium text-fg">
              {m.displayName || m.email.split("@")[0]}
              {isSelf(m) && <span className="ml-1.5 text-[12px] font-normal text-fg-subtle">(you)</span>}
            </p>
            <p className="truncate text-[12px] text-fg-muted">{m.email}</p>
          </div>
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      render: (m) =>
        editable(m) ? (
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Select
              aria-label={`Role for ${m.email}`}
              value={m.orgRole}
              disabled={pendingRole === m.id}
              onChange={(e) => void changeRole(m, e.target.value as OrgRole)}
              className="w-36"
            >
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </span>
        ) : (
          <Badge tone={m.orgRole === "OrgOwner" || m.orgRole === "OrgAdmin" ? "accent" : "neutral"}>{ROLE_LABEL[m.orgRole] ?? m.orgRole}</Badge>
        ),
    },
    { key: "joined", header: "Joined", hideOnMobile: true, render: (m) => <span className="text-fg-muted">{formatDate(m.joinedAt)}</span> },
    { key: "active", header: "Last active", hideOnMobile: true, render: (m) => <span className="text-fg-muted">{formatRelative(m.lastActiveAt)}</span> },
    {
      key: "actions",
      header: "",
      align: "right",
      className: "w-12",
      render: (m) => (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <MoreMenu
            label={`Actions for ${m.email}`}
            items={[
              { id: "details", label: "View details", icon: <Info size={13} />, onSelect: () => setDetail(m) },
              ...(editable(m) && !isSelf(m) ? ["separator" as const, { id: "remove", label: "Remove from organisation", icon: <Trash2 size={13} />, danger: true, onSelect: () => setToRemove(m) }] : []),
            ]}
          />
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Members"
        count={members.data ? (rows.length === members.data.length ? members.data.length : `${rows.length} of ${members.data.length}`) : undefined}
        description="People in this organisation and their roles. Owners cannot be changed here."
      />

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <Input aria-label="Search members" placeholder="Search by name or email" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
        </div>
        <Select aria-label="Filter by role" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value as any)} className="w-40">
          <option value="all">All roles</option>
          {(["OrgOwner", ...ASSIGNABLE_ROLES] as OrgRole[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </Select>
        {canManage && <Button variant="primary" leadingIcon={<UserPlus size={14} />} onClick={() => setInviteOpen(true)} className="max-md:h-10">Invite</Button>}
      </div>

      {members.error != null ? (
        <ErrorAlert error={members.error} onRetry={members.reload} />
      ) : (
        <DataTable dense
          caption="Organisation members"
          columns={columns}
          rows={rows}
          rowKey={(m) => m.id}
          loading={members.loading}
          onRowClick={(row) => setDetail(row)}
          empty={
            (members.data?.length ?? 0) === 0 ? (
              <EmptyState
                icon={<Users size={18} />}
                title="No members yet"
                description="Invite teammates by email to give them access."
                action={canManage ? <Button variant="primary" onClick={() => setInviteOpen(true)}>Invite members</Button> : undefined}
              />
            ) : (
              <EmptyState title="No matching members" description="Try a different search or role filter." />
            )
          }
        />
      )}

      <InviteSheet open={inviteOpen} onClose={() => setInviteOpen(false)} existing={members.data ?? []} />

      <Sheet
        open={!!detail}
        onClose={() => setDetail(null)}
        title="Member details"
        footer={detail && editable(detail) && !isSelf(detail) ? <Button variant="danger" leadingIcon={<Trash2 size={14} />} onClick={() => setToRemove(detail)}>Remove from organisation</Button> : undefined}
      >
        {detail && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <Avatar name={detail.displayName || detail.email} size={40} />
              <div className="min-w-0">
                <p className="truncate text-[14px] font-medium text-fg">{detail.displayName || detail.email.split("@")[0]}</p>
                <p className="truncate text-[13px] text-fg-muted">{detail.email}</p>
              </div>
            </div>
            <dl className="divide-y divide-line">
              <DetailRow label="Role">{ROLE_LABEL[detail.orgRole] ?? detail.orgRole}</DetailRow>
              <DetailRow label="Joined">{formatDate(detail.joinedAt, true)}</DetailRow>
              <DetailRow label="Last active">{formatRelative(detail.lastActiveAt)}</DetailRow>
              <DetailRow label="Departments">{detail.departmentIds?.length ? detail.departmentIds.map(deptName).join(", ") : "None"}</DetailRow>
              <DetailRow label="Member ID"><span className="font-mono text-[12px]">{detail.id}</span></DetailRow>
            </dl>
          </div>
        )}
      </Sheet>

      <Dialog
        open={!!toRemove}
        onClose={() => !removing && setToRemove(null)}
        title={`Remove ${toRemove?.email ?? "member"}?`}
        description="They lose access to this organisation's workspaces immediately. You can invite them again later."
        size="sm"
        footer={
          <>
            <Button onClick={() => setToRemove(null)} disabled={removing}>Cancel</Button>
            <Button variant="danger" loading={removing} onClick={() => void remove()}>Remove member</Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">This action is recorded in the audit log.</p>
      </Dialog>
    </div>
  );
}

function InviteSheet({ open, onClose, existing }: { open: boolean; onClose: () => void; existing: OrgMember[] }) {
  const { orgId, toast } = useAdmin();
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrgRole>("Member");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const parsed = parseEmails(text);
  const existingSet = new Set(existing.map((m) => m.email.toLowerCase()));
  const already = parsed.valid.filter((e) => existingSet.has(e));
  const toInvite = parsed.valid.filter((e) => !existingSet.has(e));
  const fieldError =
    parsed.invalid.length > 0 ? `Not valid: ${parsed.invalid.slice(0, 3).join(", ")}${parsed.invalid.length > 3 ? "…" : ""}`
    : toInvite.length > 100 ? "Invite at most 100 people at a time."
    : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (fieldError || toInvite.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await orgApi.invite(orgId, toInvite, role);
      invalidate(keys.members(orgId));
      toast(`Invited ${toInvite.length} ${toInvite.length === 1 ? "person" : "people"}`);
      setText("");
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Invite members"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="invite-form" loading={busy} disabled={!!fieldError || toInvite.length === 0}>
            {toInvite.length > 1 ? `Invite ${toInvite.length} people` : "Send invite"}
          </Button>
        </>
      }
    >
      <form id="invite-form" onSubmit={submit} className="space-y-4">
        {error != null && <ErrorAlert error={error} />}
        <Field label="Email addresses" hint="Separate with commas, spaces or new lines." error={fieldError}>
          {(p) => <Textarea {...p} rows={5} value={text} onChange={(e) => setText(e.target.value)} autoFocus spellCheck={false} />}
        </Field>
        {already.length > 0 && <p className="text-[12px] text-fg-muted">Already members (skipped): {already.join(", ")}</p>}
        <Field label="Role">
          {(p) => (
            <Select {...p} value={role} onChange={(e) => setRole(e.target.value as OrgRole)}>
              {ASSIGNABLE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          )}
        </Field>
      </form>
    </Sheet>
  );
}
