// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { bearer, makeHarness, note } from "../server/harness";
import { noteKey } from "../../server/grantStore";
import { createCommentsRouter, createCommentStore, parseAnchor, parseMentions } from "../../server/comments";
import { CommentStore } from "../../server/commentStore";
import { PgCollection, createCollectionFactory } from "../../server/persist";
import { createTestPostgres } from "../../server/pg";

type H = Awaited<ReturnType<typeof makeHarness>>;
let h: H;
let t0 = Date.parse("2026-06-01T00:00:00Z");
const clock = () => t0++;

const OWNER = "ann@x.io";
const EDITOR = "ed@x.io";
const COMMENTER = "cam@x.io";
const VIEWER = "vic@x.io";
const STRANGER = "eve@x.io";
let KEY = "";

const call = async (method: "get" | "post" | "patch" | "delete", email: string, url: string, body?: unknown) => {
  const r = request(h.app)[method](`/api/v2/comments${url}`).set(await bearer(email));
  return body === undefined ? r : r.send(body as object);
};
const grant = async (email: string, role: string) =>
  request(h.app).post(`/api/v2/shares/note/n1/grants`).set(await bearer(OWNER)).send({ principal: { type: "user", email }, role });

beforeEach(async () => {
  t0 = Date.parse("2026-06-01T00:00:00Z");
  h = await makeHarness({ now: () => t0 });
  const store = createCommentStore(createCollectionFactory({ dataDir: "unused", memory: true }), clock);
  h.app.use("/api/v2/comments", createCommentsRouter({ store, grants: h.platform.grants, access: h.platform.accessChecker, now: clock, log: () => undefined }));
  expect((await request(h.app).put("/api/v2/notes/n1").set(await bearer(OWNER)).send({ baseRev: null, note: note("n1", { title: "Plan" }) })).status).toBe(200);
  KEY = noteKey(OWNER, "n1");
  expect((await grant(EDITOR, "Editor")).status).toBe(201);
  expect((await grant(COMMENTER, "Commenter")).status).toBe(201);
  expect((await grant(VIEWER, "Viewer")).status).toBe(201);
});

