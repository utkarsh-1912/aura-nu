import React, { useState } from "react";
import { Copy, KeyRound, Plus, Trash2 } from "lucide-react";
import { Alert, Button, DataTable, Dialog, EmptyState, Field, IconButton, Input } from "../../ui";
import type { Column } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { ApiError, describeError, formatDate, invalidate, keys, orgApi, useResource, type MintedScimToken, type ScimToken } from "../org/orgApi";
import { SectionHeader, useAdmin } from "./common";

export default function ScimSection() {
  const { orgId, canManage, toast } = useAdmin();
  const res = useResource(keys.scim(orgId), () => orgApi.listScimTokens(orgId));
  const [createOpen, setCreateOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [createErr, setCreateErr] = useState<unknown>(null);
  const [minted, setMinted] = useState<MintedScimToken | null>(null);
  const [copied, setCopied] = useState(false);
  const [toRevoke, setToRevoke] = useState<ScimToken | null>(null);
  const [revoking, setRevoking] = useState(false);

  const unavailable = res.error instanceof ApiError && res.error.status === 403 && res.error.code === "feature_unavailable";

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setCreateErr(null);
    try {
      const t = await orgApi.mintScimToken(orgId, label.trim() || "SCIM token");
      res.mutate([...(res.data ?? []), { tokenId: t.tokenId, label: t.label, createdAt: t.createdAt, createdBy: "" }]);
      invalidate(keys.scim(orgId));
      setCreateOpen(false);
      setLabel("");
      setCopied(false);
      setMinted(t);
    } catch (err) {
      setCreateErr(err);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!toRevoke) return;
    setRevoking(true);
    try {
      await orgApi.revokeScimToken(orgId, toRevoke.tokenId);
      res.mutate((res.data ?? []).filter((t) => t.tokenId !== toRevoke.tokenId));
      invalidate(keys.scim(orgId));
      toast(`Revoked ${toRevoke.label}`);
      setToRevoke(null);
    } catch (err) {
      toast(describeError(err).title, "error");
    } finally {
      setRevoking(false);
    }
  };

  const copy = async () => {
    if (!minted) return;
    try { await navigator.clipboard.writeText(minted.token); setCopied(true); } catch { toast("Copy failed. Select the token and copy it manually.", "error"); }
  };

  const columns: Column<ScimToken>[] = [
    { key: "label", header: "Label", render: (t) => <span className="font-medium">{t.label}</span> },
    { key: "created", header: "Created", render: (t) => <span className="text-fg-muted">{formatDate(t.createdAt, true)}</span> },
    { key: "by", header: "Created by", hideOnMobile: true, render: (t) => <span className="text-fg-muted">{t.createdBy || "-"}</span> },
    {
      key: "actions", header: "", align: "right", className: "w-12",
      render: (t) => canManage ? (
        <IconButton label={`Revoke ${t.label}`} size="sm" className="hover:text-danger" onClick={() => setToRevoke(t)}><Trash2 size={14} /></IconButton>
      ) : null,
    },
  ];

  return (
    <div className="space-y-3">
      <SectionHeader
        title="SCIM provisioning"
        description="Bearer tokens your identity provider uses to create and deactivate members automatically."
        action={canManage && !unavailable && <Button variant="primary" leadingIcon={<Plus size={14} />} onClick={() => setCreateOpen(true)}>Create token</Button>}
      />
      <p className="text-[12px] text-fg-muted">
        Base URL <span className="select-all break-all font-mono text-fg">{`${window.location.origin}/scim/v2`}</span>
      </p>

      {unavailable ? (
        <Alert tone="info" title="SCIM requires the Enterprise plan">{(res.error as ApiError).message}</Alert>
      ) : res.error != null ? (
        <ErrorAlert error={res.error} onRetry={res.reload} />
      ) : (
        <DataTable dense
          caption="SCIM tokens"
          columns={columns}
          rows={res.data ?? []}
          rowKey={(t) => t.tokenId}
          loading={res.loading}
          empty={<EmptyState icon={<KeyRound size={18} />} title="No SCIM tokens" description="Create a token and paste it into your identity provider's SCIM settings." />}
        />
      )}

      <Dialog
        open={createOpen}
        onClose={() => !busy && setCreateOpen(false)}
        title="Create SCIM token"
        size="sm"
        footer={
          <>
            <Button onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
            <Button variant="primary" type="submit" form="scim-form" loading={busy}>Create token</Button>
          </>
        }
      >
        <form id="scim-form" onSubmit={create} className="space-y-3">
          {createErr != null && <ErrorAlert error={createErr} />}
          <Field label="Label" hint="For example the identity provider's name.">
            {(p) => <Input {...p} autoFocus value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="SCIM token" />}
          </Field>
        </form>
      </Dialog>

      <Dialog
        open={!!minted}
        onClose={() => setMinted(null)}
        title="Copy your token now"
        description="This is the only time the token is shown. Store it in your identity provider; if it is lost, revoke it and create a new one."
        size="md"
        footer={<Button variant="primary" onClick={() => setMinted(null)}>Done</Button>}
      >
        {minted && (
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Input readOnly aria-label="SCIM token" value={minted.token} className="font-mono text-[12px]" onFocus={(e) => e.currentTarget.select()} />
              <Button leadingIcon={<Copy size={14} />} onClick={() => void copy()}>{copied ? "Copied" : "Copy"}</Button>
            </div>
            <p className="text-[12px] text-fg-subtle">Label: {minted.label}</p>
          </div>
        )}
      </Dialog>

      <Dialog
        open={!!toRevoke}
        onClose={() => !revoking && setToRevoke(null)}
        title={`Revoke ${toRevoke?.label ?? "token"}?`}
        description="Provisioning requests using this token will fail immediately. This cannot be undone."
        size="sm"
        footer={
          <>
            <Button onClick={() => setToRevoke(null)} disabled={revoking}>Cancel</Button>
            <Button variant="danger" loading={revoking} onClick={() => void revoke()}>Revoke token</Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">Created {formatDate(toRevoke?.createdAt, true)}.</p>
      </Dialog>
    </div>
  );
}
