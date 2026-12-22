// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import http from "node:http";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { requireAuth } from "../../server/auth";
import { createIntegrationsRouter } from "../../server/integrations/router";
import { createHttpClient } from "../../server/integrations/http";
import { getConnector } from "../../server/integrations/registry";
import { calendarWindow, conferenceLinkIn, fromGoogleEvent, fromGraphEvent, safeHttpsUrl } from "../../server/integrations/connectors/oauthConnectors";
import { DEFAULT_ENDPOINTS, type ConnectorContext, type Endpoints } from "../../server/integrations/types";
import { authConfig, bearer } from "../server/harness";

const KEY = randomBytes(32).toString("base64");
type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };
let seen: Seen[] = [];
let reply: (s: Seen) => { status?: number; json?: unknown } = () => ({ json: {} });
let upstream: http.Server;
let base = "";

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const s = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(s);
      const r = reply(s);
      res.statusCode = r.status ?? 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

let clock = Date.parse("2026-12-22T09:00:00Z");
beforeEach(() => { seen = []; reply = () => ({ json: {} }); clock = Date.parse("2026-12-22T09:00:00Z"); });
const endpoints = () => Object.fromEntries(Object.keys(DEFAULT_ENDPOINTS).map((k) => [k, base])) as Endpoints;

const GOOGLE_EVENTS = {
  items: [
    {
      id: "g1", summary: "Weekly sync", status: "confirmed",
      start: { dateTime: "2026-12-22T10:00:00+01:00" }, end: { dateTime: "2026-12-22T10:30:00+01:00" },
      attendees: [
        { email: "Alice@Example.com", displayName: "Alice", responseStatus: "accepted", organizer: true },
        { email: "me@example.com", self: true, responseStatus: "needsAction" },
        { email: "room@resource.calendar.google.com", resource: true },
      ],
      hangoutLink: "https://meet.google.com/abc-defg-hij", htmlLink: "https://www.google.com/calendar/event?eid=x",
      organizer: { email: "alice@example.com", displayName: "Alice" },
    },
    { id: "g2", summary: "Cancelled", status: "cancelled", start: { dateTime: "2026-12-22T11:00:00Z" }, end: { dateTime: "2026-12-22T12:00:00Z" } },
    { id: "g3", summary: "Declined", start: { dateTime: "2026-12-22T11:00:00Z" }, end: { dateTime: "2026-12-22T12:00:00Z" }, attendees: [{ email: "me@example.com", self: true, responseStatus: "declined" }] },
    { id: "g4", summary: "Offsite", start: { date: "2026-12-23" }, end: { date: "2026-12-24" }, location: "Zoom https://acme.zoom.us/j/123?pwd=x", htmlLink: "javascript:alert(1)" },
  ],
};
const GRAPH_EVENTS = {
  value: [
    {
      id: "m1", subject: "Design review", isAllDay: false, isCancelled: false,
      start: { dateTime: "2026-12-22T13:00:00.0000000", timeZone: "UTC" }, end: { dateTime: "2026-12-22T14:00:00.0000000", timeZone: "UTC" },
      attendees: [{ type: "required", emailAddress: { name: "Bob", address: "bob@contoso.com" }, status: { response: "tentativelyAccepted" } }, { type: "resource", emailAddress: { name: "Room 1", address: "room1@contoso.com" } }],
      organizer: { emailAddress: { name: "Bob", address: "bob@contoso.com" } },
      onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/abc" }, webLink: "https://outlook.office365.com/owa/?itemid=m1",
    },
    { id: "m2", subject: "Gone", isCancelled: true, start: { dateTime: "2026-12-22T15:00:00", timeZone: "UTC" }, end: { dateTime: "2026-12-22T16:00:00", timeZone: "UTC" } },
    { id: "m3", subject: "Weekly sync", start: { dateTime: "2026-12-22T09:00:00", timeZone: "UTC" }, end: { dateTime: "2026-12-22T09:30:00", timeZone: "UTC" } },
  ],
};

