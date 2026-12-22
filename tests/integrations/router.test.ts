// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { requireAuth } from "../../server/auth";
import { createIntegrationsRouter } from "../../server/integrations/router";
import { signPayload } from "../../server/integrations/crypto";
import { DEFAULT_ENDPOINTS, type Endpoints } from "../../server/integrations/types";
import { authConfig, bearer } from "../server/harness";

const KEY = randomBytes(32).toString("base64");
let seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let reply: (u: string, body: string) => { status?: number; json?: unknown } = () => ({ json: { ok: true } });
let upstream: http.Server;
let base = "";

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
      const r = reply(req.url!, body);
      res.statusCode = r.status ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

let clock = Date.parse("2026-12-01T10:00:00Z");
async function makeApp(env: Record<string, string | undefined> = { INTEGRATIONS_ENCRYPTION_KEY: KEY, AURA_PUBLIC_URL: "https://aura.example" }, extra: Record<string, unknown> = {}) {
  const cfg = await authConfig();
  const logs: string[] = [];
  const { router, publicRouter, store } = createIntegrationsRouter({
    memory: true, env, production: false, allowPrivate: true, strictHosts: false, now: () => clock,
    endpoints: Object.fromEntries(Object.keys(DEFAULT_ENDPOINTS).map((k) => [k, base])) as Endpoints,
    log: (m, meta) => logs.push(`${m} ${JSON.stringify(meta ?? {})}`), ...extra,
  });
  const app = express();
  app.use("/hooks/integrations", publicRouter); // before the JSON parser, as in production
  app.use(express.json({ limit: "1mb" }));
  app.use("/api", requireAuth(() => cfg));
  app.use("/api/integrations", router);
  return { app, store, logs };
}
beforeEach(() => { seen = []; reply = () => ({ json: { ok: true } }); clock = Date.parse("2026-12-01T10:00:00Z"); });

const A = "alice@example.com", B = "bob@example.com";

describe("auth", () => {
  it("401 without a token on every authenticated route", async () => {
    const { app } = await makeApp();
    const routes: Array<[string, string]> = [
      ["get", "/api/integrations"], ["post", "/api/integrations/connections"], ["get", "/api/integrations/connections/conn_abcdefgh1234"],
      ["patch", "/api/integrations/connections/conn_abcdefgh1234"], ["delete", "/api/integrations/connections/conn_abcdefgh1234"],
      ["post", "/api/integrations/connections/conn_abcdefgh1234/test"], ["post", "/api/integrations/connections/conn_abcdefgh1234/actions/send_message"],
      ["get", "/api/integrations/connections/conn_abcdefgh1234/activity"], ["get", "/api/integrations/events"], ["post", "/api/integrations/oauth/google_drive/start"],
      ["put", "/api/integrations/connections/conn_abcdefgh1234/calendar-items"], ["post", "/api/integrations/connections/conn_abcdefgh1234/rotate"],
    ];
    for (const [m, u] of routes) expect((await (request(app) as any)[m](u).send({})).status, `${m} ${u}`).toBe(401);
  });
  it("router itself refuses requests without an identity even if mounted without requireAuth", async () => {
    const { router } = createIntegrationsRouter({ memory: true, env: {} });
    const app = express(); app.use(express.json()); app.use("/x", router);
    expect((await request(app).get("/x")).status).toBe(401);
  });
});

describe("overview + honest status", () => {
  it("lists OAuth connectors as requires_setup with their env vars and no connections", async () => {
    const { app } = await makeApp();
    const r = await request(app).get("/api/integrations").set(await bearer(A));
    expect(r.status).toBe(200);
    expect(r.body.connections).toEqual([]);
    expect(r.body.encryptionConfigured).toBe(true);
    const drive = r.body.connectors.find((c: any) => c.id === "google_drive");
    expect(drive.status).toBe("requires_setup");
    expect(drive.missingEnv).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]);
    expect(r.body.connectors.find((c: any) => c.id === "github").status).toBe("available");
  });
  it("without the encryption key, secret-storing connectors refuse to connect (503)", async () => {
    const { app } = await makeApp({});
    const r = await request(app).post("/api/integrations/connections").set(await bearer(A)).send({ connectorId: "slack_webhook", credentials: { url: `${base}/services/x` } });
    expect(r.status).toBe(503);
    expect(r.body).toMatchObject({ error: "requires_setup", missingEnv: ["INTEGRATIONS_ENCRYPTION_KEY"] });
  });
});

