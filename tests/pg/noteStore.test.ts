import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestPostgres, type SqlClient } from "../../server/pg";
import { createPgNoteStore, type NoteStore } from "../../server/noteStore";
import type { NoteInput } from "../../src/core/sync";

const note = (id: string, extra: Partial<NoteInput> = {}): NoteInput =>
  ({ id, title: `T ${id}`, content: `C ${id}`, ...extra }) as NoteInput;

let sql: SqlClient;
let s: NoteStore;
beforeAll(async () => { sql = await createTestPostgres(); }, 60_000);
afterAll(async () => { await sql?.close(); });
beforeEach(async () => {
  await sql.query("TRUNCATE aura_notes, aura_note_counters");
  s = createPgNoteStore(sql);
});

describe("createPgNoteStore (real Postgres via PGlite)", () => {
  it("round-trips note fields and returns the current note on conflict", async () => {
    const c = await s.put("u@x.io", note("a", { title: "Hello" }), null);
    expect(c).toMatchObject({ status: "ok", note: { id: "a", title: "Hello", content: "C a", rev: 1, seq: 1, deleted: false } });
    const stale = await s.put("u@x.io", note("a", { title: "x" }), 7);
    expect(stale).toMatchObject({ status: "conflict", current: { id: "a", title: "Hello", rev: 1 } });
    const missing = await s.put("u@x.io", note("nope"), 3);
    expect(missing).toEqual({ status: "conflict", current: null });
    const rmMissing = await s.remove("u@x.io", "nope", null);
    expect(rmMissing.status).toBe("ok"); // tombstone for an unknown id is a create, like the memory store
  });

  it("conflicts do not consume a seq", async () => {
    await s.put("u@x.io", note("a"), null);
    await s.put("u@x.io", note("a"), null); // conflict
    await s.put("u@x.io", note("a"), 5); // conflict
    const r = await s.put("u@x.io", note("b"), null);
    expect(r.status === "ok" && r.note.seq).toBe(2);
  });

  it("20 parallel puts produce strictly increasing distinct seqs, visible in order", async () => {
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => s.put("p@x.io", note(`n${i}`), null)));
    const seqs = rs.map((r) => (r.status === "ok" ? r.note.seq : -1));
    expect(new Set(seqs).size).toBe(20);
    expect([...seqs].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const feed = await s.changes("p@x.io", 0, 100);
    expect(feed.notes.map((n) => n.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(feed.hasMore).toBe(false);
    expect(feed.cursor).toBe(20);
  });

  it("parallel updates to one note: exactly one wins per baseRev", async () => {
    await s.put("u@x.io", note("a"), null);
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => s.put("u@x.io", note("a", { title: `v${i}` }), 1)));
    expect(rs.filter((r) => r.status === "ok")).toHaveLength(1);
    const feed = await s.changes("u@x.io", 0, 10);
    expect(feed.notes).toHaveLength(1);
    expect(feed.notes[0].rev).toBe(2);
  });

  it("paginates with cursor/hasMore and moves updated notes to the end of the feed", async () => {
    for (let i = 0; i < 5; i++) await s.put("u@x.io", note(`n${i}`), null);
    await s.put("u@x.io", note("n0", { title: "again" }), 1);
    const p1 = await s.changes("u@x.io", 0, 3);
    expect(p1.notes.map((n) => n.id)).toEqual(["n1", "n2", "n3"]);
    expect(p1).toMatchObject({ cursor: 4, hasMore: true });
    const p2 = await s.changes("u@x.io", p1.cursor, 3);
    expect(p2.notes.map((n) => n.id)).toEqual(["n4", "n0"]);
    expect(p2).toMatchObject({ cursor: 6, hasMore: false });
    const p3 = await s.changes("u@x.io", p2.cursor, 3);
    expect(p3).toEqual({ notes: [], cursor: 6, hasMore: false });
  });

  it("per-user counters are independent", async () => {
    await s.put("a@x.io", note("x"), null);
    await s.put("a@x.io", note("y"), null);
    const b = await s.put("b@x.io", note("x"), null);
    expect(b.status === "ok" && b.note.seq).toBe(1);
    expect((await s.changes("b@x.io", 0, 10)).notes).toHaveLength(1);
  });
});
