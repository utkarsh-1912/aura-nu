/**
 * Webhook-family connectors: generic signed outgoing webhook, Zapier/Make/n8n catch hooks (same signed
 * delivery), Slack incoming webhook, Microsoft Teams Workflows webhook, Discord webhook, and the incoming
 * webhook trigger. The webhook URL itself is a credential (anyone holding it can post), so it is stored
 * encrypted and only its host is shown.
 */
import { randomUUID } from "node:crypto";
import { signPayload } from "../crypto";
import { assertPublicUrl } from "../http";
import { IntegrationError, field, providerError, str, type ActionDef, type ConnectorContext, type ConnectorDef, type ResolvedConnection } from "../types";
import { toPlainText, truncate } from "./format";

const messageFields = [
  field("text", "Message", { maxLength: 4000 }),
  field("title", "Title", { required: false, maxLength: 200 }),
  field("url", "Link", { required: false, type: "url", maxLength: 2000 }),
];

async function checkUrl(raw: string, ctx: ConnectorContext, hostOk: (u: URL) => boolean, what: string) {
  const u = await assertPublicUrl(raw.trim(), { allowPrivate: ctx.allowPrivate, allowInsecure: ctx.allowPrivate, resolver: ctx.resolver }).catch((e) => {
    throw new IntegrationError("invalid_url", `${what}: ${(e as Error).message}`);
  });
  if (ctx.strictHosts && !hostOk(u)) throw new IntegrationError("invalid_url", `${what} must be a ${hostHint[what] ?? "valid"} URL`);
  return u;
}
const hostHint: Record<string, string> = {
  "Slack webhook URL": "https://hooks.slack.com/services/...",
  "Teams webhook URL": "Teams Workflows (logic.azure.com / powerplatform.com) or webhook.office.com",
  "Discord webhook URL": "https://discord.com/api/webhooks/...",
};

async function post(ctx: ConnectorContext, provider: string, url: string, body: unknown, headers: Record<string, string> = {}) {
  const raw = JSON.stringify(body);
  const res = await ctx.http.request({ method: "POST", url, headers: { "content-type": "application/json", ...headers }, body: raw, timeoutMs: 10_000, maxResponseBytes: 64 * 1024 });
  if (res.status < 200 || res.status >= 300) throw providerError(provider, res.status, res.text().slice(0, 200));
  return res;
}

const msgArgs = (a: Record<string, any>) => ({
  text: truncate(toPlainText(str(a, "text", 40_000)), 3900),
  title: str(a, "title", 200, false),
  url: str(a, "url", 2000, false),
});

// ── generic signed webhook (also Zapier / Make / n8n) ─────────────────────

function signedWebhook(id: string, name: string, category: "webhooks" | "automation", description: string, setup: string[], docsUrl?: string): ConnectorDef {
  const send = async (conn: ResolvedConnection, ctx: ConnectorContext, event: string, data: unknown) => {
    const delivery = randomUUID();
    const raw = JSON.stringify({ id: delivery, event, createdAt: new Date(ctx.now()).toISOString(), data });
    const sig = signPayload(conn.secrets.signingSecret, raw, ctx.now());
    const res = await ctx.http.request({
      method: "POST", url: conn.secrets.url, body: raw, timeoutMs: 10_000, maxResponseBytes: 64 * 1024,
      headers: { "content-type": "application/json", "x-aura-signature": sig.header, "x-aura-event": event, "x-aura-delivery": delivery },
    });
    if (res.status < 200 || res.status >= 300) throw providerError(name, res.status);
    return { delivered: true, status: res.status, deliveryId: delivery };
  };
  const actions: ActionDef[] = [
    {
      id: "send_event", name: "Send event", description: "POST a signed JSON event.", external: true,
      fields: [field("event", "Event name", { required: false, maxLength: 100, placeholder: "note.shared" }), field("payload", "JSON payload", { maxLength: 100_000 })],
      run: async (a, conn, ctx) => {
        let data: unknown = a.payload;
        if (typeof data === "string") { try { data = JSON.parse(data); } catch { data = { text: data }; } }
        const ev = str(a, "event", 100, false) || "aura.event";
        if (!/^[A-Za-z0-9_.:-]{1,100}$/.test(ev)) throw new IntegrationError("invalid_args", "event may contain letters, digits and . _ : - only");
        if (JSON.stringify(data ?? null).length > 256 * 1024) throw new IntegrationError("invalid_args", "payload is larger than 256 KB");
        return send(conn, ctx, ev, data ?? null);
      },
    },
    {
      id: "send_message", name: "Send message", description: "POST a signed message event.", external: true, fields: messageFields,
      run: (a, conn, ctx) => send(conn, ctx, "message", msgArgs(a)),
    },
    {
      id: "export_note", name: "Send note", description: "POST the note as a signed event.", external: true,
      fields: [field("title", "Title", { maxLength: 300 }), field("content", "Content", { maxLength: 200_000 }), field("noteId", "Note id", { required: false, maxLength: 200 })],
      run: (a, conn, ctx) => send(conn, ctx, "note.exported", { noteId: str(a, "noteId", 200, false) || null, title: str(a, "title", 300), content: str(a, "content", 200_000) }),
    },
  ];
  return {
    id, name, category, description, auth: "webhook_url", generatesSecret: "signing", setup, docsUrl,
    fields: [field("url", "Webhook URL", { type: "url", secret: true, placeholder: "https://", maxLength: 2000 })],
    actions,
    prepare: async ({ credentials }, ctx) => {
      const u = await checkUrl(str(credentials, "url", 2000), ctx, () => true, "Webhook URL");
      return { secrets: { url: u.toString() }, config: {}, account: u.host };
    },
    test: async (conn, ctx) => {
      const r = await send(conn, ctx, "aura.test", { message: "Aura connection test" });
      return `Delivered a signed aura.test event (HTTP ${r.status})`;
    },
  };
}

