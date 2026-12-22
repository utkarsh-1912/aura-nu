/**
 * Settings > Local models: detects Ollama / LM Studio on this device, lists the model catalog with license and
 * commercial-use flags, shows which catalog models are installed, gives a copyable `ollama pull <tag>` per model (the
 * app never downloads models), runs a test prompt with measured latency, and stores the default model per role for
 * this device. Mount: <ModelManagerSection policy={aiPolicy} /> (see docs/handoff/local-models-graph.md).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Copy, Cpu, RefreshCw } from "lucide-react";
import { Alert, Badge, Button, DataTable, Field, Input, Panel, Select, Switch, type BadgeTone, type Column } from "../../ui";
import {
  DEFAULT_RUNTIME_URLS, RUNTIME_LABEL, createLocalProvider, detectLocalRuntimes, firstAvailable, type LocalRuntimeKind, type RuntimeStatus,
} from "../../ai/adapters/localRuntime";
import { testEmbedding, testPrompt } from "../../ai/localClient";
import type { AiPolicy } from "../../ai/types";
import type { ModelRole } from "../../../models/catalog";
import {
  RUNTIME_ROLES, ROLE_LABEL, buildRows, candidatesForRole, catalog, formatBytes, loadDeviceSettings, saveDeviceSettings, setRoleDefault,
  type DeviceModelSettings, type ModelRow,
} from "./modelManager";

const STATE_TONE: Record<RuntimeStatus["state"], BadgeTone> = { available: "success", "cors-blocked": "warning", timeout: "warning", unreachable: "neutral", error: "danger" };
const STATE_LABEL: Record<RuntimeStatus["state"], string> = { available: "Running", "cors-blocked": "Blocked by CORS", timeout: "Timed out", unreachable: "Not detected", error: "Error" };
const COMMERCIAL: Record<ModelRow["commercial"], { tone: BadgeTone; label: string }> = {
  yes: { tone: "success", label: "Commercial use: yes" },
  no: { tone: "danger", label: "Commercial use: no" },
  unknown: { tone: "warning", label: "Commercial use: review" },
};

type TestResult = { ok: true; text: string; latencyMs: number; error?: undefined } | { ok: false; error: string };

function CopyCommand({ command }: { command: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <code className="truncate rounded bg-sidebar px-1.5 py-0.5 font-mono text-[11px] text-fg">{command}</code>
      <Button size="sm" variant="ghost" aria-label={`Copy ${command}`} leadingIcon={<Copy size={12} aria-hidden />}
        onClick={() => { void navigator.clipboard?.writeText(command).then(() => setState("copied"), () => setState("failed")); }}>
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
      </Button>
    </div>
  );
}

export interface ModelManagerSectionProps {
  /** Resolved AI policy for the signed-in user (from /api/ai/usage). Shown so users know when local is mandatory. */
  policy?: AiPolicy;
  fetchImpl?: typeof fetch;
}

