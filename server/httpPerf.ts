import path from "node:path";
import zlib from "node:zlib";
import compression from "compression";
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import rateLimit, { type Store } from "express-rate-limit";
import { captureException, logger, type Logger } from "./observability";

/**
 * Response compression. gzip/deflate, plus brotli when the client offers it (compression >= 1.8).
 * Brotli quality 4 is the usual dynamic-content sweet spot (close to gzip-6 CPU, smaller output).
 * Bodies under 1 KiB are not worth compressing.
 */
export function compressionMiddleware(): RequestHandler {
  return compression({
    threshold: 1024,
    // Never buffer server-sent events (AI streaming): they must reach the client chunk by chunk.
    filter: (req: any, res: any) => !String(res.getHeader("Content-Type") ?? "").includes("text/event-stream") && compression.filter(req, res),
    brotli: { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } },
  } as any) as unknown as RequestHandler;
}

/**
 * Cache policy for the JSON API.
 * GET/HEAD: `private, no-cache` + Vary on identity headers, so browsers keep the body and revalidate
 * with If-None-Match; Express adds the (weak) ETag and answers 304 when it matches (see app.set("etag")).
 * Everything else: no-store.
 */
export const apiCachePolicy: RequestHandler = (req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD") {
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("Vary", "Authorization, X-User-Email, X-Aura-Org, Accept-Encoding");
  } else {
    res.setHeader("Cache-Control", "no-store");
  }
  next();
};

/**
 * Per-route JSON body limits. Express' json parser skips bodies that are already parsed, so the
 * specific parsers must be mounted BEFORE the global default.
 */
export const BODY_LIMITS: Array<{ paths: string[]; limit: string }> = [
  { paths: ["/api/notes"], limit: "10mb" }, // legacy whole-set sync (all of a user's notes in one body)
  { paths: ["/api/v2/notes"], limit: "2mb" }, // one note (content <= LIMITS.content) + metadata
  { paths: ["/api/ai", "/api/agents"], limit: "1mb" }, // prompt context
  { paths: ["/api/folders"], limit: "512kb" },
  { paths: ["/api/integrations"], limit: "1mb" }, // note exports to connectors
  { paths: ["/api/v1", "/api/mcp"], limit: "2mb" }, // public API + MCP: one note per request
];
export const DEFAULT_BODY_LIMIT = "100kb";

export function mountBodyParsers(app: Express) {
  for (const { paths, limit } of BODY_LIMITS) app.use(paths, express.json({ limit }));
  app.use(express.json({ limit: DEFAULT_BODY_LIMIT }));
}

/** JSON errors for body-parser failures and anything that escaped a route. Mount last. */
export function jsonErrorHandler(log: Logger = logger): ErrorRequestHandler {
  return (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err?.type === "entity.too.large") return void res.status(413).json({ error: "payload_too_large", limit: err.limit });
    if (err?.type === "entity.parse.failed") return void res.status(400).json({ error: "invalid_json" });
    captureException(err, "unhandled route error", log);
    res.status(typeof err?.status === "number" && err.status >= 400 && err.status < 600 ? err.status : 500).json({ error: "internal_error" });
  };
}

export interface RateLimitOptions {
  /**
   * Shared store for multi-instance deployments (e.g. a Redis/Upstash store implementing
   * express-rate-limit's `Store`). Each limiter gets its own store via the prefix.
   * Without one, counters are per process: on Vercel every instance counts separately and
   * counters reset on cold start, so the limit is best-effort abuse damping, NOT a quota.
   * Hard per-tenant AI quotas are enforced by platform.aiGuard (persisted metering), not here.
   */
  store?: (prefix: string) => Store;
  disabled?: boolean;
  serverless?: boolean;
  log?: Logger;
}

export function mountRateLimits(app: Express, opts: RateLimitOptions = {}) {
  const log = opts.log ?? logger;
  if (opts.disabled) {
    log.warn("rate limiting disabled (AURA_RATE_LIMIT_DISABLED, non-production only)");
    return;
  }
  if (opts.serverless && !opts.store) {
    log.warn("rate limiter uses in-memory counters on a serverless runtime: limits are per instance and reset on cold start");
  }
  const mk = (prefix: string, limit: number) =>
    rateLimit({ windowMs: 60_000, limit, standardHeaders: true, legacyHeaders: false, ...(opts.store ? { store: opts.store(prefix) } : {}) });
  app.use("/api", mk("api:", 300));
  app.use(["/api/ai", "/api/agents/execute"], mk("ai:", 30));
  app.use("/scim", mk("scim:", 600));
}

/** Files that must always be revalidated (they point at the hashed assets / control the SW). */
const NO_CACHE = new Set(["index.html", "sw.js", "manifest.webmanifest", "offline.html"]);

/**
 * Static hosting for `dist/` on the long-lived Node host (Vercel serves dist from its CDN, see
 * vercel.json headers). Hashed assets are immutable for a year; the HTML shell and SW are no-cache.
 */
export function serveDist(app: Express, distPath: string) {
  app.use(
    express.static(distPath, {
      index: false,
      etag: true,
      setHeaders(res, file) {
        const rel = path.relative(distPath, file).split(path.sep).join("/");
        if (rel.startsWith("assets/")) res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        else if (NO_CACHE.has(rel)) res.setHeader("Cache-Control", "no-cache");
        else res.setHeader("Cache-Control", "public, max-age=3600");
      },
    }),
  );
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/scim/")) return next();
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(distPath, "index.html"));
  });
}
