import React, { useState } from "react";
import { Gavel } from "lucide-react";
import { Alert, Badge, Button, Checkbox, DataTable, Dialog, EmptyState, Field, Input, Segmented, Textarea } from "../../ui";
import type { Column } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { describeError, formatDate, invalidate, useMembers, useResource } from "../org/orgApi";
import { SectionHeader, useAdmin } from "./common";
import { governanceApi, governanceKeys, type LegalHold } from "./governanceApi";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function LegalHoldSection() {
  const { orgId, canManage, toast } = useAdmin();
  const [showReleased, setShowReleased] = useState(false);
  const res = useResource(governanceKeys.holds(orgId, showReleased), () => governanceApi.listHolds(orgId, showReleased));
  const members = useMembers(orgId);

  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<"user" | "org">("user");
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [matter, setMatter] = useState("");
  const [placing, setPlacing] = useState(false);
  const [releasing, setReleasing] = useState<LegalHold | null>(null);
  const [busy, setBusy] = useState(false);

  const holds = res.data ?? [];
  const activeOrgHold = holds.find((h) => h.scope === "org" && !h.releasedAt);
  const emailError = scope === "user" && email.trim() && !EMAIL_RE.test(email.trim()) ? "Enter a valid email address." : undefined;
  const canPlace = !!reason.trim() && (scope === "org" || (!!email.trim() && !emailError));

  const reset = () => { setOpen(false); setScope("user"); setEmail(""); setReason(""); setMatter(""); };

  const place = async () => {
    setPlacing(true);
    try {
      await governanceApi.placeHold(orgId, { scope, email: scope === "user" ? email.trim() : undefined, reason: reason.trim(), matter: matter.trim() || undefined });
      invalidate(`/api/org/${encodeURIComponent(orgId)}/governance/holds`);
      reset();
      toast("Legal hold placed");
    } catch (e) {
      const d = describeError(e);
      toast(d.detail || d.title, "error");
    } finally {
      setPlacing(false);
    }
  };

  const release = async () => {
    if (!releasing) return;
    setBusy(true);
    try {
      await governanceApi.releaseHold(orgId, releasing.id);
      invalidate(`/api/org/${encodeURIComponent(orgId)}/governance/holds`);
      setReleasing(null);
      toast("Legal hold released");
    } catch (e) {
      toast(describeError(e).title, "error");
    } finally {
      setBusy(false);
    }
  };

  const columns: Column<LegalHold>[] = [
    { key: "who", header: "Covers", render: (h) => (h.scope === "org" ? <span className="font-medium">Entire organisation</span> : <span className="block max-w-[220px] truncate">{h.email}</span>) },
    { key: "reason", header: "Reason", render: (h) => <span className="block max-w-[260px] truncate text-fg-muted">{h.matter ? `${h.matter}: ` : ""}{h.reason}</span> },
    { key: "placed", header: "Placed", hideOnMobile: true, className: "whitespace-nowrap", render: (h) => <span className="tabular-nums text-fg-muted">{formatDate(h.createdAt)} by {h.createdBy}</span> },
    { key: "status", header: "Status", render: (h) => (h.releasedAt ? <Badge tone="neutral">Released {formatDate(h.releasedAt)}</Badge> : <Badge tone="warning">Active</Badge>) },
    ...(canManage ? [{
      key: "actions", header: "", className: "text-right",
      render: (h: LegalHold) => (h.releasedAt ? null : <Button size="sm" variant="ghost" onClick={() => setReleasing(h)}>Release</Button>),
    }] : []),
  ];

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Legal hold"
        description="Preserve a member's or the whole organisation's data. Held data is skipped by retention and cannot be permanently deleted."
        action={
          <>
            <Checkbox label="Show released" checked={showReleased} onChange={setShowReleased} />
            {canManage && <Button variant="primary" size="sm" leadingIcon={<Gavel size={14} />} onClick={() => setOpen(true)} className="max-md:h-10">Place hold</Button>}
          </>
        }
      />
      {activeOrgHold && (
        <Alert tone="warning" title="Organisation-wide hold active">
          No member can permanently delete notes and no retention runs for this organisation until it is released.
        </Alert>
      )}
      {res.error != null ? (
        <ErrorAlert error={res.error} onRetry={res.reload} />
      ) : (
        <DataTable dense
          caption="Legal holds"
          columns={columns}
          rows={holds}
          rowKey={(h) => h.id}
          loading={res.loading}
          empty={<EmptyState icon={<Gavel size={18} />} title={showReleased ? "No holds yet" : "No active holds"} description="Place a hold to preserve data while a matter is open." />}
        />
      )}

      <Dialog
        open={open}
        onClose={reset}
        title="Place a legal hold"
        description="The hold applies immediately and stays until an admin releases it. It is recorded in the audit log."
        footer={
          <>
            <Button variant="ghost" onClick={reset}>Cancel</Button>
            <Button variant="primary" loading={placing} disabled={!canPlace} onClick={() => void place()}>Place hold</Button>
          </>
        }
      >
        <div className="space-y-4">
          <Segmented
            items={[{ id: "user", label: "One member" }, { id: "org", label: "Entire organisation" }]}
            value={scope}
            onChange={(v) => setScope(v as "user" | "org")}
          />
          {scope === "user" && (
            <Field label="Member email" error={emailError} hint="Covers this person's notes, AI data and meetings in every organisation they belong to.">
              {(p) => (
                <>
                  <Input {...p} list="legal-hold-members" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" autoComplete="off" />
                  <datalist id="legal-hold-members">
                    {(members.data ?? []).map((m) => <option key={m.id} value={m.email} />)}
                  </datalist>
                </>
              )}
            </Field>
          )}
          <Field label="Matter or case reference (optional)">
            {(p) => <Input {...p} value={matter} maxLength={120} onChange={(e) => setMatter(e.target.value)} />}
          </Field>
          <Field label="Reason" hint="Visible to admins and in the audit log.">
            {(p) => <Textarea {...p} value={reason} maxLength={500} rows={3} onChange={(e) => setReason(e.target.value)} />}
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={!!releasing}
        onClose={() => setReleasing(null)}
        title="Release this legal hold?"
        description={releasing ? (releasing.scope === "org" ? "Retention and permanent deletes resume for the whole organisation." : `Retention and permanent deletes resume for ${releasing.email}, unless another hold covers them.`) : undefined}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setReleasing(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void release()}>Release hold</Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">The hold record is kept for the audit trail.</p>
      </Dialog>
    </div>
  );
}
