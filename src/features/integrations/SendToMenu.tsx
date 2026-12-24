/**
 * "Send to..." for one note: lists the user's working connections that can take a note (message, email,
 * issue, export, calendar event), opens a prefilled form, and runs the action on the server.
 * Mount in the editor's note menu (see docs/handoff/integrations.md).
 */
import React, { useEffect, useMemo, useState } from "react";
import { Send } from "lucide-react";
import { Alert, Button, Dialog, Field, IconButton, Input, Menu, Textarea, type MenuEntry } from "../../ui";
import { createIntegrationsApi, describeError, type FetchFn, type IntegrationsApi } from "./api";
import type { ConnectionInfo, ConnectorActionInfo, ConnectorInfo, IntegrationActionId } from "./types";

export interface SendableNote { id: string; title: string; content: string }

const NOTE_ACTIONS: IntegrationActionId[] = ["send_message", "send_email", "create_issue", "export_note", "create_event"];
const VERB: Record<string, string> = { send_message: "Send to", send_email: "Email via", create_issue: "Create issue in", export_note: "Export to", create_event: "Add event to" };

/** Prefills action fields from the note. Exported for tests. */
export function prefill(action: IntegrationActionId, note: SendableNote, noteUrl?: string): Record<string, string> {
  const body = note.content.slice(0, 40_000);
  switch (action) {
    case "send_message": return { title: note.title, text: body.slice(0, 3500), url: noteUrl ?? "" };
    case "send_email": return { to: "", subject: note.title, text: body };
    case "create_issue": return { title: note.title.slice(0, 250), body };
    case "export_note": return { title: note.title, content: note.content, noteId: note.id };
    case "create_event": return { title: note.title, start: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), description: body.slice(0, 2000) };
    default: return {};
  }
}

interface Target { conn: ConnectionInfo; connector: ConnectorInfo; action: ConnectorActionInfo }

export function SendToMenu({ note, fetchFn, api: apiProp, noteUrl, onOpenIntegrations, compact, leadingItems, triggerLabel, triggerIcon }: {
  note: SendableNote;
  fetchFn?: FetchFn;
  api?: IntegrationsApi;
  noteUrl?: string;
  /** Shown when there are no connections ("Set up integrations"). */
  onOpenIntegrations?: () => void;
  /** Icon-only trigger, for crowded toolbars. */
  compact?: boolean;
  /** Entries shown above the integration targets (e.g. "Share with people"), followed by a separator. */
  leadingItems?: MenuEntry[];
  /** Accessible label and icon for the compact trigger (default "Send to..." with a send icon). */
  triggerLabel?: string;
  triggerIcon?: React.ReactNode;
}) {
  const api = useMemo(() => apiProp ?? createIntegrationsApi(fetchFn ?? ((i, init) => import("../../lib/apiClient").then((m) => m.apiFetch(i, init)))), [apiProp, fetchFn]);
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [active, setActive] = useState<Target | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; url?: string } | null>(null);

  useEffect(() => {
    let live = true;
    api.overview().then((ov) => {
      if (!live) return;
      const byId = new Map(ov.connectors.map((c) => [c.id, c]));
      const out: Target[] = [];
      for (const conn of ov.connections) {
        const connector = byId.get(conn.connectorId);
        if (!connector || conn.status === "needs_reauth") continue;
        for (const action of connector.actions) if (NOTE_ACTIONS.includes(action.id)) out.push({ conn, connector, action });
      }
      setTargets(out);
    }, (e) => live && setLoadError(describeError(e)));
    return () => { live = false; };
  }, [api]);

  const open = (t: Target) => {
    setActive(t);
    setResult(null);
    setValues(prefill(t.action.id, note, noteUrl));
  };

  const targetItems: MenuEntry[] = loadError
    ? [{ id: "err", label: "Integrations unavailable", disabled: true, onSelect: () => undefined }]
    : targets === null
      ? [{ id: "loading", label: "Loading connections...", disabled: true, onSelect: () => undefined }]
      : targets.length === 0
        ? [{ id: "setup", label: "Set up integrations", disabled: !onOpenIntegrations, onSelect: () => onOpenIntegrations?.() }]
        : targets.map((t) => ({ id: `${t.conn.id}:${t.action.id}`, label: `${VERB[t.action.id] ?? t.action.name} ${t.conn.label}`, onSelect: () => open(t) }));
  const items: MenuEntry[] = leadingItems?.length ? [...leadingItems, "separator", ...targetItems] : targetItems;

  const submit = async () => {
    if (!active) return;
    setBusy(true);
    setResult(null);
    try {
      const args = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== ""));
      const key = `send-${note.id}-${active.conn.id}-${active.action.id}-${crypto.randomUUID()}`.slice(0, 200);
      const r = await api.runAction(active.conn.id, active.action.id, args, key);
      const res = (r.result ?? {}) as { url?: string };
      setResult(r.ok ? { ok: true, text: `${active.action.name} succeeded.`, url: typeof res.url === "string" ? res.url : undefined } : { ok: false, text: r.error ?? "Failed" });
    } catch (e) {
      setResult({ ok: false, text: describeError(e) });
    } finally {
      setBusy(false);
    }
  };

  const missingRequired = active?.action.fields.some((f) => f.required && !values[f.key]?.trim()) ?? true;

  return (
    <>
      <Menu
        items={items}
        trigger={({ toggle, props }) => compact ? (
          <IconButton {...props} label={triggerLabel ?? "Send to..."} onClick={toggle} className="max-md:!h-10 max-md:!w-10">{triggerIcon ?? <Send size={15} />}</IconButton>
        ) : (
          <Button {...props} size="sm" variant="ghost" leadingIcon={<Send size={13} />} onClick={toggle}>Send to...</Button>
        )}
      />
      <Dialog
        open={!!active}
        onClose={() => setActive(null)}
        title={active ? `${active.action.name}: ${active.conn.label}` : ""}
        description={active ? `${active.connector.name}${active.conn.account ? ` (${active.conn.account})` : ""}. This sends the content below outside Aura.` : undefined}
        size="lg"
        footer={
          <>
            <Button variant="ghost" onClick={() => setActive(null)}>{result?.ok ? "Close" : "Cancel"}</Button>
            {!result?.ok && <Button variant="primary" loading={busy} disabled={missingRequired} onClick={() => void submit()}>{active?.action.name ?? "Send"}</Button>}
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {active?.action.fields.filter((f) => f.key !== "noteId").map((f) => (
            <Field key={f.key} label={`${f.label}${f.required ? "" : " (optional)"}`} hint={f.hint}>
              {(p) => (f.maxLength ?? 0) > 2000
                ? <Textarea {...p} rows={8} value={values[f.key] ?? ""} maxLength={f.maxLength} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
                : <Input {...p} type={f.type === "email" ? "text" : f.type === "number" ? "number" : "text"} value={values[f.key] ?? ""} maxLength={f.maxLength} placeholder={f.placeholder} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />}
            </Field>
          ))}
          {result && (
            <Alert tone={result.ok ? "success" : "danger"} title={result.ok ? "Done" : "Not sent"}>
              {result.text}
              {result.url && <> <a className="text-accent underline" href={result.url} target="_blank" rel="noreferrer noopener">Open</a></>}
            </Alert>
          )}
        </div>
      </Dialog>
    </>
  );
}

export default SendToMenu;
