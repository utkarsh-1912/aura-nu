import React, { useState } from "react";
import { Layers, Plus } from "lucide-react";
import { Alert, Button, DataTable, EmptyState, Field, Input, Sheet } from "../../ui";
import type { Column } from "../../ui";
import { getTierPermissions, TIER_LABELS } from "../../lib/tierPermissions";
import { ErrorAlert } from "../org/OrgShell";
import { formatDate, invalidate, keys, orgApi, useDepartments, useMembers, useOrg, type Department } from "../org/orgApi";
import { DetailRow, SectionHeader, useAdmin } from "./common";

export default function DepartmentsSection() {
  const { orgId, canManage, toast } = useAdmin();
  const org = useOrg(orgId);
  const departments = useDepartments(orgId);
  const members = useMembers(orgId);
  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<Department | null>(null);

  const tier = org.data?.tier;
  const perms = tier ? getTierPermissions(tier) : null;
  const max = perms?.maxDepartments ?? -1;
  const count = departments.data?.length ?? 0;
  const planAllows = !perms || (perms.canCreateDepts && (max < 0 || count < max));

  const memberCount = (d: Department) => members.data?.filter((m) => m.departmentIds?.includes(d.id)).length ?? d.memberCount ?? 0;

  const columns: Column<Department>[] = [
    { key: "name", header: "Name", render: (d) => <span className="font-medium">{d.name}</span> },
    { key: "lead", header: "Lead", render: (d) => <span className="text-fg-muted">{d.leadEmail || "Not assigned"}</span>, hideOnMobile: true },
    { key: "members", header: "Members", align: "right", render: memberCount },
    { key: "created", header: "Created", hideOnMobile: true, render: (d) => <span className="text-fg-muted">{formatDate(d.createdAt)}</span> },
  ];

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Departments"
        description="Group members for ownership and reporting."
        action={canManage && (
          <Button variant="primary" leadingIcon={<Plus size={14} />} disabled={!planAllows} onClick={() => setCreateOpen(true)}>
            New department
          </Button>
        )}
      />
      {perms && !perms.canCreateDepts && tier && (
        <Alert tone="info" title={`Departments are not included in the ${TIER_LABELS[tier]} plan`}>
          Upgrade to Enterprise to create departments.
        </Alert>
      )}
      {departments.error != null ? (
        <ErrorAlert error={departments.error} onRetry={departments.reload} />
      ) : (
        <DataTable dense
          caption="Departments"
          columns={columns}
          rows={departments.data ?? []}
          rowKey={(d) => d.id}
          loading={departments.loading}
          onRowClick={(row) => setDetail(row)}
          empty={
            <EmptyState
              icon={<Layers size={18} />}
              title="No departments yet"
              description="Create a department to group members and assign a lead."
              action={canManage && planAllows ? <Button variant="primary" onClick={() => setCreateOpen(true)}>New department</Button> : undefined}
            />
          }
        />
      )}

      <CreateDepartmentSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        memberEmails={(members.data ?? []).map((m) => m.email)}
        onCreated={(d) => {
          departments.mutate([...(departments.data ?? []), d]);
          invalidate(keys.departments(orgId));
          toast(`Created ${d.name}`);
        }}
      />

      <Sheet open={!!detail} onClose={() => setDetail(null)} title={detail?.name ?? "Department"}>
        {detail && (
          <dl className="divide-y divide-line">
            <DetailRow label="Lead">{detail.leadEmail || "Not assigned"}</DetailRow>
            <DetailRow label="Members">{memberCount(detail)}</DetailRow>
            <DetailRow label="Created">{formatDate(detail.createdAt, true)}</DetailRow>
            <DetailRow label="ID"><span className="font-mono text-[12px]">{detail.id}</span></DetailRow>
          </dl>
        )}
      </Sheet>
    </div>
  );
}

function CreateDepartmentSheet({ open, onClose, memberEmails, onCreated }: { open: boolean; onClose: () => void; memberEmails: string[]; onCreated: (d: Department) => void }) {
  const { orgId } = useAdmin();
  const [name, setName] = useState("");
  const [lead, setLead] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [nameErr, setNameErr] = useState<string>();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setNameErr("Enter a department name.");
    if (n.length > 80) return setNameErr("Use 80 characters or fewer.");
    setNameErr(undefined);
    setBusy(true);
    setError(null);
    try {
      const d = await orgApi.createDepartment(orgId, n, lead || undefined);
      onCreated(d);
      setName("");
      setLead("");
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
      title="New department"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form="dept-form" loading={busy}>Create department</Button>
        </>
      }
    >
      <form id="dept-form" onSubmit={submit} className="space-y-4">
        {error != null && <ErrorAlert error={error} />}
        <Field label="Name" error={nameErr}>
          {(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}
        </Field>
        <Field label="Lead" hint="Optional. Must be a member of the organisation.">
          {(p) => (
            <Input {...p} list="dept-lead-options" type="email" value={lead} onChange={(e) => setLead(e.target.value)} autoComplete="off" />
          )}
        </Field>
        <datalist id="dept-lead-options">
          {memberEmails.map((e) => <option key={e} value={e} />)}
        </datalist>
      </form>
    </Sheet>
  );
}
