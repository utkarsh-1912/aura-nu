// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { SsrfError, assertPublicUrl, createHttpClient, isBlockedAddress, type Resolver } from "../../server/integrations/http";

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a9fe:a9fe", "::ffff:10.0.0.1", "not-an-ip",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));
  it.each(["8.8.8.8", "1.1.1.1", "140.82.112.3", "2606:4700:4700::1111", "172.32.0.1", "::ffff:8.8.8.8"])("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

const resolverFor = (map: Record<string, string[]>): Resolver => async (h) => (map[h] ?? []).map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));

describe("assertPublicUrl", () => {
  const resolver = resolverFor({ "public.example": ["93.184.216.34"], "evil.example": ["93.184.216.34", "10.0.0.5"], "meta.example": ["169.254.169.254"] });
  it("accepts https on a public address", async () => {
    await expect(assertPublicUrl("https://public.example/hook", { resolver })).resolves.toBeInstanceOf(URL);
  });
  it("rejects http, credentials, private literals, local names and hosts resolving to private ranges", async () => {
    await expect(assertPublicUrl("http://public.example/", { resolver })).rejects.toThrow(/https/);
    await expect(assertPublicUrl("https://u:p@public.example/", { resolver })).rejects.toThrow(/credentials/);
    await expect(assertPublicUrl("https://127.0.0.1/", { resolver })).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPublicUrl("https://[::1]/", { resolver })).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPublicUrl("https://localhost/", { resolver })).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPublicUrl("https://evil.example/", { resolver })).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPublicUrl("https://meta.example/", { resolver })).rejects.toBeInstanceOf(SsrfError);
    await expect(assertPublicUrl("not a url")).rejects.toThrow(/valid URL/);
  });
  it("allows private targets only when explicitly allowed (dev)", async () => {
    await expect(assertPublicUrl("http://127.0.0.1:1/", { allowPrivate: true, allowInsecure: true })).resolves.toBeInstanceOf(URL);
  });
});

describe("createHttpClient", () => {
  let server: http.Server;
  let base = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/slow") return void setTimeout(() => res.end("late"), 2000);
      if (req.url === "/big") { res.write(Buffer.alloc(4096)); return void res.end(); }
      if (req.url === "/redirect") { res.writeHead(302, { location: "http://169.254.169.254/" }); return void res.end(); }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, method: req.method }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("refuses loopback by default (connect-time check, not only URL parsing)", async () => {
    const c = createHttpClient({ allowInsecure: true });
    await expect(c.request({ url: `${base}/` })).rejects.toBeInstanceOf(SsrfError);
  });
  it("refuses a public-looking name that resolves to loopback (DNS rebinding)", async () => {
    const c = createHttpClient({ allowInsecure: true, resolver: resolverFor({ "rebind.example": ["127.0.0.1"] }) });
    const port = (server.address() as AddressInfo).port;
    await expect(c.request({ url: `http://rebind.example:${port}/` })).rejects.toBeInstanceOf(SsrfError);
  });
  it("refuses http unless insecure is allowed", async () => {
    await expect(createHttpClient({ allowPrivate: true }).request({ url: `${base}/` })).rejects.toThrow(/https/);
  });
  it("works against a private address when explicitly allowed", async () => {
    const r = await createHttpClient({ allowPrivate: true, allowInsecure: true }).request({ url: `${base}/`, method: "POST", body: "{}" });
    expect(r.status).toBe(200);
    expect(r.json()).toEqual({ ok: true, method: "POST" });
  });
  it("enforces timeouts, response caps and does not follow redirects", async () => {
    const c = createHttpClient({ allowPrivate: true, allowInsecure: true });
    await expect(c.request({ url: `${base}/slow`, timeoutMs: 100 })).rejects.toThrow(/timed out/);
    await expect(c.request({ url: `${base}/big`, maxResponseBytes: 1024 })).rejects.toThrow(/over 1024/);
    expect((await c.request({ url: `${base}/redirect` })).status).toBe(302);
  });
  it("caps request bodies", async () => {
    const c = createHttpClient({ allowPrivate: true, allowInsecure: true, maxRequestBytes: 10 });
    await expect(c.request({ url: `${base}/`, body: "x".repeat(11) })).rejects.toThrow(/request body/);
  });
});
