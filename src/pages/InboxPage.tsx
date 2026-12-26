/**
 * /inbox: one place for what needs the signed-in user. Real data only (see src/features/inbox/model.ts):
 * workflow approvals waiting on this account, unread @mentions, due / overdue reminders and action items from
 * recent meeting notes. Each section has its own loading, error and empty state.
 */
import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlarmClock, AtSign, Check, CheckCircle2, ExternalLink, Inbox, ListChecks, RefreshCw, ShieldCheck, Workflow, X } from "lucide-react";
import { Alert, Badge, Button, Dialog, Field, IconButton, Skeleton, Tabs, Textarea, type MenuEntry, type TabItem } from "../ui";
import { MoreMenu, PageBar, SectionBar } from "../components/org/PageBar";
import { formatRelativeTime } from "../features/board/boardModel";
import { useInbox, type Section } from "../features/inbox/useInbox";
import { MentionList } from "../features/inbox/MentionList";
import type { ApprovalItem } from "../features/inbox/model";

type TabId = "all" | "approvals" | "mentions" | "reminders" | "meetings";

const ago = (iso: string) => formatRelativeTime(iso);
const fmtDate = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const fmtDateTime = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

function SectionShell<T>({ id, title, icon, section, empty, onRetry, children, aside }: {
  id: string; title: string; icon: React.ReactNode; section: Section<T>; empty: { title: string; description: string };
  onRetry: () => void; children: React.ReactNode; aside?: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="overflow-hidden rounded-lg border border-line bg-panel">
      <SectionBar id={id} title={title} icon={icon} count={section.status === "ready" ? section.items.length : undefined} actions={aside} />
      {section.status === "loading" && section.items.length === 0 ? (
        <div className="space-y-2 px-3 py-3" aria-busy="true" aria-label={`Loading ${title.toLowerCase()}`}>
          <Skeleton className="h-3 w-1/3" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ) : section.status === "error" && section.items.length === 0 ? (
        <div className="p-2">
          <Alert tone="danger" title={`Could not load ${title.toLowerCase()}`} action={<Button size="sm" variant="secondary" onClick={onRetry}>Retry</Button>}>
            {section.error}
          </Alert>
        </div>
      ) : section.items.length === 0 ? (
        <p className="px-3 py-3 text-[13px] text-fg-muted"><span className="font-medium text-fg">{empty.title}.</span> {empty.description}</p>
      ) : (
        <div className="px-3">{children}</div>
      )}
    </section>
  );
}

function blockedText(a: ApprovalItem): string | null {
  if (a.blocked === "other_device") return "This run was started on another device. Open Workflows there to decide.";
  if (a.blocked === "assigned_elsewhere") return `Assigned to ${a.assignee}. Only they can decide.`;
  if (a.blocked === "expired") return "The approval window has passed. Closing it records a timed-out rejection.";
  return null;
}

