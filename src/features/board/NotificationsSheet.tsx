import { Bell, Check, ExternalLink } from "lucide-react";
import { Button, EmptyState, Sheet } from "../../ui";
import type { Reminder } from "../../types";
import { formatRelativeTime, reminderTime } from "./boardModel";

/** Lists real due / overdue reminders (no invented notifications). */
export default function NotificationsSheet({
  open,
  onClose,
  reminders,
  workspaceNames,
  onComplete,
  onOpenNote,
}: {
  open: boolean;
  onClose: () => void;
  reminders: Reminder[];
  workspaceNames: Record<string, string>;
  onComplete: (id: string) => void;
  onOpenNote: (reminder: Reminder) => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Notifications" width={400}>
      {reminders.length === 0 ? (
        <EmptyState icon={<Bell size={18} />} title="You're all caught up" description="Reminders appear here when they are due." />
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {reminders.map((r) => {
            const t = reminderTime(r.date);
            return (
              <li key={r.id} className="flex items-start gap-3 py-3">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-danger" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="break-words text-[13px] font-medium text-fg">{r.text}</p>
                  <p className="text-[12px] text-fg-muted">
                    Due {Number.isNaN(t) ? "" : formatRelativeTime(new Date(t).toISOString())}
                    {workspaceNames[r.workspaceId] ? ` · ${workspaceNames[r.workspaceId]}` : ""}
                  </p>
                  <div className="mt-2 flex gap-1.5">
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
    </Sheet>
  );
}
