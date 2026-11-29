import type { Mongoose } from "mongoose";
import { logger, type Logger } from "./observability";

/**
 * MongoDB connection management.
 *
 * - One connection per process, cached on globalThis so warm serverless invocations (and module
 *   re-evaluation in dev/HMR) reuse it instead of reconnecting.
 * - Production REQUIRES MONGODB_URI: there is no JSON-file fallback there (files are ephemeral and
 *   per-instance on Vercel). Missing URI or a failed connection => `active()` stays false and the API
 *   answers 503 `storage_unavailable` instead of silently writing to local disk.
 * - Development keeps the file backend when Mongo is not reachable.
 */
export interface DbHandle {
  mongoose: Mongoose;
  /** True once connected. */
  active(): boolean;
  /** Resolves when the connect attempt settled (connected or failed). Never rejects. */
  ready(): Promise<void>;
  /** "connecting" until the first attempt settles; then "mongodb", "file" (dev) or "unavailable" (production without a database). */
  mode(): "connecting" | "mongodb" | "file" | "unavailable";
  production: boolean;
}

interface Cached {
  uri: string;
  promise: Promise<void>;
  active: boolean;
  settled?: boolean;
  indexes?: Promise<void>;
}
const g = globalThis as unknown as { __auraDb?: Cached };

/** Indexes for every query path used by api/index.ts + server/* (see docs/architecture.md#indexes). */
export const PLATFORM_INDEXES: Array<{ collection: string; keys: Record<string, 1 | -1>; options?: Record<string, unknown> }> = [
  // usage metering: atomic conditional $inc on {tenant, period}
  { collection: "aura_usage", keys: { tenant: 1, period: 1 }, options: { unique: true } },
  // collab Yjs update log: find({room}).sort({seq}), deleteMany({room, seq<})
  { collection: "aura_collab_updates", keys: { room: 1, seq: 1 }, options: { unique: true } },
  // share grants: all({grantees}), all({ownerEmail, folder})
  { collection: "aura_grants", keys: { grantees: 1 } },
  { collection: "aura_grants", keys: { ownerEmail: 1, folder: 1 } },
  // SCIM: users all({orgId[, userNameLc]}), all({userNameLc}); groups all({orgId, memberIds}), all({orgId[, displayNameLc]})
  { collection: "aura_scim_users", keys: { orgId: 1, userNameLc: 1 } },
  { collection: "aura_scim_users", keys: { userNameLc: 1 } },
  { collection: "aura_scim_groups", keys: { orgId: 1, memberIds: 1 } },
  { collection: "aura_scim_groups", keys: { orgId: 1, displayNameLc: 1 } },
  // SCIM tokens: all({orgId}), all({orgId, tokenId})
  { collection: "aura_scim_tokens", keys: { orgId: 1, tokenId: 1 } },
  // agent run audit records: all({ownerEmail})
  { collection: "aura_agent_runs", keys: { ownerEmail: 1 } },
  // workflows (server/flowsStore.ts): per-owner flows, newest-first run history, run steps
  { collection: "aura_flows", keys: { ownerEmail: 1 } },
  { collection: "aura_flow_runs", keys: { ownerEmail: 1, flowId: 1, startedAt: -1 } },
  { collection: "aura_flow_steps", keys: { ownerEmail: 1 } },
];
// Indexes declared on mongoose schemas (created by mongoose autoIndex on first model use):
//   notes {userEmail,id} unique · folders {userEmail,id} unique · orgs {id} unique · departments {orgId,id} unique
//   orgmembers {orgId,email} unique + {email} + {orgId,id} · auditlogs {orgId,timestamp:-1} + {orgId,severity,timestamp:-1} · notev2 {userEmail,id} unique + {userEmail,seq}
//   notev2counters {userEmail} unique

async function ensureIndexes(m: Mongoose, log: Logger) {
  const results = await Promise.allSettled(
    PLATFORM_INDEXES.map((i) => m.connection.collection(i.collection).createIndex(i.keys, i.options ?? {})),
  );
  const failed = results.filter((r) => r.status === "rejected");
  if (failed.length) log.error("index creation failed", { failed: failed.length, error: (failed[0] as PromiseRejectedResult).reason });
}

export interface DbOptions {
  uri?: string;
  production: boolean;
  log?: Logger;
  serverSelectionTimeoutMS?: number;
}

/** Lazily imports mongoose and starts (or reuses) the cached connection. */
export function connectDb(opts: DbOptions, mongooseMod: Mongoose): DbHandle {
  const log = opts.log ?? logger;
  const uri = opts.uri || (opts.production ? "" : "mongodb://127.0.0.1:27017/aura-notes");
  let cached = g.__auraDb;

  if (!uri) {
    log.error("FATAL: MONGODB_URI is required in production; API requests will answer 503 storage_unavailable");
    cached = { uri: "", promise: Promise.resolve(), active: false, settled: true };
  } else if (!cached || cached.uri !== uri) {
    const entry: Cached = { uri, active: false, promise: Promise.resolve() };
    entry.promise = (async () => {
      const t = performance.now();
      try {
        mongooseMod.set("strictQuery", false);
        if (mongooseMod.connection.readyState !== 1) {
          await mongooseMod.connect(uri, {
            serverSelectionTimeoutMS: opts.serverSelectionTimeoutMS ?? 3000,
            maxPoolSize: Number(process.env.MONGODB_POOL_SIZE) || 10,
            // Serverless: let idle sockets close instead of pinning connections from frozen instances.
            maxIdleTimeMS: 60_000,
          });
        }
        entry.active = true;
        log.info("mongodb connected", { ms: Math.round(performance.now() - t) });
        entry.indexes = ensureIndexes(mongooseMod, log);
      } catch (error) {
        entry.active = false;
        if (opts.production) log.error("FATAL: MongoDB connection failed in production; API requests will answer 503", { error });
        else log.warn("MongoDB unavailable, using local file storage (development only)", { err: (error as Error)?.message });
      } finally {
        entry.settled = true;
      }
    })();
    cached = entry;
  }
  g.__auraDb = cached;
  const c = cached;

  return {
    mongoose: mongooseMod,
    production: opts.production,
    active: () => c.active && mongooseMod.connection.readyState === 1,
    ready: () => c.promise,
    mode: () => (!c.settled ? "connecting" : c.active && mongooseMod.connection.readyState === 1 ? "mongodb" : opts.production ? "unavailable" : "file"),
  };
}
