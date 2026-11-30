// @vitest-environment node
import { describe, it, expect, afterEach, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileCollection, MemoryCollection, PgCollection, createCollectionFactory } from "../../server/persist";
import { createTestPostgres, type SqlClient } from "../../server/pg";
import { GrantStore, noteKey, roomOf, type ResourceDoc } from "../../server/grantStore";

type Doc = { n: number; tag?: string; list?: string[] };
const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "aura-persist-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

// Real Postgres (PGlite, in-process); each backend instance gets its own collection name.
let sql: SqlClient;
let colSeq = 0;
beforeAll(async () => { sql = await createTestPostgres(); }, 60_000);
afterAll(async () => { await sql?.close(); });

const backends: Array<[string, () => any]> = [
  ["memory", () => new MemoryCollection<Doc>()],
  ["file", () => new FileCollection<Doc>(tmp())],
  ["postgres(pglite)", () => new PgCollection<Doc>(sql, `c${++colSeq}`)],
];

describe.each(backends)("DocCollection: %s", { timeout: 30_000 }, (_n, make) => {
  it("get/set/remove and insertIfAbsent", async () => {
    const c = make();
    expect(await c.get("a")).toBeNull();
    await c.set("a", { n: 1 });
    expect(await c.get("a")).toEqual({ n: 1 });
    expect(await c.insertIfAbsent("a", { n: 2 })).toBe(false);
    expect(await c.insertIfAbsent("b", { n: 3 })).toBe(true);
    expect(await c.remove("a")).toBe(true);
    expect(await c.remove("a")).toBe(false);
  });
  it("only one of many concurrent inserts wins", async () => {
    const c = make();
    const r = await Promise.all(Array.from({ length: 12 }, (_, i) => c.insertIfAbsent("k", { n: i })));
    expect(r.filter(Boolean)).toHaveLength(1);
  });
  it("update is an atomic read-modify-write under contention", async () => {
    const c = make();
    await Promise.all(Array.from({ length: 40 }, () => c.update("ctr", (cur: Doc | null) => ({ n: (cur?.n ?? 0) + 1 }))));
    expect((await c.get("ctr"))!.n).toBe(40);
  });
  it("update returning null deletes", async () => {
    const c = make();
    await c.set("a", { n: 1 });
    expect(await c.update("a", () => null)).toBeNull();
    expect(await c.get("a")).toBeNull();
  });
  it("filters: equality, array-contains, $in", async () => {
    const c = make();
    await c.set("1", { n: 1, tag: "x", list: ["p", "q"] });
    await c.set("2", { n: 2, tag: "y", list: ["q"] });
    await c.set("3", { n: 3, tag: "z" });
    expect((await c.all({ tag: "x" })).map((r: any) => r.id)).toEqual(["1"]);
    expect((await c.all({ list: "q" })).map((r: any) => r.id).sort()).toEqual(["1", "2"]);
    expect((await c.all({ tag: { $in: ["y", "z"] } })).map((r: any) => r.id).sort()).toEqual(["2", "3"]);
    expect(await c.all()).toHaveLength(3);
  });
  it("rejects reserved keys", async () => {
    await expect(make().set("a", { n: 1, _v: 1 } as any)).rejects.toThrow(/reserved/);
  });
});

describe("FileCollection durability", () => {
  it("survives a new instance and fails loudly on a corrupt file", async () => {
    const dir = tmp();
    await new FileCollection<Doc>(dir).set("a", { n: 7 });
    const again = new FileCollection<Doc>(dir);
    expect(await again.get("a")).toEqual({ n: 7 });
    const f = fs.readdirSync(dir).find((x) => x.endsWith(".json"))!;
    fs.writeFileSync(path.join(dir, f), "{not json");
    await expect(again.get("a")).rejects.toThrow();
    await expect(again.all()).rejects.toThrow();
  });
  it("never lets an id escape the directory", async () => {
    const dir = tmp();
    const c = new FileCollection<Doc>(dir);
    await c.set("../../evil", { n: 1 });
    expect(fs.readdirSync(dir).every((x) => /^[0-9a-f]{64}\.json$/.test(x))).toBe(true);
  });
});

describe("createCollectionFactory", () => {
  it("uses Postgres when a client is provided and the file backend otherwise", async () => {
    const dir = tmp();
    let active = false;
    const col = createCollectionFactory({ dataDir: dir, pg: () => (active ? sql : null) })<Doc>("things");
    await col.set("a", { n: 1 });
    const inPg = async (id: string) =>
      (await sql.query("SELECT 1 FROM aura_docs WHERE collection = 'things' AND id = $1", [id])).rows.length > 0;
    expect(await inPg("a")).toBe(false);
    active = true;
    await col.set("b", { n: 2 });
    expect(await inPg("b")).toBe(true);
    expect(await col.get("a")).toBeNull(); // documented: switching backends does not migrate data
  });
});

describe("GrantStore persistence", () => {
  it("grants and ownership survive a restart (file backend)", async () => {
    const dir = tmp();
    const s1 = new GrantStore(new FileCollection<ResourceDoc>(dir));
    const key = await s1.registerNote("Ann@x.io", "n1", "General");
    expect(key).toBe(noteKey("ann@x.io", "n1"));
    await s1.addGrant("note", key, (await s1.getDoc("note", key))!, {
      id: "g1", resourceType: "note", resourceId: key, principal: { type: "user", email: "bob@x.io" }, role: "Viewer", createdBy: "ann@x.io", createdAt: 1,
    });
    const s2 = new GrantStore(new FileCollection<ResourceDoc>(dir));
    const chain = await s2.loadChain(roomOf(key));
    expect(chain!.map((n) => n.type)).toEqual(["folder", "note"]);
    expect((await s2.loadGrants(chain!)).map((g) => g.id)).toEqual(["g1"]);
    expect(await s2.loadChain("note:" + "0".repeat(40))).toBeNull();
    expect(await s2.loadChain("note:short")).toBeNull();
  });
});
