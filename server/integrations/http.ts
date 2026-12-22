/**
 * Outgoing HTTP for integrations with SSRF protection.
 *
 * - Only https (http only when allowInsecure, i.e. dev/tests with INTEGRATIONS_ALLOW_PRIVATE_NETWORK=1).
 * - The hostname is resolved by OUR lookup at connect time and every resolved address is checked against
 *   private, loopback, link-local, CGNAT, multicast, documentation and IPv4-mapped/NAT64 ranges. The socket
 *   connects to the address we checked, so DNS rebinding between check and connect is not possible.
 * - No redirects are followed (3xx is returned to the caller, which treats it as an error).
 * - Total timeout, request size cap and response size cap. Credentials in URLs are rejected.
 */
import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

export class SsrfError extends Error {
  readonly code = "ssrf_blocked";
}
export class HttpError extends Error {
  constructor(readonly code: "timeout" | "too_large" | "network" | "bad_url", message: string) {
    super(message);
  }
}

const blocked = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [
  ["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["2001:db8::", 32], ["100::", 64], ["2001::", 32], ["2002::", 16],
] as const) blocked.addSubnet(a, p, "ipv6");

/** IPv4 embedded in ::ffff:a.b.c.d, ::a.b.c.d or 64:ff9b::/96. */
function embeddedV4(ip: string): string | null {
  const lower = ip.toLowerCase();
  const m = /^(?:::ffff:|::|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (m) return m[1];
  const h = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (h) {
    const a = parseInt(h[1], 16), b = parseInt(h[2], 16);
    return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  }
  return null;
}

export function isBlockedAddress(ip: string): boolean {
  const fam = net.isIP(ip);
  if (fam === 4) return blocked.check(ip, "ipv4");
  if (fam === 6) {
    const v4 = embeddedV4(ip);
    if (v4) return blocked.check(v4, "ipv4");
    return blocked.check(ip, "ipv6");
  }
  return true; // not an IP at all
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;
export type Resolver = (host: string) => Promise<dns.LookupAddress[]>;
const defaultResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** A `lookup` for net/tls/http that refuses blocked addresses (unless allowPrivate). */
export function guardedLookup(allowPrivate: boolean, resolver: Resolver = defaultResolver) {
  return (hostname: string, options: dns.LookupOptions | number | undefined, cb: LookupCb) => {
    const all = typeof options === "object" && !!options?.all;
    const literal = net.isIP(hostname.replace(/^\[|\]$/g, ""));
    const p = literal ? Promise.resolve([{ address: hostname.replace(/^\[|\]$/g, ""), family: literal }]) : resolver(hostname);
    p.then((addrs) => {
      const ok = allowPrivate ? addrs : addrs.filter((a) => !isBlockedAddress(a.address));
      if (!addrs.length) return cb(Object.assign(new Error(`could not resolve ${hostname}`), { code: "ENOTFOUND" }), "", 4);
      if (!ok.length || ok.length !== addrs.length) return cb(new SsrfError(`${hostname} resolves to a private or reserved address`), "", 4);
      if (all) cb(null, ok);
      else cb(null, ok[0].address, ok[0].family);
    }, (e) => cb(e, "", 4));
  };
}

/** Checks a URL string without fetching it (for validating user input at connect time). */
export async function assertPublicUrl(raw: string, o: { allowPrivate?: boolean; allowInsecure?: boolean; resolver?: Resolver } = {}): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new HttpError("bad_url", "not a valid URL"); }
  if (u.protocol !== "https:" && !(o.allowInsecure && u.protocol === "http:")) throw new HttpError("bad_url", "URL must use https");
  if (u.username || u.password) throw new HttpError("bad_url", "URL must not contain credentials");
  if (o.allowPrivate) return u;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new SsrfError("URL points to a private or reserved address");
    return u;
  }
  if (/(^|\.)(localhost|local|internal|localdomain)$/i.test(host)) throw new SsrfError("URL points to a local host name");
  const addrs = await (o.resolver ?? defaultResolver)(host).catch(() => { throw new HttpError("bad_url", `could not resolve ${host}`); });
  if (!addrs.length || addrs.some((a) => isBlockedAddress(a.address))) throw new SsrfError(`${host} resolves to a private or reserved address`);
  return u;
}

export interface HttpRequest {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxResponseBytes?: number;
}
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  text(): string;
  json<T = any>(): T | null;
}
export interface HttpClient {
  request(req: HttpRequest): Promise<HttpResponse>;
}
export interface HttpClientOptions {
  allowPrivate?: boolean;
  allowInsecure?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  maxRequestBytes?: number;
  userAgent?: string;
  resolver?: Resolver;
}

export function createHttpClient(o: HttpClientOptions = {}): HttpClient {
  const lookup = guardedLookup(!!o.allowPrivate, o.resolver);
  const maxReq = o.maxRequestBytes ?? 5 * 1024 * 1024;
  return {
    request(req) {
      return new Promise<HttpResponse>((resolve, reject) => {
        let u: URL;
        try { u = new URL(req.url); } catch { return reject(new HttpError("bad_url", "not a valid URL")); }
        if (u.protocol !== "https:" && !(o.allowInsecure && u.protocol === "http:")) return reject(new HttpError("bad_url", "URL must use https"));
        if (u.username || u.password) return reject(new HttpError("bad_url", "URL must not contain credentials"));
        // Node does not call `lookup` for IP-literal hosts, so literals are checked here.
        const literal = u.hostname.replace(/^\[|\]$/g, "");
        if (!o.allowPrivate && net.isIP(literal) && isBlockedAddress(literal)) return reject(new SsrfError(`${literal} is a private or reserved address`));
        const body = req.body === undefined ? undefined : Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body, "utf8");
        if (body && body.length > maxReq) return reject(new HttpError("too_large", `request body over ${maxReq} bytes`));
        const maxRes = req.maxResponseBytes ?? o.maxResponseBytes ?? 1024 * 1024;
        const timeout = req.timeoutMs ?? o.timeoutMs ?? 15_000;
        const headers: Record<string, string> = { "user-agent": o.userAgent ?? "Aura-Integrations/1.0", accept: "application/json, */*;q=0.5", ...lowerKeys(req.headers ?? {}) };
        if (body) headers["content-length"] = String(body.length);
        const mod = u.protocol === "https:" ? https : http;
        let done = false;
        const finish = (fn: () => void) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
        const r = mod.request(u, { method: req.method ?? (body ? "POST" : "GET"), headers, lookup: lookup as any, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size > maxRes) { r.destroy(); finish(() => reject(new HttpError("too_large", `response over ${maxRes} bytes`))); return; }
            chunks.push(c);
          });
          res.on("end", () => finish(() => {
            const buf = Buffer.concat(chunks);
            const h: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) h[k] = Array.isArray(v) ? v.join(", ") : String(v);
            resolve({
              status: res.statusCode ?? 0, headers: h, body: buf,
              text: () => buf.toString("utf8"),
              json: () => { try { return JSON.parse(buf.toString("utf8")); } catch { return null; } },
            });
          }));
          res.on("error", (e) => finish(() => reject(new HttpError("network", e.message))));
        });
        const timer = setTimeout(() => { r.destroy(); finish(() => reject(new HttpError("timeout", `request timed out after ${timeout} ms`))); }, timeout);
        r.on("error", (e) => finish(() => reject(e instanceof SsrfError ? e : (e as any)?.code === "ssrf_blocked" ? new SsrfError(e.message) : new HttpError("network", e.message))));
        if (body) r.write(body);
        r.end();
      });
    },
  };
}

const lowerKeys = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
