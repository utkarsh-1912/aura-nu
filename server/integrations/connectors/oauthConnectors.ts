/**
 * OAuth connectors. Offered only when the client id/secret env vars are set; otherwise listed as
 * "Requires setup" with those variable names. Tokens come from ctx.accessToken() (refreshed by the router).
 */
import { randomUUID } from "node:crypto";
import type { CalendarAttendee, CalendarEvent } from "../../../src/features/integrations/types";
import { IntegrationError, field, jsonCall, providerError, str, type ConnectorContext, type ConnectorDef, type ResolvedConnection } from "../types";
import { toHtml, toMarkdown, toPlainText, truncate } from "./format";

const bearer = async (ctx: ConnectorContext) => {
  if (!ctx.accessToken) throw new IntegrationError("needs_reauth", "connection has no access token");
  return { authorization: `Bearer ${await ctx.accessToken()}` };
};

/** Normalised event input: date-only start => all-day. */
export function eventTimes(a: Record<string, any>) {
  const start = str(a, "start", 40);
  if (Number.isNaN(Date.parse(start))) throw new IntegrationError("invalid_args", "start must be an ISO date or date-time");
  const end = str(a, "end", 40, false);
  if (end && Number.isNaN(Date.parse(end))) throw new IntegrationError("invalid_args", "end must be an ISO date or date-time");
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(start);
  if (allDay) {
    const next = new Date(`${start}T00:00:00Z`); next.setUTCDate(next.getUTCDate() + 1);
    return { allDay, start, end: end && /^\d{4}-\d{2}-\d{2}$/.test(end) ? end : next.toISOString().slice(0, 10) };
  }
  const s = new Date(start);
  const e = end ? new Date(end) : new Date(s.getTime() + 30 * 60_000);
  if (e <= s) throw new IntegrationError("invalid_args", "end must be after start");
  return { allDay, start: s.toISOString(), end: e.toISOString() };
}
const timeZoneOf = (a: Record<string, any>) => {
  const tz = str(a, "timeZone", 64, false);
  if (tz && !/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) throw new IntegrationError("invalid_args", "timeZone must be an IANA zone like Europe/Berlin");
  return tz || "UTC";
};

