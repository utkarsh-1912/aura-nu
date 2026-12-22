/**
 * React state for the Inbox page and the unread-mention badge. Each source loads independently, so one failing
 * (offline, not signed in, meetings unavailable) never hides the others.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getFlowSession } from "../flows/session";
import { createFlowRuntime } from "../flows/services";
import { localBinding, readLocalNotes } from "../flows/localBinding";
import { lazyAiClient } from "../flows/useFlowTriggers";
import { listMyMentions, markMentionsRead, type MentionItem } from "../comments/api";
import { meetingsApi } from "../meetings/api";
import {
  collectApprovals, collectMeetingActions, completeReminder, decideApproval, noteHref, readReminders, reminderItems,
  type ApprovalItem, type MeetingActionEntry, type ReminderItem,
} from "./model";

export type Section<T> = { status: "loading" | "ready" | "error"; items: T[]; error: string | null };
const loading = <T,>(): Section<T> => ({ status: "loading", items: [], error: null });
const errText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export interface UseInbox {
  approvals: Section<ApprovalItem>;
  mentions: Section<MentionItem>;
  reminders: Section<ReminderItem>;
  meetingActions: Section<MeetingActionEntry>;
  /** Items that need a decision or a read: decidable approvals + unread mentions + due reminders. */
  needsMeCount: number;
  reload: () => Promise<void>;
  decide: (item: ApprovalItem, approved: boolean, comment?: string) => Promise<void>;
  markMentionRead: (ids: string[] | "all") => Promise<void>;
  completeReminder: (id: string) => void;
  /** Workspace URL of one of the user's own notes on this device, or null. */
  noteHref: (noteId: string) => string | null;
}

export function useInbox(userEmail: string, o: { pollMs?: number } = {}): UseInbox {
  const [approvals, setApprovals] = useState<Section<ApprovalItem>>(loading);
  const [mentions, setMentions] = useState<Section<MentionItem>>(loading);
  const [reminders, setReminders] = useState<Section<ReminderItem>>(loading);
  const [meetingActions, setMeetingActions] = useState<Section<MeetingActionEntry>>(loading);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  // Same wiring as Workflow Studio's "real" runtime: the user's run store, notes backup and MCP registry.
  const rt = useMemo(() => {
    const session = getFlowSession(userEmail);
    const runtime = createFlowRuntime({
      email: userEmail, storage: localStorage, library: session.library, ai: lazyAiClient(), store: session.runs,
      mcp: session.mcp.registry, binding: localBinding(localStorage, userEmail),
    });
    return { session, runtime };
  }, [userEmail]);

  const loadApprovals = useCallback(async () => {
    try {
      rt.session.ensureStarted();
      await rt.session.runs.pull().catch(() => false); // show runs waiting on other devices too
      const items = await collectApprovals(rt.session.runs, userEmail);
      if (alive.current) setApprovals({ status: "ready", items, error: null });
    } catch (e) {
      if (alive.current) setApprovals((s) => ({ ...s, status: "error", error: errText(e, "Could not load approvals") }));
    }
  }, [rt, userEmail]);

  const loadMentions = useCallback(async () => {
    try {
      const r = await listMyMentions({ unreadOnly: true, limit: 50 });
      if (alive.current) setMentions({ status: "ready", items: r.items, error: null });
    } catch (e) {
      if (alive.current) setMentions((s) => ({ ...s, status: "error", error: errText(e, "Could not load mentions") }));
    }
  }, []);

  const loadReminders = useCallback(() => {
    setReminders({ status: "ready", items: reminderItems(readReminders(localStorage, userEmail)), error: null });
  }, [userEmail]);

  const loadMeetings = useCallback(async () => {
    try {
      const items = await collectMeetingActions(meetingsApi);
      if (alive.current) setMeetingActions({ status: "ready", items, error: null });
    } catch (e) {
      if (alive.current) setMeetingActions((s) => ({ ...s, status: "error", error: errText(e, "Could not load meetings") }));
    }
  }, []);

  const reload = useCallback(async () => {
    loadReminders();
    await Promise.all([loadApprovals(), loadMentions(), loadMeetings()]);
  }, [loadApprovals, loadMentions, loadMeetings, loadReminders]);

  useEffect(() => { void reload(); }, [reload]);

  // Refresh when the tab becomes visible again and, optionally, on an interval.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === "visible") void reload(); };
    const onStorage = (e: StorageEvent) => { if (e.key === `aura-reminders-${userEmail}`) loadReminders(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("storage", onStorage);
    const t = o.pollMs ? setInterval(() => { if (document.visibilityState === "visible") void reload(); }, Math.max(15_000, o.pollMs)) : null;
    return () => { document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("storage", onStorage); if (t) clearInterval(t); };
  }, [reload, loadReminders, userEmail, o.pollMs]);

  const decide = useCallback(async (item: ApprovalItem, approved: boolean, comment?: string) => {
    try {
      await decideApproval((flowId) => rt.runtime.executorFor(flowId), item, { approved, by: userEmail, comment });
    } finally {
      await loadApprovals();
    }
  }, [rt, userEmail, loadApprovals]);

  const markMentionRead = useCallback(async (ids: string[] | "all") => {
    if (ids !== "all" && !ids.length) return;
    await markMentionsRead(ids);
    setMentions((s) => ({ ...s, items: ids === "all" ? [] : s.items.filter((m) => !ids.includes(m.id)) }));
  }, []);

  const complete = useCallback((id: string) => {
    completeReminder(localStorage, userEmail, id);
    loadReminders();
  }, [userEmail, loadReminders]);

  const noteHrefFn = useCallback((noteId: string) => {
    return noteHref(readLocalNotes(localStorage, userEmail) as unknown as Parameters<typeof noteHref>[0], noteId);
  }, [userEmail]);

  const needsMeCount =
    approvals.items.filter((a) => a.canDecide).length + mentions.items.length + reminders.items.length;

  return {
    approvals, mentions, reminders, meetingActions, needsMeCount, reload, decide, markMentionRead,
    completeReminder: complete, noteHref: noteHrefFn,
  };
}

/**
 * Unread @mention count for a badge (e.g. on the notifications bell or the Inbox nav item). Polls while the
 * tab is visible; 0 while signed out or offline (never a guess).
 */
export function useUnreadMentions(enabled = true, pollMs = 60_000): { unread: number; refresh: () => Promise<void> } {
  const [unread, setUnread] = useState(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    try { setUnread((await listMyMentions({ unreadOnly: true, limit: 1 })).unread); } catch { /* keep last value */ }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) { setUnread(0); return; }
    void refresh();
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, Math.max(15_000, pollMs));
    return () => clearInterval(t);
  }, [enabled, pollMs, refresh]);
  return { unread, refresh };
}
