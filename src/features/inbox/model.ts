/**
 * Inbox model: everything that "needs me", collected from real sources only.
 *   - Workflow approvals: waiting approval steps of paused runs in the user's run store (src/flow/stores.ts).
 *     Decisions go through FlowExecutor.resolveApproval, the same call Workflow Studio makes, so the
 *     executor's checks (step still waiting, role, assignee) and durable resume apply unchanged.
 *   - Unread @mentions: /api/v2/comments/mentions (src/features/comments/api.ts).
 *   - Due / overdue reminders: the user's reminders (localStorage `aura-reminders-<email>`, as WorkspacePage).
 *   - Meeting action items: from generated meeting notes (/api/meetings), newest meetings first.
 * Framework-free so it can be tested without a DOM.
 */
import type { FlowExecutor } from "../../flow/executor";
import type { RunRecord, RunStore, StepRecord } from "../../flow/types";
import type { Reminder } from "../../types";
import { dueReminders, reminderTime } from "../board/boardModel";
import type { MeetingActionItem, MeetingDetailView, MeetingSummaryView } from "../meetings/types";

// ── Approvals ───────────────────────────────────────────────────────────────

export interface ApprovalItem {
  runId: string;
  flowId: string;
  flowName: string;
  stepKey: string;
  nodeId: string;
  title: string;
  reason: string;
  role: string;
  assignee: string | null;
  requestedAt: string;
  expiresAt: string;
  expired: boolean;
  startedBy: string;
  /** Note the run was started for, when there is one. */
  noteId: string | null;
  noteTitle: string | null;
  canDecide: boolean;
  /** Why the current user cannot decide here (set when canDecide is false). */
  blocked: "other_device" | "assigned_elsewhere" | "expired" | null;
}

/** The run store surface the inbox needs. SyncedRunStore adds listLocalRuns (runs resumable on this device). */
export type InboxRunStore = Pick<RunStore, "listRuns" | "getSteps"> & { listLocalRuns?: (flowId?: string) => Promise<RunRecord[]> };

export async function collectApprovals(store: InboxRunStore, me: string, now = Date.now()): Promise<ApprovalItem[]> {
  const email = me.trim().toLowerCase();
  const all = await store.listRuns();
  const local = new Set((store.listLocalRuns ? await store.listLocalRuns() : all).map((r) => r.id));
  const out: ApprovalItem[] = [];
  for (const run of all) {
    if (run.status !== "paused_approval" || run.dryRun) continue;
    let steps: StepRecord[];
    try { steps = await store.getSteps(run.id); } catch { continue; }
    for (const s of steps) {
      if (s.status !== "waiting" || !s.approval) continue;
      const assignee = s.approval.assignee ?? null;
      const expired = now > Date.parse(s.approval.expiresAt);
      const blocked: ApprovalItem["blocked"] = !local.has(run.id) ? "other_device" : assignee && assignee !== email ? "assigned_elsewhere" : expired ? "expired" : null;
      out.push({
        runId: run.id, flowId: run.flowId, flowName: run.graph?.name || run.flowId, stepKey: s.key, nodeId: s.nodeId,
        title: s.title, reason: s.approval.reason, role: s.approval.role, assignee,
        requestedAt: s.approval.requestedAt, expiresAt: s.approval.expiresAt, expired,
        startedBy: run.startedBy, noteId: run.input?.note?.id ?? null, noteTitle: run.input?.note?.title ?? null,
        canDecide: blocked === null, blocked,
      });
    }
  }
  // Assigned to me first, then oldest request first (longest waiting).
  return out.sort((a, b) => Number(b.assignee === email) - Number(a.assignee === email) || a.requestedAt.localeCompare(b.requestedAt));
}

export type ExecutorFor = (flowId: string) => Pick<FlowExecutor, "resolveApproval" | "resume">;

/**
 * Approve or reject one waiting step. Refuses anything collectApprovals marked as not decidable, then calls the
 * executor (which re-checks the step is still waiting and that the decider is the assignee). An expired step is
 * not decided: it is resumed, and the executor records it as rejected ("timed out").
 */
