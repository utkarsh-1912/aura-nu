/**
 * Rows of @mention notifications, shared by the notifications sheet and the Inbox page.
 * Opening a mention marks it read; notes the user owns open through `onOpenOwnNote(noteId)`, notes shared with the
 * user open in SharedNoteView (looked up by the mention's grant key, so revoked access shows a clear message).
 */
import React, { Suspense, lazy, useState } from "react";
import { AtSign, Check, ExternalLink } from "lucide-react";
import { Alert, Button, IconButton, cn } from "../../ui";
import { formatRelativeTime } from "../board/boardModel";
import type { MentionItem } from "../comments/api";
import { sharesApi, type SharedItem } from "../sharing/api";

const SharedNoteView = lazy(() => import("../sharing/SharedNoteView"));

export interface MentionListProps {
  items: MentionItem[];
  /** Open one of the caller's own notes. Return false when it is not available here (shown as a message). */
  onOpenOwnNote: (noteId: string, item: MentionItem) => boolean | void;
  onMarkRead: (ids: string[]) => Promise<void> | void;
  /** Called before a note opens (e.g. to close the surrounding sheet). Not called for shared notes, which open on top. */
  onBeforeOpen?: () => void;
  className?: string;
}

const who = (email: string) => email.split("@")[0] || email;

export function MentionList({ items, onOpenOwnNote, onMarkRead, onBeforeOpen, className }: MentionListProps) {
  const [shared, setShared] = useState<SharedItem | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const open = async (m: MentionItem) => {
    setError(null);
    setBusy(m.id);
    try {
      if (m.noteId) {
        onBeforeOpen?.();
        const ok = onOpenOwnNote(m.noteId, m);
        if (ok === false) { setError("That note is not available on this device yet."); return; }
      } else {
        const list = await sharesApi.sharedWithMe();
        const hit = (list.items ?? []).find((i) => i.key === m.noteKey) ?? null;
        if (!hit) { setError("You no longer have access to that note."); return; }
        setShared(hit);
      }
      if (m.readAt === null) await Promise.resolve(onMarkRead([m.id])).catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "Could not open that note.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={className}>
      {error && <Alert tone="warning" className="mb-2" title="Could not open that mention">{error}</Alert>}
      <ul className="flex flex-col divide-y divide-line">
        {items.map((m) => {
          const unread = m.readAt === null;
          return (
            <li key={m.id} className="flex items-start gap-2.5 py-2">
              <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", unread ? "bg-accent" : "bg-transparent")} aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-fg">
                  <span className="font-medium">{who(m.by)}</span>
                  <span className="text-fg-muted"> mentioned you in </span>
                  <span className="font-medium">{m.noteTitle || "an untitled note"}</span>
                  {unread && <span className="sr-only"> (unread)</span>}
                </p>
                {m.excerpt && <p className="mt-0.5 line-clamp-2 break-words text-[12px] text-fg-muted">{m.excerpt}</p>}
                <p className="mt-0.5 text-[11px] text-fg-subtle">
                  <AtSign size={10} className="mr-1 inline" aria-hidden />
                  {formatRelativeTime(new Date(m.createdAt).toISOString())}
                  {!m.noteId && m.ownerEmail ? ` · shared by ${m.ownerEmail}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {unread && (
                  <IconButton label="Mark read" size="sm" className="max-md:!h-10 max-md:!w-10" onClick={() => void Promise.resolve(onMarkRead([m.id])).catch(() => setError("Could not mark it read."))}>
                    <Check size={14} />
                  </IconButton>
                )}
                <Button size="sm" variant="secondary" leadingIcon={<ExternalLink size={13} />} loading={busy === m.id} onClick={() => void open(m)} className="max-md:h-10">
                  Open
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {shared && (
        <Suspense fallback={null}>
          <SharedNoteView item={shared} open={!!shared} onClose={() => setShared(null)} onLeft={() => setShared(null)} />
        </Suspense>
      )}
    </div>
  );
}

export default MentionList;
