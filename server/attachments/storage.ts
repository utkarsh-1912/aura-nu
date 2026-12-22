/**
 * Byte storage for attachments. Three backends behind one interface; metadata lives elsewhere (router's DocCollection).
 *
 *  - Vercel Blob (when BLOB_READ_WRITE_TOKEN is set): its HTTP API via fetch, no SDK. Blobs are stored with
 *    `private` access and a random suffix; the blob URL never leaves the server (downloads are proxied after the
 *    authorisation check). API base and version are configurable because the API is versioned by header.
 *  - Postgres: chunked bytea rows in `aura_attachment_chunks` (server/pg.ts SCHEMA v4). Chunks are read one at a
 *    time while streaming, so a download never holds the whole file in memory.
 *  - Local files (dev only): `<dataDir>/attachments/<id>.bin`.
 *
 * Every backend stores immutable content: an id is written once and only ever read or deleted.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { SqlClient } from "../pg";

export type BackendKind = "vercel-blob" | "postgres" | "file" | "memory";

export interface StoredRef {
  backend: BackendKind;
  /** Backend locator: blob URL (Vercel), attachment id (Postgres / file / memory). */
  key: string;
}

export interface BlobBackend {
  readonly kind: BackendKind;
  put(id: string, bytes: Buffer, contentType: string): Promise<StoredRef>;
  /** Readable stream of the bytes, or null when they are gone. */
  get(key: string): Promise<Readable | null>;
  delete(key: string): Promise<void>;
}

export interface AttachmentStorage {
  /** Backend new uploads go to (throws when none is available, e.g. production without Postgres or Blob). */
  writer(): BlobBackend;
  /** Backend an existing ref was written to, or null when that backend is not configured any more. */
  reader(kind: BackendKind): BlobBackend | null;
}

// ── Vercel Blob ────────────────────────────────────────────────────────────────────────────────────

export interface VercelBlobOptions {
  token: string;
  /** API base. Default https://vercel.com/api/blob (env VERCEL_BLOB_API_URL overrides, as in the SDK). */
  apiUrl?: string;
  /** Value of the x-api-version header. Default "11". */
  apiVersion?: string;
  /** Path prefix inside the store. Default "aura-attachments". */
  prefix?: string;
  fetch?: typeof fetch;
}

export class VercelBlobBackend implements BlobBackend {
  readonly kind = "vercel-blob" as const;
  private api: string;
  private f: typeof fetch;
  constructor(private o: VercelBlobOptions) {
    this.api = (o.apiUrl ?? "https://vercel.com/api/blob").replace(/\/+$/, "");
    this.f = o.fetch ?? fetch;
  }
  private headers(extra: Record<string, string> = {}) {
    return { authorization: `Bearer ${this.o.token}`, "x-api-version": this.o.apiVersion ?? "11", ...extra };
  }
  async put(id: string, bytes: Buffer, contentType: string): Promise<StoredRef> {
    const pathname = `${this.o.prefix ?? "aura-attachments"}/${id}`;
    const res = await this.f(`${this.api}/?pathname=${encodeURIComponent(pathname)}`, {
      method: "PUT",
      headers: this.headers({
        "x-content-type": contentType,
        "x-add-random-suffix": "1",
        "x-vercel-blob-access": "private",
        "x-cache-control-max-age": "31536000",
      }),
      body: new Uint8Array(bytes),
    });
    if (!res.ok) throw new Error(`blob upload failed: HTTP ${res.status}`);
    const j = (await res.json().catch(() => null)) as { url?: unknown } | null;
    if (!j || typeof j.url !== "string" || !/^https:\/\//.test(j.url)) throw new Error("blob upload failed: no url in response");
    return { backend: this.kind, key: j.url };
  }
  async get(key: string): Promise<Readable | null> {
    const res = await this.f(key, { headers: { authorization: `Bearer ${this.o.token}` } });
    if (res.status === 404) return null;
    if (!res.ok || !res.body) throw new Error(`blob download failed: HTTP ${res.status}`);
    return Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>);
  }
  async delete(key: string): Promise<void> {
    const res = await this.f(`${this.api}/delete`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ urls: [key] }),
    });
    if (!res.ok && res.status !== 404) throw new Error(`blob delete failed: HTTP ${res.status}`);
  }
}

// ── Postgres (chunked bytea) ─────────────────────────────────────────────────────────────────────

export const PG_CHUNK_BYTES = 512 * 1024;