describe("calendar mapping", () => {
  const c = { id: "conn_abcdefgh1234", connectorId: "google_calendar" };
  it("maps Google events: attendees, Meet link, drops cancelled/declined, all-day and unsafe links", () => {
    const out = GOOGLE_EVENTS.items.map((e) => fromGoogleEvent(e, c));
    expect(out[1]).toBeNull();
    expect(out[2]).toBeNull();
    expect(out[0]).toMatchObject({
      id: "conn_abcdefgh1234:g1", title: "Weekly sync", start: "2026-12-22T09:00:00.000Z", end: "2026-12-22T09:30:00.000Z", allDay: false,
      conferenceUrl: "https://meet.google.com/abc-defg-hij", organizer: { name: "Alice", email: "alice@example.com" },
    });
    expect(out[0]!.attendees).toEqual([
      { name: "Alice", email: "alice@example.com", response: "accepted", organizer: true, self: false },
      { name: null, email: "me@example.com", response: "none", organizer: false, self: true },
    ]);
    expect(out[3]).toMatchObject({ allDay: true, start: "2026-12-23", end: "2026-12-24", conferenceUrl: "https://acme.zoom.us/j/123?pwd=x", htmlLink: null });
  });
  it("maps Graph events in UTC with the Teams join link", () => {
    const out = GRAPH_EVENTS.value.map((e) => fromGraphEvent(e, { id: "conn_m", connectorId: "microsoft365" }));
    expect(out[1]).toBeNull();
    expect(out[0]).toMatchObject({ start: "2026-12-22T13:00:00.000Z", end: "2026-12-22T14:00:00.000Z", conferenceUrl: "https://teams.microsoft.com/l/meetup-join/abc", title: "Design review" });
    expect(out[0]!.attendees).toEqual([{ name: "Bob", email: "bob@contoso.com", response: "tentative", organizer: true, self: false }]);
  });
  it("only https links pass; conference links are found in text", () => {
    expect(safeHttpsUrl("http://meet.google.com/x")).toBeNull();
    expect(safeHttpsUrl("https://user:pw@zoom.us/j/1")).toBeNull();
    expect(safeHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(conferenceLinkIn("Dial in: https://teams.microsoft.com/l/x) thanks")).toBe("https://teams.microsoft.com/l/x");
    expect(conferenceLinkIn("https://evil.example/zoom.us/j/1")).toBeNull();
  });
  it("validates the window", () => {
    expect(calendarWindow({}, clock)).toEqual({ hours: 24, from: "2026-12-22T09:00:00.000Z", to: "2026-12-23T09:00:00.000Z" });
    expect(() => calendarWindow({ hours: 0 }, clock)).toThrow(/hours/);
    expect(() => calendarWindow({ hours: 500 }, clock)).toThrow(/hours/);
  });
});

describe("list_events actions", () => {
  const ctx = (): ConnectorContext => ({
    http: createHttpClient({ allowPrivate: true, allowInsecure: true }), env: {}, now: () => clock, endpoints: endpoints(),
    allowPrivate: true, strictHosts: false, accessToken: async () => "tok-123",
  });
  const conn = (connectorId: string, config: Record<string, string> = {}) => ({ id: "conn_abcdefgh1234", connectorId, label: "Cal", secrets: {}, config });
  const run = (cid: string, args: Record<string, unknown>, cfg?: Record<string, string>) => getConnector(cid)!.actions.find((a) => a.id === "list_events")!.run(args, conn(cid, cfg), ctx());

  it("Google: queries the configured calendar with singleEvents/orderBy/timeMin/timeMax and a bearer token", async () => {
    reply = () => ({ json: GOOGLE_EVENTS });
    const r = (await run("google_calendar", { hours: 6 }, { calendarId: "team@group.calendar.google.com" })) as any;
    const u = new URL(seen[0].url, base);
    expect(u.pathname).toBe("/calendar/v3/calendars/team%40group.calendar.google.com/events");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ singleEvents: "true", orderBy: "startTime", maxResults: "50", timeMin: "2026-12-22T09:00:00.000Z", timeMax: "2026-12-22T15:00:00.000Z" });
    expect(seen[0].headers.authorization).toBe("Bearer tok-123");
    expect(r.events.map((e: any) => e.providerEventId)).toEqual(["g1", "g4"]);
  });
  it("Microsoft: calendarView in UTC", async () => {
    reply = () => ({ json: GRAPH_EVENTS });
    const r = (await run("microsoft365", {})) as any;
    const u = new URL(seen[0].url, base);
    expect(u.pathname).toBe("/v1.0/me/calendarView");
    expect(u.searchParams.get("startDateTime")).toBe("2026-12-22T09:00:00.000Z");
    expect(seen[0].headers.prefer).toBe('outlook.timezone="UTC"');
    expect(r.events.map((e: any) => e.providerEventId)).toEqual(["m1", "m3"]);
  });
  it("403 says the calendar scope or API is missing", async () => {
    reply = () => ({ status: 403, json: { error: { message: "Insufficient Permission" } } });
    await expect(run("google_calendar", {})).rejects.toMatchObject({ code: "insufficient_scope" });
  });
  it("is a read action (no approval gate needed)", () => {
    for (const id of ["google_calendar", "microsoft365"]) expect(getConnector(id)!.actions.find((a) => a.id === "list_events")!.external).toBe(false);
  });
});

