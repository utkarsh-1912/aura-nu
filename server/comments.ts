import { Router, type Request, type Response } from "express";
import { roleCan, type ShareRole } from "../src/core/acl";
import { getUserEmail } from "./auth";
import type { AccessChecker } from "./collab/server";
import { GrantStore, KEY_RE, noteKey, roomOf, type ResourceDoc } from "./grantStore";
import {
  CommentStore, encodeCursor, type ActivityAction, type CollectionFactory, type CommentAnchor, type MentionRecord, type StoredComment,
} from "./commentStore";

/**
 * Threaded comments on notes.  Mount at /api/v2/comments AFTER the /api auth middleware.
 *
 * A note is addressed by `:ref`, which is either the caller's OWN note id (owners) or the note's grant key
 * (40 hex chars, what grantees see in /api/v2/shares/with-me). Authorisation comes from the grant store via
 * the same AccessChecker the collab socket uses:
 *   Owner      read, comment, resolve, delete any comment
 *   Editor     read, comment, resolve, edit/delete own comments
 *   Commenter  same as Editor for comments
 *   Viewer     read only
 *   anyone else / missing / deleted note: 404 (same answer, so keys cannot be probed)
 *
 *   GET    /note/:ref?status=open|resolved|all&limit=&cursor=   threads page + counts + caller's role
 *   POST   /note/:ref                  {body, anchor?, parentId?}   create a thread or a reply
 *   PATCH  /note/:ref/:commentId       {body}                       author only
 *   DELETE /note/:ref/:commentId                                    author or note owner (root deletes thread)
 *   POST   /note/:ref/:threadId/resolve {resolved: boolean}         resolve / reopen
 *   POST   /note/:ref/seen                                          stores the caller's read marker
 *   GET    /note/:ref/people                                        emails with access (for @mention suggestions)
 *   GET    /note/:ref/activity?limit=&cursor=                       comment activity on one note
 *   GET    /activity?limit=&cursor=                                 comment activity on notes the caller owns
 *   GET    /mentions?unread=1&limit=&cursor=                        caller's mention notifications
 *   POST   /mentions/read              {ids: string[]} | {all: true}
 */

export interface CommentsDeps {
  store: CommentStore;
  grants: GrantStore;
  /** platform.accessChecker (grant store backed, group aware). */
  access: AccessChecker;
  audit?: (email: string, action: string, resource: string, meta?: Record<string, unknown>) => void;
  log?: (msg: string, err: unknown) => void;
  now?: () => number;
}

export const MAX_BODY = 10_000;
export const MAX_QUOTE = 2_000;
export const MAX_COMMENTS_PER_NOTE = 5_000;
export const MAX_REPLIES_PER_THREAD = 500;
export const MAX_MENTIONS_PER_COMMENT = 20;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const norm = (e: string) => e.trim().toLowerCase();
const MENTION_RE = /(^|[\s(,;])@([A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;

/** Emails written as `@name@example.com` in a comment body, lower-cased and de-duplicated. */
export function parseMentions(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) out.add(norm(m[2]));
  return [...out];
}

export function parseLimit(v: unknown, def = DEFAULT_LIMIT): number {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1) return def;
  return Math.min(MAX_LIMIT, Math.floor(n));
}

/** Validates an anchor. undefined/null = note-level. Returns "invalid" for a malformed anchor. */
export function parseAnchor(v: unknown): CommentAnchor | null | "invalid" {
  if (v === undefined || v === null) return null;
  if (!isObj(v)) return "invalid";
  const { quote, offset, prefix, suffix } = v;
  if (typeof quote !== "string" || !quote.trim() || quote.length > MAX_QUOTE) return "invalid";
  const out: CommentAnchor = { quote };
  if (offset !== undefined) {
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 50_000_000) return "invalid";
    out.offset = offset;
  }
  for (const [k, s] of [["prefix", prefix], ["suffix", suffix]] as const) {
    if (s === undefined) continue;
    if (typeof s !== "string" || s.length > 64) return "invalid";
    out[k] = s;
  }
  return out;
}

const excerptOf = (body: string) => (body.length > 140 ? body.slice(0, 139) + "…" : body);

type Target = { key: string; doc: ResourceDoc; role: ShareRole };

