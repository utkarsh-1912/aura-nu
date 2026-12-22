/**
 * Minimal SMTP submission client (RFC 5321/3207/4954): implicit TLS (465) or STARTTLS (587), AUTH PLAIN/LOGIN,
 * one message per connection, multipart/alternative text + HTML. No dependency.
 * The server address goes through the same SSRF-guarded lookup as HTTP. Plaintext ("none") is allowed only
 * when private networks are allowed (dev/tests).
 */
import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import { guardedLookup, isBlockedAddress, type Resolver } from "../http";
import { IntegrationError } from "../types";

export interface SmtpOptions {
  host: string;
  port: number;
  security: "tls" | "starttls" | "none";
  user?: string;
  pass?: string;
  allowPrivate: boolean;
  resolver?: Resolver;
  timeoutMs?: number;
  /** Tests only: trust a self-signed certificate. */
  rejectUnauthorized?: boolean;
}
export interface SmtpMessage {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

const ADDR = /^[^\s@<>()",;:\\]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
export const isEmail = (s: string) => ADDR.test(s) && s.length <= 254;
const noCrlf = (s: string, what: string) => { if (/[\r\n]/.test(s)) throw new IntegrationError("invalid_args", `${what} must not contain line breaks`); return s; };

const encWord = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
const b64lines = (s: string) => Buffer.from(s, "utf8").toString("base64").replace(/.{1,76}/g, "$&\r\n");

export function buildMime(m: SmtpMessage, domain: string, now = new Date()): string {
  const boundary = `aura-${randomUUID()}`;
  const head = [
    `From: ${noCrlf(m.from, "from")}`,
    `To: ${m.to.map((t) => noCrlf(t, "to")).join(", ")}`,
    ...(m.replyTo ? [`Reply-To: ${noCrlf(m.replyTo, "replyTo")}`] : []),
    `Subject: ${encWord(noCrlf(m.subject, "subject"))}`,
    `Date: ${now.toUTCString()}`,
    `Message-ID: <${randomUUID()}@${domain}>`,
    "MIME-Version: 1.0",
  ];
  if (!m.html) return [...head, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64lines(m.text)].join("\r\n");
  return [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64lines(m.text),
    `--${boundary}`, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", b64lines(m.html),
    `--${boundary}--`, "",
  ].join("\r\n");
}

class Conn {
  private buf = "";
  private waiters: Array<(line: { code: number; text: string } | Error) => void> = [];
  private lines: string[] = [];
  constructor(public sock: net.Socket) { this.attach(sock); }
  attach(sock: net.Socket) {
    this.sock = sock;
    sock.setEncoding("utf8");
    sock.on("data", (d: string) => {
      this.buf += d;
      if (this.buf.length > 64 * 1024) { sock.destroy(); this.fail(new IntegrationError("smtp_error", "SMTP response too large")); return; }
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i).replace(/\r$/, "");
        this.buf = this.buf.slice(i + 1);
        this.lines.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const text = this.lines.map((l) => l.slice(4)).join("\n");
          this.lines = [];
          this.waiters.shift()?.({ code: Number(line.slice(0, 3)), text });
        }
      }
    });
    sock.on("error", (e) => this.fail(new IntegrationError("smtp_error", `SMTP connection error: ${e.message}`)));
    sock.on("close", () => this.fail(new IntegrationError("smtp_error", "SMTP server closed the connection")));
  }
  private fail(e: Error) { for (const w of this.waiters.splice(0)) w(e); }
  reply(): Promise<{ code: number; text: string }> {
    return new Promise((res, rej) => this.waiters.push((r) => (r instanceof Error ? rej(r) : res(r))));
  }
  async cmd(line: string, expect: number[], label = line.split(" ")[0]) {
    const p = this.reply();
    this.sock.write(`${line}\r\n`);
    const r = await p;
    if (!expect.includes(r.code)) throw new IntegrationError(r.code === 535 || r.code === 530 ? "unauthorized" : "smtp_error", `SMTP ${label} failed (${r.code}): ${r.text.slice(0, 200)}`);
    return r;
  }
}

