/**
 * Comments side panel for one note: note-level and anchored threads, replies, @mention suggestions,
 * resolve / reopen, a "Show resolved" filter, unread dots and loading / empty / error states.
 * Props-only: the lead mounts it (see docs/handoff/comments-views.md). Data comes from useComments.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AtSign, Check, MessageSquare, MoreHorizontal, Quote, RotateCcw, X } from "lucide-react";
import { Alert, Avatar, Badge, Button, Dialog, EmptyState, IconButton, Menu, Skeleton, Switch, Textarea, cn } from "../../ui";
import type { MenuEntry } from "../../ui";
import { formatRelativeTime } from "../board/boardModel";
import { useComments, type UseComments } from "./useComments";
import {
  anchorState, applyMention, displayName, isThreadUnread, mentionQueryAt, orderThreads, segmentBody, suggestPeople,
  type CommentAnchor, type CommentView, type Person, type ThreadView,
} from "./model";
import type { HighlightAnchor } from "./CommentHighlights";

export interface CommentsPanelProps {
  /** The caller's own note id, or a shared note's grant key. null shows the "not synced" state. */
  noteRef: string | null;
  currentUserEmail: string;
  /** Plain text of the note (CommentHighlights.editorPlainText(editor) or the note's text); locates anchors. */
  documentText?: string | null;
  /** Anchor captured from the editor selection by "Add comment"; shown above the composer. */
  pendingAnchor?: CommentAnchor | null;
  onClearPendingAnchor?: () => void;
  /** Thread emphasised in the panel and the editor. */
  activeThreadId?: string | null;
  onSelectThread?: (threadId: string | null) => void;
  /** Open anchored threads, for editor.commands.setCommentAnchors(...). Called whenever they change. */
  onAnchorsChange?: (anchors: HighlightAnchor[]) => void;
  onClose?: () => void;
  /** Refresh interval while visible (ms, min 5000). Omit to load on open and after each action only. */
  pollMs?: number;
  className?: string;
  /** Injected hook result (tests / storybook); defaults to useComments(noteRef). */
  comments?: UseComments;
}

const time = (ms: number) => formatRelativeTime(new Date(ms).toISOString());

