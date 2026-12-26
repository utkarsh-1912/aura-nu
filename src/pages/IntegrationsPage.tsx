/**
 * Integrations hub: every connector the server knows, its real status, the user's connections, connect /
 * test / disconnect, per-connection activity, and OAuth "Connect" buttons that start the server flow.
 * Nothing here is simulated: statuses and test results come from /api/integrations.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Copy, ExternalLink, Plug, RefreshCw, Search, Settings2, Trash2 } from "lucide-react";
import {
  Alert, Badge, Button, DataTable, Dialog, EmptyState, Field, IconButton, Input, Segmented, Select, Sheet, Skeleton, type Column, type MenuEntry, type TabItem,
} from "../ui";
import { MoreMenu, PageBar } from "../components/org/PageBar";
import { createIntegrationsApi, describeError, type FetchFn, type IntegrationsApi } from "../features/integrations/api";
import type { ActivityEntry, ConnectionInfo, ConnectorCategory, ConnectorField, ConnectorInfo, IntegrationsOverview, RevealOnce } from "../features/integrations/types";

const CATEGORY_LABEL: Record<ConnectorCategory, string> = {
  messaging: "Messaging", email: "Email", developer: "Developer", docs: "Docs & files", calendar: "Calendar", automation: "Automation", webhooks: "Webhooks",
};
type Scope = "all" | "connected";
const SCOPES: TabItem<Scope>[] = [{ id: "all", label: "All" }, { id: "connected", label: "Connected" }];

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

export default function IntegrationsPage({ fetchFn, api: apiProp }: { fetchFn?: FetchFn; api?: IntegrationsApi } = {}) {
  const api = useMemo(() => apiProp ?? (fetchFn ? createIntegrationsApi(fetchFn) : defaultApi()), [apiProp, fetchFn]);
  const [data, setData] = useState<IntegrationsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scope, setScope] = useState<Scope>("all");
  const [category, setCategory] = useState<ConnectorCategory | "">("");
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
      if (scope === "connected" && !data.connections.some((x) => x.connectorId === c.id)) return false;
      if (category && c.category !== category) return false;
      return !q || `${c.name} ${c.description} ${CATEGORY_LABEL[c.category]}`.toLowerCase().includes(q);
    });
  }, [data, scope, category, query]);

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

  const filtered = scope !== "all" || !!category || !!query;
  const categories = data ? (Object.keys(CATEGORY_LABEL) as ConnectorCategory[]).filter((c) => data.connectors.some((x) => x.category === c)) : [];

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <PageBar
        title="Integrations"
        meta={data && data.connections.length > 0 ? `${data.connections.length} connected` : undefined}
        actions={
          <IconButton label="Refresh" size="sm" onClick={() => void load()} className="max-md:!h-10 max-md:!w-10"><RefreshCw size={14} /></IconButton>
        }
      />
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-3 py-4 sm:px-6">
        {banner && <Alert tone={banner.tone} title={banner.title} action={<Button size="sm" variant="ghost" onClick={() => setBanner(null)}>Dismiss</Button>}>{banner.text}</Alert>}
        {data && !data.encryptionConfigured && (
          <Alert tone="warning" title="Credential storage is off: set INTEGRATIONS_ENCRYPTION_KEY on the server">
            32 random bytes, base64. Until then only the calendar feed can be connected.
          </Alert>
        )}
        {loadError && <Alert tone="danger" title="Could not load integrations" action={<Button size="sm" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert>}

        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 sm:max-w-72">
            <Input aria-label="Search integrations" leadingIcon={<Search size={14} />} placeholder="Search integrations" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <Segmented<Scope> items={SCOPES} value={scope} onChange={setScope} size="sm" />
          <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value as ConnectorCategory | "")} className="w-40 max-md:h-10">
            <option value="">All categories</option>
            {categories.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}
          </Select>
          <span className="ml-auto text-[12px] text-fg-subtle max-sm:hidden">Credentials are encrypted on the server and never sent back to the browser.</span>
        </div>

        {!data && !loadError && (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
        )}
        {data && visible.length === 0 && (
          <EmptyState icon={<Plug size={18} />} className="py-8" title={scope === "connected" && !category && !query ? "No connections yet" : "No integrations match"} description={scope === "connected" && !category && !query ? "Switch to All and pick an integration to connect it." : "Try another search or category."}
            action={filtered ? <Button size="sm" onClick={() => { setScope("all"); setCategory(""); setQuery(""); }}>Show all</Button> : undefined} />
        )}

        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((c) => {
            const conns = connectionsOf(c.id);
            const ready = c.status === "available";
            const rotatable = c.id === "webhook_in" || c.id === "calendar_ics" || c.id === "webhook_out" || c.category === "automation";
            return (
              <li key={c.id} className="flex flex-col gap-2 rounded-lg border border-line bg-panel p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="text-[13px] font-semibold text-fg">{c.name}</h2>
                    <p className="mt-0.5 line-clamp-2 text-[12px] text-fg-muted" title={c.description}>{c.description}</p>
                  </div>
                  {ready ? (conns.length ? <Badge tone="accent">{conns.length} connected</Badge> : null) : <Badge tone="warning">Requires setup</Badge>}
                </div>
                <p className="truncate text-[11px] text-fg-subtle" title={[CATEGORY_LABEL[c.category], ...c.actions.map((a) => a.name)].join(", ")}>
                  {CATEGORY_LABEL[c.category]}
                  {c.actions.length > 0 && ` · ${c.actions.map((a) => a.name).join(", ")}`}
                  {c.triggers.length > 0 && " · Starts workflows"}
                </p>

                {!ready && (
                  <p className="text-[12px] text-fg-muted">
                    Server needs <span className="break-all font-mono text-[11px] text-fg">{c.missingEnv.join(", ")}</span>
                  </p>
                )}

                {conns.length > 0 && (
                  <ul className="flex flex-col divide-y divide-line rounded-md border border-line">
                    {conns.map((x) => {
                      const result = testResult[x.id] ?? x.lastTest;
                      const more: MenuEntry[] = [
                        ...(rotatable && x.canManage ? [{ id: "rotate", label: c.id === "calendar_ics" ? "New feed URL" : "Rotate secret", icon: <Settings2 size={13} />, disabled: busy === `rot:${x.id}`, onSelect: () => void rotate(x) }] : []),
                        { id: "activity", label: "Activity", icon: <Activity size={13} />, onSelect: () => void openActivity(x) },
                        ...(x.canManage ? ["separator" as const, { id: "disconnect", label: "Disconnect", icon: <Trash2 size={13} />, danger: true, onSelect: () => setConfirmRemove(x) }] : []),
                      ];
                      return (
                        <li key={x.id} className="px-2.5 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="min-w-0 truncate text-[13px] font-medium text-fg">{x.label}</span>
                            {statusBadge(x)}
                            {x.scope === "org" && <Badge tone="neutral">Org</Badge>}
                            <span className="ml-auto flex shrink-0 items-center gap-0.5">
                              {c.id !== "webhook_in" && c.id !== "calendar_ics" && (
                                <Button size="sm" variant="ghost" loading={busy === `test:${x.id}`} onClick={() => void runTest(x)} className="max-md:h-10">Test</Button>
                              )}
                              <MoreMenu items={more} label={`More for ${x.label}`} />
                            </span>
                          </div>
                          {x.account && <p className="truncate text-[12px] text-fg-muted">{x.account}</p>}
                          {x.incomingUrl && <p className="truncate font-mono text-[11px] text-fg-subtle" title={absolute(x.incomingUrl)}>{absolute(x.incomingUrl)}</p>}
                          {result && <p className={`mt-0.5 text-[12px] ${result.ok ? "text-success" : "text-danger"}`}>{result.message}</p>}
                        </li>
                      );
                    })}
                  </ul>
                )}

                <div className="mt-auto flex items-center gap-2 pt-1">
                  <Button size="sm" variant={conns.length ? "secondary" : "primary"} disabled={!ready} onClick={() => openConnect(c)} className="max-md:h-10">
                    {conns.length ? "Add another" : c.auth === "oauth2" ? `Connect ${c.name}` : "Connect"}
                  </Button>
                  {c.docsUrl && <a href={c.docsUrl} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-[12px] text-fg-muted hover:text-fg">Docs <ExternalLink size={11} aria-hidden /><span className="sr-only">(opens in a new tab)</span></a>}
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