describe("authorisation matrix", () => {
  it("owner addresses by note id, grantees by key; strangers get 404", async () => {
    expect((await call("get", OWNER, "/note/n1")).status).toBe(200);
    for (const who of [EDITOR, COMMENTER, VIEWER]) {
      const r = await call("get", who, `/note/${KEY}`);
      expect(r.status).toBe(200);
      expect(r.body.noteKey).toBe(KEY);
    }
    expect((await call("get", STRANGER, `/note/${KEY}`)).status).toBe(404);
    expect((await call("get", STRANGER, "/note/n1")).status).toBe(404); // their own n1 does not exist
    expect((await call("post", STRANGER, `/note/${KEY}`, { body: "hi" })).status).toBe(404);
  });

  it("owner, editor and commenter can comment; viewer cannot", async () => {
    expect((await call("post", OWNER, "/note/n1", { body: "owner" })).status).toBe(201);
    expect((await call("post", EDITOR, `/note/${KEY}`, { body: "editor" })).status).toBe(201);
    expect((await call("post", COMMENTER, `/note/${KEY}`, { body: "commenter" })).status).toBe(201);
    const v = await call("post", VIEWER, `/note/${KEY}`, { body: "viewer" });
    expect(v.status).toBe(403);
    const list = await call("get", VIEWER, `/note/${KEY}`);
    expect(list.body.canComment).toBe(false);
    expect(list.body.threads.map((x: any) => x.body)).toEqual(["owner", "editor", "commenter"]);
  });

  it("only the author edits; author or owner deletes; viewer cannot resolve", async () => {
    const c = (await call("post", COMMENTER, `/note/${KEY}`, { body: "draft" })).body.comment;
    expect((await call("patch", EDITOR, `/note/${KEY}/${c.id}`, { body: "hijack" })).status).toBe(403);
    expect((await call("patch", OWNER, `/note/n1/${c.id}`, { body: "hijack" })).status).toBe(403);
    const ed = await call("patch", COMMENTER, `/note/${KEY}/${c.id}`, { body: "final" });
    expect(ed.status).toBe(200);
    expect(ed.body.comment.body).toBe("final");
    expect(ed.body.comment.editedAt).not.toBeNull();

    expect((await call("post", VIEWER, `/note/${KEY}/${c.id}/resolve`, { resolved: true })).status).toBe(403);
    expect((await call("delete", EDITOR, `/note/${KEY}/${c.id}`)).status).toBe(403);
    expect((await call("delete", VIEWER, `/note/${KEY}/${c.id}`)).status).toBe(403);
    expect((await call("delete", OWNER, `/note/n1/${c.id}`)).status).toBe(204);

    const mine = (await call("post", EDITOR, `/note/${KEY}`, { body: "mine" })).body.comment;
    expect((await call("delete", EDITOR, `/note/${KEY}/${mine.id}`)).status).toBe(204);
    expect((await call("get", OWNER, "/note/n1")).body.threads).toHaveLength(0);
  });

  it("a revoked grantee loses access; comments on another note cannot be addressed", async () => {
    const c = (await call("post", EDITOR, `/note/${KEY}`, { body: "x" })).body.comment;
    const grants = (await request(h.app).get("/api/v2/shares/note/n1/grants").set(await bearer(OWNER))).body.grants;
    const g = grants.find((x: any) => x.principal.email === EDITOR);
    expect((await request(h.app).delete(`/api/v2/shares/note/n1/grants/${g.id}`).set(await bearer(OWNER))).status).toBe(204);
    expect((await call("get", EDITOR, `/note/${KEY}`)).status).toBe(404);
    expect((await call("patch", EDITOR, `/note/${KEY}/${c.id}`, { body: "y" })).status).toBe(404);

    await request(h.app).put("/api/v2/notes/n2").set(await bearer(OWNER)).send({ baseRev: null, note: note("n2") });
    expect((await call("delete", OWNER, `/note/n2/${c.id}`)).status).toBe(404);
  });
});

describe("threads, resolve, anchors", () => {
  it("replies join the thread, resolve hides it from the open filter, a reply reopens it", async () => {
    const root = (await call("post", OWNER, "/note/n1", { body: "Is this right?", anchor: { quote: "body", offset: 0 } })).body.comment;
    expect(root.anchor).toEqual({ quote: "body", offset: 0 });
    const reply = (await call("post", COMMENTER, `/note/${KEY}`, { body: "Yes", parentId: root.id })).body.comment;
    const nested = (await call("post", EDITOR, `/note/${KEY}`, { body: "Agreed", parentId: reply.id })).body.comment;
    expect(nested.threadId).toBe(root.id);
    expect((await call("post", EDITOR, `/note/${KEY}`, { body: "x", parentId: reply.id, anchor: { quote: "b" } })).status).toBe(400);

    expect((await call("post", EDITOR, `/note/${KEY}/${reply.id}/resolve`, { resolved: true })).status).toBe(400);
    const res = await call("post", EDITOR, `/note/${KEY}/${root.id}/resolve`, { resolved: true });
    expect(res.body.comment.resolved).toBe(true);
    expect(res.body.comment.resolvedBy).toBe(EDITOR);
    let open = await call("get", OWNER, "/note/n1");
    expect(open.body.threads).toHaveLength(0);
    expect(open.body.counts).toEqual({ open: 0, resolved: 1 });
    const all = await call("get", OWNER, "/note/n1?status=all");
    expect(all.body.threads[0].replies.map((x: any) => x.body)).toEqual(["Yes", "Agreed"]);

    await call("post", COMMENTER, `/note/${KEY}`, { body: "One more", parentId: root.id });
    open = await call("get", OWNER, "/note/n1");
    expect(open.body.counts).toEqual({ open: 1, resolved: 0 });
  });

  it("rejects malformed anchors and treats a missing anchor as note-level", async () => {
    expect((await call("post", OWNER, "/note/n1", { body: "x", anchor: { quote: "" } })).status).toBe(400);
    expect((await call("post", OWNER, "/note/n1", { body: "x", anchor: { quote: "a", offset: -1 } })).status).toBe(400);
    expect((await call("post", OWNER, "/note/n1", { body: "x", anchor: "body" })).status).toBe(400);
    const c = (await call("post", OWNER, "/note/n1", { body: "note-level" })).body.comment;
    expect(c.anchor).toBeNull();
    expect(parseAnchor({ quote: "q", prefix: "p".repeat(65) })).toBe("invalid");
    expect(parseAnchor(undefined)).toBeNull();
  });

  it("deleting a root deletes the whole thread", async () => {
    const root = (await call("post", OWNER, "/note/n1", { body: "root" })).body.comment;
    await call("post", EDITOR, `/note/${KEY}`, { body: "r1", parentId: root.id });
    expect((await call("delete", OWNER, `/note/n1/${root.id}`)).status).toBe(204);
    expect((await call("get", OWNER, "/note/n1?status=all")).body.counts).toEqual({ open: 0, resolved: 0 });
  });

  it("validates bodies", async () => {
    expect((await call("post", OWNER, "/note/n1", { body: "   " })).status).toBe(400);
    expect((await call("post", OWNER, "/note/n1", { body: "x".repeat(10_001) })).status).toBe(400);
  });
});

