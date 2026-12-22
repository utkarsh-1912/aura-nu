import { randomUUID } from "node:crypto";
import type { DocCollection } from "./persist";

/**
 * Persistence for threaded note comments (server/comments.ts owns authorisation; this file only stores).
 *
 * Four document collections (Postgres `aura_docs` in production via createCollectionFactory, memory in tests):
 *  - comments           one doc per comment, filtered by {noteKey} / {threadId}. A thread is its root comment
 *                       (threadId === id) plus replies (parentId === threadId). Resolution lives on the root.
 *  - comment_mentions   one notification per mentioned user per comment, filtered by {recipient}.
 *  - comment_activity   append-only feed entries, filtered by {noteKey} or {ownerEmail}.
 *  - comment_reads      last time a user opened a note's comments ({email, noteKey}), for unread dots.
 *
 * Every note is addressed by its owner-qualified grant key (server/grantStore.ts noteKey), never by the
 * owner's note id, so two users' "welcome-note" never share comments.
 */

export interface CommentAnchor {
  /** The quoted text the comment refers to. */
  quote: string;
  /** Character offset of the quote in the note's plain text when the comment was made (hint only). */
  offset?: number;
  /** Up to 64 characters before / after the quote, used to disambiguate repeated text. */
  prefix?: string;
  suffix?: string;
}

export interface StoredComment {
  id: string;
  noteKey: string;
  ownerEmail: string;
  threadId: string;
  parentId: string | null;
  authorEmail: string;
  body: string;
  mentions: string[];
  /** Root comments only; null = note-level. */
  anchor: CommentAnchor | null;
  resolved: boolean;
  resolvedBy?: string;
  resolvedAt?: number;
  createdAt: number;
  editedAt?: number;
}

export interface MentionRecord {
  id: string;
  recipient: string;
  noteKey: string;
  ownerEmail: string;
  /** Owner's own note id; only returned to the owner (grantees open the note by key). */
  noteId?: string;
  noteTitle?: string;
  commentId: string;
  threadId: string;
  by: string;
  excerpt: string;
  createdAt: number;
  readAt?: number;
}

export type ActivityAction =
  | "comment.created" | "comment.replied" | "comment.edited" | "comment.deleted" | "thread.resolved" | "thread.reopened";

export interface ActivityRecord {
  id: string;
  noteKey: string;
  ownerEmail: string;
  actor: string;
  action: ActivityAction;
  commentId: string;
  threadId: string;
  excerpt: string;
  createdAt: number;
}

export interface ReadRecord {
  email: string;
  noteKey: string;
  lastSeenAt: number;
}

export interface CommentCollections {
  comments: DocCollection<StoredComment>;
  mentions: DocCollection<MentionRecord>;
  activity: DocCollection<ActivityRecord>;
  reads: DocCollection<ReadRecord>;
}

export type CollectionFactory = <T extends object>(name: string) => DocCollection<T>;