export class PgBlobBackend implements BlobBackend {
  readonly kind = "postgres" as const;
  constructor(private sql: () => SqlClient | null, private chunkBytes = PG_CHUNK_BYTES) {}
  private db(): SqlClient {
    const c = this.sql();
    if (!c) throw new Error("attachment storage unavailable: Postgres is not connected");
    return c;
  }
  async put(id: string, bytes: Buffer): Promise<StoredRef> {
    await this.db().tx(async (t) => {
      await t.query("DELETE FROM aura_attachment_chunks WHERE id = $1", [id]);
      for (let seq = 0, off = 0; off < bytes.length || seq === 0; seq++, off += this.chunkBytes) {
        await t.query("INSERT INTO aura_attachment_chunks (id, seq, data) VALUES ($1, $2, $3)", [id, seq, bytes.subarray(off, off + this.chunkBytes)]);
      }
    });
    return { backend: this.kind, key: id };
  }
  async get(key: string): Promise<Readable | null> {
    const db = this.db();
    const n = await db.query<{ n: string | number }>("SELECT count(*) AS n FROM aura_attachment_chunks WHERE id = $1", [key]);
    const count = Number(n.rows[0]?.n ?? 0);
    if (!count) return null;
    async function* chunks() {
      for (let seq = 0; seq < count; seq++) {
        const r = await db.query<{ data: Uint8Array }>("SELECT data FROM aura_attachment_chunks WHERE id = $1 AND seq = $2", [key, seq]);
        const d = r.rows[0]?.data;
        if (!d) throw new Error(`attachment chunk missing: ${key}#${seq}`);
        yield Buffer.from(d);
      }
    }
    return Readable.from(chunks());
  }
  async delete(key: string): Promise<void> {
    await this.db().query("DELETE FROM aura_attachment_chunks WHERE id = $1", [key]);
  }
}

// ── Local files (dev) and memory (tests) ─────────────────────────────────────────────────────────

const SAFE_KEY = /^[A-Za-z0-9_-]{1,80}$/;

export class FileBlobBackend implements BlobBackend {
  readonly kind = "file" as const;
  constructor(private dir: string) {}
  private file(key: string) {
    if (!SAFE_KEY.test(key)) throw new Error("invalid attachment key");
    return path.join(this.dir, `${key}.bin`);
  }
  async put(id: string, bytes: Buffer): Promise<StoredRef> {
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.file(id)}.${process.pid}.tmp`;
    await fsp.writeFile(tmp, bytes);
    await fsp.rename(tmp, this.file(id));
    return { backend: this.kind, key: id };
  }
  async get(key: string): Promise<Readable | null> {
    const f = this.file(key);
    try {
      await fsp.access(f);
    } catch {
      return null;
    }
    return fs.createReadStream(f);
  }
  async delete(key: string): Promise<void> {
    await fsp.rm(this.file(key), { force: true });
  }
}

export class MemoryBlobBackend implements BlobBackend {
  readonly kind = "memory" as const;
  readonly data = new Map<string, Buffer>();
  async put(id: string, bytes: Buffer): Promise<StoredRef> {
    this.data.set(id, Buffer.from(bytes));
    return { backend: this.kind, key: id };
  }
  async get(key: string): Promise<Readable | null> {
    const b = this.data.get(key);
    return b ? Readable.from([b]) : null;
  }
  async delete(key: string): Promise<void> {
    this.data.delete(key);
  }
}

/** Storage with a single backend (tests). */
export const singleBackend = (b: BlobBackend): AttachmentStorage => ({ writer: () => b, reader: (k) => (k === b.kind ? b : null) });

export interface StorageFromEnvOptions {
  env: NodeJS.ProcessEnv;
  pg: () => SqlClient | null;
  dataDir: string;
  /** Production refuses the local-file backend. */
  production?: boolean;
  fetch?: typeof fetch;
}

/**
 * Picks the backend: Vercel Blob when BLOB_READ_WRITE_TOKEN is set, else Postgres when connected, else local files
 * (dev only). Readers for Postgres and files stay available so earlier uploads remain readable after a switch.
 */
export function createAttachmentStorage(o: StorageFromEnvOptions): AttachmentStorage {
  const token = o.env.BLOB_READ_WRITE_TOKEN?.trim();
  const blob = token
    ? new VercelBlobBackend({ token, apiUrl: o.env.VERCEL_BLOB_API_URL || undefined, apiVersion: o.env.VERCEL_BLOB_API_VERSION || undefined, fetch: o.fetch })
    : null;
  const pgb = new PgBlobBackend(o.pg);
  const file = o.production ? null : new FileBlobBackend(path.join(o.dataDir, "attachments"));
  return {
    writer() {
      if (blob) return blob;
      if (o.pg()) return pgb;
      if (file) return file;
      throw new Error("attachment storage unavailable: set BLOB_READ_WRITE_TOKEN or DATABASE_URL");
    },
    reader(kind) {
      if (kind === "vercel-blob") return blob;
      if (kind === "postgres") return o.pg() ? pgb : null;
      if (kind === "file") return file;
      return null;
    },
  };
}
