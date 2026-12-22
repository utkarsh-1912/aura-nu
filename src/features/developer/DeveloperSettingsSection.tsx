import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { Alert, Badge, Button, Checkbox, DataTable, Dialog, EmptyState, Field, IconButton, Input, Panel, Segmented, Select } from "../../ui";
import type { BadgeTone, Column } from "../../ui";
import { DeveloperApiError, buildSnippets, developerApi, formatWhen, type ApiScope, type ScopeInfo, type SnippetId, type TokenInfo } from "./api";

/**
 * Settings > Developer: personal access tokens for the Aura REST API (/api/v1) and MCP server (/api/mcp), plus
 * copyable setup snippets for Claude Desktop, Claude Code, Cursor and curl.
 *
 * Mount inside the account settings: <DeveloperSettingsSection />. Optional `origin` overrides the API origin shown in
 * snippets (defaults to window.location.origin). See docs/handoff/public-api.md.
 */

const EXPIRY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "No expiry" },
];
const FALLBACK_SCOPES: ScopeInfo[] = [
  { id: "notes:read", description: "Read notes and folders" },
  { id: "notes:write", description: "Create, update, append to and trash notes" },
  { id: "search", description: "Full-text search and Ask over notes" },
  { id: "flows:run", description: "Run workflows (reserved; no endpoint uses it yet)" },
];
const STATUS_TONE: Record<TokenInfo["status"], BadgeTone> = { active: "success", revoked: "neutral", expired: "warning" };

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CodeBlock({ code, label }: { code: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  useEffect(() => setState("idle"), [code]);
  return (
    <div className="relative rounded-md border border-line bg-sidebar">
      <pre className="overflow-x-auto p-3 pr-20 font-mono text-[12px] leading-relaxed text-fg" aria-label={label}>
        <code>{code}</code>
      </pre>
      <Button size="sm" variant="secondary" className="absolute right-2 top-2" leadingIcon={<Copy size={13} />} onClick={async () => setState((await copyText(code)) ? "copied" : "failed")}>
        {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}
      </Button>
    </div>
  );
}

function SnippetPicker({ origin, token }: { origin: string; token?: string }) {
  const snippets = useMemo(() => buildSnippets(origin, token), [origin, token]);
  const [active, setActive] = useState<SnippetId>("claude-desktop");
  const s = snippets.find((x) => x.id === active) ?? snippets[0];
  return (
    <div className="space-y-2">
      <Segmented size="sm" items={snippets.map((x) => ({ id: x.id, label: x.label }))} value={active} onChange={(v) => setActive(v as SnippetId)} />
      <p className="text-[12px] text-fg-muted">{s.where}</p>
      <CodeBlock code={s.code} label={`${s.label} configuration`} />
    </div>
  );
}

export function DeveloperSettingsSection({ origin: originProp }: { origin?: string } = {}) {
  const origin = originProp ?? (typeof window !== "undefined" ? window.location.origin : "");
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [scopes, setScopes] = useState<ScopeInfo[]>(FALLBACK_SCOPES);
  const [loadError, setLoadError] = useState("");

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<ApiScope[]>(["notes:read", "search"]);
  const [expiry, setExpiry] = useState("90");
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState("");

  const [minted, setMinted] = useState<{ token: string; info: TokenInfo } | null>(null);
  const [tokenCopied, setTokenCopied] = useState<"idle" | "copied" | "failed">("idle");
  const [toRevoke, setToRevoke] = useState<TokenInfo | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const r = await developerApi.list();
      setTokens(r.tokens);
      if (r.scopes?.length) setScopes(r.scopes);
    } catch (e) {
      setLoadError(e instanceof DeveloperApiError ? e.message : "Could not load your tokens.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setName("");
    setPicked(["notes:read", "search"]);
    setExpiry("90");
    setCreateError("");
    setCreateOpen(true);
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setCreateError("Give the token a name, for example the tool that will use it.");
    if (!picked.length) return setCreateError("Choose at least one scope.");
    setBusy(true);
    setCreateError("");
    try {
      const r = await developerApi.create({ name: name.trim(), scopes: picked, expiresInDays: expiry === "never" ? null : Number(expiry) });
      setTokens((cur) => [r.tokenInfo, ...(cur ?? [])]);
      setCreateOpen(false);
      setTokenCopied("idle");
      setMinted({ token: r.token, info: r.tokenInfo });
    } catch (err) {
      setCreateError(err instanceof DeveloperApiError ? err.message : "Could not create the token.");
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!toRevoke) return;
    setRevoking(true);
    try {
      const r = await developerApi.revoke(toRevoke.id);
      setTokens((cur) => (cur ?? []).map((t) => (t.id === r.tokenInfo.id ? r.tokenInfo : t)));
      setNotice({ tone: "success", text: `Revoked "${toRevoke.name}". Tools using it stop working immediately.` });
      setToRevoke(null);
    } catch (err) {
      setNotice({ tone: "danger", text: err instanceof DeveloperApiError ? err.message : "Could not revoke the token." });
    } finally {
      setRevoking(false);
    }
  };

  const toggleScope = (s: ApiScope, on: boolean) => setPicked((cur) => (on ? [...new Set([...cur, s])] : cur.filter((x) => x !== s)));

  const columns: Column<TokenInfo>[] = [
    {
      key: "name", header: "Name",
      render: (t) => (
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium text-fg">{t.name}</div>
          <div className="truncate font-mono text-[11px] text-fg-subtle">{t.prefix}</div>
        </div>
      ),
    },
    { key: "scopes", header: "Scopes", hideOnMobile: true, render: (t) => <div className="flex flex-wrap gap-1">{t.scopes.map((s) => <Badge key={s}>{s}</Badge>)}</div> },
    { key: "status", header: "Status", render: (t) => <Badge tone={STATUS_TONE[t.status]}>{t.status === "active" ? "Active" : t.status === "revoked" ? "Revoked" : "Expired"}</Badge> },
    { key: "used", header: "Last used", hideOnMobile: true, render: (t) => <span className="text-fg-muted">{formatWhen(t.lastUsedAt)}</span> },
    { key: "expires", header: "Expires", hideOnMobile: true, render: (t) => <span className="text-fg-muted">{formatWhen(t.expiresAt, "No expiry")}</span> },
    {
      key: "actions", header: "", align: "right", className: "w-12",
      render: (t) => t.status === "active" ? (
        <IconButton label={`Revoke ${t.name}`} size="sm" className="hover:text-danger" onClick={() => setToRevoke(t)}><Trash2 size={14} /></IconButton>
      ) : null,
    },
  ];

  return (
    <div className="space-y-6">
      <section className="space-y-3" aria-labelledby="dev-tokens-title">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="dev-tokens-title" className="text-[16px] font-semibold text-fg">Personal access tokens</h2>
            <p className="mt-0.5 text-[13px] text-fg-muted">
              Let scripts and AI agents use your notes through the Aura API and MCP server. Tokens act as you, limited to the scopes you choose.
              Locked and encrypted notes are never available to tokens.
            </p>
          </div>
          <Button variant="primary" leadingIcon={<Plus size={14} />} onClick={openCreate}>Create token</Button>
        </div>

        {notice && (
          <Alert tone={notice.tone} title={notice.text} action={<Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>} />
        )}

        {loadError ? (
          <Alert tone="danger" title="Tokens are unavailable" action={<Button size="sm" onClick={() => void load()}>Retry</Button>}>{loadError}</Alert>
        ) : (
          <DataTable
            caption="Personal access tokens"
            columns={columns}
            rows={tokens ?? []}
            rowKey={(t) => t.id}
            loading={tokens === null}
            empty={<EmptyState icon={<KeyRound size={18} />} title="No tokens yet" description="Create a token to connect Claude, Cursor or your own scripts." action={<Button size="sm" onClick={openCreate}>Create token</Button>} />}
          />
        )}
      </section>

      <section className="space-y-3" aria-labelledby="dev-connect-title">
        <div>
          <h2 id="dev-connect-title" className="text-[16px] font-semibold text-fg">Connect an agent</h2>
          <p className="mt-0.5 text-[13px] text-fg-muted">
            MCP endpoint <span className="font-mono text-fg">{`${origin}/api/mcp`}</span>, REST API <span className="font-mono text-fg">{`${origin}/api/v1`}</span>{" "}
            (<a className="text-accent hover:underline" href={`${origin}/api/v1/openapi.json`} target="_blank" rel="noreferrer">OpenAPI</a>).
            Replace the placeholder with a token you created.
          </p>
        </div>
        <Panel className="p-3">
          <SnippetPicker origin={origin} />
        </Panel>
      </section>

      <Dialog
        open={createOpen}
        onClose={() => !busy && setCreateOpen(false)}
        title="Create personal access token"
        size="md"
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" type="submit" form="dev-token-form" loading={busy}>Create token</Button>
          </>
        }
      >
        <form id="dev-token-form" onSubmit={create} className="space-y-4">
          {createError && <Alert tone="danger" title={createError} />}
          <Field label="Name" hint="Where the token is used, for example Claude Desktop.">
            {(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Claude Desktop" />}
          </Field>
          <fieldset className="space-y-2">
            <legend className="mb-1 text-[12px] font-medium text-fg">Scopes</legend>
            {scopes.map((s) => (
              <div key={s.id} className="flex items-start gap-2">
                <Checkbox checked={picked.includes(s.id)} onChange={(v) => toggleScope(s.id, v)} label={s.id} />
                <span className="pt-px text-[12px] text-fg-muted">{s.description}</span>
              </div>
            ))}
          </fieldset>
          <Field label="Expiration">
            {(p) => (
              <Select {...p} value={expiry} onChange={(e) => setExpiry(e.target.value)}>
                {EXPIRY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </Select>
            )}
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={!!minted}
        onClose={() => setMinted(null)}
        title="Copy your token now"
        description="This is the only time the token is shown. Store it somewhere safe; if it is lost, revoke it and create a new one."
        size="lg"
        footer={<Button variant="primary" onClick={() => setMinted(null)}>Done</Button>}
      >
        {minted && (
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <Input readOnly aria-label="Personal access token" value={minted.token} className="font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} />
              <Button leadingIcon={<Copy size={14} />} onClick={async () => setTokenCopied((await copyText(minted.token)) ? "copied" : "failed")}>
                {tokenCopied === "copied" ? "Copied" : "Copy"}
              </Button>
            </div>
            {tokenCopied === "failed" && <p className="text-[12px] text-danger">Copy failed. Select the token and copy it manually.</p>}
            <p className="text-[12px] text-fg-subtle">
              {minted.info.name} · {minted.info.scopes.join(", ")} · {minted.info.expiresAt ? `expires ${formatWhen(minted.info.expiresAt)}` : "no expiry"}
            </p>
            <div className="space-y-2">
              <p className="text-[13px] font-medium text-fg">Setup with this token</p>
              <SnippetPicker origin={origin} token={minted.token} />
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        open={!!toRevoke}
        onClose={() => !revoking && setToRevoke(null)}
        title={toRevoke ? `Revoke "${toRevoke.name}"?` : "Revoke token"}
        description="Anything using this token loses access immediately. This cannot be undone."
        size="sm"
        footer={
          <>
            <Button onClick={() => setToRevoke(null)} disabled={revoking}>Cancel</Button>
            <Button variant="danger" loading={revoking} onClick={() => void revoke()}>Revoke token</Button>
          </>
        }
      >
        {toRevoke && <p className="font-mono text-[12px] text-fg-muted">{toRevoke.prefix}</p>}
      </Dialog>
    </div>
  );
}

export default DeveloperSettingsSection;
