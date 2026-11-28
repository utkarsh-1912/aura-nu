/**
 * Single server entry point.
 *  - Vercel (VERCEL set): this module's default export is the one serverless function (Hobby plan: every
 *    file under api/ becomes a function, so api/ holds only this file). No WebSockets, no static hosting.
 *  - Long-lived Node host (`npm run dev`, `npm start`): binds PORT (3000), serves Vite (dev) or dist/
 *    (production) and attaches the realtime collaboration WebSocket host.
 * All routes are composed in server/app.ts; see docs/architecture.md.
 */
import path from "node:path";
import http from "node:http";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { createApp } from "../server/app";
import { connectDb } from "../server/db";
import { initSentryLazy, logger } from "../server/observability";

dotenv.config();
const bootStart = performance.now();

const production = process.env.NODE_ENV === "production";
const serverless = !!process.env.VERCEL;
const PORT = Number(process.env.PORT) || 3000;

void initSentryLazy();

if (production && !process.env.MONGODB_URI) {
  // Fail fast and loudly: production has no file-storage fallback.
  logger.error("FATAL: MONGODB_URI is not set. Production requires MongoDB; refusing to serve with local file storage.");
  if (!serverless) process.exit(1); // long-lived host: crash so the orchestrator surfaces it
}

const db = connectDb({ uri: process.env.MONGODB_URI, production }, mongoose);
const dataDir = process.env.AURA_DATA_DIR || path.join(process.cwd(), ".aura-data");
const { app, startCollab, mountStatic, finalize } = createApp({
  production,
  serverless,
  db,
  dataDir,
  rateLimit: { disabled: !production && process.env.AURA_RATE_LIMIT_DISABLED === "1" },
});

async function startServer() {
  if (!production) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    finalizeApi();
    app.use(vite.middlewares);
  } else {
    mountStatic(path.join(process.cwd(), "dist"));
    finalizeApi();
  }

  const server = http.createServer(app);
  server.keepAliveTimeout = 65_000; // longer than typical LB idle timeouts, avoids reset races
  server.headersTimeout = 66_000;
  server.listen(PORT, "0.0.0.0", () => logger.info("server listening", { port: PORT, bootMs: Math.round(performance.now() - bootStart) }));

  // Realtime collaboration needs a long-lived process (WebSockets); it is never attached on Vercel.
  let collab: Awaited<ReturnType<typeof startCollab>> | null = null;
  startCollab(server).then(
    (c) => (collab = c),
    (error) => logger.error("collaboration server failed to start", { error }),
  );

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    logger.info("shutting down", { signal });
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    try {
      await collab?.close(); // flushes Yjs logs before sockets drop
    } catch (error) {
      logger.error("collab close failed", { error });
    }
    await mongoose.disconnect().catch(() => undefined);
    server.close(() => process.exit(0));
    (server as any).closeAllConnections?.();
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

// In dev the Vite middleware must come after the API 404 handler only for /api and /scim paths, which is
// what finalize() scopes itself to; the SPA fallback for every other path is Vite's (dev) or serveDist's.
let finalized = false;
function finalizeApi() {
  if (finalized) return;
  finalized = true;
  finalize();
}

if (!serverless) {
  void startServer();
} else {
  finalizeApi();
}

export default app;