/** Opaque cursor over (createdAt, id). */
export const encodeCursor = (createdAt: number, id: string) => Buffer.from(`${createdAt}:${id}`, "utf-8").toString("base64url");
export function decodeCursor(c: unknown): { createdAt: number; id: string } | null {
  if (typeof c !== "string" || !c || c.length > 200) return null;
  try {
    const s = Buffer.from(c, "base64url").toString("utf-8");
    const i = s.indexOf(":");
    const createdAt = Number(s.slice(0, i));
    const id = s.slice(i + 1);
    if (i < 1 || !Number.isFinite(createdAt) || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}
const byTimeAsc = (a: { createdAt: number; id: string }, b: { createdAt: number; id: string }) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const after = (x: { createdAt: number; id: string }, c: { createdAt: number; id: string }) => byTimeAsc(x, c) > 0;
const before = (x: { createdAt: number; id: string }, c: { createdAt: number; id: string }) => byTimeAsc(x, c) < 0;

export interface ThreadPage {
  threads: Array<StoredComment & { replies: StoredComment[] }>;
  nextCursor: string | null;
  counts: { open: number; resolved: number };
}

export class CommentStore {
  constructor(private c: CommentCollections, private now: () => number = Date.now) {}

  static fromFactory(collection: CollectionFactory, now?: () => number) {
    return new CommentStore(
      {
        comments: collection<StoredComment>("comments"),
        mentions: collection<MentionRecord>("comment_mentions"),
        activity: collection<ActivityRecord>("comment_activity"),
        reads: collection<ReadRecord>("comment_reads"),
      },
      now,
    );
  }

  // ---- comments
  get(id: string) {
    return this.c.comments.get(id);
  }

  async countForNote(noteKey: string) {
    return (await this.c.comments.all({ noteKey })).length;
  }

  async create(input: Omit<StoredComment, "id" | "createdAt" | "threadId" | "resolved"> & { threadId?: string }): Promise<StoredComment> {
    const id = randomUUID();
    const doc: StoredComment = {
      ...input,
      id,
      threadId: input.threadId ?? id,
      resolved: false,
      createdAt: this.now(),
    };
    await this.c.comments.set(id, doc);
    return doc;
  }

  update(id: string, fn: (cur: StoredComment) => StoredComment) {
    return this.c.comments.update(id, (cur) => (cur ? fn(cur) : null));
  }

  /** Deletes one comment; deleting a thread root deletes every reply. Returns the removed ids. */
  async remove(comment: StoredComment): Promise<string[]> {
    if (comment.threadId !== comment.id) return (await this.c.comments.remove(comment.id)) ? [comment.id] : [];
    const out: string[] = [];
    for (const row of await this.c.comments.all({ threadId: comment.id })) if (await this.c.comments.remove(row.id)) out.push(row.id);
    return out;
  }

  /**
   * Threads of a note in creation order, `limit` per page, filtered by status. Replies are returned whole
   * with their thread (capped per thread by MAX_REPLIES_PER_THREAD at write time).
   */
  async threads(noteKey: string, opts: { status: "open" | "resolved" | "all"; limit: number; cursor?: string | null }): Promise<ThreadPage> {
    const rows = (await this.c.comments.all({ noteKey })).map((r) => r.value);
    const roots = rows.filter((x) => x.threadId === x.id).sort(byTimeAsc);
    const replies = new Map<string, StoredComment[]>();
    for (const x of rows) {
      if (x.threadId === x.id) continue;
      const list = replies.get(x.threadId) ?? [];
      list.push(x);
      replies.set(x.threadId, list);
    }
    const counts = { open: roots.filter((x) => !x.resolved).length, resolved: roots.filter((x) => x.resolved).length };
    const cur = decodeCursor(opts.cursor);
    const filtered = roots.filter((x) => (opts.status === "all" ? true : opts.status === "resolved" ? x.resolved : !x.resolved));
    const start = cur ? filtered.filter((x) => after(x, cur)) : filtered;
    const page = start.slice(0, opts.limit);
    const last = page[page.length - 1];
    return {
      threads: page.map((root) => ({ ...root, replies: (replies.get(root.id) ?? []).sort(byTimeAsc) })),
      nextCursor: start.length > page.length && last ? encodeCursor(last.createdAt, last.id) : null,
      counts,
    };
  }

  async replyCount(threadId: string) {
    return (await this.c.comments.all({ threadId })).length - 1;
  }

  // ---- mentions
  async addMention(m: Omit<MentionRecord, "id" | "createdAt">) {
    const id = randomUUID();
    const rec: MentionRecord = { ...m, id, createdAt: this.now() };
    await this.c.mentions.set(id, rec);
    return rec;
  }

  /** Newest first. */
  async mentionsFor(recipient: string, opts: { limit: number; cursor?: string | null; unreadOnly?: boolean }) {
    const rows = (await this.c.mentions.all({ recipient })).map((r) => r.value).filter((m) => !opts.unreadOnly || !m.readAt);
    rows.sort((a, b) => -byTimeAsc(a, b));
    const cur = decodeCursor(opts.cursor);
    const start = cur ? rows.filter((x) => before(x, cur)) : rows;
    return { items: start, unread: rows.filter((m) => !m.readAt).length };
  }

  async markMentionsRead(recipient: string, ids: string[] | "all"): Promise<number> {
    const t = this.now();
    const targets = ids === "all" ? (await this.c.mentions.all({ recipient })).map((r) => r.id) : ids;
    let n = 0;
    for (const id of targets) {
      await this.c.mentions.update(id, (cur) => {
        if (!cur || cur.recipient !== recipient || cur.readAt) return cur;
        n++;
        return { ...cur, readAt: t };
      });
    }
    return n;
  }

  /** Drops a deleted comment's notifications. */
  async removeMentionsFor(commentIds: string[]) {
    if (!commentIds.length) return;
    for (const row of await this.c.mentions.all({ commentId: { $in: commentIds } })) await this.c.mentions.remove(row.id);
  }

  // ---- activity
  async addActivity(a: Omit<ActivityRecord, "id" | "createdAt">) {
    const id = randomUUID();
    const rec: ActivityRecord = { ...a, id, createdAt: this.now() };
    await this.c.activity.set(id, rec);
    return rec;
  }

  async activity(filter: { noteKey: string } | { ownerEmail: string }, opts: { limit: number; cursor?: string | null }) {
    const rows = (await this.c.activity.all(filter)).map((r) => r.value);
    rows.sort((a, b) => -byTimeAsc(a, b));
    const cur = decodeCursor(opts.cursor);
    const start = cur ? rows.filter((x) => before(x, cur)) : rows;
    const page = start.slice(0, opts.limit);
    const last = page[page.length - 1];
    return { items: page, nextCursor: start.length > page.length && last ? encodeCursor(last.createdAt, last.id) : null };
  }

  // ---- read markers
  private readId = (email: string, noteKey: string) => `${email}\n${noteKey}`;
  async lastSeen(email: string, noteKey: string): Promise<number | null> {
    return (await this.c.reads.get(this.readId(email, noteKey)))?.lastSeenAt ?? null;
  }
  async markSeen(email: string, noteKey: string): Promise<number> {
    const t = this.now();
    await this.c.reads.set(this.readId(email, noteKey), { email, noteKey, lastSeenAt: t });
    return t;
  }
}