describe("connection lifecycle", () => {
  it("connect -> test -> action -> activity -> disconnect, never leaking the secret", async () => {
    const { app, store, logs } = await makeApp();
    const h = await bearer(A);
    const secretUrl = `${base}/services/T000/B000/SECRETPART`;
    const c = await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "slack_webhook", label: "Team channel", credentials: { url: secretUrl } });
    expect(c.status).toBe(201);
    const id = c.body.connection.id;
    expect(c.body.connection).toMatchObject({ label: "Team channel", secretFields: ["url"], status: "active", canManage: true });
    expect(JSON.stringify(c.body)).not.toContain("SECRETPART");

    const stored = await store.connections.get(id);
    expect(stored!.secret).toMatch(/^v1\./);
    expect(JSON.stringify(stored)).not.toContain("SECRETPART"); // encrypted at rest

    const t = await request(app).post(`/api/integrations/connections/${id}/test`).set(h);
    expect(t.body).toMatchObject({ ok: true });
    expect(seen.at(-1)!.url).toBe("/services/T000/B000/SECRETPART");

    const a = await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(h).send({ args: { text: "hello" } });
    expect(a.body).toEqual({ ok: true, result: { delivered: true } });

    const list = await request(app).get("/api/integrations").set(h);
    expect(JSON.stringify(list.body)).not.toContain("SECRETPART");
    expect(list.body.connections[0].lastTest.ok).toBe(true);

    const act = await request(app).get(`/api/integrations/connections/${id}/activity`).set(h);
    expect(act.body.activity.map((e: any) => e.kind)).toEqual(["action", "test", "connect"]);

    expect((await request(app).delete(`/api/integrations/connections/${id}`).set(h)).body).toEqual({ ok: true, revoked: false });
    expect(await store.connections.get(id)).toBeNull();
    expect((await request(app).get(`/api/integrations/connections/${id}`).set(h)).status).toBe(404);
    expect(logs.join("\n")).not.toContain("SECRETPART");
  });

  it("other users cannot see, use or delete a connection (404)", async () => {
    const { app } = await makeApp();
    const c = await request(app).post("/api/integrations/connections").set(await bearer(A)).send({ connectorId: "discord_webhook", credentials: { url: `${base}/api/webhooks/1/x` } });
    const id = c.body.connection.id;
    const hb = await bearer(B);
    expect((await request(app).get(`/api/integrations/connections/${id}`).set(hb)).status).toBe(404);
    expect((await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(hb).send({ args: { text: "x" } })).status).toBe(404);
    expect((await request(app).delete(`/api/integrations/connections/${id}`).set(hb)).status).toBe(404);
    expect((await request(app).get("/api/integrations").set(hb)).body.connections).toEqual([]);
  });

  it("refuses credentials the provider rejects on connect and redacts the token from the error", async () => {
    const { app, store } = await makeApp();
    reply = () => ({ status: 401, json: { message: "Bad credentials for ghp_abcdefghijklmnopqrstuvwxyz" } });
    const r = await request(app).post("/api/integrations/connections").set(await bearer(A)).send({ connectorId: "github", credentials: { token: "ghp_abcdefghijklmnopqrstuvwxyz" } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("credentials_rejected");
    expect(JSON.stringify(r.body)).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz");
    expect(await store.connections.all()).toEqual([]);
  });

  it("verifies API keys before saving and records the result", async () => {
    const { app } = await makeApp();
    reply = () => ({ json: { login: "octocat" } });
    const r = await request(app).post("/api/integrations/connections").set(await bearer(A)).send({ connectorId: "github", credentials: { token: "ghp_validtoken" }, config: { defaultRepo: "o/r" } });
    expect(r.status).toBe(201);
    expect(r.body.connection.lastTest).toMatchObject({ ok: true, message: "Authenticated as octocat" });
    expect(r.body.connection.config).toEqual({ defaultRepo: "o/r" });
  });

  it("PATCH only accepts declared non-secret fields", async () => {
    const { app } = await makeApp();
    reply = () => ({ json: { login: "o" } });
    const h = await bearer(A);
    const id = (await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "github", credentials: { token: "t1234567" } })).body.connection.id;
    expect((await request(app).patch(`/api/integrations/connections/${id}`).set(h).send({ config: { token: "x" } })).status).toBe(400);
    const ok = await request(app).patch(`/api/integrations/connections/${id}`).set(h).send({ label: "Main", config: { defaultRepo: "a/b" } });
    expect(ok.body.connection).toMatchObject({ label: "Main", config: { defaultRepo: "a/b" } });
  });

  it("idempotency keys replay the first result instead of sending twice", async () => {
    const { app } = await makeApp();
    const h = await bearer(A);
    const id = (await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "slack_webhook", credentials: { url: `${base}/services/a` } })).body.connection.id;
    const first = await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(h).set("Idempotency-Key", "run1:step-a").send({ args: { text: "once" } });
    const second = await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(h).set("Idempotency-Key", "run1:step-a").send({ args: { text: "once" } });
    expect(first.body.ok).toBe(true);
    expect(second.body).toMatchObject({ ok: true, replayed: true });
    expect(seen.filter((s) => s.url === "/services/a")).toHaveLength(1);
  });

  it("rate-limits actions per connection", async () => {
    const { app } = await makeApp();
    const h = await bearer(A);
    const id = (await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "slack_webhook", credentials: { url: `${base}/services/a` } })).body.connection.id;
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) statuses.push((await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(h).send({ args: { text: `${i}` } })).status);
    expect(statuses.slice(0, 30).every((s) => s === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  it("validation errors come back as ok:false with a 400", async () => {
    const { app } = await makeApp();
    const h = await bearer(A);
    const id = (await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "slack_webhook", credentials: { url: `${base}/services/a` } })).body.connection.id;
    const r = await request(app).post(`/api/integrations/connections/${id}/actions/send_message`).set(h).send({ args: {} });
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false, error: "text is required", code: "invalid_args" });
    expect((await request(app).post(`/api/integrations/connections/${id}/actions/create_issue`).set(h).send({ args: {} })).status).toBe(404);
  });

  it("blocks webhook URLs on private networks when private networks are not allowed", async () => {
    const { app } = await makeApp(undefined, { allowPrivate: false });
    const r = await request(app).post("/api/integrations/connections").set(await bearer(A)).send({ connectorId: "webhook_out", credentials: { url: "https://169.254.169.254/latest" } });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("invalid_url");
  });
});