function ApprovalRow({ a, onDecide, onOpenNote, onOpenFlow }: {
  a: ApprovalItem;
  onDecide: (a: ApprovalItem, approved: boolean, comment?: string) => Promise<void>;
  onOpenNote: (noteId: string) => void;
  onOpenFlow: (flowId: string) => void;
}) {
  const [busy, setBusy] = useState<"approve" | "reject" | "close" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (kind: "approve" | "reject" | "close", approved: boolean, c?: string) => {
    setBusy(kind);
    setError(null);
    try { await onDecide(a, approved, c); setRejecting(false); setComment(""); }
    catch (e) { setError(e instanceof Error && e.message ? e.message : "Could not record the decision"); }
    finally { setBusy(null); }
  };
  const note = blockedText(a);
  const more: MenuEntry[] = [
    ...(a.noteId ? [{ id: "note", label: a.noteTitle ? `Open "${a.noteTitle}"` : "Open note", icon: <ExternalLink size={13} />, onSelect: () => onOpenNote(a.noteId!) }] : []),
    { id: "flow", label: "View workflow", icon: <Workflow size={13} />, onSelect: () => onOpenFlow(a.flowId) },
  ];
  return (
    <li className="flex flex-wrap items-start gap-2.5 py-2.5">
      <ShieldCheck size={15} className="mt-0.5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="text-[13px] font-medium text-fg">{a.title}</p>
          <Badge>{a.flowName}</Badge>
          {a.assignee ? <Badge tone="accent">Assigned to {a.assignee}</Badge> : <Badge>Role: {a.role}</Badge>}
          {a.expired && <Badge tone="danger">Expired</Badge>}
        </div>
        <p className="mt-0.5 break-words text-[13px] text-fg-muted">{a.reason}</p>
        <p className="mt-0.5 text-[11px] text-fg-subtle">
          Requested {ago(a.requestedAt)}{!a.expired && a.expiresAt ? ` · expires ${fmtDateTime(a.expiresAt)}` : ""} · started by {a.startedBy}
          {note ? ` · ${note}` : ""}
        </p>
        {error && <p role="alert" className="mt-1 text-[12px] text-danger">{error}</p>}
      </div>
      <div className="flex shrink-0 items-center gap-1 max-sm:w-full max-sm:pl-6">
        {a.canDecide && (
          <>
            <Button size="sm" variant="primary" leadingIcon={<Check size={13} />} loading={busy === "approve"} disabled={!!busy} onClick={() => void run("approve", true)} className="max-md:h-10">
              Approve
            </Button>
            <Button size="sm" variant="secondary" leadingIcon={<X size={13} />} disabled={!!busy} onClick={() => setRejecting(true)} className="max-md:h-10">
              Reject
            </Button>
          </>
        )}
        {a.blocked === "expired" && (
          <Button size="sm" variant="secondary" loading={busy === "close"} disabled={!!busy} onClick={() => void run("close", false)} className="max-md:h-10">
            Close as timed out
          </Button>
        )}
        <MoreMenu items={more} label={`More for ${a.title}`} />
      </div>
      <Dialog
        open={rejecting}
        onClose={() => { if (!busy) setRejecting(false); }}
        title="Reject this step?"
        description={`The workflow "${a.flowName}" continues on its rejection path, or stops if it has none.`}
        footer={
          <>
            <Button variant="ghost" disabled={!!busy} onClick={() => setRejecting(false)}>Cancel</Button>
            <Button variant="danger" loading={busy === "reject"} onClick={() => void run("reject", false, comment)}>Reject</Button>
          </>
        }
      >
        <Field label="Comment (optional)" hint="Recorded on the run and available to later steps.">
          {(p) => <Textarea {...p} value={comment} maxLength={2000} onChange={(e) => setComment(e.target.value)} placeholder="What needs to change?" />}
        </Field>
      </Dialog>
    </li>
  );
}

