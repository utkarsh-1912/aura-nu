import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestPostgres, migrate, type SqlClient } from "../../server/pg";
import { PgCollection } from "../../server/persist";

let sql: SqlClient;
beforeAll(async () => { sql = await createTestPostgres(); }, 60_000);
afterAll(async () => { await sql?.close(); });

describe("PgCollection (real Postgres via PGlite)", () => {
  it("migrations are idempotent", async () => {
    await migrate(sql);
    await migrate(sql);
    const r = await sql.query("SELECT count(*)::int AS n FROM aura_schema");
    expect(r.rows[0].n).toBe(1);
  });

  it("get / set / insertIfAbsent / remove", async () => {
    const c = new PgCollection<{ a: number; tags?: string[] }>(sql, "t1");
    expect(await c.get("x")).toBeNull();
    expect(await c.insertIfAbsent("x", { a: 1 })).toBe(true);
    expect(await c.insertIfAbsent("x", { a: 2 })).toBe(false);
    expect(await c.get("x")).toEqual({ a: 1 });
    await c.set("x", { a: 3 });
    expect(await c.get("x")).toEqual({ a: 3 });
    expect(await c.remove("x")).toBe(true);
    expect(await c.remove("x")).toBe(false);
  });

  it("collections are isolated by name", async () => {
    await new PgCollection(sql, "iso-a").set("k", { v: 1 });
    expect(await new PgCollection(sql, "iso-b").get("k")).toBeNull();
  });

  it("filters: equality, array membership and $in", async () => {
    const c = new PgCollection<{ orgId: string; grantees?: string[]; kind?: string }>(sql, "t2");
    await c.set("1", { orgId: "o1", grantees: ["a@x.io", "b@x.io"], kind: "user" });
    await c.set("2", { orgId: "o1", grantees: ["c@x.io"], kind: "link" });
    await c.set("3", { orgId: "o2", grantees: [], kind: "user" });
    expect((await c.all({ orgId: "o1" })).map((r) => r.id)).toEqual(["1", "2"]);
    expect((await c.all({ grantees: "b@x.io" })).map((r) => r.id)).toEqual(["1"]);
    expect((await c.all({ orgId: "o1", kind: "link" })).map((r) => r.id)).toEqual(["2"]);
    expect((await c.all({ orgId: { $in: ["o2", "zz"] } })).map((r) => r.id)).toEqual(["3"]);
    expect((await c.all({ grantees: { $in: ["c@x.io", "a@x.io"] } })).map((r) => r.id)).toEqual(["1", "2"]);
    expect(await c.all({ orgId: { $in: [] } })).toEqual([]);
    expect(await c.all()).toHaveLength(3);
  });

  it("update is an atomic read-modify-write, including create and delete", async () => {
    const c = new PgCollection<{ n: number }>(sql, "t3");
    await Promise.all(Array.from({ length: 10 }, () => c.update("ctr", (cur) => ({ n: (cur?.n ?? 0) + 1 }))));
    expect(await c.get("ctr")).toEqual({ n: 10 });
    expect(await c.update("ctr", () => null)).toBeNull();
    expect(await c.get("ctr")).toBeNull();
  });

  it("rejects reserved keys", async () => {
    const c = new PgCollection<any>(sql, "t4");
    await expect(c.set("x", { _id: 1 })).rejects.toThrow(/reserved/);
  });
});
