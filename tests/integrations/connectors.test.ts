// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { createHttpClient } from "../../server/integrations/http";
import { getConnector } from "../../server/integrations/registry";
import { verifySignature } from "../../server/integrations/crypto";
import { buildIcs, foldLine, sanitizeItems } from "../../server/integrations/connectors/ics";
import { markdownToNotionBlocks, notionBlocksToMarkdown } from "../../server/integrations/connectors/format";
import { smtpSend } from "../../server/integrations/connectors/smtp";
import { DEFAULT_ENDPOINTS, type ConnectorContext, type Endpoints, type ResolvedConnection } from "../../server/integrations/types";

interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }
let seen: Seen[] = [];
let reply: (s: Seen) => { status?: number; json?: unknown; text?: string } = () => ({ json: { ok: true } });
let server: http.Server;
let base = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const s: Seen = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(s);
      const r = reply(s);
      res.statusCode = r.status ?? 200;
      if (r.text !== undefined) return void res.end(r.text);
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { seen = []; reply = () => ({ json: { ok: true } }); });

const ctx = (extra: Partial<ConnectorContext> = {}): ConnectorContext => ({
  http: createHttpClient({ allowPrivate: true, allowInsecure: true }),
  env: {}, now: () => Date.parse("2026-12-01T10:00:00Z"),
  endpoints: Object.fromEntries(Object.keys(DEFAULT_ENDPOINTS).map((k) => [k, base])) as Endpoints,
  allowPrivate: true, strictHosts: false, accessToken: async () => "access-token-xyz", ...extra,
});
const conn = (connectorId: string, secrets: Record<string, string>, config: Record<string, string> = {}): ResolvedConnection => ({ id: "conn_test12345678", connectorId, label: "x", secrets, config });
const run = (cid: string, action: string, args: Record<string, unknown>, c: ResolvedConnection, x = ctx()) => getConnector(cid)!.actions.find((a) => a.id === action)!.run(args, c, x);
const body = (i = 0) => JSON.parse(seen[i].body);

