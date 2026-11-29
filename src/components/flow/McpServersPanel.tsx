import React, { useEffect, useState } from "react";
import { Plug, RefreshCw, Trash2 } from "lucide-react";
import type { McpApprovalPolicy } from "../../flow/mcp";
import { qualifiedMcpName } from "../../flow/mcp";
import type { McpServerEntry, McpServerManager } from "../../features/flows/mcpServers";
import { Alert, Badge, Button, Checkbox, EmptyState, Field, Input, Select } from "../../ui";

const APPROVALS: { id: McpApprovalPolicy; label: string }[] = [
  { id: "always", label: "Every call needs approval (default)" },
  { id: "writes", label: "Only tools that can write need approval" },
  { id: "untrusted", label: "Writes, and risky calls on note content" },
];

interface Props {
  manager: McpServerManager;
  /** The current workflow's allow-list; MCP tools run only when listed here. */
  allowedTools: string[];
  onToggleTool: (ref: string, allowed: boolean) => void;
}

/** Register, test and remove MCP servers; choose which of their tools this workflow may call. */
export default function McpServersPanel({ manager, allowedTools, onToggleTool }: Props) {
  const [servers, setServers] = useState<McpServerEntry[]>(() => manager.list());
  const [form, setForm] = useState({ label: "", url: "", token: "", approval: "always" as McpApprovalPolicy });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  useEffect(() => manager.subscribe(() => setServers(manager.list())), [manager]);
  const desktop = manager.usesKeychain;

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try { await fn(); } catch (e) { setError((e as Error).message); } finally { setBusy(null); setServers(manager.list()); }
  };

  const add = () => run("add", async () => {
    await manager.add({ label: form.label, url: form.url, token: form.token || undefined, approval: form.approval });
    setForm({ label: "", url: "", token: "", approval: "always" });
  });

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12px] text-fg-muted">
        Tools from MCP servers can be used on action nodes. A tool runs only if this workflow allows it, every result is treated as untrusted content,
        calls time out after 20 seconds and responses over 256 KB are rejected. The server must accept requests from this app (CORS).
        Tokens are {desktop ? "stored in the operating system keychain" : "kept in memory for this session only and must be entered again after a reload"}.
      </p>
      {error && <Alert tone="danger" title="MCP server request failed">{error}</Alert>}

      {servers.length === 0 ? (
        <EmptyState icon={<Plug size={18} />} title="No MCP servers" description="Add a server below to make its tools available to workflows." className="py-4" />
      ) : (
        <ul className="flex flex-col gap-3">
          {servers.map((s) => {
            const needsToken = manager.needsToken(s.id);
            return (
              <li key={s.id} className="rounded-lg border border-line bg-panel p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-medium text-fg">{s.label}</span>
                  {needsToken ? <Badge tone="warning">Needs token</Badge> : s.lastError ? <Badge tone="danger">Error</Badge> : <Badge tone="success">Connected</Badge>}
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-subtle">{s.url}</span>
                  <Button size="sm" leadingIcon={<RefreshCw size={12} />} loading={busy === `test:${s.id}`} onClick={() => run(`test:${s.id}`, () => manager.test(s.id, tokens[s.id]))}>Test</Button>
                  {confirmRemove === s.id ? (
                    <>
                      <Button size="sm" variant="danger" onClick={() => { setConfirmRemove(null); void run(`rm:${s.id}`, () => manager.remove(s.id)); }}>Remove {s.label}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(null)}>Keep</Button>
                    </>
                  ) : (
                    <Button size="sm" variant="ghost" leadingIcon={<Trash2 size={12} />} onClick={() => setConfirmRemove(s.id)}>Remove</Button>
                  )}
                </div>
                {s.lastError && <p className="mt-1 text-[12px] text-danger">{s.lastError}</p>}
                {needsToken && (
                  <div className="mt-2 flex items-end gap-2">
                    <Field label="Token" className="flex-1">
                      {(p) => <Input {...p} type="password" autoComplete="off" value={tokens[s.id] ?? ""} onChange={(e) => setTokens((t) => ({ ...t, [s.id]: e.target.value }))} />}
                    </Field>
                    <Button size="sm" variant="primary" disabled={!tokens[s.id]} loading={busy === `test:${s.id}`} onClick={() => run(`test:${s.id}`, async () => { await manager.test(s.id, tokens[s.id]); setTokens((t) => ({ ...t, [s.id]: "" })); })}>Connect</Button>
                  </div>
                )}
                <div className="mt-2">
                  <Field label="Approval">
                    {(p) => (
                      <Select {...p} value={s.approval} onChange={(e) => manager.setApproval(s.id, e.target.value as McpApprovalPolicy)}>
                        {APPROVALS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                      </Select>
                    )}
                  </Field>
                </div>
                <div className="mt-2 text-[12px] font-medium text-fg-muted">Tools allowed in this workflow</div>
                {s.tools.length === 0 ? (
                  <p className="text-[12px] text-fg-muted">The server listed no tools.</p>
                ) : (
                  <ul className="mt-1 flex flex-col gap-1">
                    {s.tools.map((t) => {
                      const ref = qualifiedMcpName(s.id, t.name);
                      return (
                        <li key={t.name} className="flex items-start gap-2">
                          <Checkbox checked={allowedTools.includes(ref)} onChange={(on) => onToggleTool(ref, on)} label={t.name} />
                          <Badge tone={t.writes ? "warning" : "neutral"}>{t.writes ? "may write" : "read-only"}</Badge>
                          <span className="min-w-0 flex-1 truncate text-[12px] text-fg-muted">{t.description}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <form
        className="flex flex-col gap-2 rounded-lg border border-line p-3"
        onSubmit={(e) => { e.preventDefault(); void add(); }}
      >
        <div className="text-[13px] font-medium text-fg">Add MCP server</div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label="Name">{(p) => <Input {...p} value={form.label} onChange={(e) => setForm({ ...form, label: e.target.value })} maxLength={60} />}</Field>
          <Field label="Server URL" hint="https, or http for localhost">{(p) => <Input {...p} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} inputMode="url" spellCheck={false} />}</Field>
          <Field label="Bearer token (optional)">{(p) => <Input {...p} type="password" autoComplete="off" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />}</Field>
          <Field label="Approval">
            {(p) => (
              <Select {...p} value={form.approval} onChange={(e) => setForm({ ...form, approval: e.target.value as McpApprovalPolicy })}>
                {APPROVALS.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
              </Select>
            )}
          </Field>
        </div>
        <div>
          <Button type="submit" variant="primary" disabled={!form.url.trim()} loading={busy === "add"}>Connect and add</Button>
        </div>
      </form>
    </div>
  );
}
