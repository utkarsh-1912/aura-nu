/** Email: Resend (API key) and any SMTP submission server. */
import { IntegrationError, field, jsonCall, providerError, str, type ConnectorContext, type ConnectorDef } from "../types";
import { escapeHtml, toHtml, toPlainText } from "./format";
import { isEmail, smtpSend, type SmtpOptions } from "./smtp";

const MAX_RECIPIENTS = 20;

function recipients(a: Record<string, any>): string[] {
  const raw = Array.isArray(a.to) ? a.to.join(",") : str(a, "to", 5000);
  const list = raw.split(/[,;\s]+/).map((x: string) => x.trim()).filter(Boolean);
  if (!list.length) throw new IntegrationError("invalid_args", "to is required");
  if (list.length > MAX_RECIPIENTS) throw new IntegrationError("invalid_args", `at most ${MAX_RECIPIENTS} recipients`);
  const bad = list.find((x: string) => !isEmail(x));
  if (bad) throw new IntegrationError("invalid_args", `not an email address: ${bad.slice(0, 80)}`);
  return list;
}
const fromOk = (s: string) => isEmail(/<([^>]+)>\s*$/.exec(s)?.[1] ?? s) && !/[\r\n]/.test(s);

const emailFields = [
  field("to", "To", { type: "email", maxLength: 5000, hint: `Up to ${MAX_RECIPIENTS} addresses, comma separated` }),
  field("subject", "Subject", { maxLength: 300 }),
  field("text", "Body", { maxLength: 200_000 }),
];

function bodyOf(a: Record<string, any>) {
  const content = str(a, "text", 200_000);
  const html = typeof a.html === "string" && a.html ? String(a.html).slice(0, 400_000) : toHtml(content);
  const url = str(a, "url", 2000, false);
  const footer = url ? `<p><a href="${escapeHtml(url)}">Open in Aura</a></p>` : "";
  return { text: toPlainText(content) + (url ? `\n\n${url}` : ""), html: html + footer };
}

export const resend: ConnectorDef = {
  id: "resend", name: "Email (Resend)", category: "email", auth: "api_key",
  description: "Send email through your Resend account and verified domain.",
  setup: [
    "Create an API key at resend.com/api-keys (\"Sending access\" is enough).",
    "Verify the domain of the From address in Resend > Domains.",
    "Enter the key and the From address (for example \"Aura <notes@yourdomain.com>\").",
  ],
  docsUrl: "https://resend.com/docs/api-reference/emails/send-email",
  testOnConnect: true,
  fields: [
    field("apiKey", "API key", { type: "password", secret: true, placeholder: "re_...", maxLength: 200 }),
    field("from", "From address", { placeholder: "Aura <notes@yourdomain.com>", maxLength: 200 }),
  ],
  prepare: async ({ credentials, config }) => {
    const apiKey = str(credentials, "apiKey", 200).trim();
    const from = str({ ...credentials, ...config }, "from", 200).trim();
    if (!fromOk(from)) throw new IntegrationError("invalid_args", "From must be an email address, optionally \"Name <address>\"");
    return { secrets: { apiKey }, config: { from }, account: from };
  },
  test: async (conn, ctx) => {
    const res = await ctx.http.request({ url: `${ctx.endpoints.resend}/domains`, headers: { authorization: `Bearer ${conn.secrets.apiKey}` } });
    const body = res.json();
    // Sending-only keys are valid but may not list domains: Resend answers 401 "restricted_api_key".
    if (res.status === 401 && body?.name === "restricted_api_key") return "API key accepted (sending-only key)";
    if (res.status !== 200) throw providerError("Resend", res.status, body?.message);
    const domains = Array.isArray(body?.data) ? body.data.map((d: any) => `${d.name} (${d.status})`).join(", ") : "";
    return `API key accepted${domains ? `; domains: ${domains}` : ""}`;
  },
  actions: [{
    id: "send_email", name: "Send email", description: "Send an email from the configured address.", external: true, fields: emailFields,
    run: async (a, conn, ctx) => {
      const to = recipients(a);
      const { text, html } = bodyOf(a);
      const data = await jsonCall(ctx, "Resend", {
        url: `${ctx.endpoints.resend}/emails`,
        headers: { authorization: `Bearer ${conn.secrets.apiKey}` },
        body: { from: conn.config.from, to, subject: str(a, "subject", 300).replace(/[\r\n]+/g, " "), text, html },
      });
      return { sent: true, id: data?.id ?? null, recipients: to.length };
    },
  }],
};

