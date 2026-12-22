/**
 * Postgres access (Neon in production).
 *
 * One small interface, `SqlClient`, is used by every Postgres-backed store so the same code runs on:
 *  - node-postgres `Pool` against Neon (or any Postgres) in dev/production, and
 *  - PGlite (Postgres compiled to WASM, in-process) in tests.
 *
 * Connection: DATABASE_URL (Neon: use the *pooled* connection string, host contains `-pooler`, with
 * `sslmode=require`). The pool is cached on globalThis so warm serverless invocations reuse it.
 */
import type { Pool, PoolClient } from "pg";

export interface SqlResult<R> {
  rows: R[];
  rowCount: number;
}

export interface SqlClient {
  query<R = any>(text: string, params?: unknown[]): Promise<SqlResult<R>>;
  /** Runs `fn` in a transaction (BEGIN/COMMIT, ROLLBACK on throw). Nested calls reuse the outer transaction. */
  tx<R>(fn: (c: SqlClient) => Promise<R>): Promise<R>;
  close(): Promise<void>;
}

// ── node-postgres (Neon) ─────────────────────────────────────────────────────────────────────────

function wrapPoolClient(c: PoolClient): SqlClient {
  const self: SqlClient = {
    query: async (text, params) => {
      const r = await c.query(text, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    tx: (fn) => fn(self),
    close: async () => undefined,
  };
  return self;
}

export function clientFromPool(pool: Pool): SqlClient {
  return {
    query: async (text, params) => {
      const r = await pool.query(text, params as any[]);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn(wrapPoolClient(c));
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

const g = globalThis as unknown as { __auraPg?: { url: string; client: SqlClient } };

/** Creates (or reuses) a pooled client for `url`. Imports `pg` lazily to keep cold starts small. */
export async function connectPostgres(url: string, opts: { max?: number } = {}): Promise<SqlClient> {
  if (g.__auraPg?.url === url) return g.__auraPg.client;
  const { Pool } = await import("pg");
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({
    connectionString: url,
    // Neon requires TLS; local Postgres usually does not.
    ssl: local || /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true },
    max: opts.max ?? (Number(process.env.PG_POOL_SIZE) || 5),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  pool.on("error", () => undefined); // idle client errors (e.g. Neon scale-to-zero) must not crash the process
  const base = clientFromPool(pool);
  // Closing must also drop the cache, or a later connect to the same URL would get the ended pool back.
  const client: SqlClient = {
    ...base,
    close: async () => {
      if (g.__auraPg?.client === client) g.__auraPg = undefined;
      await base.close();
    },
  };
  g.__auraPg = { url, client };
  return client;
}

// ── PGlite (tests) ───────────────────────────────────────────────────────────────────────────────

/** In-process Postgres for tests. Each call returns an isolated, empty database with the schema applied. */
export async function createTestPostgres(): Promise<SqlClient> {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  let inTx = false;
  const client: SqlClient = {
    query: async (text, params) => {
      const r = await db.query(text, params as any[]);
      return { rows: r.rows as any[], rowCount: (r as any).affectedRows ?? r.rows.length };
    },
    tx: async (fn) => {
      if (inTx) return fn(client);
      return db.transaction(async (t) => {
        inTx = true;
        try {
          const inner: SqlClient = {
            query: async (text, params) => {
              const r = await t.query(text, params as any[]);
              return { rows: r.rows as any[], rowCount: (r as any).affectedRows ?? r.rows.length };
            },
            tx: (f) => f(inner),
            close: async () => undefined,
          };
          return await fn(inner);
        } finally {
          inTx = false;
        }
      });
    },
    close: () => db.close(),
  };
  await migrate(client);
  return client;
}

// ── Schema ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Idempotent schema. Every statement is `IF NOT EXISTS`, so running it on each cold start is safe.
 * Bump SCHEMA_VERSION when adding statements; applied versions are recorded in aura_schema.
 */
export const SCHEMA_VERSION = 4;
export const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS aura_schema (version int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
  // Generic JSON document collections (grants, SCIM, preferences, flows, agent runs, orgs, members, ...).
  `CREATE TABLE IF NOT EXISTS aura_docs (
     collection text NOT NULL,
     id text NOT NULL,
     value jsonb NOT NULL,
     version uuid NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (collection, id)
   )`,
  `CREATE INDEX IF NOT EXISTS aura_docs_value_gin ON aura_docs USING gin (value jsonb_path_ops)`,
  // Per-note sync store (v2): per-user monotonically increasing change cursor.
  `CREATE TABLE IF NOT EXISTS aura_notes (
     user_email text NOT NULL,
     id text NOT NULL,
     rev int NOT NULL,
     seq bigint NOT NULL,
     deleted boolean NOT NULL DEFAULT false,
     data jsonb NOT NULL DEFAULT '{}'::jsonb,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_email, id)
   )`,
  `CREATE INDEX IF NOT EXISTS aura_notes_feed ON aura_notes (user_email, seq)`,
  `CREATE TABLE IF NOT EXISTS aura_note_counters (user_email text PRIMARY KEY, seq bigint NOT NULL)`,
  // Realtime collaboration: Yjs update log per room, compacted into snapshots.
  `CREATE TABLE IF NOT EXISTS aura_collab_updates (
     room text NOT NULL,
     seq bigint NOT NULL,
     data bytea NOT NULL,
     PRIMARY KEY (room, seq)
   )`,
  // Usage metering: one row per tenant and period, atomic conditional increments.
  `CREATE TABLE IF NOT EXISTS aura_usage (
     tenant text NOT NULL,
     period text NOT NULL,
     used int NOT NULL DEFAULT 0,
     updated_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (tenant, period)
   )`,
  // Organisation audit log: time-ordered, filtered by org and severity, paginated.
  `CREATE TABLE IF NOT EXISTS aura_audit_logs (
     id text PRIMARY KEY,
     org_id text NOT NULL,
     ts timestamptz NOT NULL,
     severity text NOT NULL,
     data jsonb NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS aura_audit_logs_org_ts ON aura_audit_logs (org_id, ts DESC)`,
  `CREATE INDEX IF NOT EXISTS aura_audit_logs_org_sev_ts ON aura_audit_logs (org_id, severity, ts DESC)`,
  // v2: AI token counters next to the action count (metering addTokens / get).
  `ALTER TABLE aura_usage ADD COLUMN IF NOT EXISTS tokens_in bigint NOT NULL DEFAULT 0`,
  `ALTER TABLE aura_usage ADD COLUMN IF NOT EXISTS tokens_out bigint NOT NULL DEFAULT 0`,
  // v3: Ask your workspace: chunk embeddings cached per note revision, provider and model (server/ask/embeddingCache.ts).
  `CREATE TABLE IF NOT EXISTS aura_ask_embeddings (
     user_email text NOT NULL,
     note_id text NOT NULL,
     provider text NOT NULL,
     model text NOT NULL,
     chunk_index int NOT NULL,
     rev int NOT NULL,
     content_hash text NOT NULL,
     vector jsonb NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     PRIMARY KEY (user_email, note_id, provider, model, chunk_index)
   )`,
  // v4: attachment bytes when Vercel Blob is not configured (server/attachments/storage.ts PgBlobBackend), 512 KB chunks.
  `CREATE TABLE IF NOT EXISTS aura_attachment_chunks (
     id text NOT NULL,
     seq int NOT NULL,
     data bytea NOT NULL,
     PRIMARY KEY (id, seq)
   )`,
];

/** Applies the schema once per process (serialised across instances with an advisory lock). */
export async function migrate(c: SqlClient): Promise<void> {
  await c.tx(async (t) => {
    await t.query("SELECT pg_advisory_xact_lock(4711)");
    for (const stmt of SCHEMA) await t.query(stmt);
    await t.query("INSERT INTO aura_schema (version) VALUES ($1) ON CONFLICT DO NOTHING", [SCHEMA_VERSION]);
  });
}
