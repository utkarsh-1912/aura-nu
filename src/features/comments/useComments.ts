import { useCallback, useEffect, useRef, useState } from "react";
import * as api from "./api";
import type { CommentAnchor, Person, ThreadFilter, ThreadView } from "./model";

export interface UseComments {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  threads: ThreadView[];
  counts: { open: number; resolved: number };
  role: api.ThreadsResponse["role"] | null;
  canComment: boolean;
  isOwner: boolean;
  /** Read marker as it was when the comments were loaded (so unread dots stay until the next open). */
  lastSeenAt: number | null;
  hasMore: boolean;
  loadingMore: boolean;
  filter: ThreadFilter;
  setFilter: (f: ThreadFilter) => void;
  people: Person[];
  reload: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** Resolves with the server's mention report; rejects with CommentsApiError. */
  add: (body: string, anchor?: CommentAnchor | null) => Promise<api.MutationResult>;
  reply: (threadId: string, body: string) => Promise<api.MutationResult>;
  edit: (id: string, body: string) => Promise<api.MutationResult>;
  remove: (id: string) => Promise<void>;
  setResolved: (threadId: string, resolved: boolean) => Promise<void>;
  markSeen: () => Promise<void>;
}

const PAGE = 50;

/**
 * Comments of one note. `noteRef` is the caller's own note id or a shared note's grant key; null disables
 * the hook (e.g. a note that has not synced yet). A 404 means "no access or not synced" and is surfaced as
 * an error state, never as an empty list.
 */
export function useComments(noteRef: string | null, opts: { initialFilter?: ThreadFilter; pollMs?: number } = {}): UseComments {
  const [filter, setFilter] = useState<ThreadFilter>(opts.initialFilter ?? "open");
  const [status, setStatus] = useState<UseComments["status"]>("idle");
  const [error, setError] = useState<string | null>(null);
  const [threads, setThreads] = useState<ThreadView[]>([]);
  const [meta, setMeta] = useState<Omit<api.ThreadsResponse, "threads" | "nextCursor" | "noteKey"> | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const notFoundRetries = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const gen = useRef(0);
  const seenAtLoad = useRef<{ ref: string; at: number | null } | null>(null);

  const reload = useCallback(async () => {
    if (!noteRef) {
      setStatus("idle");
      setThreads([]);
      setMeta(null);
      return;
    }
    const g = ++gen.current;
    setStatus((s) => (s === "ready" ? s : "loading"));
    try {
      const r = await api.listThreads(noteRef, { status: filter, limit: PAGE });
      if (g !== gen.current) return;
      setThreads(r.threads);
      setCursor(r.nextCursor);
      // Keep the marker from the first load of this note so unread dots survive reloads after the user replies.
      if (seenAtLoad.current?.ref !== noteRef) seenAtLoad.current = { ref: noteRef, at: r.lastSeenAt };
      setMeta({ role: r.role, canComment: r.canComment, isOwner: r.isOwner, counts: r.counts, lastSeenAt: seenAtLoad.current.at });
      setError(null);
      setStatus("ready");
    } catch (e) {
      if (g !== gen.current) return;
      const notSynced = e instanceof api.CommentsApiError && e.status === 404;
      // A brand-new note reaches the server on its first sync a few seconds later: retry quietly before giving up.
      if (notSynced && notFoundRetries.current < 3) {
        const delay = 3000 * 2 ** notFoundRetries.current++;
        retryTimer.current = setTimeout(() => { if (g === gen.current) void reloadRef.current(); }, delay);
        return;
      }
      setError(notSynced ? "Comments are available once this note has synced and you have access to it." : (e as Error).message || "Could not load comments");
      setStatus("error");
    }
  }, [noteRef, filter]);
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  useEffect(() => {
    notFoundRetries.current = 0;
    return () => { if (retryTimer.current) clearTimeout(retryTimer.current); };
  }, [noteRef]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // People (for @mentions) only once the note is known to the server, so a not-yet-synced note makes no failing call.
  const ready = status === "ready";
  useEffect(() => {
    if (!noteRef || !ready) return;
    let live = true;
    api.listPeople(noteRef).then((r) => live && setPeople(r.people)).catch(() => live && setPeople([]));
    return () => {
      live = false;
    };
  }, [noteRef, ready]);

  useEffect(() => {
    if (!noteRef || !opts.pollMs) return;
    const id = setInterval(() => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void reload();
    }, Math.max(5000, opts.pollMs));
    return () => clearInterval(id);
  }, [noteRef, opts.pollMs, reload]);

  const loadMore = useCallback(async () => {
    if (!noteRef || !cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const r = await api.listThreads(noteRef, { status: filter, limit: PAGE, cursor });
      setThreads((t) => [...t, ...r.threads.filter((x) => !t.some((y) => y.id === x.id))]);
      setCursor(r.nextCursor);
    } finally {
      setLoadingMore(false);
    }
  }, [noteRef, cursor, filter, loadingMore]);

  const need = () => {
    if (!noteRef) throw new api.CommentsApiError(400, "No note selected");
    return noteRef;
  };

  const add = useCallback(async (body: string, anchor?: CommentAnchor | null) => {
    const r = await api.createComment(need(), { body, anchor: anchor ?? null });
    await reload();
    return r;
  }, [noteRef, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const reply = useCallback(async (threadId: string, body: string) => {
    const r = await api.createComment(need(), { body, parentId: threadId });
    await reload();
    return r;
  }, [noteRef, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = useCallback(async (id: string, body: string) => {
    const r = await api.editComment(need(), id, body);
    await reload();
    return r;
  }, [noteRef, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = useCallback(async (id: string) => {
    await api.deleteComment(need(), id);
    await reload();
  }, [noteRef, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const setResolved = useCallback(async (threadId: string, resolved: boolean) => {
    await api.setThreadResolved(need(), threadId, resolved);
    await reload();
  }, [noteRef, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const markSeen = useCallback(async () => {
    if (!noteRef) return;
    await api.markCommentsSeen(noteRef).catch(() => undefined);
  }, [noteRef]);

  return {
    status, error, threads,
    counts: meta?.counts ?? { open: 0, resolved: 0 },
    role: meta?.role ?? null,
    canComment: meta?.canComment ?? false,
    isOwner: meta?.isOwner ?? false,
    lastSeenAt: meta?.lastSeenAt ?? null,
    hasMore: !!cursor, loadingMore, filter, setFilter, people,
    reload, loadMore, add, reply, edit, remove, setResolved, markSeen,
  };
}
