/**
 * OAuth connectors. Offered only when the client id/secret env vars are set; otherwise listed as
 * "Requires setup" with those variable names. Tokens come from ctx.accessToken() (refreshed by the router).
 */
import { randomUUID } from "node:crypto";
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
const safeFileName = (t: string) => (t.replace(/[\\/:*?"<>|#%\x00-\x1f]+/g, " ").trim().slice(0, 120) || "Untitled");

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
  description: "Create calendar events from notes.",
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
  description: "Export notes to OneDrive and create Outlook calendar events.",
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
