import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

/**
 * Structured JSON logging, request ids, Server-Timing and (lazy) Sentry.
 *
 * Every log line is one JSON object on stdout/stderr: {ts, level, msg, reqId?, ...fields}.
 * AURA_LOG_LEVEL = debug | info | warn | error | silent (default info; "silent" for benchmarks).
 */
export type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level | "silent", number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };

export interface Logger {
  debug(msg: string, fields?: Record<string, unknown>): void;
  info(msg: string, fields?: Record<string, unknown>): void;
  warn(msg: string, fields?: Record<string, unknown>): void;
  error(msg: string, fields?: Record<string, unknown>): void;
}

interface ReqCtx {
  reqId: string;
  start: number;
  timings: Array<{ name: string; dur: number }>;
}
const als = new AsyncLocalStorage<ReqCtx>();

const errFields = (e: unknown) =>
  e instanceof Error ? { err: e.message, errName: e.name, stack: e.stack?.split("\n").slice(0, 6).join("\n") } : e === undefined ? {} : { err: String(e) };

export function createLogger(
  level: string = process.env.AURA_LOG_LEVEL || "info",
  sink: (line: string, lvl: Level) => void = (line, lvl) => (lvl === "error" || lvl === "warn" ? process.stderr : process.stdout).write(line + "\n"),
): Logger {
  const min = ORDER[(level as Level) in ORDER ? (level as Level) : "info"];
  const emit = (lvl: Level) => (msg: string, fields: Record<string, unknown> = {}) => {
    if (ORDER[lvl] < min) return;
    const { error, ...rest } = fields as Record<string, unknown> & { error?: unknown };
    const reqId = als.getStore()?.reqId;
    try {
      sink(JSON.stringify({ ts: new Date().toISOString(), level: lvl, msg, ...(reqId ? { reqId } : {}), ...rest, ...errFields(error) }), lvl);
    } catch {
      /* logging must never throw */
    }
  };
  return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error") };
}

export const logger = createLogger();

/** Request id of the current async context (undefined outside a request). */
export const currentRequestId = () => als.getStore()?.reqId;

/** Records a Server-Timing entry for the current request. */
export function addTiming(name: string, dur: number) {
  als.getStore()?.timings.push({ name, dur });
}

/** Times an async operation into the current request's Server-Timing header (entries with the same name are summed). */
export async function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t = performance.now();
  try {
    return await fn();
  } finally {
    addTiming(name, performance.now() - t);
  }
}

const REQ_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;

/**
 * First middleware: assigns/propagates X-Request-Id, opens the async context, emits a
 * `Server-Timing: <entries>, total;dur=<ms>` header and one structured access-log line per request.
 */
export function requestContext(log: Logger = logger, opts: { accessLog?: boolean } = {}) {
  const accessLog = opts.accessLog ?? true;
  return (req: Request, res: Response, next: NextFunction) => {
    const incoming = req.headers["x-request-id"];
    const reqId = typeof incoming === "string" && REQ_ID_RE.test(incoming) ? incoming : randomUUID();
    const ctx: ReqCtx = { reqId, start: performance.now(), timings: [] };
    res.setHeader("X-Request-Id", reqId);

    // Inject Server-Timing just before headers are written.
    const writeHead = res.writeHead;
    (res as any).writeHead = function patched(this: Response, ...a: any[]) {
      if (!res.headersSent) {
        const sums = new Map<string, number>();
        for (const t of ctx.timings) sums.set(t.name, (sums.get(t.name) ?? 0) + t.dur);
        const parts = [...sums].map(([n, d]) => `${n};dur=${d.toFixed(1)}`);
        parts.push(`total;dur=${(performance.now() - ctx.start).toFixed(1)}`);
        res.setHeader("Server-Timing", parts.join(", "));
      }
      return (writeHead as any).apply(this, a);
    };

    if (accessLog) {
      res.on("finish", () => {
        const durMs = +(performance.now() - ctx.start).toFixed(1);
        const status = res.statusCode;
        const lvl: Level = status >= 500 ? "error" : status >= 400 && status !== 404 && status !== 401 && status !== 304 ? "warn" : "info";
        als.run(ctx, () =>
          log[lvl]("request", { method: req.method, path: req.originalUrl.split("?")[0], status, durMs, bytes: Number(res.getHeader("content-length")) || undefined }),
        );
      });
    }
    als.run(ctx, () => next());
  };
}

// ---- Sentry (loaded lazily: @sentry/node costs ~2 s of module evaluation on a cold start)
type SentryLike = { captureException(e: unknown): unknown };
let sentry: SentryLike | null = null;
let sentryLoading: Promise<void> | null = null;

/** Starts loading Sentry in the background when SENTRY_DSN is set. Never blocks module evaluation. */
export function initSentryLazy(dsn = process.env.SENTRY_DSN, log: Logger = logger): Promise<void> {
  if (!dsn) return Promise.resolve();
  sentryLoading ??= import("@sentry/node")
    .then((S) => {
      S.init({ dsn, environment: process.env.NODE_ENV || "development", tracesSampleRate: process.env.NODE_ENV === "production" ? 0.1 : 1.0 });
      sentry = S;
    })
    .catch((error) => log.error("sentry init failed", { error }));
  return sentryLoading;
}

/** Reports to Sentry when loaded and always logs a structured error line. */
export function captureException(error: unknown, msg = "unhandled error", log: Logger = logger) {
  log.error(msg, { error });
  try {
    sentry?.captureException(error);
  } catch {
    /* ignore */
  }
}
