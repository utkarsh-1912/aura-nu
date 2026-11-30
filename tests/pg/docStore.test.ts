import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createTestPostgres, type SqlClient } from "../../server/pg";
import { PgDocStore } from "../../server/collab/docStore";

let sql: SqlClient;
beforeAll(async () => { sql = await createTestPostgres(); }, 60_000);
afterAll(async () => { await sql?.close(); });

const u = (...b: number[]) => new Uint8Array(b);

describe("PgDocStore (real Postgres via PGlite)", () => {
  it("appends in order, isolates rooms and round-trips bytes", async () => {
    const st = new PgDocStore(sql);
    expect(await st.load("r1")).toEqual([]);
    await st.append("r1", u(1, 2, 3));
    await st.append("r1", u(0, 255));
    await st.append("r2", u(9));
    expect(await st.load("r1")).toEqual([u(1, 2, 3), u(0, 255)]);
    expect(await st.load("r2")).toEqual([u(9)]);
    expect((await st.load("r1"))[0]).toBeInstanceOf(Uint8Array);
  });

  it("parallel appends to one room get distinct seqs and none are lost", async () => {
    const st = new PgDocStore(sql);
    await Promise.all(Array.from({ length: 20 }, (_, i) => st.append("race", u(i))));
    const rows = await st.load("race");
    expect(rows).toHaveLength(20);
    expect(rows.map((r) => r[0]).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it("compact replaces the log with one snapshot; later appends follow it", async () => {
    const st = new PgDocStore(sql);
    const doc = new Y.Doc();
    const updates: Uint8Array[] = [];
    doc.on("update", (x: Uint8Array) => updates.push(x));
    doc.getText("t").insert(0, "hello");
    doc.getText("t").insert(5, " world");
    for (const x of updates) await st.append("y", x);
    expect(await st.load("y")).toHaveLength(2);

    await st.compact("y", Y.encodeStateAsUpdate(doc));
    const after = await st.load("y");
    expect(after).toHaveLength(1);
    await st.append("y", u(7));
    const final = await st.load("y");
    expect(final).toHaveLength(2);
    expect(final[1]).toEqual(u(7));

    const re = new Y.Doc();
    Y.applyUpdate(re, final[0]);
    expect(re.getText("t").toString()).toBe("hello world");
    expect(await st.load("r-other")).toEqual([]);
  });

  it("compact on an empty room stores just the snapshot", async () => {
    const st = new PgDocStore(sql);
    await st.compact("empty", u(4, 2));
    expect(await st.load("empty")).toEqual([u(4, 2)]);
  });
});
