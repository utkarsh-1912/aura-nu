/**
 * Initial-JS budget check for a production build.
 *
 *   node tests/perf/bundleBudget.mjs [distDir=dist] [--json out.json]
 *
 * Builds the static-import graph of the emitted chunks (minified `import ... from"./x.js"` / `import"./x.js"`;
 * dynamic import() edges are NOT followed) and reports gzip bytes for:
 *   - shell: what index.html loads (entry script + modulepreloads + entry CSS)
 *   - shell + each lazy route chunk named below (what a first visit to that route downloads)
 * Also fails if server-only code (Gemini SDK, Postgres driver or SQL, express) leaked into the client.
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const argv = process.argv.slice(2);
const jsonIdx = argv.indexOf("--json");
const out = jsonIdx >= 0 ? argv[jsonIdx + 1] : null;
const dist = path.resolve(argv.find((a, i) => !a.startsWith("--") && i !== jsonIdx + 1) ?? "dist");
const assets = path.join(dist, "assets");

const BUDGET = { marketingHome: 200 * 1024, workspace: 400 * 1024 };
const ROUTES = { marketingHome: ["MarketingRouter", "HomePage"], workspace: ["WorkspacePage"] };

const gz = (f) => zlib.gzipSync(fs.readFileSync(f), { level: 9 }).length;
const files = fs.readdirSync(assets);
const js = files.filter((f) => f.endsWith(".js"));

const edges = new Map();
for (const f of js) {
  const src = fs.readFileSync(path.join(assets, f), "utf-8");
  const deps = new Set();
  // static: import{a}from"./x.js" | import"./x.js" | export{a}from"./x.js"
  for (const m of src.matchAll(/(?:import|export)\s*(?:[\w${},*\s]+?\s*from\s*)?["']\.\/([\w.-]+\.js)["']/g)) deps.add(m[1]);
  edges.set(f, deps);
}
const closure = (roots) => {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f) || !edges.has(f)) continue;
    seen.add(f);
    stack.push(...edges.get(f));
  }
  return seen;
};
const cssFor = (jsSet) => {
  // Vite emits a chunk's CSS with the same name stem (e.g. WorkspacePage-xxx.css).
  const stems = new Set([...jsSet].map((f) => f.replace(/-[\w-]{8}\.js$/, "")));
  return files.filter((f) => f.endsWith(".css") && stems.has(f.replace(/-[\w-]{8}\.css$/, "")));
};

const html = fs.readFileSync(path.join(dist, "index.html"), "utf-8");
const shellJs = [...html.matchAll(/(?:src|href)="\/assets\/([\w.-]+\.js)"/g)].map((m) => m[1]);
const shellCss = [...html.matchAll(/href="\/assets\/([\w.-]+\.css)"/g)].map((m) => m[1]);
const shell = closure(shellJs);
const sum = (list) => list.reduce((n, f) => n + gz(path.join(assets, f)), 0);

const report = { dist, shell: { js: [...shell].sort(), jsGzip: sum([...shell]), cssGzip: sum(shellCss) }, routes: {}, leaks: [] };
for (const [name, prefixes] of Object.entries(ROUTES)) {
  const roots = js.filter((f) => prefixes.some((p) => f.startsWith(p + "-")));
  const all = closure([...shellJs, ...roots]);
  const extraCss = cssFor(new Set([...all].filter((f) => !shell.has(f))));
  report.routes[name] = {
    roots, chunks: all.size, jsGzip: sum([...all]), cssGzip: sum([...shellCss, ...extraCss]),
    budget: BUDGET[name], withinBudget: sum([...all]) <= BUDGET[name],
  };
}
const LEAK = [/generativelanguage\.googleapis\.com/, /GoogleGenAI/, /pg_advisory_xact_lock/, /CREATE TABLE IF NOT EXISTS aura_/, /express\.Router/];
for (const f of js) {
  const src = fs.readFileSync(path.join(assets, f), "utf-8");
  for (const re of LEAK) if (re.test(src)) report.leaks.push(`${f}: ${re}`);
}
report.totalJsGzip = sum(js);
report.totalCssGzip = sum(files.filter((f) => f.endsWith(".css")));

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
console.log(`shell: ${shell.size} chunks, JS ${kb(report.shell.jsGzip)} gzip, CSS ${kb(report.shell.cssGzip)} gzip`);
for (const [n, r] of Object.entries(report.routes)) {
  console.log(`${n}: ${r.chunks} chunks, JS ${kb(r.jsGzip)} gzip (budget ${kb(r.budget)}) ${r.withinBudget ? "OK" : "OVER"}, CSS ${kb(r.cssGzip)}`);
}
console.log(`all JS ${kb(report.totalJsGzip)} gzip, all CSS ${kb(report.totalCssGzip)} gzip; server-only leaks: ${report.leaks.length ? report.leaks.join(", ") : "none"}`);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
if (report.leaks.length || Object.values(report.routes).some((r) => !r.withinBudget)) process.exitCode = 1;
