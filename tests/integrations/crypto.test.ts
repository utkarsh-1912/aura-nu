// @vitest-environment node
import { describe, it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { SecretsUnavailableError, createSecretBox, parseKey, pkceChallenge, pkcePair, redact, secretValues, signPayload, verifySignature } from "../../server/integrations/crypto";

const KEY = randomBytes(32).toString("base64");
const KEY2 = randomBytes(32).toString("hex");

describe("key parsing", () => {
  it("accepts 32-byte base64, base64url and hex keys only", () => {
    expect(parseKey(KEY)?.length).toBe(32);
    expect(parseKey(KEY.replace(/\+/g, "-").replace(/\//g, "_").replace(/=$/, ""))?.length).toBe(32);
    expect(parseKey(KEY2)?.length).toBe(32);
    expect(parseKey("short")).toBeNull();
    expect(parseKey(randomBytes(16).toString("base64"))).toBeNull();
    expect(parseKey(undefined)).toBeNull();
  });
});

describe("secret box (AES-256-GCM)", () => {
  it("round-trips and never contains the plaintext", () => {
    const box = createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY });
    const sealed = box.seal({ token: "ghp_supersecretvalue123456" }, "conn_a");
    expect(sealed).not.toContain("supersecret");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(box.open(sealed, "conn_a")).toEqual({ token: "ghp_supersecretvalue123456" });
  });
  it("uses a fresh IV each time", () => {
    const box = createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY });
    expect(box.seal("x", "a")).not.toBe(box.seal("x", "a"));
  });
  it("binds ciphertext to the record id (AAD) and detects tampering", () => {
    const box = createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY });
    const sealed = box.seal({ a: 1 }, "conn_a");
    expect(() => box.open(sealed, "conn_b")).toThrow();
    const parts = sealed.split(".");
    const ct = Buffer.from(parts[4], "base64url"); ct[0] ^= 1;
    parts[4] = ct.toString("base64url");
    expect(() => box.open(parts.join("."), "conn_a")).toThrow();
  });
  it("refuses to seal without a key", () => {
    const box = createSecretBox({});
    expect(box.available).toBe(false);
    expect(() => box.seal({ a: 1 }, "x")).toThrow(SecretsUnavailableError);
  });
  it("decrypts with a previous key after rotation", () => {
    const old = createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY });
    const sealed = old.seal({ s: "v" }, "id");
    const rotated = createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY2, INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS: KEY });
    expect(rotated.open(sealed, "id")).toEqual({ s: "v" });
    expect(() => createSecretBox({ INTEGRATIONS_ENCRYPTION_KEY: KEY2 }).open(sealed, "id")).toThrow(SecretsUnavailableError);
  });
});

describe("redaction", () => {
  it("removes known values and secret-shaped strings", () => {
    const out = redact("failed with Bearer abcdefghijklmnop and xoxb-1234567890-abc and https://hooks.slack.com/services/T0/B0/XYZ token mysecretvalue", ["mysecretvalue"]);
    expect(out).not.toMatch(/abcdefghijklmnop|xoxb-1234|T0\/B0|mysecretvalue/);
    expect(out).toContain("[redacted]");
  });
  it("redacts query-string credentials but keeps the parameter name", () => {
    expect(redact("GET https://x.test/a?sig=abc123&ok=1")).toBe("GET https://x.test/a?sig=[redacted]&ok=1");
  });
  it("collects nested secret values", () => {
    expect(secretValues({ a: "x", b: { c: "y" }, d: 3 })).toEqual(["x", "y"]);
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test";
  const body = JSON.stringify({ hello: "world" });
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  it("verifies a valid signature", () => {
    const s = signPayload(secret, body, t0);
    expect(s.header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifySignature(secret, body, s.header, t0 + 1000)).toMatchObject({ ok: true });
  });
  it("rejects a wrong secret, a changed body, a missing or malformed header", () => {
    const s = signPayload(secret, body, t0);
    expect(verifySignature("other", body, s.header, t0)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifySignature(secret, body + " ", s.header, t0)).toEqual({ ok: false, reason: "mismatch" });
    expect(verifySignature(secret, body, undefined, t0)).toEqual({ ok: false, reason: "missing" });
    expect(verifySignature(secret, body, "garbage", t0)).toEqual({ ok: false, reason: "malformed" });
  });
  it("rejects timestamps outside the 5 minute tolerance (replay window)", () => {
    const s = signPayload(secret, body, t0);
    expect(verifySignature(secret, body, s.header, t0 + 301_000)).toEqual({ ok: false, reason: "expired" });
    expect(verifySignature(secret, body, s.header, t0 - 301_000)).toEqual({ ok: false, reason: "expired" });
  });
});

describe("PKCE", () => {
  it("matches the RFC 7636 appendix B example", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("generates a 43-128 char verifier with its S256 challenge", () => {
    const p = pkcePair();
    expect(p.verifier.length).toBeGreaterThanOrEqual(43);
    expect(p.verifier.length).toBeLessThanOrEqual(128);
    expect(pkceChallenge(p.verifier)).toBe(p.challenge);
  });
});