describe("GET /api/integrations/calendar/upcoming", () => {
  const A = "alice@example.com", B = "bob@example.com";
  const ENV = {
    INTEGRATIONS_ENCRYPTION_KEY: KEY, AURA_PUBLIC_URL: "https://aura.example",
    GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsecret", MICROSOFT_OAUTH_CLIENT_ID: "mid", MICROSOFT_OAUTH_CLIENT_SECRET: "msecret",
  };
  async function makeApp(env: Record<string, string | undefined> = ENV) {
    const cfg = await authConfig();
    const { router, publicRouter, store } = createIntegrationsRouter({
      memory: true, env, production: false, allowPrivate: true, strictHosts: false, now: () => clock, endpoints: endpoints(), log: () => undefined,
    });
    const app = express();
    app.use("/hooks/integrations", publicRouter);
    app.use(express.json());
    app.use("/api", requireAuth(() => cfg));
    app.use("/api/integrations", router);
    return { app, store };
  }
  /** Runs the real OAuth start + callback against the fake provider. */
  async function connect(app: express.Express, connectorId: string, who = A) {
    const s = await request(app).post(`/api/integrations/oauth/${connectorId}/start`).set(await bearer(who)).send({ label: connectorId });
    expect(s.status).toBe(200);
    const state = new URL(s.body.authorizeUrl).searchParams.get("state")!;
    const cookie = String(s.headers["set-cookie"]?.[0] ?? "").split(";")[0];
    const prev = reply;
    reply = (x) => x.url.endsWith("/token") ? { json: { access_token: `at-${connectorId}`, refresh_token: `rt-${connectorId}`, expires_in: 3600 } } : { json: { userPrincipalName: "me@contoso.com", items: [] } };
    const cb = await request(app).get(`/hooks/integrations/oauth/callback?code=c&state=${state}`).set("Cookie", cookie);
    reply = prev;
    return new URL(cb.headers.location).searchParams.get("connected")!;
  }
  const calendarReply = (x: Seen) => x.url.startsWith("/calendar/v3/") ? { json: GOOGLE_EVENTS } : x.url.startsWith("/v1.0/me/calendarView") ? { json: GRAPH_EVENTS } : { json: {} };

  it("401 without auth; 400 for a bad window", async () => {
    const { app } = await makeApp();
    expect((await request(app).get("/api/integrations/calendar/upcoming")).status).toBe(401);
    expect((await request(app).get("/api/integrations/calendar/upcoming?hours=0").set(await bearer(A))).body.error).toBe("invalid_hours");
  });
  it("requires_setup lists missing env when no calendar connector is configured", async () => {
    const { app } = await makeApp({ INTEGRATIONS_ENCRYPTION_KEY: KEY, AURA_PUBLIC_URL: "https://aura.example" });
    const r = await request(app).get("/api/integrations/calendar/upcoming").set(await bearer(A));
    expect(r.body.status).toBe("requires_setup");
    expect(r.body.connectors.find((c: any) => c.connectorId === "google_calendar").missingEnv).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"]);
    expect(seen).toHaveLength(0);
  });
  it("not_connected when connectors are configured but the user has none", async () => {
    const { app } = await makeApp();
    const r = await request(app).get("/api/integrations/calendar/upcoming").set(await bearer(A));
    expect(r.body).toMatchObject({ status: "not_connected", events: [], sources: [] });
  });
  it("merges Google and Microsoft events sorted by start, dedupes the same meeting, caches 60 s, and is per user", async () => {
    const { app } = await makeApp();
    await connect(app, "google_calendar");
    await connect(app, "microsoft365");
    seen = [];
    reply = calendarReply;
    const r = await request(app).get("/api/integrations/calendar/upcoming?hours=24").set(await bearer(A));
    expect(r.status).toBe(200);
    expect(r.body.status).toBe("ok");
    // "Weekly sync" 09:00Z is in both calendars: kept once.
    expect(r.body.events.map((e: any) => e.title)).toEqual(["Weekly sync", "Design review", "Offsite"]);
    expect(r.body.sources.every((s: any) => s.ok)).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain("at-google_calendar");
    const calls = seen.length;
    await request(app).get("/api/integrations/calendar/upcoming?hours=24").set(await bearer(A));
    expect(seen.length).toBe(calls);
    clock += 61_000;
    await request(app).get("/api/integrations/calendar/upcoming?hours=24").set(await bearer(A));
    expect(seen.length).toBe(calls + 2);
    const other = await request(app).get("/api/integrations/calendar/upcoming").set(await bearer(B));
    expect(other.body.status).toBe("not_connected");
  });
  it("refreshes an expired token before listing", async () => {
    const { app } = await makeApp();
    await connect(app, "google_calendar");
    clock += 2 * 3_600_000;
    seen = [];
    reply = (x) => x.url === "/token" ? { json: { access_token: "at-new", expires_in: 3600 } } : calendarReply(x);
    const r = await request(app).get("/api/integrations/calendar/upcoming").set(await bearer(A));
    expect(r.body.status).toBe("ok");
    expect(new URLSearchParams(seen[0].body).get("grant_type")).toBe("refresh_token");
    expect(seen[1].headers.authorization).toBe("Bearer at-new");
  });
  it("reports a failing connection as partial without hiding the others", async () => {
    const { app, store } = await makeApp();
    const g = await connect(app, "google_calendar");
    await connect(app, "microsoft365");
    reply = (x) => x.url.startsWith("/calendar/v3/") ? { status: 403, json: { error: { message: "nope" } } } : calendarReply(x);
    const r = await request(app).get("/api/integrations/calendar/upcoming").set(await bearer(A));
    expect(r.body.status).toBe("partial");
    expect(r.body.sources.find((s: any) => s.connectionId === g)).toMatchObject({ ok: false, code: "insufficient_scope" });
    expect(r.body.events.map((e: any) => e.connectorId)).toEqual(["microsoft365", "microsoft365"]);
    const act = (await store.activity.get(g))?.entries ?? [];
    expect(act.some((e: any) => e.action === "list_events" && !e.ok)).toBe(true);
  });
});
