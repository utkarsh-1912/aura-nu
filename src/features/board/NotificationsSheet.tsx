import { useCallback, useEffect, useState } from "react";
import { AtSign, Bell, Check, ExternalLink } from "lucide-react";
import { Alert, Button, EmptyState, Sheet, Skeleton } from "../../ui";
import type { Reminder } from "../../types";
import { formatRelativeTime, reminderTime } from "./boardModel";
import { listMyMentions, markMentionsRead, type MentionItem } from "../comments/api";
import { MentionList } from "../inbox/MentionList";

type MentionsState = { status: "loading" | "ready" | "error"; items: MentionItem[]; unread: number; error: string | null };

/**
 * Real notifications only: comment @mentions (newest first, unread marked) and due / overdue reminders.
 * Mentions load each time the sheet opens. Opening a mention marks it read; a note the user owns opens through
 * `onOpenMentionNote` (falls back to `onOpenNote` with the note id), a note shared with the user opens in place.
 */
export default function NotificationsSheet({
  open,
  onClose,
  reminders,
  workspaceNames,
  onComplete,
  onOpenNote,
  onOpenMentionNote,
  onUnreadMentionsChange,
}: {
  open: boolean;
  onClose: () => void;
  reminders: Reminder[];
  workspaceNames: Record<string, string>;
  onComplete: (id: string) => void;
  onOpenNote: (reminder: Reminder) => void;
  /** Open one of the user's own notes by id (from a mention). */
  onOpenMentionNote?: (noteId: string) => void;
  /** Unread mention count after each load / change (for a badge on the bell). */
  onUnreadMentionsChange?: (unread: number) => void;
}) {
  const [mentions, setMentions] = useState<MentionsState>({ status: "loading", items: [], unread: 0, error: null });

  const load = useCallback(async () => {
    setMentions((s) => ({ ...s, status: s.status === "ready" ? "ready" : "loading", error: null }));
    try {
      const r = await listMyMentions({ limit: 30 });
      setMentions({ status: "ready", items: r.items, unread: r.unread, error: null });
    } catch (e) {
      setMentions((s) => ({ ...s, status: "error", error: e instanceof Error && e.message ? e.message : "Could not load mentions" }));
    }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);
  useEffect(() => { if (mentions.status === "ready") onUnreadMentionsChange?.(mentions.unread); }, [mentions.status, mentions.unread, onUnreadMentionsChange]);

  const markRead = async (ids: string[] | "all") => {
    const r = await markMentionsRead(ids);
    const now = Date.now();
    setMentions((s) => {
      const items = s.items.map((m) => (m.readAt === null && (ids === "all" || ids.includes(m.id)) ? { ...m, readAt: now } : m));
      return { ...s, items, unread: ids === "all" ? 0 : Math.max(0, s.unread - (r?.updated ?? 0)) };
    });
  };

  const openOwn = (noteId: string) => {
    if (onOpenMentionNote) onOpenMentionNote(noteId);
    // Legacy path: WorkspacePage's reminder handler opens a note by `noteId` only.
    else onOpenNote({ id: `mention:${noteId}`, workspaceId: "", text: "", date: "", completed: false, noteId });
  };

  const nothing = reminders.length === 0 && mentions.status === "ready" && mentions.items.length === 0;

  return (
    <Sheet open={open} onClose={onClose} title="Notifications" width={400}>
      {nothing ? (
        <EmptyState icon={<Bell size={18} />} title="You're all caught up" description="Mentions in comments and due reminders appear here." />
      ) : (
        <div className="flex flex-col gap-4">
          <section aria-labelledby="notif-mentions">
            <div className="flex h-7 items-center gap-2">
              <h3 id="notif-mentions" className="text-[12px] font-medium uppercase tracking-wide text-fg-subtle">Mentions</h3>
              {mentions.unread > 0 && <span className="text-[12px] text-accent">{mentions.unread} unread</span>}
              {mentions.unread > 0 && (
                <Button size="sm" variant="ghost" className="ml-auto" leadingIcon={<Check size={13} />} onClick={() => void markRead("all").catch(() => undefined)}>
                  Mark all read
                </Button>
              )}
            </div>
            {mentions.status === "loading" ? (
              <div className="mt-2 space-y-2" aria-busy="true" aria-label="Loading mentions">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-full" />
              </div>
            ) : mentions.status === "error" ? (
              <Alert tone="danger" className="mt-2" title="Could not load mentions">
                <p>{mentions.error}</p>
                <Button size="sm" variant="secondary" className="mt-2" onClick={() => void load()}>Retry</Button>
              </Alert>
            ) : mentions.items.length === 0 ? (
              <p className="mt-2 flex items-center gap-1.5 text-[12px] text-fg-muted"><AtSign size={12} aria-hidden /> No mentions yet.</p>
            ) : (
              <MentionList
                items={mentions.items}
                onOpenOwnNote={(id) => { openOwn(id); }}
                onBeforeOpen={onClose}
                onMarkRead={(ids) => markRead(ids)}
              />
            )}
          </section>

          <section aria-labelledby="notif-reminders">
            <h3 id="notif-reminders" className="flex h-7 items-center text-[12px] font-medium uppercase tracking-wide text-fg-subtle">Reminders</h3>
            {reminders.length === 0 ? (
              <p className="mt-2 text-[12px] text-fg-muted">No reminders are due.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-line">
                {reminders.map((r) => {
                  const t = reminderTime(r.date);
                  return (
                    <li key={r.id} className="flex items-start gap-2.5 py-2.5">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-danger" aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="break-words text-[13px] font-medium text-fg">{r.text}</p>
                        <p className="text-[12px] text-fg-muted">
                          Due {Number.isNaN(t) ? "" : formatRelativeTime(new Date(t).toISOString())}
                          {workspaceNames[r.workspaceId] ? ` · ${workspaceNames[r.workspaceId]}` : ""}
                        </p>
                        <div className="mt-1.5 flex gap-1">
                          <Button size="sm" variant="secondary" leadingIcon={<Check size={13} />} onClick={() => onComplete(r.id)}>
                            Mark done
                          </Button>
                          {r.noteId && (
                            <Button size="sm" variant="ghost" leadingIcon={<ExternalLink size={13} />} onClick={() => onOpenNote(r)}>
                              Open note
                            </Button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      )}
    </Sheet>
  );
}
