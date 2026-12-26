import React, { useMemo, useState } from "react";
import { Activity, ChevronLeft, ChevronRight, Download, Search } from "lucide-react";
import { Badge, Button, DataTable, Dialog, EmptyState, Field, Input, Segmented, Select, Sheet } from "../../ui";
import type { BadgeTone, Column } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { describeError, formatDate, keys, orgApi, useResource, type AuditLog, type Severity } from "../org/orgApi";
import { governanceApi } from "./governanceApi";
import { DetailRow, SectionHeader, useAdmin } from "./common";

const PAGE_SIZE = 25;
const SEV_TONE: Record<Severity, BadgeTone> = { info: "neutral", warning: "warning", critical: "danger" };
const SEV_LABEL: Record<Severity, string> = { info: "Info", warning: "Warning", critical: "Critical" };

/** "YYYY-MM-DD" from a date input -> start of that day (UTC); `end` -> start of the next day, so the range is inclusive. */
const dayBound = (d: string, end = false) => (d ? new Date(Date.parse(`${d}T00:00:00Z`) + (end ? 86_400_000 : 0)).toISOString() : undefined);

function ExportDialog({ open, onClose, initialSeverity }: { open: boolean; onClose: () => void; initialSeverity: Severity | "" }) {
  const { orgId, toast } = useAdmin();
  const [format, setFormat] = useState<"csv" | "json">("csv");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [severity, setSeverity] = useState<Severity | "">(initialSeverity);
  const [action, setAction] = useState("");
  const [actor, setActor] = useState("");
  const [busy, setBusy] = useState(false);
  const rangeError = from && to && from > to ? "The start date must be on or before the end date." : undefined;

  const run = async () => {
    setBusy(true);
    try {
      await governanceApi.exportAudit(orgId, format, {
        from: dayBound(from), to: dayBound(to, true), severity: severity || undefined, action: action.trim() || undefined, actor: actor.trim() || undefined,
      });
      toast("Audit log exported");
      onClose();
    } catch (e) {
      const d = describeError(e);
      toast(d.detail || d.title, "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Export audit log"
      description="Downloads every matching event, oldest first. The export itself is recorded in the audit log."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!!rangeError} leadingIcon={<Download size={14} />} onClick={() => void run()}>Export</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Segmented items={[{ id: "csv", label: "CSV" }, { id: "json", label: "JSON" }]} value={format} onChange={(v) => setFormat(v as "csv" | "json")} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From (UTC)">{(p) => <Input {...p} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label="To (UTC, inclusive)" error={rangeError}>{(p) => <Input {...p} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
        </div>
        <Field label="Severity">
          {(p) => (
            <Select {...p} value={severity} onChange={(e) => setSeverity(e.target.value as Severity | "")} className="w-full">
              <option value="">All severities</option>
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </Select>
          )}
        </Field>
        <Field label="Action (optional)" hint='Exact action, or a prefix ending in * such as "legal_hold.*".'>
          {(p) => <Input {...p} value={action} onChange={(e) => setAction(e.target.value)} placeholder="member.invited" />}
        </Field>
        <Field label="Actor email (optional)">
          {(p) => <Input {...p} type="email" value={actor} onChange={(e) => setActor(e.target.value)} placeholder="name@company.com" />}
        </Field>
      </div>
    </Dialog>
  );
}

export default function AuditSection() {
  const { orgId, canManage } = useAdmin();
  const [exportOpen, setExportOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [severity, setSeverity] = useState<Severity | "">("");
  const [query, setQuery] = useState("");
  const [detail, setDetail] = useState<AuditLog | null>(null);

  const res = useResource(keys.audit(orgId, page, PAGE_SIZE, severity), () => orgApi.auditLogs(orgId, page, PAGE_SIZE, severity || undefined));
  const total = res.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // The API filters by severity; text search narrows the loaded page.
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const logs = res.data?.logs ?? [];
    return q ? logs.filter((l) => `${l.action} ${l.userEmail} ${l.resource}`.toLowerCase().includes(q)) : logs;
  }, [res.data, query]);

  const columns: Column<AuditLog>[] = [
    { key: "time", header: "Time", className: "whitespace-nowrap", render: (l) => <span className="tabular-nums text-fg-muted">{formatDate(l.timestamp, true)}</span> },
    { key: "actor", header: "Actor", render: (l) => <span className="block max-w-[220px] truncate">{l.userEmail}</span> },
    { key: "action", header: "Action", render: (l) => <span className="font-mono text-[12px]">{l.action}</span> },
    { key: "resource", header: "Resource", hideOnMobile: true, render: (l) => <span className="block max-w-[240px] truncate text-fg-muted">{l.resource}</span> },
    { key: "sev", header: "Severity", hideOnMobile: true, render: (l) => <Badge tone={SEV_TONE[l.severity] ?? "neutral"}>{SEV_LABEL[l.severity] ?? l.severity}</Badge> },
  ];

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Audit log"
        count={res.data ? total.toLocaleString() : undefined}
        description="Administrative and security events for this organisation, newest first."
      />
      {exportOpen && <ExportDialog open onClose={() => setExportOpen(false)} initialSeverity={severity} />}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <Input aria-label="Search this page" placeholder="Search this page" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
        </div>
        <Select aria-label="Severity" value={severity} onChange={(e) => { setSeverity(e.target.value as Severity | ""); setPage(1); }} className="w-36">
          <option value="">All severities</option>
          <option value="info">Info</option>
          <option value="warning">Warning</option>
          <option value="critical">Critical</option>
        </Select>
        {canManage && <Button variant="secondary" leadingIcon={<Download size={14} />} onClick={() => setExportOpen(true)} className="max-md:h-10">Export</Button>}
      </div>

      {res.error != null ? (
        <ErrorAlert error={res.error} onRetry={res.reload} />
      ) : (
        <DataTable dense
          caption="Audit log"
          columns={columns}
          rows={rows}
          rowKey={(l) => l.id}
          loading={res.loading}
          onRowClick={(row) => setDetail(row)}
          empty={
            total === 0
              ? <EmptyState icon={<Activity size={18} />} title="No events recorded" description={severity ? "No events with this severity." : "Events such as invites, role changes and policy updates appear here."} />
              : <EmptyState title="No matching events on this page" description="Clear the search or move to another page." />
          }
        />
      )}

      {res.data && total > 0 && (
        <div className="flex items-center justify-between gap-2 text-[12px] text-fg-muted">
          <span>
            {(page - 1) * PAGE_SIZE + 1}-{Math.min(page * PAGE_SIZE, total)} of {total.toLocaleString()}
            {res.validating && " · refreshing"}
          </span>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" leadingIcon={<ChevronLeft size={14} />} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</Button>
            <span className="px-1 tabular-nums">Page {page} of {pages}</span>
            <Button size="sm" variant="ghost" trailingIcon={<ChevronRight size={14} />} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </div>
        </div>
      )}

      <Sheet open={!!detail} onClose={() => setDetail(null)} title="Event details" width={480}>
        {detail && (
          <dl className="divide-y divide-line">
            <DetailRow label="Time">{formatDate(detail.timestamp, true)}</DetailRow>
            <DetailRow label="Actor">{detail.userEmail}</DetailRow>
            <DetailRow label="Action"><span className="font-mono text-[12px]">{detail.action}</span></DetailRow>
            <DetailRow label="Resource">{detail.resource}{detail.resourceId ? ` (${detail.resourceId})` : ""}</DetailRow>
            <DetailRow label="Severity"><Badge tone={SEV_TONE[detail.severity] ?? "neutral"}>{SEV_LABEL[detail.severity] ?? detail.severity}</Badge></DetailRow>
            {detail.ipAddress && detail.ipAddress !== "0.0.0.0" && <DetailRow label="IP address"><span className="font-mono text-[12px]">{detail.ipAddress}</span></DetailRow>}
            {detail.metadata != null && (
              <DetailRow label="Metadata">
                <pre className="whitespace-pre-wrap break-all rounded-md bg-sidebar p-2 font-mono text-[11px] text-fg">{JSON.stringify(detail.metadata, null, 2)}</pre>
              </DetailRow>
            )}
            <DetailRow label="Event ID"><span className="font-mono text-[12px]">{detail.id}</span></DetailRow>
          </dl>
        )}
      </Sheet>
    </div>
  );
}
