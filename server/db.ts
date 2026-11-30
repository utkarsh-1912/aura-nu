import { connectPostgres, migrate, type SqlClient } from "./pg";
import { logger, type Logger } from "./observability";

/**
 * Postgres (Neon) connection management.
 *
 * - DATABASE_URL is the Neon *pooled* connection string (host contains `-pooler`, `sslmode=require`).
 *   The pool is cached on globalThis by server/pg.ts, and the connect + migrate attempt is cached here, so warm
 *   serverless invocations (and module re-evaluation in dev) reuse both instead of reconnecting.
 * - On connect the idempotent schema (server/pg.ts SCHEMA) is applied under an advisory lock.
 * - Production REQUIRES DATABASE_URL: there is no JSON-file fallback there (files are ephemeral and per-instance on
 *   Vercel). Missing URL or a failed connection => `active()` stays false and the API answers 503
 *   `storage_unavailable` instead of silently writing to local disk.
 * - Development without DATABASE_URL (or with an unreachable one) keeps the file backend.
 */
export type DbMode = "connecting" | "postgres" | "file" | "unavailable";

export interface DbHandle {
  /** The connected client, or null (file backend in dev, unavailable in production, or still connecting). */
  sql(): SqlClient | null;
  /** True once connected and migrated. */
  active(): boolean;
  /** Resolves when the connect attempt settled (connected or failed). Never rejects. */
  ready(): Promise<void>;
  /** "connecting" until the first attempt settles; then "postgres", "file" (dev) or "unavailable" (production without a database). */
  mode(): DbMode;
  production: boolean;
  /** Closes the pool (graceful shutdown). */
  close(): Promise<void>;
}

interface Cached {
  url: string;
  promise: Promise<void>;
  client: SqlClient | null;
  settled: boolean;
}
const g = globalThis as unknown as { __auraDb?: Cached };

export interface DbOptions {
  /** Neon pooled connection string (DATABASE_URL). */
  url?: string;
  production: boolean;
  log?: Logger;
  /** Injected client (tests: createTestPostgres()). Skips connecting and the globalThis cache; migrations still run. */
  client?: SqlClient;
}

function settle(entry: Cached, connect: () => Promise<SqlClient>, opts: DbOptions, log: Logger) {
  entry.promise = (async () => {
    const t = performance.now();
    try {
      const c = await connect();
      await migrate(c);
      entry.client = c;
      log.info("postgres connected", { ms: Math.round(performance.now() - t) });
    } catch (error) {
      entry.client = null;
      if (opts.production) log.error("FATAL: Postgres connection failed in production; API requests will answer 503", { error });
      else log.warn("Postgres unavailable, using local file storage (development only)", { err: (error as Error)?.message });
    } finally {
      entry.settled = true;
    }
  })();
}

export function connectDb(opts: DbOptions): DbHandle {
  const log = opts.log ?? logger;
  let c: Cached;

  if (opts.client) {
    const client = opts.client;
    c = { url: "", client: null, settled: false, promise: Promise.resolve() };
    settle(c, async () => client, opts, log);
  } else if (!opts.url) {
    if (opts.production) log.error("FATAL: DATABASE_URL is required in production; API requests will answer 503 storage_unavailable");
    c = { url: "", client: null, settled: true, promise: Promise.resolve() };
  } else {
    const cached = g.__auraDb;
    if (cached && cached.url === opts.url) c = cached;
    else {
      c = { url: opts.url, client: null, settled: false, promise: Promise.resolve() };
      const url = opts.url;
      settle(c, () => connectPostgres(url), opts, log);
      g.__auraDb = c;
    }
  }

  return {
    production: opts.production,
    sql: () => c.client,
    active: () => c.client !== null,
    ready: () => c.promise,
    mode: () => (!c.settled ? "connecting" : c.client ? "postgres" : opts.production ? "unavailable" : "file"),
    close: async () => {
      const client = c.client;
      c.client = null;
      if (g.__auraDb === c) delete g.__auraDb;
      await client?.close();
    },
  };
}
