/**
 * Client for /api/v2/comments (server/comments.ts). `ref` is the caller's own note id (owners) or the note's
 * grant key (grantees, from /api/v2/shares/with-me). Every call throws CommentsApiError on a non-2xx answer.
 */
import { apiFetch } from "../../lib/apiClient";
import type { CommentAnchor, CommentView, Person, ThreadFilter, ThreadView } from "./model";

export const COMMENTS_URL = "/api/v2/comments";

export class CommentsApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
let fetcher: Fetch = apiFetch;
/** Tests / embedding: replace the transport. */
export function setCommentsFetch(f: Fetch | null) {
  fetcher = f ?? apiFetch;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  const res = await fetcher(`${COMMENTS_URL}${path}`, { ...init, headers });
  if (res.status === 204) return undefined as T;
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) throw new CommentsApiError(res.status, (data && typeof data.error === "string" && data.error) || `Request failed (${res.status})`);
  return data as T;
}

const enc = encodeURIComponent;
const qs = (o: Record<string, string | number | undefined | null>) => {
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return p.length ? "?" + p.map(([k, v]) => `${k}=${enc(String(v))}`).join("&") : "";
};

export interface ThreadsResponse {
  noteKey: string;
  role: "Viewer" | "Commenter" | "Editor" | "Owner";
  canComment: boolean;
  isOwner: boolean;
  lastSeenAt: number | null;
  counts: { open: number; resolved: number };
  nextCursor: string | null;
  threads: ThreadView[];
}
export interface MutationResult {
  comment: CommentView;
  mentions?: { delivered: string[]; ignored: string[] };
}
export interface MentionItem {
  id: string;
  noteKey: string;
  /** Set only when the recipient owns the note (open it by id); grantees open it by noteKey. */
  noteId: string | null;
  noteTitle: string | null;
  ownerEmail: string;
  commentId: string;
  threadId: string;
  by: string;
  excerpt: string;
  createdAt: number;
  readAt: number | null;
}
export interface ActivityItem {
  id: string;
  noteKey: string;
  ownerEmail: string;
  actor: string;
  action: "comment.created" | "comment.replied" | "comment.edited" | "comment.deleted" | "thread.resolved" | "thread.reopened";
  commentId: string;
  threadId: string;
  excerpt: string;
  createdAt: number;
}

export const listThreads = (ref: string, o: { status?: ThreadFilter; limit?: number; cursor?: string | null } = {}) =>
  call<ThreadsResponse>(`/note/${enc(ref)}${qs({ status: o.status, limit: o.limit, cursor: o.cursor })}`);

export const createComment = (ref: string, input: { body: string; anchor?: CommentAnchor | null; parentId?: string }) =>
  call<MutationResult>(`/note/${enc(ref)}`, { method: "POST", body: JSON.stringify(input) });

export const editComment = (ref: string, id: string, body: string) =>
  call<MutationResult>(`/note/${enc(ref)}/${enc(id)}`, { method: "PATCH", body: JSON.stringify({ body }) });

export const deleteComment = (ref: string, id: string) => call<void>(`/note/${enc(ref)}/${enc(id)}`, { method: "DELETE" });

export const setThreadResolved = (ref: string, threadId: string, resolved: boolean) =>
  call<MutationResult>(`/note/${enc(ref)}/${enc(threadId)}/resolve`, { method: "POST", body: JSON.stringify({ resolved }) });

export const markCommentsSeen = (ref: string) => call<{ lastSeenAt: number }>(`/note/${enc(ref)}/seen`, { method: "POST", body: "{}" });

export const listPeople = (ref: string) => call<{ people: Person[] }>(`/note/${enc(ref)}/people`);

export const listNoteActivity = (ref: string, o: { limit?: number; cursor?: string | null } = {}) =>
  call<{ items: ActivityItem[]; nextCursor: string | null }>(`/note/${enc(ref)}/activity${qs(o)}`);

/** Comment activity on every note the caller owns, newest first. */
export const listMyCommentActivity = (o: { limit?: number; cursor?: string | null } = {}) =>
  call<{ items: ActivityItem[]; nextCursor: string | null }>(`/activity${qs(o)}`);

/** The caller's @mention notifications, newest first (for the notifications sheet). */
export const listMyMentions = (o: { unreadOnly?: boolean; limit?: number; cursor?: string | null } = {}) =>
  call<{ items: MentionItem[]; unread: number; nextCursor: string | null }>(`/mentions${qs({ unread: o.unreadOnly ? 1 : undefined, limit: o.limit, cursor: o.cursor })}`);

export const markMentionsRead = (ids: string[] | "all") =>
  call<{ updated: number }>(`/mentions/read`, { method: "POST", body: JSON.stringify(ids === "all" ? { all: true } : { ids }) });