export const outgoingWebhook = signedWebhook(
  "webhook_out", "Outgoing webhook", "webhooks",
  "Send signed JSON events to any HTTPS endpoint.",
  [
    "Enter the HTTPS URL of your endpoint. Private and loopback addresses are refused.",
    "Copy the signing secret shown once after connecting. Each request carries X-Aura-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, \"<t>.<body>\")>.",
    "Reject requests older than 5 minutes and remember X-Aura-Delivery ids to ignore replays.",
  ],
);
export const zapier = signedWebhook("zapier", "Zapier", "automation", "Start a Zap with a Webhooks by Zapier catch hook.", [
  "In Zapier create a Zap with the trigger \"Webhooks by Zapier > Catch Hook\" and copy its URL.",
  "Paste the URL here. Aura sends signed JSON; verify X-Aura-Signature in a Code step if the Zap acts on it.",
  "To start Aura workflows from Zapier, use the Incoming webhook connector instead.",
], "https://zapier.com/apps/webhook/integrations");
export const make = signedWebhook("make", "Make", "automation", "Start a Make scenario with a custom webhook.", [
  "In Make add a \"Webhooks > Custom webhook\" module and copy its address.",
  "Paste it here. Requests are signed JSON (X-Aura-Signature).",
], "https://www.make.com/en/help/tools/webhooks");
export const n8n = signedWebhook("n8n", "n8n", "automation", "Start an n8n workflow with a Webhook node.", [
  "Add a Webhook node (POST) to your n8n workflow and copy its production URL. Self-hosted n8n must be reachable on a public address.",
  "Paste it here. Verify X-Aura-Signature with a Crypto node (HMAC-SHA256) if the workflow acts on it.",
], "https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/");

// ── Slack incoming webhook ────────────────────────────────────────────────