export default function InboxPage({ userEmail }: { userEmail: string }) {
  const navigate = useNavigate();
  const inbox = useInbox(userEmail, { pollMs: 60_000 });
  const [tab, setTab] = useState<TabId>("all");
  const [notice, setNotice] = useState<string | null>(null);

  const openNote = (noteId: string) => {
    const href = inbox.noteHref(noteId);
    if (!href) { setNotice("That note is not on this device yet. Open your workspace so it can sync, then try again."); return false; }
    navigate(href);
    return true;
  };
  const decidable = inbox.approvals.items.filter((a) => a.canDecide).length;
  const tabs: TabItem<TabId>[] = [
    { id: "all", label: "All", count: inbox.needsMeCount },
    { id: "approvals", label: "Approvals", count: decidable },
    { id: "mentions", label: "Mentions", count: inbox.mentions.items.length },
    { id: "reminders", label: "Reminders", count: inbox.reminders.items.length },
    { id: "meetings", label: "Meeting actions", count: inbox.meetingActions.items.length },
  ];
  const refreshing = [inbox.approvals, inbox.mentions, inbox.meetingActions].some((s) => s.status === "loading");

  // On "All", sections with nothing in them are left out; each tab still shows its own empty state.
  const showSection = (id: Exclude<TabId, "all">, s: Section<unknown>) => tab === id || (tab === "all" && (s.status !== "ready" || s.items.length > 0));
  const allClear = tab === "all" && inbox.needsMeCount === 0 && [inbox.approvals, inbox.mentions, inbox.reminders, inbox.meetingActions].every((s) => s.status === "ready" && s.items.length === 0);
  const nothingUrgent = tab === "all" && inbox.needsMeCount === 0 && [inbox.approvals, inbox.mentions].every((s) => s.status === "ready");
  const markAllRead = () => void inbox.markMentionRead("all").catch(() => setNotice("Could not mark mentions read."));

  return (
    <div className="flex min-h-screen w-full flex-col bg-surface text-fg">
      <PageBar
        title="Inbox"
        meta={inbox.needsMeCount > 0 ? <Badge tone="accent">{inbox.needsMeCount}</Badge> : undefined}
        actions={
          <IconButton label="Refresh" size="sm" aria-busy={refreshing || undefined} onClick={() => void inbox.reload()} className="max-md:!h-10 max-md:!w-10">
            <RefreshCw size={14} className={refreshing ? "motion-safe:animate-spin" : undefined} />
          </IconButton>
        }
        menu={[{ id: "read-all", label: "Mark all mentions read", icon: <Check size={13} />, disabled: inbox.mentions.items.length === 0, onSelect: markAllRead }]}
      />

      <main className="mx-auto w-full max-w-3xl flex-1 px-3 pb-6 sm:px-6">
        <Tabs<TabId> items={tabs} value={tab} onChange={setTab} className="sticky top-12 z-10 -mx-3 overflow-x-auto bg-surface px-3 sm:-mx-6 sm:px-6" />
        {notice && <Alert tone="info" className="mt-3" title="Not available here" action={<Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>}>{notice}</Alert>}

        {nothingUrgent && (
          <p className="mt-3 flex items-center gap-2 text-[13px] text-fg-muted">
            <CheckCircle2 size={15} className="text-success" aria-hidden /> Nothing needs you right now.
            {allClear && <span className="text-fg-subtle">Approvals, mentions, reminders and meeting action items appear here.</span>}
          </p>
        )}

        <div className="mt-3 flex flex-col gap-3">
          {showSection("approvals", inbox.approvals) && (
            <SectionShell
              id="inbox-approvals" title="Approvals" icon={<ShieldCheck size={15} />} section={inbox.approvals} onRetry={() => void inbox.reload()}
              empty={{ title: "No approvals waiting", description: "Workflow steps that need your approval appear here." }}
            >
              <ul className="flex flex-col divide-y divide-line">
                {inbox.approvals.items.map((a) => (
                  <ApprovalRow key={`${a.runId}:${a.stepKey}`} a={a} onDecide={inbox.decide} onOpenNote={openNote} onOpenFlow={(id) => navigate(`/workflows?flow=${encodeURIComponent(id)}`)} />
                ))}
              </ul>
            </SectionShell>
          )}

          {showSection("mentions", inbox.mentions) && (
            <SectionShell
              id="inbox-mentions" title="Unread mentions" icon={<AtSign size={15} />} section={inbox.mentions} onRetry={() => void inbox.reload()}
              empty={{ title: "No unread mentions", description: "When someone @mentions you in a comment, it shows up here." }}
              aside={inbox.mentions.items.length > 0 ? (
                <Button size="sm" variant="ghost" leadingIcon={<Check size={13} />} onClick={markAllRead}>Mark all read</Button>
              ) : undefined}
            >
              <MentionList items={inbox.mentions.items} onOpenOwnNote={(id) => openNote(id)} onMarkRead={(ids) => inbox.markMentionRead(ids)} />
            </SectionShell>
          )}

          {showSection("reminders", inbox.reminders) && (
            <SectionShell
              id="inbox-reminders" title="Due reminders" icon={<AlarmClock size={15} />} section={inbox.reminders} onRetry={() => void inbox.reload()}
              empty={{ title: "No reminders due", description: "Reminders appear here on their due date." }}
            >
              <ul className="flex flex-col divide-y divide-line">
                {inbox.reminders.items.map((r) => (
                  <li key={r.id} className="flex items-center gap-2.5 py-2">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${r.overdue ? "bg-danger" : "bg-warning"}`} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13px] font-medium text-fg">{r.text}</p>
                      <p className="text-[12px] text-fg-muted">
                        {r.overdue ? <span className="text-danger">Overdue</span> : "Due today"} · {fmtDate(r.dueAt)}
                      </p>
                    </div>
                    {r.noteId && (
                      <IconButton label="Open note" size="sm" onClick={() => openNote(r.noteId!)} className="max-md:!h-10 max-md:!w-10"><ExternalLink size={14} /></IconButton>
                    )}
                    <Button size="sm" variant="secondary" leadingIcon={<Check size={13} />} onClick={() => inbox.completeReminder(r.id)} className="max-md:h-10">Done</Button>
                  </li>
                ))}
              </ul>
            </SectionShell>
          )}

          {showSection("meetings", inbox.meetingActions) && (
            <SectionShell
              id="inbox-meetings" title="Meeting action items" icon={<ListChecks size={15} />} section={inbox.meetingActions} onRetry={() => void inbox.reload()}
              empty={{ title: "No recent meeting action items", description: "Action items from meeting notes of the last 14 days appear here." }}
              aside={<span className="text-[11px] text-fg-subtle max-sm:hidden" title="Completion is not tracked for these items.">Last 14 days</span>}
            >
              <ul className="flex flex-col divide-y divide-line">
                {inbox.meetingActions.items.map((m) => (
                  <li key={m.key} className="flex items-start gap-2.5 py-2">
                    <Inbox size={14} className="mt-0.5 shrink-0 text-fg-subtle" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13px] text-fg">{m.text}</p>
                      <p className="text-[12px] text-fg-muted">
                        {m.meetingTitle} · {ago(m.meetingAt)}
                        {m.owner ? ` · owner ${m.owner}` : ""}
                        {m.due ? ` · due ${m.due}` : ""}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </SectionShell>
          )}
        </div>
      </main>
    </div>
  );
}