describe("mentions", () => {
  it("parses @email mentions", () => {
    expect(parseMentions("hey @Vic@X.io and @ed@x.io, also mail@x.io (no @) @vic@x.io")).toEqual(["vic@x.io", "ed@x.io"]);
  });

  it("notifies only users with access; strangers are reported as ignored", async () => {
    const r = await call("post", OWNER, "/note/n1", { body: `@${VIEWER} @${STRANGER} @${OWNER} please check` });
    expect(r.status).toBe(201);
    expect(r.body.mentions).toEqual({ delivered: [VIEWER], ignored: [STRANGER] });
    expect(r.body.comment.mentions).toEqual([VIEWER]);

    const v = await call("get", VIEWER, "/mentions");
    expect(v.body.unread).toBe(1);
    expect(v.body.items[0]).toMatchObject({ noteKey: KEY, noteId: null, by: OWNER, noteTitle: "Plan" });
    expect((await call("get", STRANGER, "/mentions")).body.items).toHaveLength(0);
    expect((await call("get", OWNER, "/mentions")).body.items).toHaveLength(0); // never notify yourself

    expect((await call("post", VIEWER, "/mentions/read", { ids: [v.body.items[0].id] })).body.updated).toBe(1);
    expect((await call("get", VIEWER, "/mentions?unread=1")).body.items).toHaveLength(0);
  });

  it("the owner's mention carries the note id; edits notify only newly added people", async () => {
    const c = (await call("post", EDITOR, `/note/${KEY}`, { body: `@${OWNER}` })).body.comment;
    expect((await call("get", OWNER, "/mentions")).body.items[0].noteId).toBe("n1");
    const e = await call("patch", EDITOR, `/note/${KEY}/${c.id}`, { body: `@${OWNER} @${COMMENTER}` });
    expect(e.body.mentions.delivered).toEqual([COMMENTER]);
    expect((await call("get", OWNER, "/mentions")).body.items).toHaveLength(1);
  });

  it("people lists everyone with access, for suggestions", async () => {
    const r = await call("get", COMMENTER, `/note/${KEY}/people`);
    expect(r.body.people.map((p: any) => p.email)).toEqual([OWNER, COMMENTER, EDITOR, VIEWER].sort());
    expect(r.body.people.find((p: any) => p.email === OWNER).role).toBe("Owner");
  });

  it("drops notifications once access is revoked", async () => {
    await call("post", OWNER, "/note/n1", { body: `@${VIEWER}` });
    const grants = (await request(h.app).get("/api/v2/shares/note/n1/grants").set(await bearer(OWNER))).body.grants;
    const g = grants.find((x: any) => x.principal.email === VIEWER);
    await request(h.app).delete(`/api/v2/shares/note/n1/grants/${g.id}`).set(await bearer(OWNER));
    expect((await call("get", VIEWER, "/mentions")).body.items).toHaveLength(0);
  });
});

