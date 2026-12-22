/**
 * Minimal Stripe REST client over fetch (no SDK dependency) and webhook signature verification.
 *
 * Stripe's API takes application/x-www-form-urlencoded bodies with bracketed nested keys
 * (line_items[0][price]=...) and returns JSON. Errors come back as { error: { type, code, message } }.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const STRIPE_API_BASE = "https://api.stripe.com";

export type FormValue = string | number | boolean | null | undefined | FormValue[] | { [k: string]: FormValue };

/** Encodes nested objects/arrays the way Stripe expects. null/undefined values are skipped. */
export function formEncode(params: Record<string, FormValue>): string {
  const out: string[] = [];
  const walk = (key: string, v: FormValue) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) return v.forEach((x, i) => walk(`${key}[${i}]`, x));
    if (typeof v === "object") return Object.entries(v).forEach(([k, x]) => walk(`${key}[${k}]`, x));
    out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  };
  for (const [k, v] of Object.entries(params)) walk(k, v);
  return out.join("&");
}

export class StripeError extends Error {
  constructor(public status: number, public type: string, public code: string | undefined, message: string) {
    super(message);
  }
}

export interface StripeClientOptions {
  secretKey: string;
  apiBase?: string;
  apiVersion?: string | null;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface StripeClient {
  post<T = any>(path: string, params: Record<string, FormValue>, opts?: { idempotencyKey?: string }): Promise<T>;
  get<T = any>(path: string, query?: Record<string, FormValue>): Promise<T>;
}

export function createStripeClient(o: StripeClientOptions): StripeClient {
  const base = (o.apiBase ?? STRIPE_API_BASE).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  const timeoutMs = o.timeoutMs ?? 15_000;

  async function call<T>(method: "GET" | "POST", path: string, body: string | null, extra: Record<string, string>): Promise<T> {
    const headers: Record<string, string> = { Authorization: `Bearer ${o.secretKey}`, Accept: "application/json", ...extra };
    if (body !== null) headers["Content-Type"] = "application/x-www-form-urlencoded";
    if (o.apiVersion) headers["Stripe-Version"] = o.apiVersion;
    let res: Response;
    try {
      res = await doFetch(base + path, { method, headers, body: body ?? undefined, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e: any) {
      throw new StripeError(0, "api_connection_error", undefined, `Could not reach Stripe: ${e?.name === "TimeoutError" ? "timeout" : "network error"}`);
    }
    let json: any = null;
    try { json = await res.json(); } catch { /* non-JSON */ }
    if (!res.ok) {
      const err = json?.error ?? {};
      throw new StripeError(res.status, String(err.type ?? "api_error"), err.code ? String(err.code) : undefined, String(err.message ?? `Stripe request failed (${res.status})`));
    }
    return json as T;
  }

  return {
    post: (path, params, opts = {}) => call("POST", path, formEncode(params), opts.idempotencyKey ? { "Idempotency-Key": opts.idempotencyKey } : {}),
    get: (path, query) => {
      const q = query ? formEncode(query) : "";
      return call("GET", q ? `${path}?${q}` : path, null, {});
    },
  };
}

// ── Webhook signatures ──────────────────────────────────────────────────────

export type SignatureFailure = "missing_header" | "malformed_header" | "timestamp_outside_tolerance" | "no_matching_signature";

export class SignatureError extends Error {
  constructor(public reason: SignatureFailure) {
    super(`Stripe signature verification failed: ${reason}`);
  }
}

/** HMAC-SHA256 hex of `${timestamp}.${payload}`, as Stripe computes the v1 scheme. */
export function computeSignature(payload: Buffer | string, timestamp: number, secret: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest("hex");
}

/** Builds a Stripe-Signature header value (used by tests and the local fake). */
export function signatureHeader(payload: Buffer | string, secret: string, timestamp: number): string {
  return `t=${timestamp},v1=${computeSignature(payload, timestamp, secret)}`;
}

/**
 * Verifies a Stripe-Signature header against the exact raw request bytes.
 * Accepts any of several v1 signatures (Stripe sends more than one while a secret is being rolled) and
 * rejects timestamps further than `toleranceSec` from now in either direction (replay window).
 */
export function verifyStripeSignature(payload: Buffer, header: string | undefined, secret: string, toleranceSec: number, nowMs: number = Date.now()): void {
  if (!header) throw new SignatureError("missing_header");
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && /^\d{1,12}$/.test(v)) t = Number(v);
    else if (k === "v1" && /^[0-9a-f]{64}$/i.test(v)) v1.push(v.toLowerCase());
  }
  if (t === null || !v1.length) throw new SignatureError("malformed_header");
  if (Math.abs(nowMs / 1000 - t) > toleranceSec) throw new SignatureError("timestamp_outside_tolerance");
  const expected = Buffer.from(computeSignature(payload, t, secret), "hex");
  const ok = v1.some((sig) => {
    const got = Buffer.from(sig, "hex");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
  if (!ok) throw new SignatureError("no_matching_signature");
}
