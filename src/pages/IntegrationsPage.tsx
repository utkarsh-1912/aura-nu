/**
 * Integrations hub: every connector the server knows, its real status, the user's connections, connect /
 * test / disconnect, per-connection activity, and OAuth "Connect" buttons that start the server flow.
 * Nothing here is simulated: statuses and test results come from /api/integrations.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { WORKSPACE_HOME } from "../components/org/OrgShell";
import { Activity, ArrowLeft, Copy, ExternalLink, Plug, RefreshCw, Search, Settings2, Trash2 } from "lucide-react";
import {
  Alert, Badge, Button, DataTable, Dialog, EmptyState, Field, IconButton, Input, LogoMark, PageHeader, Segmented, Select, Sheet, Skeleton, type Column, type TabItem,
} from "../ui";
import { createIntegrationsApi, describeError, type FetchFn, type IntegrationsApi } from "../features/integrations/api";
import type { ActivityEntry, ConnectionInfo, ConnectorCategory, ConnectorField, ConnectorInfo, IntegrationsOverview, RevealOnce } from "../features/integrations/types";

const CATEGORY_LABEL: Record<ConnectorCategory, string> = {
  messaging: "Messaging", email: "Email", developer: "Developer", docs: "Docs & files", calendar: "Calendar", automation: "Automation", webhooks: "Webhooks",
};
type Filter = "all" | "connected" | ConnectorCategory;
const FILTERS: TabItem<Filter>[] = [
  { id: "all", label: "All" }, { id: "connected", label: "Connected" },
  ...(Object.keys(CATEGORY_LABEL) as ConnectorCategory[]).map((c) => ({ id: c as Filter, label: CATEGORY_LABEL[c] })),
];

const defaultApi = () => createIntegrationsApi((i, init) => import("../lib/apiClient").then((m) => m.apiFetch(i, init)));
const fmt = (iso: string) => { try { return new Date(iso).toLocaleString(); } catch { return iso; } };
const absolute = (u: string) => (u.startsWith("/") ? `${window.location.origin}${u}` : u);

function statusBadge(c: ConnectionInfo) {
  if (c.status === "needs_reauth") return <Badge tone="warning">Reconnect needed</Badge>;
  if (c.status === "error" || c.lastTest?.ok === false) return <Badge tone="danger">Last test failed</Badge>;
  if (c.lastTest?.ok) return <Badge tone="success">Tested</Badge>;
  return <Badge tone="neutral">Not tested yet</Badge>;
}

function FormField({ f, value, onChange }: { f: ConnectorField; value: string; onChange: (v: string) => void }) {
  return (
    <Field label={`${f.label}${f.required ? "" : " (optional)"}`} hint={f.secret ? `${f.hint ? `${f.hint}. ` : ""}Stored encrypted on the server and never shown again.` : f.hint}>
      {(p) => f.type === "select" ? (
        <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose...</option>
          {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      ) : (
        <Input {...p} type={f.type === "password" ? "password" : f.type === "number" ? "number" : "text"} inputMode={f.type === "url" ? "url" : f.type === "email" ? "email" : undefined}
          autoComplete="off" spellCheck={false} value={value} placeholder={f.placeholder} maxLength={f.maxLength} onChange={(e) => onChange(e.target.value)} />
      )}
    </Field>
  );
}

function CopyField({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Field label={label}>
      {(p) => (
        <div className="flex gap-2">
          <Input {...p} readOnly value={value} className="font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} />
          <Button size="md" variant="secondary" leadingIcon={<Copy size={13} />} onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true)); }}>{copied ? "Copied" : "Copy"}</Button>
        </div>
      )}
    </Field>
  );
}

function IntegrationsTopBar() {
  const navigate = useNavigate();
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
      <IconButton label="Back to workspace" onClick={() => navigate(WORKSPACE_HOME)} className="h-10 w-10 sm:h-8 sm:w-8">
        <ArrowLeft size={16} />
      </IconButton>
      <LogoMark size={20} />
      <span className="text-[13px] font-medium text-fg">Integrations</span>
    </header>
  );
}

export default function IntegrationsPage({ fetchFn, api: apiProp }: { fetchFn?: FetchFn; api?: IntegrationsApi } = {}) {
  const api = useMemo(() => apiProp ?? (fetchFn ? createIntegrationsApi(fetchFn) : defaultApi()), [apiProp, fetchFn]);
  const [data, setData] = useState<IntegrationsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [banner, setBanner] = useState<{ tone: "success" | "danger"; title: string; text?: string } | null>(null);

  const [connecting, setConnecting] = useState<ConnectorInfo | null>(null);
  const [form, setForm] = useState<{ label: string; values: Record<string, string> }>({ label: "", values: {} });
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ conn: ConnectionInfo; reveal: RevealOnce } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<ConnectionInfo | null>(null);
  const [activityFor, setActivityFor] = useState<ConnectionInfo | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  const [testResult, setTestResult] = useState<Record<string, { ok: boolean; message: string }>>({});

  const load = useCallback(async () => {
    setLoadError(null);
    try { setData(await api.overview()); } catch (e) { setLoadError(describeError(e)); }
  }, [api]);
  useEffect(() => { void load(); }, [load]);

  // OAuth callback lands here with ?connected=<id> or ?integration_error=<code>.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ok = q.get("connected"), err = q.get("integration_error");
    if (!ok && !err) return;
    setBanner(ok ? { tone: "success", title: "Connected", text: "The account was authorized. Use Test to check it." } : { tone: "danger", title: "Connection failed", text: `The provider flow did not complete (${err}).` });
    q.delete("connected"); q.delete("integration_error");
    window.history.replaceState(null, "", `${window.location.pathname}${q.toString() ? `?${q}` : ""}`);
  }, []);

  const connectionsOf = (id: string) => data?.connections.filter((c) => c.connectorId === id) ?? [];
  const visible = useMemo(() => {
    if (!data) return [];
    const q = query.trim().toLowerCase();
    return data.connectors.filter((c) => {
      if (filter === "connected" && !data.connections.some((x) => x.connectorId === c.id)) return false;
      if (filter !== "all" && filter !== "connected" && c.category !== filter) return false;
      return !q || `${c.name} ${c.description} ${CATEGORY_LABEL[c.category]}`.toLowerCase().includes(q);
    });
  }, [data, filter, query]);

  const openConnect = (c: ConnectorInfo) => {
    setConnecting(c);
    setFormError(null);
    setForm({ label: c.name, values: Object.fromEntries(c.fields.map((f) => [f.key, f.type === "select" ? f.options?.[0]?.value ?? "" : ""])) });
  };

  const submitConnect = async () => {
    if (!connecting) return;
    setBusy("connect"); setFormError(null);
    const credentials: Record<string, string> = {}, config: Record<string, string> = {};
    for (const f of connecting.fields) {
      const v = (form.values[f.key] ?? "").trim();
      if (!v) continue;
      (f.secret ? credentials : config)[f.key] = v;
    }
    try {
      if (connecting.auth === "oauth2") {
        const { authorizeUrl } = await api.startOAuth(connecting.id, { label: form.label, config });
        window.location.assign(authorizeUrl);
        return;
      }
      const r = await api.connect({ connectorId: connecting.id, label: form.label, credentials, config });
      setConnecting(null);
      if (r.reveal && Object.keys(r.reveal).length) setReveal({ conn: r.connection, reveal: r.reveal });
      else setBanner({ tone: "success", title: `${r.connection.label} connected`, text: r.connection.lastTest?.message });
      await load();
    } catch (e) {
      setFormError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const runTest = async (c: ConnectionInfo) => {
    setBusy(`test:${c.id}`);
    try {
      const r = await api.test(c.id);
      setTestResult((t) => ({ ...t, [c.id]: { ok: r.ok, message: r.message } }));
      await load();
    } catch (e) {
      setTestResult((t) => ({ ...t, [c.id]: { ok: false, message: describeError(e) } }));
    } finally { setBusy(null); }
  };

  const remove = async (c: ConnectionInfo) => {
    setBusy(`rm:${c.id}`);
    try {
      const r = await api.disconnect(c.id);
      setConfirmRemove(null);
      setBanner({ tone: "success", title: `${c.label} disconnected`, text: r.revoked ? "Stored credentials were deleted and the provider token was revoked." : "Stored credentials were deleted." });
      await load();
    } catch (e) {
      setBanner({ tone: "danger", title: "Could not disconnect", text: describeError(e) });
    } finally { setBusy(null); }
  };

  const rotate = async (c: ConnectionInfo) => {
    setBusy(`rot:${c.id}`);
    try {
      const r = await api.rotate(c.id);
      setReveal({ conn: r.connection, reveal: r.reveal });
      await load();
    } catch (e) {
      setBanner({ tone: "danger", title: "Could not rotate", text: describeError(e) });
    } finally { setBusy(null); }
  };

  const openActivity = async (c: ConnectionInfo) => {
    setActivityFor(c); setActivity(null);
    try { setActivity(await api.activity(c.id)); } catch (e) { setActivity([]); setBanner({ tone: "danger", title: "Could not load activity", text: describeError(e) }); }
  };

  const activityColumns: Column<ActivityEntry>[] = [
    { key: "at", header: "When", render: (e) => <span className="whitespace-nowrap text-fg-muted">{fmt(e.at)}</span> },
    { key: "kind", header: "Event", render: (e) => <span>{e.action ?? e.kind}</span> },
    { key: "ok", header: "Result", render: (e) => <Badge tone={e.ok ? "success" : "danger"}>{e.ok ? "OK" : "Failed"}</Badge> },
    { key: "message", header: "Detail", hideOnMobile: true, render: (e) => <span className="text-fg-muted">{e.message}{e.durationMs !== undefined ? ` (${e.durationMs} ms)` : ""}</span> },
  ];

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <IntegrationsTopBar />
      <PageHeader
        title="Integrations"
        description="Connect Aura to the tools your team uses. Credentials are encrypted on the server and never sent back to the browser."
        actions={<Button variant="ghost" size="sm" leadingIcon={<RefreshCw size={13} />} onClick={() => void load()}>Refresh</Button>}
      />
      <div className="flex flex-col gap-4 px-6 py-5">
        {banner && <Alert tone={banner.tone} title={banner.title} action={<Button size="sm" variant="ghost" onClick={() => setBanner(null)}>Dismiss</Button>}>{banner.text}</Alert>}
        {data && !data.encryptionConfigured && (
          <Alert tone="warning" title="Credential storage is disabled on this server">
            Set INTEGRATIONS_ENCRYPTION_KEY (32 random bytes, base64) on the server. Until then only the calendar feed can be connected.
          </Alert>
        )}
        {loadError && <Alert tone="danger" title="Could not load integrations" action={<Button size="sm" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert>}

        <div className="flex flex-wrap items-center gap-3">
          <div className="w-full sm:w-72">
            <Input aria-label="Search integrations" leadingIcon={<Search size={14} />} placeholder="Search integrations" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <div className="max-w-full overflow-x-auto"><Segmented<Filter> items={FILTERS} value={filter} onChange={(v) => setFilter(v)} size="sm" /></div>
        </div>

        {!data && !loadError && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-36" />)}</div>
        )}
        {data && visible.length === 0 && (
          <EmptyState icon={<Plug size={18} />} title={filter === "connected" ? "No connections yet" : "No integrations match"} description={filter === "connected" ? "Pick an integration below to connect it." : "Try another search or category."}
            action={filter !== "all" || query ? <Button size="sm" onClick={() => { setFilter("all"); setQuery(""); }}>Show all</Button> : undefined} />
        )}

        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((c) => {
            const conns = connectionsOf(c.id);
            const ready = c.status === "available";
            return (
              <li key={c.id} className="flex flex-col gap-3 rounded-lg border border-line bg-panel p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-[14px] font-medium text-fg">{c.name}</h2>
                    <p className="mt-0.5 text-[12px] text-fg-muted">{c.description}</p>
                  </div>
                  {ready ? (conns.length ? <Badge tone="accent">{conns.length} connected</Badge> : <Badge tone="neutral">Available</Badge>) : <Badge tone="warning">Requires setup</Badge>}
                </div>
                <div className="flex flex-wrap gap-1 text-[11px] text-fg-subtle">
                  <span>{CATEGORY_LABEL[c.category]}</span>
                  {c.actions.length > 0 && <span>· {c.actions.map((a) => a.name).join(", ")}</span>}
                  {c.triggers.length > 0 && <span>· Starts workflows</span>}
                </div>

                {!ready && (
                  <div className="rounded-md border border-line bg-sidebar px-3 py-2 text-[12px] text-fg-muted">
                    <p className="font-medium text-fg">Server environment variables needed</p>
                    <ul className="mt-1 space-y-0.5 font-mono text-[11px]">{c.missingEnv.map((v) => <li key={v}>{v}</li>)}</ul>
                  </div>
                )}

                {conns.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {conns.map((x) => (
                      <li key={x.id} className="rounded-md border border-line px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px] font-medium text-fg">{x.label}</span>
                          {statusBadge(x)}
                          {x.scope === "org" && <Badge tone="neutral">Organization</Badge>}
                        </div>
                        {x.account && <p className="mt-0.5 truncate text-[12px] text-fg-muted">{x.account}</p>}
                        {x.incomingUrl && <p className="mt-1 truncate font-mono text-[11px] text-fg-subtle" title={absolute(x.incomingUrl)}>{absolute(x.incomingUrl)}</p>}
                        {(testResult[x.id] ?? x.lastTest) && (
                          <p className={`mt-1 text-[12px] ${(testResult[x.id] ?? x.lastTest)!.ok ? "text-success" : "text-danger"}`}>{(testResult[x.id] ?? x.lastTest)!.message}</p>
                        )}
                        <div className="mt-2 flex flex-wrap gap-1">
                          {c.id !== "webhook_in" && c.id !== "calendar_ics" && (
                            <Button size="sm" variant="secondary" loading={busy === `test:${x.id}`} onClick={() => void runTest(x)}>Test</Button>
                          )}
                          {(c.id === "webhook_in" || c.id === "calendar_ics" || c.id === "webhook_out" || c.category === "automation") && x.canManage && (
                            <Button size="sm" variant="ghost" loading={busy === `rot:${x.id}`} leadingIcon={<Settings2 size={12} />} onClick={() => void rotate(x)}>
                              {c.id === "calendar_ics" ? "New feed URL" : "Rotate secret"}
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" leadingIcon={<Activity size={12} />} onClick={() => void openActivity(x)}>Activity</Button>
                          {x.canManage && <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={12} />} onClick={() => setConfirmRemove(x)}>Disconnect</Button>}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-auto flex items-center gap-2">
                  <Button size="sm" variant={conns.length ? "secondary" : "primary"} disabled={!ready} onClick={() => openConnect(c)}>
                    {conns.length ? "Add another" : c.auth === "oauth2" ? `Connect ${c.name}` : "Connect"}
                  </Button>
                  {c.docsUrl && <a href={c.docsUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-[12px] text-fg-muted hover:text-fg">Provider docs <ExternalLink size={11} /></a>}
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      <Dialog
        open={!!connecting}
        onClose={() => setConnecting(null)}
        title={connecting ? `Connect ${connecting.name}` : ""}
        description={connecting?.auth === "oauth2" ? "You will be sent to the provider to approve access, then back here." : undefined}
        size="lg"
        footer={<>
          <Button variant="ghost" onClick={() => setConnecting(null)}>Cancel</Button>
          <Button variant="primary" loading={busy === "connect"} disabled={!!connecting?.fields.some((f) => f.required && !(form.values[f.key] ?? "").trim())} onClick={() => void submitConnect()}>
            {connecting?.auth === "oauth2" ? "Continue to provider" : connecting?.fields.some((f) => f.secret) && connecting.id !== "webhook_out" ? "Verify and connect" : "Connect"}
          </Button>
        </>}
      >
        {connecting && (
          <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void submitConnect(); }}>
            <ol className="list-decimal space-y-1 pl-4 text-[12px] text-fg-muted">{connecting.setup.map((s, i) => <li key={i}>{s}</li>)}</ol>
            <Field label="Name">{(p) => <Input {...p} value={form.label} maxLength={80} onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} />}</Field>
            {connecting.fields.map((f) => (
              <FormField key={f.key} f={f} value={form.values[f.key] ?? ""} onChange={(v) => setForm((s) => ({ ...s, values: { ...s.values, [f.key]: v } }))} />
            ))}
            {formError && <Alert tone="danger" title="Not connected">{formError}</Alert>}
            <button type="submit" hidden />
          </form>
        )}
      </Dialog>

      <Dialog open={!!reveal} onClose={() => setReveal(null)} title={reveal ? `${reveal.conn.label} is ready` : ""} description="Copy these now. They are shown only once; rotate to get new ones."
        footer={<Button variant="primary" onClick={() => setReveal(null)}>Done</Button>}>
        {reveal && (
          <div className="flex flex-col gap-3">
            {reveal.conn.incomingUrl && <CopyField label="Endpoint URL" value={absolute(reveal.conn.incomingUrl)} />}
            {reveal.reveal.signingSecret && <CopyField label="Signing secret" value={reveal.reveal.signingSecret} />}
            {reveal.reveal.feedUrl && <CopyField label="Calendar feed URL" value={absolute(reveal.reveal.feedUrl)} />}
            {reveal.reveal.feedUrl && <p className="text-[12px] text-fg-muted">Anyone with this URL can read your reminders. Reminders are published from the app while it is open.</p>}
          </div>
        )}
      </Dialog>

      <Dialog open={!!confirmRemove} onClose={() => setConfirmRemove(null)} title={confirmRemove ? `Disconnect ${confirmRemove.label}?` : ""} size="sm"
        description="Its stored credentials are deleted and workflows using it will fail until you connect again. This cannot be undone."
        footer={<>
          <Button variant="ghost" onClick={() => setConfirmRemove(null)}>Keep</Button>
          <Button variant="danger" loading={!!confirmRemove && busy === `rm:${confirmRemove.id}`} onClick={() => confirmRemove && void remove(confirmRemove)}>Disconnect</Button>
        </>}>
        <span />
      </Dialog>

      <Sheet open={!!activityFor} onClose={() => setActivityFor(null)} title={activityFor ? `Activity: ${activityFor.label}` : "Activity"}>
        {activity === null ? <Skeleton className="h-24" /> : activity.length === 0 ? (
          <EmptyState icon={<Activity size={18} />} title="No activity yet" description="Tests, actions and incoming webhooks appear here (last 50)." />
        ) : (
          <DataTable columns={activityColumns} rows={activity} rowKey={(e) => `${e.at}-${e.kind}-${e.message}`} caption="Connection activity" />
        )}
      </Sheet>
    </div>
  );
}