describe("webhook connectors", () => {
  it("Slack incoming webhook posts mrkdwn text with the link", async () => {
    await run("slack_webhook", "send_message", { title: "Q4 plan", text: "Ship it", url: "https://aura.example/n/1" }, conn("slack_webhook", { url: `${base}/services/T/B/X` }));
    expect(seen[0].url).toBe("/services/T/B/X");
    expect(body()).toEqual({ text: "*Q4 plan*\nShip it\n<https://aura.example/n/1|Open in Aura>", unfurl_links: false });
  });
  it("Slack webhook URLs must be hooks.slack.com when hosts are enforced", async () => {
    await expect(getConnector("slack_webhook")!.prepare!({ credentials: { url: "https://example.com/services/x" }, config: {} }, ctx({ strictHosts: true, allowPrivate: false, resolver: async () => [{ address: "93.184.216.34", family: 4 }] })))
      .rejects.toThrow(/hooks\.slack\.com/);
  });
  it("Teams posts an Adaptive Card message", async () => {
    await run("teams_webhook", "send_message", { title: "Standup", text: "Notes", url: "https://aura.example/n/2" }, conn("teams_webhook", { url: `${base}/workflows/abc` }));
    const b = body();
    expect(b.type).toBe("message");
    expect(b.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
    expect(b.attachments[0].content.type).toBe("AdaptiveCard");
    expect(b.attachments[0].content.body.map((x: any) => x.text)).toEqual(["Standup", "Notes"]);
    expect(b.attachments[0].content.actions[0]).toMatchObject({ type: "Action.OpenUrl", url: "https://aura.example/n/2" });
  });
  it("Discord posts content (no mentions) with wait=true, or an embed with a title", async () => {
    reply = () => ({ json: { id: "m1" } });
    expect(await run("discord_webhook", "send_message", { text: "@everyone hi" }, conn("discord_webhook", { url: `${base}/api/webhooks/1/tok` }))).toEqual({ delivered: true, messageId: "m1" });
    expect(seen[0].url).toBe("/api/webhooks/1/tok?wait=true");
    expect(body()).toEqual({ username: "Aura", allowed_mentions: { parse: [] }, content: "@everyone hi" });
    await run("discord_webhook", "send_message", { text: "b", title: "T" }, conn("discord_webhook", { url: `${base}/api/webhooks/1/tok` }));
    expect(body(1).embeds[0]).toEqual({ title: "T", description: "b" });
  });
  it("outgoing webhooks are signed (verifiable with the connection secret)", async () => {
    const c = conn("webhook_out", { url: `${base}/hook`, signingSecret: "whsec_abc" });
    const r: any = await run("webhook_out", "send_event", { event: "note.shared", payload: { id: 1 } }, c);
    expect(r.delivered).toBe(true);
    const s = seen[0];
    expect(s.headers["x-aura-event"]).toBe("note.shared");
    expect(s.headers["x-aura-delivery"]).toBe(r.deliveryId);
    expect(verifySignature("whsec_abc", s.body, s.headers["x-aura-signature"] as string, Date.parse("2026-12-01T10:00:00Z"))).toMatchObject({ ok: true });
    expect(body()).toMatchObject({ event: "note.shared", data: { id: 1 } });
  });
  it("maps provider failures to safe errors", async () => {
    reply = () => ({ status: 404, text: "no_service" });
    await expect(run("slack_webhook", "send_message", { text: "x" }, conn("slack_webhook", { url: `${base}/services/a` }))).rejects.toMatchObject({ code: "not_found" });
    reply = () => ({ status: 503, text: "" });
    await expect(run("slack_webhook", "send_message", { text: "x" }, conn("slack_webhook", { url: `${base}/services/a` }))).rejects.toMatchObject({ code: "upstream_error", retryable: true });
  });
});

describe("developer connectors", () => {
  it("GitHub creates an issue with bearer auth and API version", async () => {
    reply = () => ({ status: 201, json: { number: 42, html_url: "https://github.com/o/r/issues/42" } });
    const r = await run("github", "create_issue", { title: "Bug", body: "Steps", labels: "bug, p1" }, conn("github", { token: "ghp_x" }, { defaultRepo: "o/r" }));
    expect(r).toEqual({ number: 42, url: "https://github.com/o/r/issues/42", repo: "o/r" });
    expect(seen[0]).toMatchObject({ method: "POST", url: "/repos/o/r/issues" });
    expect(seen[0].headers.authorization).toBe("Bearer ghp_x");
    expect(seen[0].headers["x-github-api-version"]).toBe("2022-11-28");
    expect(body()).toEqual({ title: "Bug", body: "Steps", labels: ["bug", "p1"] });
  });
  it("GitHub comments and lists repos; rejects bad repo names", async () => {
    reply = (s) => ({ status: 201, json: s.url.startsWith("/user/repos") ? [{ full_name: "o/r", private: true, html_url: "u" }] : { id: 9, html_url: "c" } });
    await run("github", "add_comment", { issue: 3, body: "hi", repo: "o/r" }, conn("github", { token: "t" }));
    expect(seen[0].url).toBe("/repos/o/r/issues/3/comments");
    expect(await run("github", "list_repos", {}, conn("github", { token: "t" }))).toEqual({ repos: [{ fullName: "o/r", private: true, url: "u" }] });
    await expect(run("github", "create_issue", { title: "x", repo: "../../etc" }, conn("github", { token: "t" }))).rejects.toThrow(/owner\/name/);
  });
  it("Linear sends a GraphQL issueCreate with the raw API key", async () => {
    reply = () => ({ json: { data: { issueCreate: { success: true, issue: { id: "i", identifier: "ENG-1", url: "u" } } } } });
    expect(await run("linear", "create_issue", { title: "T", body: "B" }, conn("linear", { apiKey: "lin_api_k" }, { teamId: "team1" }))).toEqual({ id: "i", identifier: "ENG-1", url: "u" });
    expect(seen[0].url).toBe("/graphql");
    expect(seen[0].headers.authorization).toBe("lin_api_k");
    expect(body().variables).toEqual({ input: { teamId: "team1", title: "T", description: "B" } });
    reply = () => ({ json: { errors: [{ message: "Authentication required" }] } });
    await expect(run("linear", "list_teams", {}, conn("linear", { apiKey: "bad" }))).rejects.toMatchObject({ code: "unauthorized" });
  });
  it("Jira creates an issue with basic auth and an ADF description", async () => {
    reply = () => ({ status: 201, json: { key: "OPS-7", id: "100" } });
    const r = await run("jira", "create_issue", { title: "Down", body: "Para 1\n\nPara 2" }, conn("jira", { apiToken: "tok" }, { site: "acme.atlassian.net", siteUrl: base, email: "a@b.co", projectKey: "OPS", issueType: "Task" }));
    expect(r).toEqual({ key: "OPS-7", id: "100", url: "https://acme.atlassian.net/browse/OPS-7" });
    expect(seen[0].url).toBe("/rest/api/3/issue");
    expect(seen[0].headers.authorization).toBe(`Basic ${Buffer.from("a@b.co:tok").toString("base64")}`);
    const f = body().fields;
    expect(f.project).toEqual({ key: "OPS" });
    expect(f.description.type).toBe("doc");
    expect(f.description.content).toHaveLength(2);
  });
  it("Jira only accepts *.atlassian.net sites", async () => {
    await expect(getConnector("jira")!.prepare!({ credentials: { apiToken: "t" }, config: { site: "evil.com", email: "a@b.co" } }, ctx({ strictHosts: true }))).rejects.toThrow(/atlassian\.net/);
  });
});

describe("Notion", () => {
  it("exports a note as a child page with blocks (and appends past 100)", async () => {
    reply = (s) => ({ json: s.url === "/v1/pages" ? { id: "p1", url: "https://notion.so/p1" } : {} });
    const md = Array.from({ length: 120 }, (_, i) => `- item ${i}`).join("\n");
    const r = await run("notion", "export_note", { title: "Doc", content: md }, conn("notion", { token: "ntn_x" }, { parentPageId: "0123456789abcdef0123456789abcdef" }));
    expect(r).toEqual({ id: "p1", url: "https://notion.so/p1", blocks: 120 });
    expect(seen[0].headers["notion-version"]).toBe("2022-06-28");
    expect(body().parent).toEqual({ page_id: "01234567-89ab-cdef-0123-456789abcdef" });
    expect(body().children).toHaveLength(100);
    expect(seen[1]).toMatchObject({ method: "PATCH", url: "/v1/blocks/p1/children" });
    expect(body(1).children).toHaveLength(20);
  });
  it("imports a page as markdown", async () => {
    reply = (s) => ({
      json: s.url.startsWith("/v1/pages/")
        ? { url: "u", properties: { Name: { type: "title", title: [{ plain_text: "Spec" }] } } }
        : { results: [{ type: "heading_1", heading_1: { rich_text: [{ plain_text: "Goal" }] } }, { type: "to_do", to_do: { checked: true, rich_text: [{ plain_text: "done" }] } }], has_more: false },
    });
    expect(await run("notion", "import_note", { pageId: "https://www.notion.so/Spec-0123456789abcdef0123456789abcdef" }, conn("notion", { token: "t" })))
      .toEqual({ title: "Spec", content: "# Goal\n- [x] done", sourceUrl: "u" });
  });
  it("round-trips common markdown through blocks", () => {
    const md = "# H\n## H2\n- a\n- [ ] t\n1. n\n> q\ntext";
    expect(notionBlocksToMarkdown(markdownToNotionBlocks(md))).toBe("# H\n## H2\n- a\n- [ ] t\n1. n\n> q\ntext");
  });
});

describe("email", () => {
  it("Resend posts the message with bearer auth", async () => {
    reply = () => ({ json: { id: "em_1" } });
    const r = await run("resend", "send_email", { to: "a@x.co, b@y.co", subject: "Hi", text: "# Title\nBody" }, conn("resend", { apiKey: "re_key" }, { from: "Aura <n@aura.co>" }));
    expect(r).toEqual({ sent: true, id: "em_1", recipients: 2 });
    expect(seen[0].url).toBe("/emails");
    expect(seen[0].headers.authorization).toBe("Bearer re_key");
    const b = body();
    expect(b).toMatchObject({ from: "Aura <n@aura.co>", to: ["a@x.co", "b@y.co"], subject: "Hi" });
    expect(b.html).toContain("<h1>Title</h1>");
  });
  it("rejects bad recipients and header injection", async () => {
    await expect(run("resend", "send_email", { to: "nope", subject: "s", text: "t" }, conn("resend", { apiKey: "k" }, { from: "a@b.co" }))).rejects.toThrow(/not an email/);
    await expect(getConnector("resend")!.prepare!({ credentials: { apiKey: "k", from: "a@b.co\r\nBcc: x@y.z" }, config: {} }, ctx())).rejects.toThrow(/From/);
  });
  it("accepts a sending-only Resend key in test", async () => {
    reply = () => ({ status: 401, json: { name: "restricted_api_key" } });
    expect(await getConnector("resend")!.test!(conn("resend", { apiKey: "k" }), ctx())).toMatch(/sending-only/);
  });

  it("SMTP authenticates and sends a MIME message", async () => {
    const log: string[] = [];
    let data = "";
    const smtpServer = net.createServer((sock) => {
      let inData = false, buf = "";
      sock.write("220 test ESMTP\r\n");
      sock.on("data", (d) => {
        buf += d.toString();
        if (inData) {
          if (buf.includes("\r\n.\r\n")) { data = buf; buf = ""; inData = false; sock.write("250 2.0.0 queued as X\r\n"); }
          return;
        }
        let i;
        while ((i = buf.indexOf("\r\n")) >= 0) {
          const line = buf.slice(0, i); buf = buf.slice(i + 2);
          log.push(line);
          if (line.startsWith("EHLO")) sock.write("250-test\r\n250 AUTH PLAIN LOGIN\r\n");
          else if (line.startsWith("AUTH PLAIN")) sock.write(line.endsWith(Buffer.from("\0u\0p").toString("base64")) ? "235 ok\r\n" : "535 bad\r\n");
          else if (line.startsWith("MAIL") || line.startsWith("RCPT")) sock.write("250 ok\r\n");
          else if (line === "DATA") { inData = true; sock.write("354 go\r\n"); }
          else if (line === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
        }
      });
    });
    await new Promise<void>((r) => smtpServer.listen(0, "127.0.0.1", r));
    const port = (smtpServer.address() as AddressInfo).port;
    try {
      const opts = { host: "127.0.0.1", port, security: "none" as const, user: "u", pass: "p", allowPrivate: true };
      const r = await smtpSend(opts, { from: "Aura <a@aura.co>", to: ["b@x.co"], subject: "Héllo", text: "plain", html: "<p>html</p>" });
      expect(r.response).toContain("queued");
      expect(log).toContain("MAIL FROM:<a@aura.co>");
      expect(log).toContain("RCPT TO:<b@x.co>");
      expect(data).toMatch(/Subject: =\?UTF-8\?B\?/);
      expect(data).toContain("multipart/alternative");
      await expect(smtpSend({ ...opts, pass: "wrong" })).rejects.toMatchObject({ code: "unauthorized" });
      await expect(smtpSend({ ...opts, allowPrivate: false })).rejects.toThrow(/without TLS/);
      await expect(smtpSend({ ...opts, security: "tls", allowPrivate: false })).rejects.toMatchObject({ code: "ssrf_blocked" });
    } finally {
      smtpServer.close();
    }
  });
});

describe("OAuth connectors (API calls with the access token)", () => {
  it("Google Drive uploads a multipart Doc", async () => {
    reply = () => ({ json: { id: "f1", name: "Plan", webViewLink: "https://docs.google.com/document/d/f1/edit" } });
    const r = await run("google_drive", "export_note", { title: "Plan", content: "# Plan" }, conn("google_drive", {}));
    expect(r).toEqual({ id: "f1", name: "Plan", url: "https://docs.google.com/document/d/f1/edit" });
    expect(seen[0].url).toBe("/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink");
    expect(seen[0].headers.authorization).toBe("Bearer access-token-xyz");
    expect(seen[0].headers["content-type"]).toMatch(/^multipart\/related; boundary=/);
    expect(seen[0].body).toContain('"mimeType":"application/vnd.google-apps.document"');
    expect(seen[0].body).toContain("<h1>Plan</h1>");
  });
  it("Google Calendar creates all-day and timed events", async () => {
    reply = () => ({ json: { id: "e1", htmlLink: "l" } });
    await run("google_calendar", "create_event", { title: "Offsite", start: "2026-12-24" }, conn("google_calendar", {}));
    expect(seen[0].url).toBe("/calendar/v3/calendars/primary/events");
    expect(body()).toMatchObject({ summary: "Offsite", start: { date: "2026-12-24" }, end: { date: "2026-12-25" } });
    await run("google_calendar", "create_event", { title: "Call", start: "2026-12-24T10:00:00Z", timeZone: "Europe/Berlin" }, conn("google_calendar", {}));
    expect(body(1).end).toEqual({ dateTime: "2026-12-24T10:30:00.000Z", timeZone: "Europe/Berlin" });
  });
  it("Slack app posts with chat.postMessage", async () => {
    reply = () => ({ json: { ok: true, channel: "C1", ts: "1.2" } });
    expect(await run("slack_app", "send_message", { text: "hi", channel: "#general" }, conn("slack_app", {}))).toEqual({ channel: "C1", ts: "1.2" });
    expect(seen[0].url).toBe("/api/chat.postMessage");
    expect(body()).toEqual({ channel: "general", text: "hi", unfurl_links: false });
    reply = () => ({ json: { ok: false, error: "token_revoked" } });
    await expect(run("slack_app", "send_message", { text: "hi", channel: "C1" }, conn("slack_app", {}))).rejects.toMatchObject({ code: "needs_reauth" });
  });
  it("Microsoft 365 uploads to OneDrive and creates Outlook events", async () => {
    reply = (s) => ({ status: 201, json: s.method === "PUT" ? { id: "d1", name: "Plan.md", webUrl: "w" } : { id: "ev", webLink: "wl" } });
    expect(await run("microsoft365", "export_note", { title: "Plan/Q1", content: "x" }, conn("microsoft365", {}))).toEqual({ id: "d1", name: "Plan.md", url: "w" });
    expect(seen[0].method).toBe("PUT");
    expect(seen[0].url).toBe("/v1.0/me/drive/root:/Aura/Plan%20Q1.md:/content?@microsoft.graph.conflictBehavior=rename");
    await run("microsoft365", "create_event", { title: "Review", start: "2026-12-24T09:00:00Z", end: "2026-12-24T10:00:00Z" }, conn("microsoft365", {}));
    expect(body(1)).toMatchObject({ subject: "Review", isAllDay: false, start: { dateTime: "2026-12-24T09:00:00.000", timeZone: "UTC" } });
  });
});

describe("calendar feed (ICS)", () => {
  it("builds a valid VCALENDAR with escaped, folded lines and skips completed items", () => {
    const ics = buildIcs(sanitizeItems([
      { id: "r1", title: "Pay invoice; ACME, Inc", start: "2026-12-24" },
      { id: "r2", title: "Call", start: "2026-12-24T09:00:00Z", description: "x".repeat(200) },
      { id: "r3", title: "Done", start: "2026-12-20", completed: true },
      { id: "", title: "bad", start: "nope" },
    ]), { name: "Aura", now: new Date("2026-12-01T00:00:00Z") });
    expect(ics.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(ics).toContain("SUMMARY:Pay invoice\\; ACME\\, Inc");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261224");
    expect(ics).toContain("DTEND;VALUE=DATE:20261225");
    expect(ics).toContain("DTSTART:20261224T090000Z");
    expect(ics).not.toContain("Done");
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect((ics.match(/BEGIN:VEVENT/g) ?? []).length).toBe(2);
  });
  it("folds without splitting multibyte characters", () => {
    const folded = foldLine(`SUMMARY:${"é".repeat(60)}`);
    expect(folded.split("\r\n ").join("")).toBe(`SUMMARY:${"é".repeat(60)}`);
  });
});