describe("incoming webhooks", () => {
  async function setup() {
    const ctx = await makeApp();
    const h = await bearer(A);
    const c = await request(ctx.app).post("/api/integrations/connections").set(h).send({ connectorId: "webhook_in", label: "CI" });
    expect(c.status).toBe(201);
    return { ...ctx, h, id: c.body.connection.id as string, secret: c.body.reveal.signingSecret as string, url: c.body.connection.incomingUrl as string };
  }
  it("returns a public endpoint URL and a signing secret once", async () => {
    const s = await setup();
    expect(s.url).toBe(`https://aura.example/hooks/integrations/in/${s.id}`);
    expect(s.secret).toMatch(/^whsec_/);
    const again = await request(s.app).get(`/api/integrations/connections/${s.id}`).set(s.h);
    expect(JSON.stringify(again.body)).not.toContain(s.secret);
  });
  it("accepts a signed request, queues the event, and rejects a replay", async () => {
    const s = await setup();
    const raw = JSON.stringify({ event: "build.finished", status: "green" });
    const sig = signPayload(s.secret, raw, clock).header;
    const post = () => request(s.app).post(`/hooks/integrations/in/${s.id}`).set("content-type", "application/json").set("x-aura-signature", sig).send(raw);
    const ok = await post();
    expect(ok.status).toBe(202);
    expect((await post()).status).toBe(409);
    const ev = await request(s.app).get("/api/integrations/events?after=0").set(s.h);
    expect(ev.body.events).toHaveLength(1);
    expect(ev.body.events[0]).toMatchObject({ connectionId: s.id, event: "build.finished", payload: { event: "build.finished", status: "green" } });
    expect((await request(s.app).get("/api/integrations/events?after=0").set(await bearer(B))).body.events).toEqual([]);
  });
  it("rejects unsigned, wrongly signed, expired and tampered requests", async () => {
    const s = await setup();
    const raw = JSON.stringify({ a: 1 });
    const url = `/hooks/integrations/in/${s.id}`;
    expect((await request(s.app).post(url).set("content-type", "application/json").send(raw)).body).toEqual({ error: "invalid_signature", reason: "missing" });
    expect((await request(s.app).post(url).set("x-aura-signature", signPayload("whsec_wrong", raw, clock).header).send(raw)).status).toBe(401);
    expect((await request(s.app).post(url).set("x-aura-signature", signPayload(s.secret, raw, clock - 10 * 60_000).header).send(raw)).body.reason).toBe("expired");
    expect((await request(s.app).post(url).set("x-aura-signature", signPayload(s.secret, raw, clock).header).send(JSON.stringify({ a: 2 }))).body.reason).toBe("mismatch");
    expect((await request(s.app).post("/hooks/integrations/in/conn_doesnotexist1").send(raw)).status).toBe(404);
  });
  it("rotating the secret invalidates the old one", async () => {
    const s = await setup();
    const rot = await request(s.app).post(`/api/integrations/connections/${s.id}/rotate`).set(s.h);
    const raw = "{}";
    expect((await request(s.app).post(`/hooks/integrations/in/${s.id}`).set("x-aura-signature", signPayload(s.secret, raw, clock).header).send(raw)).status).toBe(401);
    expect((await request(s.app).post(`/hooks/integrations/in/${s.id}`).set("x-aura-signature", signPayload(rot.body.reveal.signingSecret, raw, clock).header).send(raw)).status).toBe(202);
  });
  it("fails closed when mounted after the JSON parser", async () => {
    const { publicRouter } = createIntegrationsRouter({ memory: true, env: { INTEGRATIONS_ENCRYPTION_KEY: KEY } });
    const app = express(); app.use(express.json()); app.use("/hooks/integrations", publicRouter);
    const r = await request(app).post("/hooks/integrations/in/conn_abcdefgh1234").set("content-type", "application/json").send("{}");
    expect(r.status).toBe(500);
    expect(r.body.error).toBe("misconfigured");
  });
});