export function createCommentsRouter(deps: CommentsDeps): Router {
  const r = Router();
  const { store, grants, access } = deps;
  const now = () => (deps.now ?? Date.now)();
  const log = deps.log ?? ((m, e) => console.error("comments:", m, e));

  r.use((req, res, next) => {
    if (!getUserEmail(req)) return void res.status(401).json({ error: "Authentication required" });
    next();
  });

  const fail = (res: Response, err: unknown, msg = "Comment operation failed") => {
    log(msg, err);
    res.status(500).json({ error: msg });
  };

  const roleOf = async (email: string, key: string): Promise<ShareRole | null> => {
    try {
      return await access.getRole(email, roomOf(key));
    } catch {
      return null; // fail closed
    }
  };

  /** Resolves `ref` (own note id or grant key) to a live note the caller can read. */
  async function resolve(caller: string, ref: string): Promise<Target | null> {
    if (typeof ref !== "string" || !ref || ref.length > 200) return null;
    let key = noteKey(caller, ref);
    let doc = await grants.getDoc("note", key);
    if ((!doc || doc.deleted) && KEY_RE.test(ref)) {
      key = ref;
      doc = await grants.getDoc("note", key);
    }
    if (!doc || doc.deleted || doc.kind !== "note") return null;
    const role = await roleOf(caller, key);
    return role ? { key, doc, role } : null;
  }

  async function need(req: Request, res: Response, cap: "read" | "comment"): Promise<Target | null> {
    const t = await resolve(getUserEmail(req), req.params.ref);
    if (!t) {
      res.status(404).json({ error: "Not found" });
      return null;
    }
    if (cap === "comment" && !roleCan(t.role, "comment")) {
      res.status(403).json({ error: "You can view this note but not comment on it" });
      return null;
    }
    return t;
  }

  const view = (c: StoredComment) => ({
    id: c.id, threadId: c.threadId, parentId: c.parentId, authorEmail: c.authorEmail, body: c.body, mentions: c.mentions,
    anchor: c.anchor, resolved: c.resolved, resolvedBy: c.resolvedBy ?? null, resolvedAt: c.resolvedAt ?? null,
    createdAt: c.createdAt, editedAt: c.editedAt ?? null,
  });

  const activity = (t: Target, actor: string, action: ActivityAction, c: StoredComment) =>
    store.addActivity({ noteKey: t.key, ownerEmail: t.doc.ownerEmail, actor, action, commentId: c.id, threadId: c.threadId, excerpt: excerptOf(c.body) })
      .catch((e) => log("activity write failed", e));

  /** Creates notifications for mentioned emails that can read the note (never the author). */
  async function notify(t: Target, author: string, c: StoredComment, emails: string[]) {
    const delivered: string[] = [];
    const ignored: string[] = [];
    for (const email of emails.slice(0, MAX_MENTIONS_PER_COMMENT)) {
      if (email === author) continue;
      if (!(await roleOf(email, t.key))) {
        ignored.push(email);
        continue;
      }
      delivered.push(email);
      await store.addMention({
        recipient: email, noteKey: t.key, ownerEmail: t.doc.ownerEmail,
        ...(email === t.doc.ownerEmail && t.doc.noteId ? { noteId: t.doc.noteId } : {}),
        ...(typeof t.doc.title === "string" ? { noteTitle: t.doc.title } : {}),
        commentId: c.id, threadId: c.threadId, by: author, excerpt: excerptOf(c.body),
      }).catch((e) => log("mention write failed", e));
    }
    ignored.push(...emails.slice(MAX_MENTIONS_PER_COMMENT));
    return { delivered, ignored };
  }

  const readBody = (req: Request, res: Response): string | null => {
    const body = isObj(req.body) ? req.body.body : undefined;
    if (typeof body !== "string" || !body.trim()) {
      res.status(400).json({ error: "body required" });
      return null;
    }
    if (body.length > MAX_BODY) {
      res.status(400).json({ error: `body may be at most ${MAX_BODY} characters` });
      return null;
    }
    return body.trim();
  };

  // ---- mentions (registered before /note/... for clarity; paths do not overlap)
  r.get("/mentions", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const limit = parseLimit(req.query.limit);
      const { items, unread } = await store.mentionsFor(caller, { limit, cursor: req.query.cursor as string | undefined, unreadOnly: req.query.unread === "1" });
      // Drop notifications on notes the caller can no longer read (revoked share, deleted note).
      const page: MentionRecord[] = [];
      const ok = new Map<string, boolean>();
      let more = false;
      for (const m of items) {
        if (!ok.has(m.noteKey)) {
          const doc = await grants.getDoc("note", m.noteKey);
          ok.set(m.noteKey, !!doc && !doc.deleted && !!(await roleOf(caller, m.noteKey)));
        }
        if (!ok.get(m.noteKey)) continue;
        if (page.length === limit) {
          more = true;
          break;
        }
        page.push(m);
      }
      const last = page[page.length - 1];
      res.json({
        items: page.map((m) => ({
          id: m.id, noteKey: m.noteKey, noteId: m.recipient === m.ownerEmail ? m.noteId ?? null : null, noteTitle: m.noteTitle ?? null,
          ownerEmail: m.ownerEmail, commentId: m.commentId, threadId: m.threadId, by: m.by, excerpt: m.excerpt,
          createdAt: m.createdAt, readAt: m.readAt ?? null,
        })),
        unread,
        nextCursor: more && last ? encodeCursor(last.createdAt, last.id) : null,
      });
    } catch (e) {
      fail(res, e, "Could not load mentions");
    }
  });

  r.post("/mentions/read", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const b = isObj(req.body) ? req.body : {};
      let ids: string[] | "all";
      if (b.all === true) ids = "all";
      else if (Array.isArray(b.ids) && b.ids.length <= 500 && b.ids.every((x) => typeof x === "string" && x.length <= 100)) ids = b.ids as string[];
      else return void res.status(400).json({ error: "ids (string[]) or all:true required" });
      const updated = await store.markMentionsRead(caller, ids);
      res.json({ updated });
    } catch (e) {
      fail(res, e);
    }
  });

  r.get("/activity", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const out = await store.activity({ ownerEmail: caller }, { limit: parseLimit(req.query.limit), cursor: req.query.cursor as string | undefined });
      res.json(out);
    } catch (e) {
      fail(res, e, "Could not load activity");
    }
  });

  // ---- one note
  r.get("/note/:ref", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const t = await need(req, res, "read");
      if (!t) return;
      const s = req.query.status;
      const status = s === "resolved" || s === "all" ? s : "open";
      const [page, lastSeenAt] = await Promise.all([
        store.threads(t.key, { status, limit: parseLimit(req.query.limit), cursor: req.query.cursor as string | undefined }),
        store.lastSeen(caller, t.key),
      ]);
      res.setHeader("Cache-Control", "private, no-store");
      res.json({
        noteKey: t.key,
        role: t.role,
        canComment: roleCan(t.role, "comment"),
        isOwner: t.role === "Owner",
        lastSeenAt,
        counts: page.counts,
        nextCursor: page.nextCursor,
        threads: page.threads.map((th) => ({ ...view(th), replies: th.replies.map(view) })),
      });
    } catch (e) {
      fail(res, e, "Could not load comments");
    }
  });

  r.post("/note/:ref/seen", async (req, res) => {
    try {
      const t = await need(req, res, "read");
      if (!t) return;
      res.json({ lastSeenAt: await store.markSeen(getUserEmail(req), t.key) });
    } catch (e) {
      fail(res, e);
    }
  });

  r.get("/note/:ref/people", async (req, res) => {
    try {
      const t = await need(req, res, "read");
      if (!t) return;
      const chain = grants.chainFor(t.key, t.doc);
      const candidates = new Set<string>([t.doc.ownerEmail]);
      for (const g of await grants.loadGrants(chain)) {
        if (g.principal.type === "user" && g.effect !== "deny") candidates.add(norm(g.principal.email));
      }
      const people: Array<{ email: string; role: ShareRole }> = [];
      for (const email of candidates) {
        const role = await roleOf(email, t.key);
        if (role) people.push({ email, role });
      }
      people.sort((a, b) => a.email.localeCompare(b.email));
      res.json({ people });
    } catch (e) {
      fail(res, e);
    }
  });

  r.get("/note/:ref/activity", async (req, res) => {
    try {
      const t = await need(req, res, "read");
      if (!t) return;
      res.json(await store.activity({ noteKey: t.key }, { limit: parseLimit(req.query.limit), cursor: req.query.cursor as string | undefined }));
    } catch (e) {
      fail(res, e, "Could not load activity");
    }
  });

  r.post("/note/:ref", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const t = await need(req, res, "comment");
      if (!t) return;
      const body = readBody(req, res);
      if (body === null) return;
      const b = req.body as Record<string, unknown>;
      let threadId: string | undefined;
      let anchor: CommentAnchor | null = null;
      if (b.parentId !== undefined && b.parentId !== null) {
        if (typeof b.parentId !== "string") return void res.status(400).json({ error: "parentId must be a string" });
        const parent = await store.get(b.parentId);
        if (!parent || parent.noteKey !== t.key) return void res.status(404).json({ error: "Thread not found" });
        threadId = parent.threadId; // replies to replies join the same thread
        if ((await store.replyCount(threadId)) >= MAX_REPLIES_PER_THREAD) return void res.status(409).json({ error: "This thread has reached its reply limit" });
        if (b.anchor !== undefined && b.anchor !== null) return void res.status(400).json({ error: "Replies cannot carry an anchor" });
      } else {
        const a = parseAnchor(b.anchor);
        if (a === "invalid") return void res.status(400).json({ error: "anchor must be {quote, offset?, prefix?, suffix?}" });
        anchor = a;
      }
      if ((await store.countForNote(t.key)) >= MAX_COMMENTS_PER_NOTE) return void res.status(409).json({ error: "This note has reached its comment limit" });
      const requested = parseMentions(body);
      const c = await store.create({
        noteKey: t.key, ownerEmail: t.doc.ownerEmail, threadId, parentId: threadId ?? null, authorEmail: caller, body, mentions: [], anchor,
      });
      const { delivered, ignored } = await notify(t, caller, c, requested);
      const saved = delivered.length ? (await store.update(c.id, (cur) => ({ ...cur, mentions: delivered }))) ?? c : c;
      if (threadId) {
        // A reply to a resolved thread reopens it, so the new message is not hidden.
        await store.update(threadId, (root) => (root.resolved ? { ...root, resolved: false, resolvedBy: undefined, resolvedAt: undefined } : root));
      }
      void activity(t, caller, threadId ? "comment.replied" : "comment.created", saved);
      deps.audit?.(caller, threadId ? "comment.reply" : "comment.create", `note:${t.key}`, { mentions: delivered.length });
      res.status(201).json({ comment: view(saved), mentions: { delivered, ignored } });
    } catch (e) {
      fail(res, e, "Could not save the comment");
    }
  });

  const loadOwn = async (t: Target, id: string, res: Response): Promise<StoredComment | null> => {
    const c = typeof id === "string" && id.length <= 100 ? await store.get(id) : null;
    if (!c || c.noteKey !== t.key) {
      res.status(404).json({ error: "Comment not found" });
      return null;
    }
    return c;
  };

  r.patch("/note/:ref/:commentId", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const t = await need(req, res, "comment");
      if (!t) return;
      const c = await loadOwn(t, req.params.commentId, res);
      if (!c) return;
      if (c.authorEmail !== caller) return void res.status(403).json({ error: "Only the author can edit a comment" });
      const body = readBody(req, res);
      if (body === null) return;
      const requested = parseMentions(body).filter((e) => !c.mentions.includes(e));
      const updated = await store.update(c.id, (cur) => ({ ...cur, body, editedAt: now() }));
      if (!updated) return void res.status(404).json({ error: "Comment not found" });
      const { delivered, ignored } = await notify(t, caller, updated, requested);
      const saved = delivered.length ? (await store.update(c.id, (cur) => ({ ...cur, mentions: [...cur.mentions, ...delivered] }))) ?? updated : updated;
      void activity(t, caller, "comment.edited", saved);
      res.json({ comment: view(saved), mentions: { delivered, ignored } });
    } catch (e) {
      fail(res, e, "Could not edit the comment");
    }
  });

  r.delete("/note/:ref/:commentId", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const t = await need(req, res, "read");
      if (!t) return;
      const c = await loadOwn(t, req.params.commentId, res);
      if (!c) return;
      const ownerDeleting = t.role === "Owner";
      const authorDeleting = c.authorEmail === caller && roleCan(t.role, "comment");
      if (!ownerDeleting && !authorDeleting) return void res.status(403).json({ error: "Only the author or the note owner can delete a comment" });
      const removedIds = await store.remove(c);
      const removed = removedIds.length;
      await store.removeMentionsFor(removedIds);
      void activity(t, caller, "comment.deleted", c);
      deps.audit?.(caller, "comment.delete", `note:${t.key}`, { removed, byOwner: ownerDeleting && c.authorEmail !== caller });
      res.status(204).end();
    } catch (e) {
      fail(res, e, "Could not delete the comment");
    }
  });

  r.post("/note/:ref/:threadId/resolve", async (req, res) => {
    try {
      const caller = getUserEmail(req);
      const t = await need(req, res, "comment");
      if (!t) return;
      const root = await loadOwn(t, req.params.threadId, res);
      if (!root) return;
      if (root.threadId !== root.id) return void res.status(400).json({ error: "Resolve the thread, not a reply" });
      const resolved = isObj(req.body) ? req.body.resolved : undefined;
      if (typeof resolved !== "boolean") return void res.status(400).json({ error: "resolved (boolean) required" });
      const at = now();
      const saved = await store.update(root.id, (cur) =>
        resolved ? { ...cur, resolved: true, resolvedBy: caller, resolvedAt: at } : { ...cur, resolved: false, resolvedBy: undefined, resolvedAt: undefined },
      );
      if (!saved) return void res.status(404).json({ error: "Comment not found" });
      if (resolved !== root.resolved) void activity(t, caller, resolved ? "thread.resolved" : "thread.reopened", saved);
      res.json({ comment: view(saved) });
    } catch (e) {
      fail(res, e);
    }
  });

  return r;
}

/** Convenience for the composition root: store + router from a collection factory. */
export function createCommentStore(collection: CollectionFactory, now?: () => number) {
  return CommentStore.fromFactory(collection, now);
}