const eventFields = [
  field("title", "Title", { maxLength: 300 }),
  field("start", "Start", { maxLength: 40, hint: "YYYY-MM-DD for all day, or an ISO date-time" }),
  field("end", "End", { required: false, maxLength: 40 }),
  field("description", "Description", { required: false, maxLength: 8000 }),
  field("timeZone", "Time zone", { required: false, maxLength: 64, placeholder: "Europe/Berlin" }),
];
const exportFields = [field("title", "Title", { maxLength: 300 }), field("content", "Content", { maxLength: 500_000 })];
// eslint-disable-next-line no-control-regex -- strips control characters from untrusted file names
const safeFileName = (t: string) => (t.replace(/[\\/:*?"<>|#%\x00-\x1f]+/g, " ").trim().slice(0, 120) || "Untitled");

// ── Calendar reads (upcoming events) ─────────────────────────────────────

/** Most events one list call returns per connection. */
export const MAX_CALENDAR_EVENTS = 50;
const MAX_ATTENDEES = 50;
const EMAIL_RE = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/;
/** Known meeting hosts, for links found in a location or description. */
const CONFERENCE_RE = /https:\/\/(?:[A-Za-z0-9-]+\.)*(?:zoom\.us|zoomgov\.com|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|meet\.jit\.si|gotomeet\.me|chime\.aws)\/[^\s"'<>)\]]*/i;

/** Only absolute https URLs (no credentials) reach the client, so a link can never be javascript: or data:. */
export function safeHttpsUrl(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 2000) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
}
export const conferenceLinkIn = (...texts: unknown[]): string | null => {
  for (const t of texts) if (typeof t === "string") { const m = CONFERENCE_RE.exec(t.slice(0, 20_000)); if (m) return safeHttpsUrl(m[0]); }
  return null;
};
const clip = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const emailOf = (v: unknown): string | null => (typeof v === "string" && EMAIL_RE.test(v.trim()) ? v.trim().toLowerCase() : null);
const isoOf = (v: unknown): string | null => {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

/** List window from action args: `hours` ahead of now (1..168, default 24). Events already running are included. */
export function calendarWindow(a: Record<string, any>, now: number) {
  const raw = a.hours === undefined || a.hours === "" ? 24 : Number(a.hours);
  if (!Number.isFinite(raw) || raw < 1 || raw > 168) throw new IntegrationError("invalid_args", "hours must be between 1 and 168");
  const hours = Math.round(raw);
  return { hours, from: new Date(now).toISOString(), to: new Date(now + hours * 3_600_000).toISOString() };
}

/** GET that maps 403 to a clear scope message (the token works but may not cover calendar reads). */
async function readCalendar(ctx: ConnectorContext, provider: string, url: string, headers: Record<string, string>) {
  const res = await ctx.http.request({ url, headers, maxResponseBytes: 2 * 1024 * 1024 });
  const j = res.json() as any;
  if (res.status === 403) {
    throw new IntegrationError("insufficient_scope", `${provider} refused to list events (403). Connect the calendar again to grant read access, or check that the calendar API is enabled.`, 400);
  }
  if (res.status < 200 || res.status >= 300) throw providerError(provider, res.status, j?.error?.message ?? j?.error_description);
  return j;
}

const googleResponse = (s: unknown): CalendarAttendee["response"] =>
  s === "accepted" ? "accepted" : s === "declined" ? "declined" : s === "tentative" ? "tentative" : "none";
const graphResponse = (s: unknown): CalendarAttendee["response"] =>
  s === "accepted" || s === "organizer" ? "accepted" : s === "declined" ? "declined" : s === "tentativelyAccepted" ? "tentative" : "none";

/** Google Calendar event -> CalendarEvent. Cancelled events and events the user declined are dropped. */
export function fromGoogleEvent(e: any, conn: { id: string; connectorId: string }): CalendarEvent | null {
  if (!e || typeof e !== "object" || typeof e.id !== "string" || e.status === "cancelled") return null;
  const people: any[] = Array.isArray(e.attendees) ? e.attendees : [];
  if (people.find((p) => p?.self)?.responseStatus === "declined") return null;
  const allDay = !e.start?.dateTime && typeof e.start?.date === "string";
  const start = allDay ? (/^\d{4}-\d{2}-\d{2}$/.test(e.start.date) ? e.start.date : null) : isoOf(e.start?.dateTime);
  if (!start) return null;
  const end = (allDay ? (/^\d{4}-\d{2}-\d{2}$/.test(e.end?.date ?? "") ? e.end.date : null) : isoOf(e.end?.dateTime)) ?? start;
  const video = Array.isArray(e.conferenceData?.entryPoints) ? e.conferenceData.entryPoints.find((p: any) => p?.entryPointType === "video")?.uri : undefined;
  const attendees: CalendarAttendee[] = people.filter((p) => p && !p.resource).slice(0, MAX_ATTENDEES).map((p) => ({
    name: clip(p.displayName, 200), email: emailOf(p.email), response: googleResponse(p.responseStatus), organizer: !!p.organizer, self: !!p.self,
  }));
  return {
    id: `${conn.id}:${String(e.id).slice(0, 300)}`, providerEventId: String(e.id).slice(0, 300), connectionId: conn.id, connectorId: conn.connectorId,
    title: clip(e.summary, 300) ?? "(No title)", start, end, allDay, attendees,
    organizer: e.organizer ? { name: clip(e.organizer.displayName, 200), email: emailOf(e.organizer.email) } : null,
    conferenceUrl: safeHttpsUrl(e.hangoutLink) ?? safeHttpsUrl(video) ?? conferenceLinkIn(e.location, e.description),
    location: clip(e.location, 300), htmlLink: safeHttpsUrl(e.htmlLink),
  };
}

/** Graph dateTime (requested in UTC, no offset) -> ISO. */
const graphIso = (v: any): string | null => {
  const dt = typeof v?.dateTime === "string" ? v.dateTime : "";
  if (!dt) return null;
  const zone = typeof v?.timeZone === "string" ? v.timeZone : "UTC";
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/.test(dt);
  return isoOf(hasOffset || zone !== "UTC" ? dt : `${dt.replace(/\.\d+$/, "")}Z`);
};

/** Microsoft Graph event -> CalendarEvent. Cancelled events and events the user declined are dropped. */
export function fromGraphEvent(e: any, conn: { id: string; connectorId: string }): CalendarEvent | null {
  if (!e || typeof e !== "object" || typeof e.id !== "string" || e.isCancelled) return null;
  if (e.responseStatus?.response === "declined") return null;
  const allDay = !!e.isAllDay;
  const startIso = graphIso(e.start);
  if (!startIso) return null;
  const endIso = graphIso(e.end) ?? startIso;
  const people: any[] = Array.isArray(e.attendees) ? e.attendees : [];
  const orgEmail = emailOf(e.organizer?.emailAddress?.address);
  const attendees: CalendarAttendee[] = people.filter((p) => p && p.type !== "resource").slice(0, MAX_ATTENDEES).map((p) => {
    const email = emailOf(p.emailAddress?.address);
    return { name: clip(p.emailAddress?.name, 200), email, response: graphResponse(p.status?.response), organizer: !!email && email === orgEmail, self: false };
  });
  return {
    id: `${conn.id}:${String(e.id).slice(0, 300)}`, providerEventId: String(e.id).slice(0, 300), connectionId: conn.id, connectorId: conn.connectorId,
    title: clip(e.subject, 300) ?? "(No title)",
    start: allDay ? startIso.slice(0, 10) : startIso, end: allDay ? endIso.slice(0, 10) : endIso, allDay, attendees,
    organizer: e.organizer?.emailAddress ? { name: clip(e.organizer.emailAddress.name, 200), email: orgEmail } : null,
    conferenceUrl: safeHttpsUrl(e.onlineMeeting?.joinUrl) ?? safeHttpsUrl(e.onlineMeetingUrl) ?? conferenceLinkIn(e.location?.displayName, e.bodyPreview),
    location: clip(e.location?.displayName, 300), htmlLink: safeHttpsUrl(e.webLink),
  };
}

const listFields = [field("hours", "Hours ahead", { required: false, type: "number", hint: "1 to 168, default 24" })];
const compact = (xs: (CalendarEvent | null)[]) => xs.filter((x): x is CalendarEvent => !!x);

// ── Google Drive ──────────────────────────────────────────────────────────

export const googleDrive: ConnectorDef = {
  id: "google_drive", name: "Google Drive", category: "docs", auth: "oauth2",
  description: "Export notes as Google Docs and import Docs as notes.",
  envVars: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "AURA_PUBLIC_URL"],
  oauth: { provider: "google", clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID", clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET", scopes: ["https://www.googleapis.com/auth/drive.file"], pkce: true },
  setup: [
    "Google Cloud Console: enable the Google Drive API, configure the OAuth consent screen, create an OAuth client (Web application).",
    "Authorized redirect URI: <AURA_PUBLIC_URL>/hooks/integrations/oauth/callback.",
    "Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET on the server.",
    "Scope drive.file: Aura can read and change only files it created, so import works for Docs exported from Aura (or opened with Aura).",
  ],
  docsUrl: "https://developers.google.com/workspace/drive/api/guides/manage-uploads",
  fields: [field("folderId", "Folder id for exports", { required: false, maxLength: 200 })],
  test: async (_conn, ctx) => {
    const r = await jsonCall(ctx, "Google Drive", { url: `${ctx.endpoints.googleDrive}/drive/v3/about?fields=user(emailAddress,displayName)`, headers: await bearer(ctx) });
    return `Authorized as ${r?.user?.emailAddress ?? r?.user?.displayName ?? "Google account"}`;
  },
  actions: [
    {
      id: "export_note", name: "Export to Google Docs", description: "Create a Google Doc from the note.", external: true, fields: exportFields,
      run: async (a, conn, ctx) => {
        const boundary = `aura-${randomUUID()}`;
        const folder = str(a, "folderId", 200, false) || conn.config.folderId;
        if (folder && !/^[A-Za-z0-9_-]{5,200}$/.test(folder)) throw new IntegrationError("invalid_args", "folderId looks invalid");
        const meta = { name: safeFileName(str(a, "title", 300)), mimeType: "application/vnd.google-apps.document", ...(folder ? { parents: [folder] } : {}) };
        const body = [
          `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify(meta),
          `--${boundary}`, "Content-Type: text/html; charset=UTF-8", "", toHtml(str(a, "content", 500_000, false)),
          `--${boundary}--`, "",
        ].join("\r\n");
        const res = await ctx.http.request({
          method: "POST", url: `${ctx.endpoints.googleUpload}/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`,
          headers: { ...(await bearer(ctx)), "content-type": `multipart/related; boundary=${boundary}` }, body, timeoutMs: 30_000,
        });
        const j = res.json();
        if (res.status !== 200) throw providerError("Google Drive", res.status, j?.error?.message);
        return { id: j.id, name: j.name, url: j.webViewLink ?? `https://docs.google.com/document/d/${j.id}/edit` };
      },
    },
    {
      id: "import_note", name: "Import Google Doc", description: "Read a Google Doc as markdown.", external: false,
      fields: [field("fileId", "Doc link or id", { maxLength: 300 })],
      run: async (a, _conn, ctx) => {
        const raw = str(a, "fileId", 300);
        const id = /\/d\/([A-Za-z0-9_-]{10,})/.exec(raw)?.[1] ?? raw.trim();
        if (!/^[A-Za-z0-9_-]{10,200}$/.test(id)) throw new IntegrationError("invalid_args", "not a Google Doc link or id");
        const h = await bearer(ctx);
        const meta = await jsonCall(ctx, "Google Drive", { url: `${ctx.endpoints.googleDrive}/drive/v3/files/${id}?fields=name,mimeType,webViewLink`, headers: h });
        if (meta?.mimeType !== "application/vnd.google-apps.document") throw new IntegrationError("invalid_args", "the file is not a Google Doc");
        let res = await ctx.http.request({ url: `${ctx.endpoints.googleDrive}/drive/v3/files/${id}/export?mimeType=${encodeURIComponent("text/markdown")}`, headers: h, maxResponseBytes: 5 * 1024 * 1024 });
        if (res.status === 400) res = await ctx.http.request({ url: `${ctx.endpoints.googleDrive}/drive/v3/files/${id}/export?mimeType=text%2Fplain`, headers: h, maxResponseBytes: 5 * 1024 * 1024 });
        if (res.status !== 200) throw providerError("Google Drive", res.status);
        return { title: meta.name, content: res.text(), sourceUrl: meta.webViewLink ?? null };
      },
    },
  ],
};

// ── Google Calendar ───────────────────────────────────────────────────────

export const googleCalendar: ConnectorDef = {
  id: "google_calendar", name: "Google Calendar", category: "calendar", auth: "oauth2",
  description: "See upcoming meetings and create calendar events from notes.",
  envVars: ["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "AURA_PUBLIC_URL"],
  oauth: { provider: "google", clientIdEnv: "GOOGLE_OAUTH_CLIENT_ID", clientSecretEnv: "GOOGLE_OAUTH_CLIENT_SECRET", scopes: ["https://www.googleapis.com/auth/calendar.events"], pkce: true },
  setup: [
    "Same Google OAuth client as Google Drive; also enable the Google Calendar API in the project.",
    "Redirect URI: <AURA_PUBLIC_URL>/hooks/integrations/oauth/callback.",
  ],
  docsUrl: "https://developers.google.com/workspace/calendar/api/v3/reference/events/insert",
  fields: [field("calendarId", "Calendar id", { required: false, placeholder: "primary", maxLength: 200 })],
  test: async (conn, ctx) => {
    const cal = encodeURIComponent(conn.config.calendarId || "primary");
    const r = await jsonCall(ctx, "Google Calendar", { url: `${ctx.endpoints.googleCalendar}/calendar/v3/calendars/${cal}/events?maxResults=1`, headers: await bearer(ctx) });
    return `Calendar reachable: ${r?.summary ?? conn.config.calendarId ?? "primary"}`;
  },
  actions: [{
    id: "list_events", name: "List upcoming events", description: "Read upcoming events (title, time, attendees, meeting link).", external: false, fields: listFields,
    run: async (a, conn, ctx) => {
      const w = calendarWindow(a, ctx.now());
      const cal = encodeURIComponent(conn.config.calendarId || "primary");
      const q = new URLSearchParams({ timeMin: w.from, timeMax: w.to, singleEvents: "true", orderBy: "startTime", maxResults: String(MAX_CALENDAR_EVENTS) });
      const r = await readCalendar(ctx, "Google Calendar", `${ctx.endpoints.googleCalendar}/calendar/v3/calendars/${cal}/events?${q}`, await bearer(ctx));
      const items: any[] = Array.isArray(r?.items) ? r.items.slice(0, MAX_CALENDAR_EVENTS) : [];
      return { events: compact(items.map((e) => fromGoogleEvent(e, conn))), window: w };
    },
  }, {
    id: "create_event", name: "Create event", description: "Add an event to the calendar.", external: true, fields: eventFields,
    run: async (a, conn, ctx) => {
      const t = eventTimes(a);
      const tz = timeZoneOf(a);
      const cal = encodeURIComponent(str(a, "calendarId", 200, false) || conn.config.calendarId || "primary");
      const r = await jsonCall(ctx, "Google Calendar", {
        url: `${ctx.endpoints.googleCalendar}/calendar/v3/calendars/${cal}/events`, headers: await bearer(ctx),
        body: {
          summary: str(a, "title", 300), description: truncate(toPlainText(str(a, "description", 8000, false)), 8000),
          start: t.allDay ? { date: t.start } : { dateTime: t.start, timeZone: tz },
          end: t.allDay ? { date: t.end } : { dateTime: t.end, timeZone: tz },
        },
      });
      return { id: r.id, url: r.htmlLink ?? null };
    },
  }],
};

// ── Slack app (OAuth, bot token) ──────────────────────────────────────────

async function slackApi(ctx: ConnectorContext, method: string, body?: unknown) {
  const r = await jsonCall(ctx, "Slack", { url: `${ctx.endpoints.slack}/api/${method}`, headers: { ...(await bearer(ctx)), "content-type": "application/json; charset=utf-8" }, body: body ?? {} });
  if (!r?.ok) {
    const e = String(r?.error ?? "error");
    throw new IntegrationError(["invalid_auth", "token_revoked", "account_inactive"].includes(e) ? "needs_reauth" : "rejected", `Slack: ${e}`);
  }
  return r;
}

export const slackApp: ConnectorDef = {
  id: "slack_app", name: "Slack (app)", category: "messaging", auth: "oauth2",
  description: "Post to any public channel (and private channels the app was added to).",
  envVars: ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET", "AURA_PUBLIC_URL"],
  oauth: { provider: "slack", clientIdEnv: "SLACK_CLIENT_ID", clientSecretEnv: "SLACK_CLIENT_SECRET", scopes: ["chat:write", "chat:write.public"], pkce: false },
  setup: [
    "Create a Slack app at api.slack.com/apps. Under OAuth & Permissions add the bot scopes chat:write and chat:write.public.",
    "Add the redirect URL <AURA_PUBLIC_URL>/hooks/integrations/oauth/callback.",
    "Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET on the server. To share the app with other workspaces, enable distribution in Slack.",
  ],
  docsUrl: "https://api.slack.com/methods/chat.postMessage",
  fields: [field("channel", "Default channel", { required: false, placeholder: "#general or C0123456", maxLength: 100 })],
  test: async (_conn, ctx) => {
    const r = await slackApi(ctx, "auth.test");
    return `Authorized in ${r.team ?? "workspace"} as ${r.user ?? "bot"}`;
  },
  actions: [{
    id: "send_message", name: "Send message", description: "Post a message to a channel.", external: true,
    fields: [field("text", "Message", { maxLength: 4000 }), field("title", "Title", { required: false, maxLength: 200 }), field("url", "Link", { required: false, maxLength: 2000 }), field("channel", "Channel", { required: false, maxLength: 100 })],
    run: async (a, conn, ctx) => {
      const channel = (str(a, "channel", 100, false) || conn.config.channel || "").replace(/^#/, "");
      if (!/^[A-Za-z0-9._-]{1,80}$/.test(channel)) throw new IntegrationError("invalid_args", "channel is required (or set a default channel)");
      const title = str(a, "title", 200, false), url = str(a, "url", 2000, false);
      const text = `${title ? `*${title.replace(/[*_~`]/g, "")}*\n` : ""}${truncate(toPlainText(str(a, "text", 40_000)), 3500)}${url ? `\n<${url.replace(/[<>|]/g, "")}|Open in Aura>` : ""}`;
      const r = await slackApi(ctx, "chat.postMessage", { channel, text, unfurl_links: false });
      return { channel: r.channel, ts: r.ts };
    },
  }],
};

// ── Microsoft 365 (OneDrive + Outlook calendar) ───────────────────────────

export const microsoft365: ConnectorDef = {
  id: "microsoft365", name: "Microsoft 365", category: "docs", auth: "oauth2",
  description: "Export notes to OneDrive, see upcoming Outlook meetings and create Outlook events.",
  envVars: ["MICROSOFT_OAUTH_CLIENT_ID", "MICROSOFT_OAUTH_CLIENT_SECRET", "AURA_PUBLIC_URL"],
  oauth: { provider: "microsoft", clientIdEnv: "MICROSOFT_OAUTH_CLIENT_ID", clientSecretEnv: "MICROSOFT_OAUTH_CLIENT_SECRET", scopes: ["offline_access", "User.Read", "Files.ReadWrite", "Calendars.ReadWrite"], pkce: true },
  setup: [
    "Microsoft Entra admin center > App registrations > New registration (Web). Redirect URI: <AURA_PUBLIC_URL>/hooks/integrations/oauth/callback.",
    "Create a client secret; add delegated Graph permissions User.Read, Files.ReadWrite, Calendars.ReadWrite, offline_access.",
    "Set MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET and optionally MICROSOFT_OAUTH_TENANT (default \"common\").",
  ],
  docsUrl: "https://learn.microsoft.com/graph/api/driveitem-put-content",
  fields: [field("folder", "OneDrive folder for exports", { required: false, placeholder: "Aura", maxLength: 100 })],
  test: async (_conn, ctx) => {
    const me = await jsonCall(ctx, "Microsoft 365", { url: `${ctx.endpoints.microsoftGraph}/v1.0/me?$select=displayName,userPrincipalName`, headers: await bearer(ctx) });
    return `Authorized as ${me?.userPrincipalName ?? me?.displayName ?? "Microsoft account"}`;
  },
  actions: [
    {
      id: "export_note", name: "Export to OneDrive", description: "Save the note as a markdown file in OneDrive.", external: true, fields: exportFields,
      run: async (a, conn, ctx) => {
        const folder = (str(a, "folder", 100, false) || conn.config.folder || "Aura").replace(/[\\:*?"<>|#%]+/g, "").replace(/^\/+|\/+$/g, "") || "Aura";
        const path = `${folder.split("/").map(encodeURIComponent).join("/")}/${encodeURIComponent(`${safeFileName(str(a, "title", 300))}.md`)}`;
        const res = await ctx.http.request({
          method: "PUT", url: `${ctx.endpoints.microsoftGraph}/v1.0/me/drive/root:/${path}:/content?@microsoft.graph.conflictBehavior=rename`,
          headers: { ...(await bearer(ctx)), "content-type": "text/markdown; charset=utf-8" }, body: toMarkdown(str(a, "content", 500_000, false)), timeoutMs: 30_000,
        });
        const j = res.json();
        if (res.status !== 200 && res.status !== 201) throw providerError("OneDrive", res.status, j?.error?.message);
        return { id: j.id, name: j.name, url: j.webUrl ?? null };
      },
    },
    {
      id: "list_events", name: "List upcoming Outlook events", description: "Read upcoming events (title, time, attendees, Teams link).", external: false, fields: listFields,
      run: async (a, conn, ctx) => {
        const w = calendarWindow(a, ctx.now());
        const q = new URLSearchParams({
          startDateTime: w.from, endDateTime: w.to, $top: String(MAX_CALENDAR_EVENTS), $orderby: "start/dateTime",
          $select: "id,subject,start,end,isAllDay,isCancelled,attendees,organizer,onlineMeeting,onlineMeetingUrl,location,webLink,responseStatus,bodyPreview",
        });
        const r = await readCalendar(ctx, "Outlook", `${ctx.endpoints.microsoftGraph}/v1.0/me/calendarView?${q}`, { ...(await bearer(ctx)), prefer: 'outlook.timezone="UTC"' });
        const items: any[] = Array.isArray(r?.value) ? r.value.slice(0, MAX_CALENDAR_EVENTS) : [];
        return { events: compact(items.map((e) => fromGraphEvent(e, conn))), window: w };
      },
    },
    {
      id: "create_event", name: "Create Outlook event", description: "Add an event to the Outlook calendar.", external: true, fields: eventFields,
      run: async (a, _conn, ctx) => {
        const t = eventTimes(a);
        const tz = timeZoneOf(a);
        const r = await jsonCall(ctx, "Outlook", {
          url: `${ctx.endpoints.microsoftGraph}/v1.0/me/events`, headers: await bearer(ctx),
          body: {
            subject: str(a, "title", 300),
            body: { contentType: "text", content: truncate(toPlainText(str(a, "description", 8000, false)), 8000) },
            isAllDay: t.allDay,
            start: { dateTime: t.allDay ? `${t.start}T00:00:00` : t.start.replace(/Z$/, ""), timeZone: t.allDay ? tz : "UTC" },
            end: { dateTime: t.allDay ? `${t.end}T00:00:00` : t.end.replace(/Z$/, ""), timeZone: t.allDay ? tz : "UTC" },
          },
        });
        return { id: r.id, url: r.webLink ?? null };
      },
    },
  ],
};

export type { ResolvedConnection };
