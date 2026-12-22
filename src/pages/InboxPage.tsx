/**
 * /inbox: one place for what needs the signed-in user. Real data only (see src/features/inbox/model.ts):
 * workflow approvals waiting on this account, unread @mentions, due / overdue reminders and action items from
 * recent meeting notes. Each section has its own loading, error and empty state.
 */
import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlarmClock, ArrowLeft, AtSign, Check, CheckCircle2, ExternalLink, Inbox, ListChecks, RefreshCw, ShieldCheck, X } from "lucide-react";
import { Alert, Badge, Button, Dialog, EmptyState, Field, IconButton, LogoMark, Skeleton, Tabs, Textarea, type TabItem } from "../ui";
import { WORKSPACE_HOME } from "../components/org/OrgShell";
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
    <section aria-labelledby={id} className="rounded-lg border border-line bg-panel">
      <header className="flex h-11 items-center gap-2 border-b border-line px-4">
        <span className="text-fg-muted" aria-hidden>{icon}</span>
        <h2 id={id} className="text-[14px] font-semibold text-fg">{title}</h2>
        {section.status === "ready" && <span className="text-[12px] text-fg-subtle tabular-nums">{section.items.length}</span>}
        {aside && <div className="ml-auto flex items-center gap-1.5">{aside}</div>}
      </header>
      <div className="px-4">
        {section.status === "loading" && section.items.length === 0 ? (
          <div className="space-y-2 py-4" aria-busy="true" aria-label={`Loading ${title.toLowerCase()}`}>
            <Skeleton className="h-3 w-1/3" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        ) : section.status === "error" && section.items.length === 0 ? (
          <div className="py-4">
            <Alert tone="danger" title={`Could not load ${title.toLowerCase()}`}>
              <p>{section.error}</p>
              <Button size="sm" variant="secondary" className="mt-2" onClick={onRetry}>Retry</Button>
            </Alert>
          </div>
        ) : section.items.length === 0 ? (
          <EmptyState className="py-8" icon={icon} title={empty.title} description={empty.description} />
        ) : (
          children
        )}
      </div>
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
  return (
    <li className="flex items-start gap-3 py-3">
      <ShieldCheck size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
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
        </p>
        {note && <p className="mt-1 text-[12px] text-fg-muted">{note}</p>}
        {error && <p role="alert" className="mt-1 text-[12px] text-danger">{error}</p>}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {a.canDecide && (
            <>
              <Button size="sm" variant="primary" leadingIcon={<Check size={13} />} loading={busy === "approve"} disabled={!!busy} onClick={() => void run("approve", true)}>
                Approve
              </Button>
              <Button size="sm" variant="secondary" leadingIcon={<X size={13} />} disabled={!!busy} onClick={() => setRejecting(true)}>
                Reject
              </Button>
            </>
          )}
          {a.blocked === "expired" && (
            <Button size="sm" variant="secondary" loading={busy === "close"} disabled={!!busy} onClick={() => void run("close", false)}>
              Close as timed out
            </Button>
          )}
          {a.noteId && (
            <Button size="sm" variant="ghost" leadingIcon={<ExternalLink size={13} />} onClick={() => onOpenNote(a.noteId!)}>
              {a.noteTitle ? `Open "${a.noteTitle}"` : "Open note"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => onOpenFlow(a.flowId)}>View workflow</Button>
        </div>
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
  const show = (id: Exclude<TabId, "all">) => tab === "all" || tab === id;
  const refreshing = [inbox.approvals, inbox.mentions, inbox.meetingActions].some((s) => s.status === "loading");

  return (
    <div className="flex min-h-screen w-full flex-col bg-surface text-fg">
      <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
        <IconButton label="Back to workspace" onClick={() => navigate(WORKSPACE_HOME)} className="h-10 w-10 sm:h-8 sm:w-8">
          <ArrowLeft size={16} />
        </IconButton>
        <LogoMark size={20} />
        <h1 className="text-[13px] font-medium text-fg">Inbox</h1>
        <div className="ml-auto">
          <Button size="sm" variant="ghost" leadingIcon={<RefreshCw size={13} />} loading={refreshing} onClick={() => void inbox.reload()}>
            Refresh
          </Button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-3xl flex-1 px-3 py-4 sm:px-6">
        <p className="text-[13px] text-fg-muted">Approvals, mentions, reminders and meeting action items that need you.</p>
        <Tabs<TabId> items={tabs} value={tab} onChange={setTab} className="mt-3 overflow-x-auto" />
        {notice && <Alert tone="info" className="mt-3" title="Not available here" action={<Button size="sm" variant="ghost" onClick={() => setNotice(null)}>Dismiss</Button>}>{notice}</Alert>}

        {tab === "all" && inbox.needsMeCount === 0 && [inbox.approvals, inbox.mentions].every((s) => s.status === "ready") && (
          <div className="mt-4 flex items-center gap-2 rounded-lg border border-line bg-panel px-4 py-3 text-[13px] text-fg-muted">
            <CheckCircle2 size={15} className="text-success" aria-hidden /> Nothing needs you right now.
          </div>
        )}

        <div className="mt-4 flex flex-col gap-4">
          {show("approvals") && (
            <SectionShell
              id="inbox-approvals" title="Approvals" icon={<ShieldCheck size={16} />} section={inbox.approvals} onRetry={() => void inbox.reload()}
              empty={{ title: "No approvals waiting", description: "Workflow steps that need your approval appear here." }}
            >
              <ul className="flex flex-col divide-y divide-line">
                {inbox.approvals.items.map((a) => (
                  <ApprovalRow key={`${a.runId}:${a.stepKey}`} a={a} onDecide={inbox.decide} onOpenNote={openNote} onOpenFlow={(id) => navigate(`/workflows?flow=${encodeURIComponent(id)}`)} />
                ))}
              </ul>
            </SectionShell>
          )}

          {show("mentions") && (
            <SectionShell
              id="inbox-mentions" title="Unread mentions" icon={<AtSign size={16} />} section={inbox.mentions} onRetry={() => void inbox.reload()}
              empty={{ title: "No unread mentions", description: "When someone @mentions you in a comment, it shows up here." }}
              aside={inbox.mentions.items.length > 0 ? (
                <Button size="sm" variant="ghost" leadingIcon={<Check size={13} />} onClick={() => void inbox.markMentionRead("all").catch(() => setNotice("Could not mark mentions read."))}>
                  Mark all read
                </Button>
              ) : undefined}
            >
              <MentionList items={inbox.mentions.items} onOpenOwnNote={(id) => openNote(id)} onMarkRead={(ids) => inbox.markMentionRead(ids)} />
            </SectionShell>
          )}

          {show("reminders") && (
            <SectionShell
              id="inbox-reminders" title="Due reminders" icon={<AlarmClock size={16} />} section={inbox.reminders} onRetry={() => void inbox.reload()}
              empty={{ title: "No reminders due", description: "Reminders appear here on their due date." }}
            >
              <ul className="flex flex-col divide-y divide-line">
                {inbox.reminders.items.map((r) => (
                  <li key={r.id} className="flex items-start gap-3 py-3">
                    <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.overdue ? "bg-danger" : "bg-warning"}`} aria-hidden />
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-[13px] font-medium text-fg">{r.text}</p>
                      <p className="text-[12px] text-fg-muted">
                        {r.overdue ? <span className="text-danger">Overdue</span> : "Due today"} · {fmtDate(r.dueAt)}
                      </p>
                      <div className="mt-2 flex gap-1.5">
                        <Button size="sm" variant="secondary" leadingIcon={<Check size={13} />} onClick={() => inbox.completeReminder(r.id)}>Mark done</Button>
                        {r.noteId && (
                          <Button size="sm" variant="ghost" leadingIcon={<ExternalLink size={13} />} onClick={() => openNote(r.noteId!)}>Open note</Button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </SectionShell>
          )}

          {show("meetings") && (
            <SectionShell
              id="inbox-meetings" title="Meeting action items" icon={<ListChecks size={16} />} section={inbox.meetingActions} onRetry={() => void inbox.reload()}
              empty={{ title: "No recent meeting action items", description: "Action items from meeting notes of the last 14 days appear here." }}
            >
              <p className="pt-3 text-[11px] text-fg-subtle">From meeting notes of the last 14 days. Completion is not tracked for these items.</p>
              <ul className="flex flex-col divide-y divide-line">
                {inbox.meetingActions.items.map((m) => (
                  <li key={m.key} className="flex items-start gap-3 py-3">
                    <Inbox size={15} className="mt-0.5 shrink-0 text-fg-subtle" aria-hidden />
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
