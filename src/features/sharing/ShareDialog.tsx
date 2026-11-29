/**
 * Share dialog for one note: people with access (invite / change role / revoke), share links
 * (create / copy / revoke; 503 = links not configured), and "Leave" when the caller is a grantee.
 *
 * `noteId` is the caller's own note id. For a note shared with the caller, pass the server key
 * (40 hex chars, from /with-me); the server then answers 403 and the dialog offers to leave instead.
 * The note must have been synced once (PUT /api/v2/notes) before it can be shared (404 otherwise).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Copy, Link2, Trash2, UserPlus } from "lucide-react";
import { Alert, Avatar, Badge, Button, Dialog, EmptyState, Field, IconButton, Input, Select, Skeleton } from "../../ui";
import {
  EXPIRY_CHOICES, GRANTABLE_ROLES, ShareApiError, changeRole, expiryFrom, formatExpiry, partitionGrants, shareLinkUrl,
  sharesApi, validateInviteEmail, type ExpiryChoice, type GrantableRole, type GrantsResponse, type ShareGrant,
} from "./api";

export interface ShareDialogProps {
  noteId: string;
  noteTitle: string;
  open: boolean;
  onClose: () => void;
}

type Load =
  | { s: "loading" }
  | { s: "ready"; data: GrantsResponse }
  | { s: "notOwner" }
  | { s: "error"; status: number; message: string };

const KEY_RE = /^[0-9a-f]{40}$/;
const ROLE_HINT: Record<GrantableRole, string> = {
  Viewer: "Can read",
  Commenter: "Can read and comment",
  Editor: "Can edit live",
};

export function ShareDialog({ noteId, noteTitle, open, onClose }: ShareDialogProps) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [linksUnavailable, setLinksUnavailable] = useState(false);

  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [role, setRole] = useState<GrantableRole>("Viewer");
  const [expiry, setExpiry] = useState<ExpiryChoice>("never");

  const [linkRole, setLinkRole] = useState<GrantableRole>("Viewer");
  const [linkExpiry, setLinkExpiry] = useState<ExpiryChoice>("7d");
  const [newLink, setNewLink] = useState<{ id: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const refresh = useCallback(async () => {
    setLoad((l) => (l.s === "ready" ? l : { s: "loading" }));
    try {
      setLoad({ s: "ready", data: await sharesApi.listGrants(noteId) });
    } catch (e) {
      const status = e instanceof ShareApiError ? e.status : 0;
      if (status === 403) setLoad({ s: "notOwner" });
      else setLoad({ s: "error", status, message: e instanceof Error ? e.message : "Could not load sharing." });
    }
  }, [noteId]);

  useEffect(() => {
    if (!open) return;
    setActionError(null);
    setNewLink(null);
    setConfirmLeave(false);
    setLoad({ s: "loading" });
    void refresh();
  }, [open, refresh]);

  const run = async (id: string, fn: () => Promise<unknown>) => {
    setBusy(id);
    setActionError(null);
    try {
      await fn();
      await refresh();
      return true;
    } catch (e) {
      if (e instanceof ShareApiError && e.status === 503) setLinksUnavailable(true);
      else setActionError(e instanceof Error ? e.message : "Something went wrong.");
      return false;
    } finally {
      setBusy(null);
    }
  };

  const owner = load.s === "ready" ? load.data.owner : null;
  const { people, links } = useMemo(() => (load.s === "ready" ? partitionGrants(load.data.grants) : { people: [], links: [] }), [load]);

  const invite = async (e: React.FormEvent) => {
    e.preventDefault();
    const err = validateInviteEmail(email, owner);
    setEmailError(err);
    if (err) return;
    const ok = await run("invite", () => sharesApi.inviteUser(noteId, email.trim().toLowerCase(), role, expiryFrom(expiry)));
    if (ok) setEmail("");
  };

  const createLink = () =>
    run("link", async () => {
      const r = await sharesApi.createLink(noteId, linkRole, expiryFrom(linkExpiry));
      setNewLink({ id: r.grant.id, url: shareLinkUrl(r.token, window.location.origin) });
      setCopied(false);
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setActionError("Could not copy automatically. Select the link and copy it.");
    }
  };

  const leave = async () => {
    if (!KEY_RE.test(noteId)) return;
    setBusy("leave");
    setActionError(null);
    try {
      await sharesApi.leave({ type: "note", key: noteId });
      window.dispatchEvent(new CustomEvent("aura-shares-changed"));
      onClose();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not leave this note.");
    } finally {
      setBusy(null);
    }
  };

  const title = noteTitle.trim() ? `Share "${noteTitle.trim().slice(0, 60)}"` : "Share note";

  return (
    <Dialog open={open} onClose={onClose} title={title} description="Invite people or create a link. Only the owner manages access." size="lg"
      footer={<Button variant="secondary" onClick={onClose}>Done</Button>}>
      <div className="space-y-5">
        {actionError && <Alert tone="danger" title="That did not work">{actionError}</Alert>}

        {load.s === "loading" && (
          <div className="space-y-2" aria-busy="true" aria-label="Loading sharing settings">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-8 w-1/2" />
          </div>
        )}

        {load.s === "error" && (
          <Alert tone={load.status === 404 ? "warning" : "danger"} title={load.status === 404 ? "This note cannot be shared yet" : "Could not load sharing"}
            action={<Button size="sm" variant="secondary" onClick={() => void refresh()}>Retry</Button>}>
            {load.status === 404 ? "Sharing works for notes saved to the cloud. Wait for sync to finish, then try again." : load.message}
          </Alert>
        )}

        {load.s === "notOwner" && (
          <div className="space-y-3">
            <Alert title="Shared with you">Only the owner can invite people or create links for this note.</Alert>
            {KEY_RE.test(noteId) && (
              confirmLeave ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] text-fg">Remove your access to this note?</span>
                  <Button size="sm" variant="danger" loading={busy === "leave"} onClick={() => void leave()}>Leave note</Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmLeave(false)}>Cancel</Button>
                </div>
              ) : (
                <Button variant="secondary" onClick={() => setConfirmLeave(true)}>Leave this note</Button>
              )
            )}
          </div>
        )}

        {load.s === "ready" && (
          <>
            <form onSubmit={invite} className="space-y-2" noValidate>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
                <Field label="Invite by email" error={emailError ?? undefined}>
                  {(p) => (
                    <Input {...p} type="email" autoComplete="off" placeholder="name@company.com" value={email}
                      onChange={(e) => { setEmail(e.target.value); if (emailError) setEmailError(null); }} />
                  )}
                </Field>
                <Field label="Role">
                  {(p) => (
                    <Select {...p} value={role} onChange={(e) => setRole(e.target.value as GrantableRole)}>
                      {GRANTABLE_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                    </Select>
                  )}
                </Field>
                <Field label="Access expires">
                  {(p) => (
                    <Select {...p} value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryChoice)}>
                      {EXPIRY_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                    </Select>
                  )}
                </Field>
                <Button type="submit" variant="primary" loading={busy === "invite"} leadingIcon={<UserPlus size={14} aria-hidden />}>Invite</Button>
              </div>
              <p className="text-[12px] text-fg-subtle">{ROLE_HINT[role]}. They see the note under "Shared with me" after signing in with this email.</p>
            </form>

            <section aria-labelledby="share-people" className="space-y-1.5">
              <h3 id="share-people" className="text-[12px] font-medium text-fg-muted">People with access</h3>
              <ul className="divide-y divide-line rounded-lg border border-line">
                <li className="flex min-h-12 items-center gap-3 px-3 py-2">
                  <Avatar name={owner ?? "Owner"} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{owner}</span>
                  <Badge>Owner</Badge>
                </li>
                {people.map((g) => (
                  <PersonRow key={g.id} grant={g} busy={busy === g.id}
                    onRole={(r) => void run(g.id, () => changeRole(noteId, g, r))}
                    onRevoke={() => void run(g.id, () => sharesApi.revoke(noteId, g.id))} />
                ))}
              </ul>
              {people.length === 0 && <p className="px-1 text-[12px] text-fg-subtle">Nobody else has access yet.</p>}
            </section>

            <section aria-labelledby="share-links" className="space-y-2">
              <h3 id="share-links" className="text-[12px] font-medium text-fg-muted">Share links</h3>
              {linksUnavailable ? (
                <Alert tone="warning" title="Share links are not available">
                  This server has no share-link secret configured (SHARE_LINK_SECRET). Invite people by email instead.
                </Alert>
              ) : (
                <>
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Link role">
                      {(p) => (
                        <Select {...p} value={linkRole} onChange={(e) => setLinkRole(e.target.value as GrantableRole)}>
                          {GRANTABLE_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
                        </Select>
                      )}
                    </Field>
                    <Field label="Link expires">
                      {(p) => (
                        <Select {...p} value={linkExpiry} onChange={(e) => setLinkExpiry(e.target.value as ExpiryChoice)}>
                          {EXPIRY_CHOICES.filter((c) => c.id !== "never").map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                        </Select>
                      )}
                    </Field>
                    <Button variant="secondary" loading={busy === "link"} onClick={() => void createLink()} leadingIcon={<Link2 size={14} aria-hidden />}>
                      Create link
                    </Button>
                  </div>
                  {newLink && (
                    <div className="space-y-1.5 rounded-lg border border-line bg-sidebar p-3">
                      <p className="text-[12px] text-fg-muted">Copy this link now. It is shown only once; anyone who signs in with it gets access.</p>
                      <div className="flex gap-2">
                        <Input readOnly value={newLink.url} aria-label="New share link" onFocus={(e) => e.currentTarget.select()} className="font-mono text-[12px]" />
                        <Button variant="primary" onClick={() => void copy(newLink.url)} leadingIcon={<Copy size={14} aria-hidden />}>
                          {copied ? "Copied" : "Copy"}
                        </Button>
                      </div>
                    </div>
                  )}
                  {links.length === 0 ? (
                    <p className="px-1 text-[12px] text-fg-subtle">No active links.</p>
                  ) : (
                    <ul className="divide-y divide-line rounded-lg border border-line">
                      {links.map((g) => (
                        <li key={g.id} className="flex min-h-12 items-center gap-3 px-3 py-2">
                          <Link2 size={14} className="shrink-0 text-fg-muted" aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] text-fg">{g.role} link</span>
                            <span className="block text-[12px] text-fg-muted">
                              Created {new Date(g.createdAt).toLocaleDateString()}{g.expiresAt ? ` · ${formatExpiry(g.expiresAt)}` : ""}
                            </span>
                          </span>
                          <IconButton label={`Revoke ${g.role} link`} size="sm" loading={busy === g.id}
                            onClick={() => void run(g.id, () => sharesApi.revoke(noteId, g.id))}>
                            <Trash2 size={14} />
                          </IconButton>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="text-[12px] text-fg-subtle">Revoking a link also removes everyone who joined through it.</p>
                </>
              )}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}

function PersonRow({ grant, busy, onRole, onRevoke }: { grant: ShareGrant; busy: boolean; onRole: (r: GrantableRole) => void; onRevoke: () => void }) {
  const email = grant.principal.type === "user" ? grant.principal.email : "";
  const [confirm, setConfirm] = useState(false);
  const exp = formatExpiry(grant.expiresAt);
  return (
    <li className="flex min-h-12 flex-wrap items-center gap-3 px-3 py-2">
      <Avatar name={email} size={24} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-fg">{email}</span>
        {(exp || grant.via) && (
          <span className="block text-[12px] text-fg-muted">{[grant.via ? "Joined with a link" : "", exp].filter(Boolean).join(" · ")}</span>
        )}
      </span>
      {confirm ? (
        <span className="flex items-center gap-1.5">
          <Button size="sm" variant="danger" loading={busy} onClick={onRevoke}>Remove</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
        </span>
      ) : (
        <span className="flex items-center gap-1.5">
          <Select aria-label={`Role for ${email}`} value={grant.role === "Owner" ? "Editor" : grant.role} disabled={busy || !!grant.via}
            onChange={(e) => onRole(e.target.value as GrantableRole)} className="w-[120px]">
            {GRANTABLE_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
          <IconButton label={`Remove ${email}`} size="sm" onClick={() => setConfirm(true)}>
            <Trash2 size={14} />
          </IconButton>
        </span>
      )}
    </li>
  );
}

export default ShareDialog;

/** Exported for the empty-state story in /design (no fake data: only renders when given real grants). */
export const ShareEmptyState = () => <EmptyState title="Not shared" description="Invite people by email or create a link." />;
