/**
 * Integration secrets: AES-256-GCM at rest, HMAC-SHA256 webhook signatures, PKCE, redaction.
 *
 * Key: INTEGRATIONS_ENCRYPTION_KEY = 32 random bytes as base64/base64url (44/43 chars) or hex (64 chars).
 *   Generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
 * Rotation: move the old key to INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS; values are re-encrypted with the new key
 * the next time they are written (decrypt tries the key id recorded in the ciphertext).
 * Without a key the store refuses to save secrets (SecretsUnavailableError); there is no plaintext fallback.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export class SecretsUnavailableError extends Error {
  readonly code = "encryption_key_missing";
  constructor() {
    super("INTEGRATIONS_ENCRYPTION_KEY is not set (or invalid): integration credentials cannot be stored");
  }
}

export function parseKey(raw: string | undefined): Buffer | null {
  const s = raw?.trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, "hex");
  if (/^[A-Za-z0-9+/_-]{43}=?$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (b.length === 32) return b;
  }
  return null;
}

const keyId = (k: Buffer) => createHash("sha256").update(k).digest("hex").slice(0, 8);
const b64u = (b: Buffer) => b.toString("base64url");

export interface SecretBox {
  readonly available: boolean;
  /** Encrypts a JSON value bound to `aad` (the connection id), so ciphertexts cannot be swapped between records. */
  seal(value: unknown, aad: string): string;
  open<T = unknown>(sealed: string, aad: string): T;
}

/** `current` encrypts and decrypts; `previous` keys only decrypt. */
export function createSecretBox(env: { INTEGRATIONS_ENCRYPTION_KEY?: string; INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS?: string }): SecretBox {
  const current = parseKey(env.INTEGRATIONS_ENCRYPTION_KEY);
  const keys = new Map<string, Buffer>();
  if (current) keys.set(keyId(current), current);
  for (const p of (env.INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS ?? "").split(",")) {
    const k = parseKey(p);
    if (k) keys.set(keyId(k), k);
  }
  return {
    available: !!current,
    seal(value, aad) {
      if (!current) throw new SecretsUnavailableError();
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", current, iv);
      c.setAAD(Buffer.from(aad, "utf8"));
      const ct = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
      return ["v1", keyId(current), b64u(iv), b64u(c.getAuthTag()), b64u(ct)].join(".");
    },
    open<T>(sealed: string, aad: string): T {
      const [v, kid, iv, tag, ct] = sealed.split(".");
      if (v !== "v1" || !kid || !iv || !tag || ct === undefined) throw new Error("malformed sealed secret");
      const key = keys.get(kid);
      if (!key) throw new SecretsUnavailableError();
      const d = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
      d.setAAD(Buffer.from(aad, "utf8"));
      d.setAuthTag(Buffer.from(tag, "base64url"));
      const pt = Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]);
      return JSON.parse(pt.toString("utf8")) as T;
    },
  };
}

// ── tokens / hashing ──────────────────────────────────────────────────────

export const randomToken = (bytes = 32) => b64u(randomBytes(bytes));
export const sha256Hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** RFC 7636 S256. */
export function pkcePair() {
  const verifier = randomToken(48);
  return { verifier, challenge: b64u(createHash("sha256").update(verifier).digest()) };
}
export const pkceChallenge = (verifier: string) => b64u(createHash("sha256").update(verifier).digest());

// ── webhook signatures ────────────────────────────────────────────────────
// Header `X-Aura-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>` (Stripe-style).

export const SIGNATURE_HEADER = "x-aura-signature";
export const DEFAULT_TOLERANCE_S = 300;

export function signPayload(secret: string, body: string | Buffer, nowMs = Date.now()) {
  const t = Math.floor(nowMs / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
  return { header: `t=${t},v1=${v1}`, t, v1 };
}

export type VerifyResult = { ok: true; t: number; v1: string } | { ok: false; reason: "missing" | "malformed" | "expired" | "mismatch" };

export function verifySignature(secret: string, body: Buffer | string, header: string | undefined, nowMs = Date.now(), toleranceS = DEFAULT_TOLERANCE_S): VerifyResult {
  if (!header) return { ok: false, reason: "missing" };
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const t = Number(parts.t);
  const sigs = header.split(",").map((p) => p.trim()).filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!Number.isInteger(t) || !sigs.length) return { ok: false, reason: "malformed" };
  if (Math.abs(nowMs / 1000 - t) > toleranceS) return { ok: false, reason: "expired" };
  const expected = createHmac("sha256", secret).update(`${t}.`).update(body).digest("hex");
  const hit = sigs.find((s) => /^[0-9a-f]{64}$/.test(s) && safeEqual(s, expected));
  return hit ? { ok: true, t, v1: hit } : { ok: false, reason: "mismatch" };
}

// ── redaction ─────────────────────────────────────────────────────────────

const PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  /\bxox[abposr]-[A-Za-z0-9-]{8,}/g, // Slack tokens
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\blin_api_[A-Za-z0-9]{20,}/g, // Linear
  /\bre_[A-Za-z0-9_]{16,}/g, // Resend
  /\b(?:secret|ntn)_[A-Za-z0-9]{20,}/g, // Notion
  /\bya29\.[A-Za-z0-9._-]{10,}/g, // Google access tokens
  /\b1\/\/[A-Za-z0-9._-]{20,}/g, // Google refresh tokens
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // JWTs (Microsoft tokens)
  /https:\/\/hooks\.slack\.com\/services\/[^\s"']+/g,
  /https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/[^\s"']+/g,
  /https:\/\/[^\s"'/]*(?:webhook\.office\.com|logic\.azure\.com|powerplatform\.com|powerautomate\.com)[^\s"']*/g,
  /([?&](?:sig|token|key|code|access_token|client_secret)=)[^&\s"']+/gi,
];

/** Removes known secret values and secret-shaped strings from text that may reach logs or the client. */
export function redact(text: string, known: Array<string | undefined | null> = []): string {
  let out = String(text ?? "");
  for (const k of known) if (k && k.length >= 6) out = out.split(k).join("[redacted]");
  for (const p of PATTERNS) out = out.replace(p, (m, g1) => (typeof g1 === "string" && m.startsWith(g1) ? `${g1}[redacted]` : "[redacted]"));
  return out.length > 500 ? `${out.slice(0, 500)}...` : out;
}

/** Collects every string leaf of a secret object (for exact-value redaction). */
export function secretValues(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (v && typeof v === "object") return Object.values(v as Record<string, unknown>).flatMap(secretValues);
  return [];
}
