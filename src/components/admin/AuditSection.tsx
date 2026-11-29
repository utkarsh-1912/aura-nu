import React, { useMemo, useState } from "react";
import { Activity, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Badge, Button, DataTable, EmptyState, Input, Select, Sheet } from "../../ui";
import type { BadgeTone, Column } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { formatDate, keys, orgApi, useResource, type AuditLog, type Severity } from "../org/orgApi";
import { DetailRow, SectionHeader, useAdmin } from "./common";

const PAGE_SIZE = 25;
const SEV_TONE: Record<Severity, BadgeTone> = { info: "neutral", warning: "warning", critical: "danger" };
const SEV_LABEL: Record<Severity, string> = { info: "Info", warning: "Warning", critical: "Critical" };

export default function AuditSection() {
  const { orgId } = useAdmin();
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
    <div className="space-y-4">
      <SectionHeader title="Audit log" description="Administrative and security events for this organisation, newest first." />

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle" aria-hidden />
          <Input aria-label="Search this page" placeholder="Search action, actor or resource on this page" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
        </div>
        <Select aria-label="Severity" value={severity} onChange={(e) => { setSeverity(e.target.value as Severity | ""); setPage(1); }} className="sm:w-40">
          <option value="">All severities</option>
          <option value="info">Info</option>
          <option value="warning">Warning</option>
          <option value="critical">Critical</option>
        </Select>
      </div>

      {res.error != null ? (
        <ErrorAlert error={res.error} onRetry={res.reload} />
      ) : (
        <DataTable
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