describe("calendar feed", () => {
  it("serves published reminders at the secret URL and 404s after rotation", async () => {
    const { app } = await makeApp({});
    const h = await bearer(A);
    const c = await request(app).post("/api/integrations/connections").set(h).send({ connectorId: "calendar_ics", label: "My reminders" });
    expect(c.status).toBe(201); // works without the encryption key: only a hash of the token is stored
    const feed = new URL(c.body.reveal.feedUrl, "http://x").pathname;
    await request(app).put(`/api/integrations/connections/${c.body.connection.id}/calendar-items`).set(h).send({ items: [{ id: "r1", title: "Renew domain", start: "2026-12-30" }] });
    const ics = await request(app).get(feed);
    expect(ics.status).toBe(200);
    expect(ics.headers["content-type"]).toMatch(/text\/calendar/);
    expect(ics.text).toContain("SUMMARY:Renew domain");
    expect(ics.text).toContain("X-WR-CALNAME:My reminders");
    await request(app).post(`/api/integrations/connections/${c.body.connection.id}/rotate`).set(h);
    expect((await request(app).get(feed)).status).toBe(404);
    expect((await request(app).get("/hooks/integrations/ics/abc.ics")).status).toBe(404);
  });
});

describe("OAuth", () => {
  const env = { INTEGRATIONS_ENCRYPTION_KEY: KEY, AURA_PUBLIC_URL: "https://aura.example", GOOGLE_OAUTH_CLIENT_ID: "cid.apps", GOOGLE_OAUTH_CLIENT_SECRET: "csecret" };
  async function start(app: express.Express) {
    const r = await request(app).post("/api/integrations/oauth/google_drive/start").set(await bearer(A)).send({ label: "My Drive", config: { folderId: "folder12345" } });
    expect(r.status).toBe(200);
    const u = new URL(r.body.authorizeUrl);
    const cookie = String(r.headers["set-cookie"]?.[0] ?? "").split(";")[0];
    return { u, cookie };
  }

  it("requires setup when the client credentials are missing", async () => {
    const { app } = await makeApp();
    const r = await request(app).post("/api/integrations/oauth/google_drive/start").set(await bearer(A)).send({});
    expect(r.status).toBe(503);
    expect(r.body.missingEnv).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]);
  });

  it("builds an authorize URL with state, PKCE S256 and the callback, and binds the browser", async () => {
    const { app } = await makeApp(env);
    const { u, cookie } = await start(app);
    expect(u.pathname).toBe("/o/oauth2/v2/auth");
    expect(u.searchParams.get("client_id")).toBe("cid.apps");
    expect(u.searchParams.get("redirect_uri")).toBe("https://aura.example/hooks/integrations/oauth/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(u.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(cookie).toMatch(/^aura_oauth_bind=/);
  });

  it("callback exchanges the code with the PKCE verifier, stores encrypted tokens, and the state is single use", async () => {
    const { app, store } = await makeApp(env);
    const { u, cookie } = await start(app);
    reply = (url) => url === "/token"
      ? { json: { access_token: "ya29.accesstokenvalue", refresh_token: "1//refreshtokenvalue12345678901", expires_in: 3600, scope: "drive.file" } }
      : { json: { user: { emailAddress: "alice@gmail.com" } } };
    const state = u.searchParams.get("state")!;
    const cb = await request(app).get(`/hooks/integrations/oauth/callback?code=authcode&state=${state}`).set("Cookie", cookie);
    expect(cb.status).toBe(303);
    expect(cb.headers.location).toMatch(/^https:\/\/aura\.example\/integrations\?connected=conn_/);
    const token = seen.find((s) => s.url === "/token")!;
    const form = new URLSearchParams(token.body);
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("authcode");
    expect(form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(form.get("client_secret")).toBe("csecret");
    const rows = await store.connections.all();
    expect(rows).toHaveLength(1);
    expect(rows[0].value).toMatchObject({ ownerEmail: A, connectorId: "google_drive", label: "My Drive", config: { folderId: "folder12345" }, account: "alice@gmail.com" });
    expect(JSON.stringify(rows[0].value)).not.toContain("ya29.accesstokenvalue");
    const again = await request(app).get(`/hooks/integrations/oauth/callback?code=authcode&state=${state}`).set("Cookie", cookie);
    expect(again.headers.location).toContain("integration_error=invalid_state");
  });

  it("rejects a callback from another browser (no binding cookie) and expired state", async () => {
    const { app } = await makeApp(env);
    const a = await start(app);
    const r = await request(app).get(`/hooks/integrations/oauth/callback?code=c&state=${a.u.searchParams.get("state")}`);
    expect(r.headers.location).toContain("integration_error=browser_mismatch");
    const b = await start(app);
    clock += 11 * 60_000;
    const late = await request(app).get(`/hooks/integrations/oauth/callback?code=c&state=${b.u.searchParams.get("state")}`).set("Cookie", b.cookie);
    expect(late.headers.location).toContain("integration_error=invalid_state");
    expect(seen.filter((s) => s.url === "/token")).toHaveLength(0);
  });

  it("refreshes an expired access token before calling the API", async () => {
    const { app } = await makeApp(env);
    const { u, cookie } = await start(app);
    reply = (url) => url === "/token" ? { json: { access_token: "ya29.first", refresh_token: "1//refresh", expires_in: 3600 } } : { json: { user: { emailAddress: "a@g.co" } } };
    const cb = await request(app).get(`/hooks/integrations/oauth/callback?code=c&state=${u.searchParams.get("state")}`).set("Cookie", cookie);
    const id = new URL(cb.headers.location).searchParams.get("connected")!;
    clock += 2 * 3_600_000;
    seen = [];
    reply = (url) => url === "/token" ? { json: { access_token: "ya29.second", expires_in: 3600 } } : { json: { id: "f", name: "n", webViewLink: "w" } };
    const r = await request(app).post(`/api/integrations/connections/${id}/actions/export_note`).set(await bearer(A)).send({ args: { title: "T", content: "c" } });
    expect(r.body.ok).toBe(true);
    expect(new URLSearchParams(seen[0].body).get("grant_type")).toBe("refresh_token");
    expect(seen[1].headers.authorization).toBe("Bearer ya29.second");
  });
});
