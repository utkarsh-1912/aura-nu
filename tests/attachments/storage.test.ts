// @vitest-environment node
import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { createAttachmentStorage, FileBlobBackend, PgBlobBackend, VercelBlobBackend } from "../../server/attachments/storage";
import { createTestPostgres, SCHEMA_VERSION } from "../../server/pg";

const read = async (s: Readable | null) => {
  if (!s) return null;
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(Buffer.from(c));
  return Buffer.concat(parts);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aura-att-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Postgres backend (chunked bytea)", () => {
  it("round-trips bytes across several chunks and deletes them", async () => {
    const sql = await createTestPostgres();
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(4);
    const b = new PgBlobBackend(() => sql, 1000);
    const data = Buffer.alloc(3500);
    for (let i = 0; i < data.length; i++) data[i] = i % 251;
    const ref = await b.put("att_x", data);
    expect(ref).toEqual({ backend: "postgres", key: "att_x" });
    const rows = await sql.query<{ n: number }>("SELECT count(*)::int AS n FROM aura_attachment_chunks WHERE id = $1", ["att_x"]);
    expect(rows.rows[0].n).toBe(4);
    expect(Buffer.compare((await read(await b.get("att_x")))!, data)).toBe(0);
    await b.delete("att_x");
    expect(await b.get("att_x")).toBeNull();
    await sql.close();
  });

  it("throws when Postgres is not connected", async () => {
    await expect(new PgBlobBackend(() => null).put("a", Buffer.from("x"))).rejects.toThrow(/not connected/);
  });
});

describe("file backend (dev)", () => {
  it("round-trips and rejects unsafe keys", async () => {
    const b = new FileBlobBackend(path.join(tmp, "files"));
    await b.put("att_1", Buffer.from("hello"));
    expect((await read(await b.get("att_1")))!.toString()).toBe("hello");
    await b.delete("att_1");
    expect(await b.get("att_1")).toBeNull();
    await expect(b.get("../../etc/passwd")).rejects.toThrow(/invalid/);
  });
});

describe("Vercel Blob backend (HTTP API via fetch)", () => {
  it("uploads as private with a random suffix, downloads with the token and deletes by URL", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const store = new Map<string, Uint8Array>();
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "PUT") {
        const blobUrl = "https://store.private.blob.vercel-storage.com/aura-attachments/att_1-xyz";
        store.set(blobUrl, new Uint8Array(init.body as Uint8Array));
        return new Response(JSON.stringify({ url: blobUrl, pathname: "aura-attachments/att_1-xyz" }), { status: 200 });
      }
      if (init?.method === "POST") {
        for (const u of JSON.parse(String(init.body)).urls) store.delete(u);
        return new Response("{}", { status: 200 });
      }
      const b = store.get(url);
      return b ? new Response(b as BodyInit, { status: 200 }) : new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    const b = new VercelBlobBackend({ token: "vercel_blob_rw_test", fetch: fakeFetch, apiUrl: "https://api.test/blob" });
    const ref = await b.put("att_1", Buffer.from("bytes!"), "image/png");
    expect(ref.backend).toBe("vercel-blob");
    const put = calls[0];
    expect(put.url).toBe("https://api.test/blob/?pathname=aura-attachments%2Fatt_1");
    const h = put.init!.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer vercel_blob_rw_test");
    expect(h["x-vercel-blob-access"]).toBe("private");
    expect(h["x-content-type"]).toBe("image/png");
    expect(h["x-add-random-suffix"]).toBe("1");
    expect((await read(await b.get(ref.key)))!.toString()).toBe("bytes!");
    expect((calls[1].init!.headers as Record<string, string>).authorization).toBe("Bearer vercel_blob_rw_test");
    await b.delete(ref.key);
    expect(calls[2].url).toBe("https://api.test/blob/delete");
    expect(await b.get(ref.key)).toBeNull();
  });

  it("surfaces upload failures", async () => {
    const b = new VercelBlobBackend({ token: "t", fetch: (async () => new Response("no", { status: 403 })) as unknown as typeof fetch });
    await expect(b.put("att_1", Buffer.from("x"), "image/png")).rejects.toThrow(/HTTP 403/);
  });
});

describe("createAttachmentStorage", () => {
  it("prefers Vercel Blob, then Postgres, then local files (never files in production)", async () => {
    expect(createAttachmentStorage({ env: { BLOB_READ_WRITE_TOKEN: "t" }, pg: () => null, dataDir: tmp }).writer().kind).toBe("vercel-blob");
    const fakeSql = {} as never;
    expect(createAttachmentStorage({ env: {}, pg: () => fakeSql, dataDir: tmp }).writer().kind).toBe("postgres");
    expect(createAttachmentStorage({ env: {}, pg: () => null, dataDir: tmp }).writer().kind).toBe("file");
    const prod = createAttachmentStorage({ env: {}, pg: () => null, dataDir: tmp, production: true });
    expect(() => prod.writer()).toThrow(/unavailable/);
    expect(prod.reader("file")).toBeNull();
  });
});