function open(o: SmtpOptions, lookup: any, secure: boolean): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = secure
      ? tls.connect({ host: o.host, port: o.port, servername: net.isIP(o.host) ? undefined : o.host, lookup, rejectUnauthorized: o.rejectUnauthorized ?? true, minVersion: "TLSv1.2" }, () => resolve(s))
      : net.connect({ host: o.host, port: o.port, lookup }, () => resolve(s));
    s.once("error", (e) => reject(e?.constructor?.name === "SsrfError" ? new IntegrationError("ssrf_blocked", e.message) : new IntegrationError("smtp_error", `could not connect to ${o.host}:${o.port}: ${e.message}`)));
  });
}

/** Connects, authenticates and optionally sends. Without a message it is a credentials check (test). */
export async function smtpSend(o: SmtpOptions, msg?: SmtpMessage): Promise<{ response: string }> {
  if (o.security === "none" && !o.allowPrivate) throw new IntegrationError("insecure", "SMTP without TLS is not allowed");
  // net/tls skip `lookup` for IP literals: check them directly.
  if (!o.allowPrivate && net.isIP(o.host) && isBlockedAddress(o.host)) throw new IntegrationError("ssrf_blocked", `${o.host} is a private or reserved address`);
  const lookup = guardedLookup(o.allowPrivate, o.resolver);
  const timeout = o.timeoutMs ?? 20_000;
  let sock: net.Socket | null = null;
  const timer = new Promise<never>((_, rej) => setTimeout(() => { sock?.destroy(); rej(new IntegrationError("timeout", `SMTP timed out after ${timeout} ms`, 504, true)); }, timeout).unref());
  const work = (async () => {
    sock = await open(o, lookup, o.security === "tls");
    const c = new Conn(sock);
    const greet = await c.reply();
    if (greet.code !== 220) throw new IntegrationError("smtp_error", `SMTP greeting ${greet.code}`);
    let ehlo = await c.cmd("EHLO aura.local", [250]);
    if (o.security === "starttls") {
      if (!/STARTTLS/i.test(ehlo.text)) throw new IntegrationError("insecure", "SMTP server does not offer STARTTLS");
      await c.cmd("STARTTLS", [220]);
      sock.removeAllListeners("data"); sock.removeAllListeners("error"); sock.removeAllListeners("close");
      const plain = sock;
      sock = await new Promise<net.Socket>((resolve, reject) => {
        const t = tls.connect({ socket: plain, servername: net.isIP(o.host) ? undefined : o.host, rejectUnauthorized: o.rejectUnauthorized ?? true, minVersion: "TLSv1.2" }, () => resolve(t));
        t.once("error", (e) => reject(new IntegrationError("smtp_error", `TLS handshake failed: ${e.message}`)));
      });
      c.attach(sock);
      ehlo = await c.cmd("EHLO aura.local", [250]);
    }
    if (o.user) {
      const mech = /AUTH[ =][^\n]*PLAIN/i.test(ehlo.text) ? "PLAIN" : /AUTH[ =][^\n]*LOGIN/i.test(ehlo.text) ? "LOGIN" : null;
      if (!mech) throw new IntegrationError("smtp_error", "SMTP server offers no supported AUTH mechanism (PLAIN or LOGIN)");
      if (mech === "PLAIN") await c.cmd(`AUTH PLAIN ${Buffer.from(`\0${o.user}\0${o.pass ?? ""}`).toString("base64")}`, [235], "AUTH");
      else {
        await c.cmd("AUTH LOGIN", [334]);
        await c.cmd(Buffer.from(o.user).toString("base64"), [334], "AUTH");
        await c.cmd(Buffer.from(o.pass ?? "").toString("base64"), [235], "AUTH");
      }
    }
    let response = "authenticated";
    if (msg) {
      const from = /<([^>]+)>/.exec(msg.from)?.[1] ?? msg.from;
      await c.cmd(`MAIL FROM:<${noCrlf(from, "from")}>`, [250], "MAIL FROM");
      for (const to of msg.to) await c.cmd(`RCPT TO:<${noCrlf(to, "to")}>`, [250, 251], "RCPT TO");
      await c.cmd("DATA", [354]);
      const body = buildMime(msg, from.split("@")[1] ?? "aura.local").replace(/^\./gm, "..");
      const r = await c.cmd(`${body}\r\n.`, [250], "DATA");
      response = r.text.slice(0, 200);
    }
    await c.cmd("QUIT", [221]).catch(() => undefined);
    return { response };
  })();
  try {
    return await Promise.race([work, timer]);
  } finally {
    (sock as net.Socket | null)?.destroy();
  }
}