export default function ModelManagerSection({ policy, fetchImpl }: ModelManagerSectionProps) {
  const [settings, setSettings] = useState<DeviceModelSettings>(() => loadDeviceSettings());
  const [statuses, setStatuses] = useState<RuntimeStatus[] | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [tests, setTests] = useState<Record<string, TestResult | "running">>({});
  const [urlDraft, setUrlDraft] = useState<Record<LocalRuntimeKind, string>>({
    ollama: settings.urls.ollama ?? DEFAULT_RUNTIME_URLS.ollama,
    lmstudio: settings.urls.lmstudio ?? DEFAULT_RUNTIME_URLS.lmstudio,
  });
  const abortRef = useRef<AbortController | null>(null);

  const update = useCallback((next: DeviceModelSettings) => { setSettings(next); saveDeviceSettings(next); }, []);

  const detect = useCallback(async () => {
    abortRef.current?.abort();
    const ctl = new AbortController();
    abortRef.current = ctl;
    setDetecting(true);
    try {
      const res = await detectLocalRuntimes({ fetchImpl, urls: settings.urls, signal: ctl.signal });
      if (!ctl.signal.aborted) setStatuses(res);
    } finally {
      if (!ctl.signal.aborted) setDetecting(false);
    }
  }, [fetchImpl, settings.urls]);

  useEffect(() => { void detect(); return () => abortRef.current?.abort(); }, [detect]);

  const active = useMemo(() => {
    if (!statuses) return null;
    const chosen = settings.runtime ? statuses.find((s) => s.kind === settings.runtime && s.state === "available") : null;
    return chosen ?? firstAvailable(statuses);
  }, [statuses, settings.runtime]);

  const rows = useMemo(() => buildRows(catalog.models, active), [active]);

  const runTest = async (key: string, modelId: string, embedding: boolean) => {
    if (!active) return;
    setTests((t) => ({ ...t, [key]: "running" }));
    const provider = createLocalProvider(active.kind, active.baseUrl, { fetchImpl });
    try {
      if (embedding) {
        const r = await testEmbedding(provider, modelId);
        setTests((t) => ({ ...t, [key]: { ok: true, text: `${r.dimensions}-dimension vector`, latencyMs: r.latencyMs } }));
      } else {
        const r = await testPrompt(provider, modelId);
        setTests((t) => ({ ...t, [key]: { ok: true, text: r.text || "(empty reply)", latencyMs: r.latencyMs } }));
      }
    } catch (e) {
      setTests((t) => ({ ...t, [key]: { ok: false, error: (e as Error)?.message ?? "Test failed" } }));
    }
  };

  const testCell = (key: string, modelId: string | null, embedding: boolean) => {
    const r = tests[key];
    return (
      <div className="space-y-1">
        <Button size="sm" variant="secondary" disabled={!modelId || !active || r === "running"} loading={r === "running"} onClick={() => modelId && void runTest(key, modelId, embedding)}>
          Test
        </Button>
        {r && r !== "running" && (
          <p aria-live="polite" className={r.ok ? "text-[11px] text-fg-muted" : "text-[11px] text-danger"}>
            {r.ok ? `${r.latencyMs} ms: ${r.text.slice(0, 60)}` : (r.error ?? "Test failed").slice(0, 160)}
          </p>
        )}
      </div>
    );
  };

  const columns: Column<ModelRow>[] = [
    {
      key: "model", header: "Model",
      render: (r) => (
        <div className="min-w-0">
          <a href={r.model.sourceUrl} target="_blank" rel="noreferrer" className="text-[13px] font-medium text-fg hover:underline">{r.model.hfRepo}</a>
          <p className="text-[12px] text-fg-muted">{r.roleLabel}{r.sizeLabel ? ` · ${r.sizeLabel} parameters` : " · size not confirmed"}</p>
          {!r.model.verified && <p className="text-[11px] text-warning">Card not fully verified{r.model.unverifiedFields?.length ? `: ${r.model.unverifiedFields.join(", ")}` : ""}</p>}
        </div>
      ),
    },
    {
      key: "license", header: "License",
      render: (r) => (
        <div className="flex flex-wrap gap-1">
          <Badge tone="neutral">{r.model.license}</Badge>
          <Badge tone={COMMERCIAL[r.commercial].tone}>{COMMERCIAL[r.commercial].label}</Badge>
          {r.model.gated && <Badge tone="neutral">Gated</Badge>}
        </div>
      ),
    },
    { key: "ram", header: "Min RAM", hideOnMobile: true, render: (r) => <span className="text-[12px] text-fg-muted">{r.model.minRamMb ? `${Math.round(r.model.minRamMb / 1024)} GB` : "Not measured"}</span> },
    {
      key: "installed", header: "On this device",
      render: (r) => {
        switch (r.installState) {
          case "installed": return <Badge tone="success">Installed{formatBytes(r.installed?.sizeBytes ?? null) ? ` · ${formatBytes(r.installed!.sizeBytes)}` : ""}</Badge>;
          case "not-installed": return <Badge tone="neutral">Not installed</Badge>;
          case "no-tag": return <span className="text-[12px] text-fg-subtle">{r.servableLocally ? "No Ollama build" : "Not served by Ollama"}</span>;
          case "unsupported-runtime": return <span className="text-[12px] text-fg-subtle">Check in LM Studio</span>;
          default: return <span className="text-[12px] text-fg-subtle">No runtime</span>;
        }
      },
    },
    { key: "pull", header: "Install", hideOnMobile: true, render: (r) => (r.pull ? <CopyCommand command={r.pull} /> : <span className="text-[12px] text-fg-subtle">-</span>) },
    { key: "test", header: "Test", render: (r) => (r.servableLocally ? testCell(r.model.id, r.installed?.id ?? null, r.model.role === "embedding") : <span className="text-[12px] text-fg-subtle">-</span>) },
  ];

  const chooseDefault = (role: ModelRole, id: string) => update(setRoleDefault(settings, role, id || null));

  return (
    <div className="space-y-5">
      <div className="space-y-1">
        <h2 className="text-[16px] font-semibold text-fg">Local models</h2>
        <p className="text-[13px] text-fg-muted">
          Run AI on this device with Ollama or LM Studio. Aura never downloads models for you: copy the pull command and run it yourself.
        </p>
      </div>

      {policy === "local-only" && (
        <Alert tone="warning" title="Your organization requires local-only AI">
          Quick actions and Ask run only on a model on this device. Nothing is sent to Aura's server or cloud providers.
        </Alert>
      )}

      <Panel className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[14px] font-medium text-fg">Runtimes</h3>
          <Button size="sm" variant="secondary" loading={detecting} leadingIcon={<RefreshCw size={13} aria-hidden />} onClick={() => void detect()}>Detect again</Button>
        </div>
        {(["ollama", "lmstudio"] as const).map((kind) => {
          const s = statuses?.find((x) => x.kind === kind);
          return (
            <div key={kind} className="space-y-2 border-t border-line pt-3 first-of-type:border-t-0 first-of-type:pt-0">
              <div className="flex flex-wrap items-center gap-2">
                <Cpu size={14} aria-hidden className="text-fg-muted" />
                <span className="text-[13px] font-medium text-fg">{RUNTIME_LABEL[kind]}</span>
                {s ? <Badge tone={STATE_TONE[s.state]}>{STATE_LABEL[s.state]}</Badge> : <Badge tone="neutral">Checking</Badge>}
                {s?.state === "available" && <span className="text-[12px] text-fg-muted">{s.models.length} model{s.models.length === 1 ? "" : "s"}{s.latencyMs !== undefined ? ` · ${s.latencyMs} ms` : ""}</span>}
                {active?.kind === kind && <Badge tone="accent">In use</Badge>}
              </div>
              {s && s.state !== "available" && (s.message || s.hint) && (
                <p className="text-[12px] text-fg-muted">{s.message} {s.hint}</p>
              )}
              <div className="flex flex-wrap items-end gap-2">
                <Field label={`${RUNTIME_LABEL[kind]} URL`} className="min-w-[220px] flex-1">
                  {(p) => <Input {...p} value={urlDraft[kind]} spellCheck={false} inputMode="url" onChange={(e) => setUrlDraft((d) => ({ ...d, [kind]: e.target.value }))} />}
                </Field>
                <Button size="md" variant="ghost" onClick={() => update({ ...settings, urls: { ...settings.urls, [kind]: urlDraft[kind].trim() || DEFAULT_RUNTIME_URLS[kind] } })}>Save URL</Button>
                {s?.state === "available" && active?.kind !== kind && (
                  <Button size="md" variant="secondary" onClick={() => update({ ...settings, runtime: kind })}>Use {RUNTIME_LABEL[kind]}</Button>
                )}
              </div>
            </div>
          );
        })}
        <div className="flex items-center justify-between gap-3 border-t border-line pt-3">
          <div>
            <p className="text-[13px] font-medium text-fg">Prefer on-device AI</p>
            <p className="text-[12px] text-fg-muted">Use the local runtime for quick actions and Ask even when your policy allows the server.</p>
          </div>
          <Switch label="Prefer on-device AI" checked={settings.preferLocal} onChange={(v) => update({ ...settings, preferLocal: v })} />
        </div>
      </Panel>

      <Panel className="space-y-3 p-4">
        <h3 className="text-[14px] font-medium text-fg">Default model per role on this device</h3>
        {!active ? (
          <p className="text-[12px] text-fg-muted">Start Ollama or LM Studio to choose defaults from the models installed there.</p>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {RUNTIME_ROLES.map((role) => {
              const options = candidatesForRole(role, active);
              const value = settings.defaults[role] ?? "";
              return (
                <Field key={role} label={ROLE_LABEL[role]} hint={options.length ? undefined : "No installed model fits this role yet."}>
                  {(p) => (
                    <Select {...p} value={value} onChange={(e) => chooseDefault(role, e.target.value)}>
                      <option value="">Not set</option>
                      {value && !options.some((o) => o.id === value) && <option value={value}>{value} (not installed)</option>}
                      {options.map((o) => <option key={o.id} value={o.id}>{o.id}</option>)}
                    </Select>
                  )}
                </Field>
              );
            })}
          </div>
        )}
        {active && RUNTIME_ROLES.map((role) => settings.defaults[role] ? (
          <div key={role} className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
            <span>Test {ROLE_LABEL[role].toLowerCase()} default:</span>
            {testCell(`default:${role}`, settings.defaults[role]!, role === "embedding")}
          </div>
        ) : null)}
      </Panel>

      <div className="space-y-2">
        <h3 className="text-[14px] font-medium text-fg">Catalog</h3>
        <p className="text-[12px] text-fg-muted">
          Candidates only, checked against Hugging Face model cards on {catalog.models[0]?.dateChecked ?? "an unknown date"}. Read the license before adopting a model; minimum RAM has not been measured.
        </p>
        <DataTable caption="Model catalog" columns={columns} rows={rows} rowKey={(r) => r.model.id} />
      </div>
    </div>
  );
}