export async function decideApproval(executorFor: ExecutorFor, item: ApprovalItem, d: { approved: boolean; by: string; comment?: string }): Promise<RunRecord> {
  if (item.blocked === "other_device") throw new Error("This run was started on another device. Open it there to decide.");
  if (item.blocked === "assigned_elsewhere") throw new Error(`Only ${item.assignee} can decide this approval.`);
  const ex = executorFor(item.flowId);
  if (item.blocked === "expired") return ex.resume(item.runId);
  const comment = d.comment?.trim() ? d.comment.trim().slice(0, 2000) : undefined;
  return ex.resolveApproval(item.runId, item.stepKey, { approved: d.approved, by: d.by, comment });
}

// ── Reminders ───────────────────────────────────────────────────────────────

export const remindersStorageKey = (email: string) => `aura-reminders-${email}`;

export function readReminders(storage: Pick<Storage, "getItem">, email: string): Reminder[] {
  try {
    const v = JSON.parse(storage.getItem(remindersStorageKey(email)) ?? "[]");
    return Array.isArray(v) ? v.filter((r) => r && typeof r.id === "string" && typeof r.text === "string") : [];
  } catch { return []; }
}

export interface ReminderItem extends Reminder {
  dueAt: number;
  /** Due before today (local time). */
  overdue: boolean;
}

export function reminderItems(reminders: Reminder[], now = Date.now()): ReminderItem[] {
  const d = new Date(now);
  const startOfToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return dueReminders(reminders, now).map((r) => {
    const dueAt = reminderTime(r.date);
    return { ...r, dueAt, overdue: dueAt < startOfToday };
  });
}

/** Marks a reminder done in storage (the same record WorkspacePage reads on load). Returns the new list. */
export function completeReminder(storage: Pick<Storage, "getItem" | "setItem">, email: string, id: string): Reminder[] {
  const next = readReminders(storage, email).map((r) => (r.id === id ? { ...r, completed: true } : r));
  storage.setItem(remindersStorageKey(email), JSON.stringify(next));
  return next;
}

// ── Meeting action items ────────────────────────────────────────────────────

export interface MeetingActionEntry extends MeetingActionItem {
  key: string;
  meetingId: string;
  meetingTitle: string;
  meetingAt: string;
}

export interface MeetingSource {
  list(): Promise<MeetingSummaryView[]>;
  get(id: string): Promise<MeetingDetailView>;
}

/**
 * Action items from the generated notes of recent meetings (at most `maxMeetings`, within `sinceDays`).
 * Aura does not track whether a meeting action item is done, so these are listed as recorded.
 */
export async function collectMeetingActions(src: MeetingSource, o: { now?: number; maxMeetings?: number; sinceDays?: number } = {}): Promise<MeetingActionEntry[]> {
  const now = o.now ?? Date.now();
  const since = now - (o.sinceDays ?? 14) * 86_400_000;
  const recent = (await src.list())
    .filter((m) => m.hasNote && Date.parse(m.updatedAt) >= since)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, o.maxMeetings ?? 10);
  const details = await Promise.all(recent.map((m) => src.get(m.id).catch(() => null)));
  const out: MeetingActionEntry[] = [];
  for (const m of details) {
    if (!m?.note) continue;
    m.note.actionItems.forEach((a, i) => out.push({ ...a, key: `${m.id}:${i}`, meetingId: m.id, meetingTitle: m.note!.title || m.title, meetingAt: m.createdAt }));
  }
  return out;
}

// ── Opening things ──────────────────────────────────────────────────────────

/** Workspace URL of one of the user's own notes (route /w/:wsId/note/:id). Null when the note is not on this device. */
export function noteHref(notes: { id: string; workspaceId?: string; isTrashed?: boolean }[], noteId: string): string | null {
  const n = notes.find((x) => x.id === noteId && !x.isTrashed);
  if (!n || !n.workspaceId) return null;
  return `/w/${encodeURIComponent(n.workspaceId)}/note/${encodeURIComponent(n.id)}?f_id=all`;
}