export const slackWebhook: ConnectorDef = {
  id: "slack_webhook", name: "Slack (incoming webhook)", category: "messaging", auth: "webhook_url",
  description: "Post messages to one Slack channel.",
  setup: [
    "In Slack, create an app (api.slack.com/apps), enable Incoming Webhooks and add a webhook to a channel.",
    "Paste the https://hooks.slack.com/services/... URL. It is stored encrypted; only the host is shown.",
  ],
  docsUrl: "https://api.slack.com/messaging/webhooks",
  fields: [field("url", "Webhook URL", { type: "url", secret: true, placeholder: "https://hooks.slack.com/services/...", maxLength: 500 })],
  prepare: async ({ credentials }, ctx) => {
    const u = await checkUrl(str(credentials, "url", 500), ctx, (x) => x.hostname === "hooks.slack.com" && x.pathname.startsWith("/services/"), "Slack webhook URL");
    return { secrets: { url: u.toString() }, config: {}, account: u.host };
  },
  actions: [{
    id: "send_message", name: "Send message", description: "Post to the webhook's channel.", external: true, fields: messageFields,
    run: async (a, conn, ctx) => {
      const m = msgArgs(a);
      const head = m.title ? `*${m.title.replace(/[*_~`]/g, "")}*\n` : "";
      const link = m.url ? `\n<${m.url.replace(/[<>|]/g, "")}|Open in Aura>` : "";
      await post(ctx, "Slack", conn.secrets.url, { text: `${head}${m.text}${link}`, unfurl_links: false });
      return { delivered: true };
    },
  }],
  test: async (conn, ctx) => {
    await post(ctx, "Slack", conn.secrets.url, { text: "Aura connection test: this channel will receive messages from Aura." });
    return "Posted a test message to the channel";
  },
};

// ── Microsoft Teams (Workflows webhook, Adaptive Card) ────────────────────

const TEAMS_HOST = /(\.webhook\.office\.com|\.logic\.azure\.com|\.powerplatform\.com|\.powerautomate\.com)$/i;
const teamsCard = (title: string, text: string, url?: string) => ({
  type: "message",
  attachments: [{
    contentType: "application/vnd.microsoft.card.adaptive",
    contentUrl: null,
    content: {
      $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4",
      body: [
        ...(title ? [{ type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true }] : []),
        { type: "TextBlock", text, wrap: true },
      ],
      ...(url ? { actions: [{ type: "Action.OpenUrl", title: "Open in Aura", url }] } : {}),
    },
  }],
});

export const teamsWebhook: ConnectorDef = {
  id: "teams_webhook", name: "Microsoft Teams (Workflows webhook)", category: "messaging", auth: "webhook_url",
  description: "Post Adaptive Card messages to a Teams channel or chat.",
  setup: [
    "In Teams, open the channel > Workflows > \"Post to a channel when a webhook request is received\" and finish the template.",
    "Copy the HTTP POST URL the workflow shows and paste it here.",
    "Legacy Office 365 connector URLs (webhook.office.com) also work while Microsoft still accepts them.",
  ],
  docsUrl: "https://support.microsoft.com/office/create-incoming-webhooks-with-workflows-for-microsoft-teams-8ae491c7-0394-4861-ba59-055e33f75498",
  fields: [field("url", "Workflow webhook URL", { type: "url", secret: true, placeholder: "https://...logic.azure.com/...", maxLength: 2000 })],
  prepare: async ({ credentials }, ctx) => {
    const u = await checkUrl(str(credentials, "url", 2000), ctx, (x) => TEAMS_HOST.test(x.hostname), "Teams webhook URL");
    return { secrets: { url: u.toString() }, config: {}, account: u.hostname.split(".").slice(-3).join(".") };
  },
  actions: [{
    id: "send_message", name: "Send message", description: "Post an Adaptive Card.", external: true, fields: messageFields,
    run: async (a, conn, ctx) => {
      const m = msgArgs(a);
      await post(ctx, "Microsoft Teams", conn.secrets.url, teamsCard(m.title, m.text, m.url || undefined));
      return { delivered: true };
    },
  }],
  test: async (conn, ctx) => {
    await post(ctx, "Microsoft Teams", conn.secrets.url, teamsCard("Aura connection test", "This channel will receive messages from Aura."));
    return "Posted a test card (Teams accepted the request)";
  },
};

// ── Discord ───────────────────────────────────────────────────────────────

export const discordWebhook: ConnectorDef = {
  id: "discord_webhook", name: "Discord (webhook)", category: "messaging", auth: "webhook_url",
  description: "Post messages to a Discord channel.",
  setup: ["In Discord: Server Settings > Integrations > Webhooks > New Webhook, choose the channel, copy the URL.", "Paste the URL here."],
  docsUrl: "https://support.discord.com/hc/en-us/articles/228383668",
  fields: [field("url", "Webhook URL", { type: "url", secret: true, placeholder: "https://discord.com/api/webhooks/...", maxLength: 500 })],
  prepare: async ({ credentials }, ctx) => {
    const u = await checkUrl(str(credentials, "url", 500), ctx, (x) => /^(discord|discordapp)\.com$/.test(x.hostname) && x.pathname.startsWith("/api/webhooks/"), "Discord webhook URL");
    return { secrets: { url: u.toString() }, config: {}, account: u.host };
  },
  actions: [{
    id: "send_message", name: "Send message", description: "Post to the webhook's channel.", external: true, fields: messageFields,
    run: async (a, conn, ctx) => {
      const m = msgArgs(a);
      const body = m.title || m.url
        ? { username: "Aura", allowed_mentions: { parse: [] }, embeds: [{ title: truncate(m.title || "Aura", 256), description: truncate(m.text, 4000), ...(m.url ? { url: m.url } : {}) }] }
        : { username: "Aura", allowed_mentions: { parse: [] }, content: truncate(m.text, 2000) };
      const u = new URL(conn.secrets.url);
      u.searchParams.set("wait", "true");
      const res = await post(ctx, "Discord", u.toString(), body);
      return { delivered: true, messageId: res.json()?.id ?? null };
    },
  }],
  test: async (conn, ctx) => {
    await post(ctx, "Discord", conn.secrets.url, { username: "Aura", allowed_mentions: { parse: [] }, content: "Aura connection test: this channel will receive messages from Aura." });
    return "Posted a test message to the channel";
  },
};

// ── Incoming webhook (workflow trigger) ───────────────────────────────────

export const incomingWebhook: ConnectorDef = {
  id: "webhook_in", name: "Incoming webhook", category: "webhooks", auth: "none", generatesSecret: "signing",
  description: "Start Aura workflows from any system that can send a signed HTTPS POST.",
  setup: [
    "Connect to get an endpoint URL and a signing secret (shown once).",
    "Send POST requests with a JSON body and X-Aura-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, \"<t>.<raw body>\")>.",
    "Requests older than 5 minutes, unsigned requests and replays of the same signature are rejected.",
    "In a workflow, use the Webhook trigger and set its connectionId to this connection. Events are delivered to the workflow runner while Aura is open (workflows run in the app).",
  ],
  fields: [],
  actions: [],
  triggers: [{ id: "webhook", name: "Webhook received", description: "Fires the workflows whose Webhook trigger names this connection." }],
  prepare: async () => ({ secrets: {}, config: {}, account: null }),
};