describe("pagination, activity, read markers", () => {
  it("pages threads with a cursor in creation order", async () => {
    for (let i = 0; i < 7; i++) await call("post", OWNER, "/note/n1", { body: `c${i}` });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r: any = await call("get", OWNER, `/note/n1?limit=3${cursor ? `&cursor=${cursor}` : ""}`);
      seen.push(...r.body.threads.map((x: any) => x.body));
      cursor = r.body.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "c6"]);
  });

  it("records one activity entry per action, visible on the note and in the owner's feed", async () => {
    const c = (await call("post", EDITOR, `/note/${KEY}`, { body: "hello" })).body.comment;
    await call("post", OWNER, "/note/n1", { body: "re", parentId: c.id });
    await call("post", OWNER, `/note/n1/${c.id}/resolve`, { resolved: true });
    await new Promise((r) => setTimeout(r, 10));
    const a = await call("get", VIEWER, `/note/${KEY}/activity`);
    expect(a.body.items.map((x: any) => x.action)).toEqual(["thread.resolved", "comment.replied", "comment.created"]);
    const feed = await call("get", OWNER, "/activity?limit=2");
    expect(feed.body.items).toHaveLength(2);
    expect(feed.body.nextCursor).toBeTruthy();
    expect((await call("get", EDITOR, "/activity")).body.items).toHaveLength(0); // not the owner
  });

  it("stores a per-user read marker", async () => {
    expect((await call("get", VIEWER, `/note/${KEY}`)).body.lastSeenAt).toBeNull();
    const s = await call("post", VIEWER, `/note/${KEY}/seen`);
    expect((await call("get", VIEWER, `/note/${KEY}`)).body.lastSeenAt).toBe(s.body.lastSeenAt);
    expect((await call("get", OWNER, "/note/n1")).body.lastSeenAt).toBeNull();
  });
});

describe("Postgres persistence", () => {
  it("stores threads, mentions and activity in aura_docs", async () => {
    const sql = await createTestPostgres();
    try {
      const store = CommentStore.fromFactory((name) => new PgCollection(sql, name), clock);
      const root = await store.create({ noteKey: "k", ownerEmail: "a@x.io", parentId: null, authorEmail: "a@x.io", body: "hi", mentions: [], anchor: { quote: "q", offset: 3 } });
      await store.create({ noteKey: "k", ownerEmail: "a@x.io", threadId: root.id, parentId: root.id, authorEmail: "b@x.io", body: "re", mentions: [], anchor: null });
      await store.update(root.id, (c) => ({ ...c, resolved: true }));
      const page = await store.threads("k", { status: "all", limit: 10 });
      expect(page.counts).toEqual({ open: 0, resolved: 1 });
      expect(page.threads[0].anchor).toEqual({ quote: "q", offset: 3 });
      expect(page.threads[0].replies.map((x) => x.body)).toEqual(["re"]);
      await store.addMention({ recipient: "b@x.io", noteKey: "k", ownerEmail: "a@x.io", commentId: root.id, threadId: root.id, by: "a@x.io", excerpt: "hi" });
      expect((await store.mentionsFor("b@x.io", { limit: 10 })).unread).toBe(1);
      expect(await store.markMentionsRead("b@x.io", "all")).toBe(1);
      expect((await store.remove(root)).length).toBe(2);
      await store.removeMentionsFor([root.id]);
      expect((await store.mentionsFor("b@x.io", { limit: 10 })).items).toHaveLength(0);
    } finally {
      await sql.close();
    }
  });
});