function smtpOpts(conn: { secrets: Record<string, string>; config: Record<string, string> }, ctx: ConnectorContext): SmtpOptions {
  return {
    host: conn.config.host, port: Number(conn.config.port), security: conn.config.security as SmtpOptions["security"],
    user: conn.config.user || undefined, pass: conn.secrets.password || undefined,
    allowPrivate: ctx.allowPrivate, resolver: ctx.resolver,
  };
}

export const smtp: ConnectorDef = {
  id: "smtp", name: "Email (SMTP)", category: "email", auth: "api_key",
  description: "Send email through any SMTP submission server (Gmail, Microsoft 365, SES, Postmark...).",
  setup: [
    "Use your provider's submission server, usually port 587 with STARTTLS or 465 with TLS.",
    "Gmail and Microsoft 365 need an app password (or SMTP AUTH enabled for the mailbox).",
    "The server must be on a public address; private and loopback addresses are refused.",
  ],
  testOnConnect: true,
  fields: [
    field("host", "SMTP host", { placeholder: "smtp.example.com", maxLength: 253 }),
    field("port", "Port", { type: "number", placeholder: "587", maxLength: 5 }),
    field("security", "Security", { type: "select", options: [{ value: "starttls", label: "STARTTLS (587)" }, { value: "tls", label: "TLS (465)" }] }),
    field("user", "Username", { required: false, maxLength: 200 }),
    field("password", "Password or app password", { type: "password", secret: true, required: false, maxLength: 500 }),
    field("from", "From address", { placeholder: "Aura <notes@yourdomain.com>", maxLength: 200 }),
  ],
  prepare: async ({ credentials, config }, ctx) => {
    const all = { ...config, ...credentials };
    const host = str(all, "host", 253).trim().toLowerCase();
    if (!/^[a-z0-9.-]+$/.test(host)) throw new IntegrationError("invalid_args", "host must be a host name");
    const port = Number(str(all, "port", 5));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new IntegrationError("invalid_args", "port must be 1-65535");
    const security = str(all, "security", 10);
    if (!["starttls", "tls", ...(ctx.allowPrivate ? ["none"] : [])].includes(security)) throw new IntegrationError("invalid_args", "security must be starttls or tls");
    const from = str(all, "from", 200).trim();
    if (!fromOk(from)) throw new IntegrationError("invalid_args", "From must be an email address, optionally \"Name <address>\"");
    const user = str(all, "user", 200, false);
    const secrets: Record<string, string> = all.password ? { password: String(all.password) } : {};
    return { secrets, config: { host, port: String(port), security, user, from }, account: `${user ? `${user}@` : ""}${host}` };
  },
  test: async (conn, ctx) => {
    await smtpSend(smtpOpts(conn, ctx));
    return conn.config.user ? "Connected and authenticated" : "Connected (no authentication configured)";
  },
  actions: [{
    id: "send_email", name: "Send email", description: "Send an email from the configured address.", external: true, fields: emailFields,
    run: async (a, conn, ctx) => {
      const to = recipients(a);
      const { text, html } = bodyOf(a);
      const r = await smtpSend(smtpOpts(conn, ctx), { from: conn.config.from, to, subject: str(a, "subject", 300).replace(/[\r\n]+/g, " "), text, html });
      return { sent: true, recipients: to.length, response: r.response };
    },
  }],
};
