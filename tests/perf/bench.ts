/**
 * In-process API latency benchmark (no dev server, no network beyond loopback).
 *
 *   npx tsx tests/perf/bench.ts [--entry api/index.ts] [--n 400] [--c 8] [--notes 200] [--json out.json]
 *
 * Imports the Express app exported by the entry (VERCEL=1 so it does not bind :3000 or attach collab),
 * listens on an ephemeral port, seeds notes through the real v2 API, then fires a fixed number of
 * requests per endpoint with a fixed concurrency over a keep-alive agent and reports p50/p95/p99.
 * Storage is the dev file backend under a temp dir (MongoDB is not required); auth is the dev header.
 */
import http from "node:http";
import zlib from "node:zlib";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i].replace(/^--/, ""), process.argv[i + 1]);
const ENTRY = path.resolve(args.get("entry") ?? "api/index.ts");
const N = Number(args.get("n") ?? 400);
const C = Number(args.get("c") ?? 8);
const NOTES = Number(args.get("notes") ?? 200);
const OUT = args.get("json") ? path.resolve(args.get("json")!) : undefined;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aura-bench-"));
process.env.VERCEL = "1";
process.env.NODE_ENV = "development";
process.env.AURA_DATA_DIR = tmp;
process.env.COLLAB_DATA_DIR = path.join(tmp, "collab");
process.env.MONGODB_URI = "mongodb://127.0.0.1:1/bench-no-mongo"; // unreachable on purpose: file backend
process.env.FIREBASE_PROJECT_ID = "";
process.env.VITE_FIREBASE_PROJECT_ID = "";
process.env.AURA_LOG_LEVEL = "silent";
process.env.AURA_RATE_LIMIT_DISABLED = "1"; // measure handlers, not the limiter's 429s
process.chdir(tmp); // legacy file DBs and dotenv resolve inside the temp dir

const agent = new http.Agent({ keepAlive: true, maxSockets: C });
let port = 0;

interface Res { status: number; ms: number; bytes: number; headers: http.IncomingHttpHeaders; body: string }
function req(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const t = performance.now();
    const r = http.request({ host: "127.0.0.1", port, method, path: p, agent, headers: {
      "x-user-email": "bench@example.com", "accept-encoding": "gzip, br",
      ...(data ? { "content-type": "application/json", "content-length": String(data.length) } : {}), ...headers,
    } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        const enc = res.headers["content-encoding"];
        // Decoding is part of what a client pays, so it stays inside the timed window.
        const plain = enc === "br" ? zlib.brotliDecompressSync(raw) : enc === "gzip" ? zlib.gunzipSync(raw) : raw;
        resolve({ status: res.statusCode ?? 0, ms: performance.now() - t, bytes: raw.length, headers: res.headers, body: plain.toString("utf-8") });
      });
    });
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}

const pct = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

async function run(name: string, make: (i: number) => Promise<Res>) {
  for (let i = 0; i < 20; i++) await make(-1 - i); // warm-up
  const lat: number[] = [];
  const statuses = new Map<number, number>();
  let bytes = 0;
  let next = 0;
  const t0 = performance.now();
  await Promise.all(Array.from({ length: C }, async () => {
    while (next < N) {
      const i = next++;
      const r = await make(i);
      lat.push(r.ms);
      bytes += r.bytes;
      statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
    }
  }));
  const wall = performance.now() - t0;
  lat.sort((a, b) => a - b);
  const row = {
    endpoint: name, n: lat.length, rps: Math.round((lat.length / wall) * 1000),
    p50: +pct(lat, 50).toFixed(2), p95: +pct(lat, 95).toFixed(2), p99: +pct(lat, 99).toFixed(2),
    avgWireBytes: Math.round(bytes / lat.length), status: Object.fromEntries(statuses),
  };
  console.log(JSON.stringify(row));
  return row;
}

const note = (id: string, i: number) => ({
  id, workspaceId: "ws1", title: `Note ${i}`, content: `# Heading ${i}\n\n` + "Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(20),
  tags: ["a", "b"], isPinned: false, isShared: false, isFavorite: false, folder: "General",
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", wordCount: 160, readingTime: 1,
});

async function main() {
  const tImport = performance.now();
  const mod = await import(pathToFileURL(ENTRY).href);
  const importMs = performance.now() - tImport;
  const app = mod.default;
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as any).port;
  // Let the (unreachable) Mongo connect attempt settle so every request sees the file backend.
  for (let i = 0; i < 50; i++) {
    const h = await req("GET", "/api/health");
    if (h.status === 200 && !/"mongoState":2/.test(h.body)) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  console.log(JSON.stringify({ entry: path.relative(process.cwd(), ENTRY), importMs: +importMs.toFixed(0), N, C, NOTES }));

  for (let i = 0; i < NOTES; i++) {
    const r = await req("PUT", `/api/v2/notes/seed-${i}`, { baseRev: null, note: note(`seed-${i}`, i) });
    if (r.status !== 200) throw new Error(`seed failed ${r.status} ${r.body.slice(0, 200)}`);
  }
  const first = await req("GET", "/api/v2/notes/changes?since=0&limit=500");
  const etag = first.headers.etag as string | undefined;

  const rows = [];
  rows.push(await run("GET /api/health", () => req("GET", "/api/health")));
  rows.push(await run(`GET /api/v2/notes/changes (${NOTES} notes)`, () => req("GET", "/api/v2/notes/changes?since=0&limit=500")));
  rows.push(await run("GET /api/v2/notes/changes (If-None-Match)", () => req("GET", "/api/v2/notes/changes?since=0&limit=500", undefined, etag ? { "if-none-match": etag } : {})));
  rows.push(await run("GET /api/v2/notes/changes (delta, empty)", () => req("GET", `/api/v2/notes/changes?since=${NOTES}`)));
  // Autosave pattern: each request updates one note (spread over the seeded set so writers rarely collide).
  const revs = new Map<string, number>();
  rows.push(await run("PUT /api/v2/notes/:id (update)", async (i) => {
    const id = `seed-${Math.abs(i) % NOTES}`;
    const r = await req("PUT", `/api/v2/notes/${id}`, { baseRev: revs.get(id) ?? 1, note: note(id, i) });
    if (r.status === 200) revs.set(id, JSON.parse(r.body).note.rev);
    else if (r.status === 409) revs.set(id, JSON.parse(r.body).current?.rev ?? 1);
    return r;
  }));
  rows.push(await run("GET /api/folders (legacy)", () => req("GET", "/api/folders")));
  rows.push(await run("GET /api/usage", () => req("GET", "/api/usage")));

  const out = { entry: path.relative(process.cwd(), ENTRY), importMs: +importMs.toFixed(0), N, C, NOTES, changesFullEtag: etag ?? null, changesFullHeaders: first.headers, rows };
  if (OUT) fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  server.close();
  agent.destroy();
  setTimeout(() => process.exit(0), 50).unref();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