export default function CommentsPanel(props: CommentsPanelProps) {
  const own = useComments(props.comments ? null : props.noteRef, { pollMs: props.pollMs });
  const c = props.comments ?? own;
  const me = props.currentUserEmail.toLowerCase();
  const text = props.documentText ?? null;
  const showResolved = c.filter === "all";

  const ordered = useMemo(() => orderThreads(c.threads, text), [c.threads, text]);

  // Feed open anchored threads to the editor highlights.
  const onAnchors = props.onAnchorsChange;
  const anchorsSig = ordered.filter((t) => t.anchor && !t.resolved).map((t) => t.id).join(",");
  useEffect(() => {
    onAnchors?.(ordered.filter((t) => t.anchor && !t.resolved).map((t) => ({ threadId: t.id, anchor: t.anchor! })));
  }, [anchorsSig, onAnchors]); // eslint-disable-line react-hooks/exhaustive-deps

  // Opening the panel records the read marker (unread dots stay until the next open).
  const markSeen = c.markSeen;
  useEffect(() => {
    if (c.status === "ready") void markSeen();
  }, [c.status === "ready", props.noteRef]); // eslint-disable-line react-hooks/exhaustive-deps

  // Scroll the active thread into view when it is selected from the editor.
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.activeThreadId) return;
    listRef.current?.querySelector(`[data-thread="${CSS.escape(props.activeThreadId)}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [props.activeThreadId]);

  return (
    <aside aria-label="Comments" className={cn("flex h-full min-h-0 flex-col bg-panel", props.className)}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <MessageSquare size={15} className="text-fg-muted" aria-hidden />
        <h2 className="text-[14px] font-semibold text-fg">Comments</h2>
        {c.status === "ready" && <span className="text-[12px] text-fg-subtle">{c.counts.open} open</span>}
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-fg-muted">
            Show resolved{c.counts.resolved ? ` (${c.counts.resolved})` : ""}
            <Switch checked={showResolved} onChange={(v) => c.setFilter(v ? "all" : "open")} label="Show resolved threads" />
          </label>
          {props.onClose && (
            <IconButton label="Close comments" size="sm" onClick={props.onClose}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      </header>

      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        {!props.noteRef ? (
          <EmptyState icon={<MessageSquare size={18} />} title="Comments are unavailable" description="This note has not synced to your account yet. Comments appear once it is saved to the cloud." />
        ) : c.status === "loading" || c.status === "idle" ? (
          <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading comments">
            {[0, 1, 2].map((i) => (
              <div key={i} className="space-y-2 rounded-lg border border-line p-3">
                <Skeleton className="h-3 w-1/3" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            ))}
          </div>
        ) : c.status === "error" ? (
          <Alert tone="danger" title="Could not load comments">
            <p>{c.error}</p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => void c.reload()}>Retry</Button>
          </Alert>
        ) : ordered.length === 0 ? (
          <EmptyState
            icon={<MessageSquare size={18} />}
            title={showResolved ? "No comments yet" : "No open comments"}
            description={c.canComment ? "Select text in the note and choose Add comment, or write a note-level comment below." : "Nobody has commented on this note yet."}
          />
        ) : (
          <ul className="flex flex-col gap-2.5">
            {ordered.map((t) => (
              <ThreadCard
                key={t.id}
                thread={t}
                me={me}
                comments={c}
                text={text}
                active={props.activeThreadId === t.id}
                unread={isThreadUnread(t, c.lastSeenAt, me)}
                onSelect={() => props.onSelectThread?.(props.activeThreadId === t.id ? null : t.id)}
              />
            ))}
            {c.hasMore && (
              <li className="flex justify-center pt-1">
                <Button size="sm" variant="ghost" loading={c.loadingMore} onClick={() => void c.loadMore()}>Load more</Button>
              </li>
            )}
          </ul>
        )}
      </div>

      {props.noteRef && c.status === "ready" && (
        <footer className="shrink-0 border-t border-line p-3">
          {c.canComment ? (
            <>
              {props.pendingAnchor && (
                <div className="mb-2 flex items-start gap-2 rounded-md border border-line bg-sidebar px-2 py-1.5">
                  <Quote size={12} className="mt-0.5 shrink-0 text-fg-subtle" aria-hidden />
                  <p className="line-clamp-2 flex-1 text-[12px] text-fg-muted">{props.pendingAnchor.quote}</p>
                  {props.onClearPendingAnchor && (
                    <IconButton label="Comment on the whole note instead" size="sm" onClick={props.onClearPendingAnchor}>
                      <X size={12} />
                    </IconButton>
                  )}
                </div>
              )}
              <Composer
                people={c.people}
                me={me}
                placeholder={props.pendingAnchor ? "Comment on the selected text" : "Comment on this note"}
                submitLabel="Comment"
                autoFocus={!!props.pendingAnchor}
                onSubmit={async (body) => {
                  const r = await c.add(body, props.pendingAnchor ?? null);
                  props.onClearPendingAnchor?.();
                  return r.mentions?.ignored ?? [];
                }}
              />
            </>
          ) : (
            <p className="text-[12px] text-fg-muted">You have view access. Ask the owner for Commenter access to join the discussion.</p>
          )}
        </footer>
      )}
    </aside>
  );
}

function ThreadCard({
  thread, me, comments: c, text, active, unread, onSelect,
}: {
  thread: ThreadView; me: string; comments: UseComments; text: string | null; active: boolean; unread: boolean; onSelect: () => void;
}) {
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const state = anchorState(text, thread.anchor);

  const toggleResolved = async () => {
    setBusy(true);
    setErr(null);
    try {
      await c.setResolved(thread.id, !thread.resolved);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li
      data-thread={thread.id}
      className={cn(
        "rounded-lg border bg-panel transition-colors",
        active ? "border-accent shadow-soft" : "border-line hover:border-line-strong",
        thread.resolved && "opacity-75",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={active}
        className="flex w-full items-start gap-2 rounded-t-lg px-3 pt-2.5 text-left focus-visible:outline-2 focus-visible:outline-accent"
      >
        {unread && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
        {thread.anchor ? (
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="line-clamp-2 border-l-2 border-warning pl-2 text-[12px] text-fg-muted">{thread.anchor.quote}</span>
            {state === "detached" && <Badge tone="warning" className="self-start">Text was removed · note-level</Badge>}
          </span>
        ) : (
          <span className="flex-1 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Note comment</span>
        )}
        {thread.resolved && <Badge tone="success">Resolved</Badge>}
      </button>

      <div className="flex flex-col gap-3 px-3 py-2.5">
        <CommentItem comment={thread} me={me} comments={c} isRoot />
        {thread.replies.map((r) => (
          <CommentItem key={r.id} comment={r} me={me} comments={c} />
        ))}
      </div>

      {err && <p className="px-3 pb-2 text-[12px] text-danger" role="alert">{err}</p>}

      {c.canComment && (
        <div className="border-t border-line px-3 py-2">
          {replying ? (
            <Composer
              people={c.people}
              me={me}
              placeholder="Reply"
              submitLabel="Reply"
              autoFocus
              onCancel={() => setReplying(false)}
              onSubmit={async (body) => {
                const r = await c.reply(thread.id, body);
                setReplying(false);
                return r.mentions?.ignored ?? [];
              }}
            />
          ) : (
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={() => setReplying(true)}>Reply</Button>
              <Button
                size="sm"
                variant="ghost"
                loading={busy}
                leadingIcon={thread.resolved ? <RotateCcw size={13} /> : <Check size={13} />}
                onClick={() => void toggleResolved()}
              >
                {thread.resolved ? "Reopen" : "Resolve"}
              </Button>
              {thread.resolved && thread.resolvedBy && (
                <span className="ml-auto truncate text-[11px] text-fg-subtle">
                  by {displayName(thread.resolvedBy)}{thread.resolvedAt ? ` · ${time(thread.resolvedAt)}` : ""}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function CommentItem({ comment, me, comments: c, isRoot }: { comment: CommentView; me: string; comments: UseComments; isRoot?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = comment.authorEmail === me;
  const canEdit = mine && c.canComment;
  const canDelete = (mine && c.canComment) || c.isOwner;

  const items: MenuEntry[] = [];
  if (canEdit) items.push({ id: "edit", label: "Edit", onSelect: () => setEditing(true) });
  if (canDelete) items.push({ id: "delete", label: isRoot ? "Delete thread" : "Delete", danger: true, onSelect: () => setConfirm(true) });

  const doDelete = async () => {
    setBusy(true);
    setErr(null);
    try {
      await c.remove(comment.id);
      setConfirm(false);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex gap-2">
      <Avatar name={displayName(comment.authorEmail)} size={22} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-fg" title={comment.authorEmail}>{mine ? "You" : displayName(comment.authorEmail)}</span>
          <span className="shrink-0 text-[11px] text-fg-subtle">
            {time(comment.createdAt)}{comment.editedAt ? " · edited" : ""}
          </span>
          {items.length > 0 && !editing && (
            <div className="ml-auto">
              <Menu
                align="end"
                items={items}
                trigger={({ toggle, props }) => (
                  <IconButton label="Comment actions" size="sm" onClick={toggle} {...props}>
                    <MoreHorizontal size={14} />
                  </IconButton>
                )}
              />
            </div>
          )}
        </div>
        {editing ? (
          <div className="mt-1">
            <Composer
              people={c.people}
              me={me}
              initial={comment.body}
              placeholder="Edit comment"
              submitLabel="Save"
              autoFocus
              onCancel={() => setEditing(false)}
              onSubmit={async (body) => {
                const r = await c.edit(comment.id, body);
                setEditing(false);
                return r.mentions?.ignored ?? [];
              }}
            />
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-fg">
            {segmentBody(comment.body, comment.mentions).map((s, i) =>
              s.mention ? (
                <span key={i} className="rounded bg-accent-soft px-0.5 font-medium text-accent" title={s.mention}>@{displayName(s.mention)}</span>
              ) : (
                <React.Fragment key={i}>{s.text}</React.Fragment>
              ),
            )}
          </p>
        )}
        {err && <p className="mt-1 text-[12px] text-danger" role="alert">{err}</p>}
      </div>
      <Dialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={isRoot ? "Delete this thread?" : "Delete this comment?"}
        description={isRoot ? "The comment and all of its replies are deleted for everyone. This cannot be undone." : "The reply is deleted for everyone. This cannot be undone."}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={() => void doDelete()}>Delete</Button>
          </>
        }
      >
        <p className="line-clamp-3 text-[13px] text-fg-muted">{comment.body}</p>
      </Dialog>
    </div>
  );
}

/** Textarea with @mention suggestions. Enter picks a suggestion; Ctrl/Cmd+Enter submits. */
function Composer({
  people, me, initial = "", placeholder, submitLabel, autoFocus, onSubmit, onCancel,
}: {
  people: Person[];
  me: string;
  initial?: string;
  placeholder: string;
  submitLabel: string;
  autoFocus?: boolean;
  /** Resolves with emails that were mentioned but have no access (reported to the user). */
  onSubmit: (body: string) => Promise<string[]>;
  onCancel?: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [caret, setCaret] = useState(initial.length);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = React.useId();

  const q = mentionQueryAt(value, caret);
  const suggestions = q && dismissed !== q.start ? suggestPeople(people, q.query, me) : [];
  const open = suggestions.length > 0;

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  useEffect(() => setSel(0), [q?.query]);

  const pick = (p: Person) => {
    if (!q) return;
    const next = applyMention(value, q.start, caret, p.email);
    setValue(next.value);
    setCaret(next.caret);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(next.caret, next.caret);
    });
  };

  const submit = async () => {
    const body = value.trim();
    if (!body || busy) return;
    setBusy(true);
    setErr(null);
    setNotice(null);
    try {
      const ignored = await onSubmit(body);
      setValue("");
      setCaret(0);
      if (ignored.length) setNotice(`Not notified (no access to this note): ${ignored.join(", ")}`);
    } catch (e) {
      setErr((e as Error).message || "Could not save");
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (open) {
      if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => (s + 1) % suggestions.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => (s - 1 + suggestions.length) % suggestions.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(suggestions[sel]); return; }
      if (e.key === "Escape") { e.preventDefault(); setDismissed(q!.start); return; }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); return; }
    if (e.key === "Escape" && onCancel) { e.preventDefault(); onCancel(); }
  };

  return (
    <div className="relative">
      <Textarea
        ref={ref}
        value={value}
        rows={2}
        maxLength={10000}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onChange={(e) => { setValue(e.target.value); setCaret(e.target.selectionStart ?? e.target.value.length); }}
        onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
        onKeyDown={onKeyDown}
        className="min-h-[56px] resize-y text-[13px]"
      />
      {open && (
        <ul id={listId} role="listbox" aria-label="Mention someone" className="absolute bottom-full left-0 z-20 mb-1 w-full overflow-hidden rounded-md border border-line bg-raised py-1 shadow-pop">
          {suggestions.map((p, i) => (
            <li
              key={p.email}
              role="option"
              aria-selected={i === sel}
              onMouseDown={(e) => { e.preventDefault(); pick(p); }}
              onMouseEnter={() => setSel(i)}
              className={cn("flex cursor-pointer items-center gap-2 px-2 py-1.5 text-[13px]", i === sel ? "bg-accent-soft text-fg" : "text-fg hover:bg-hover")}
            >
              <Avatar name={displayName(p.email)} size={18} />
              <span className="min-w-0 flex-1 truncate">{p.email}</span>
              <span className="text-[11px] text-fg-subtle">{p.role}</span>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="mt-1 text-[12px] text-danger" role="alert">{err}</p>}
      {notice && <p className="mt-1 text-[12px] text-warning">{notice}</p>}
      <div className="mt-2 flex items-center gap-1.5">
        <span className="hidden items-center gap-1 text-[11px] text-fg-subtle sm:inline-flex">
          <AtSign size={11} aria-hidden /> to mention · Ctrl+Enter to send
        </span>
        <div className="ml-auto flex gap-1.5">
          {onCancel && <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>}
          <Button size="sm" variant="primary" loading={busy} disabled={!value.trim()} onClick={() => void submit()}>{submitLabel}</Button>
        </div>
      </div>
    </div>
  );
}

/** "Add comment" button for an editor selection toolbar / bubble menu. */
export function AddCommentButton({ disabled, onClick, className }: { disabled?: boolean; onClick: () => void; className?: string }) {
  return (
    <Button size="sm" variant="secondary" leadingIcon={<MessageSquare size={13} />} disabled={disabled} onClick={onClick} className={className}>
      Add comment
    </Button>
  );
}
