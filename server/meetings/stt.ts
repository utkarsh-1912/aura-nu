/**
 * Speech-to-text providers for meeting capture. No SDKs: plain fetch + FormData (Node 18+).
 *
 *  - OpenAI-compatible  POST {base}/audio/transcriptions (multipart, response_format=verbose_json). Works with OpenAI,
 *    Groq, faster-whisper-server, whisper.cpp server, vLLM, LocalAI, ... Configured by AURA_STT_BASE_URL
 *    (+ AURA_STT_API_KEY, AURA_STT_MODEL, AURA_STT_LOCALITY) or, when that is unset, AURA_LLM_BASE_URL / AURA_LLM_API_KEY.
 *  - Gemini             generateContent with the audio inline, asked for JSON segments. Configured by GEMINI_API_KEY
 *    (+ GEMINI_STT_MODEL). Always "cloud". Its timestamps are model estimates, not acoustic alignment.
 *
 * With nothing configured buildSttProviders returns [] and the router answers 503 STT_UNAVAILABLE. Nothing here ever
 * fabricates text: an empty or unparseable provider answer is an error or an empty segment list, never a placeholder.
 */
import type { ProviderLocality } from "../../src/ai/types";

export interface SttRequest {
  audio: Buffer;
  mimeType: string;
  /** Duration of the chunk if the client knows it (used to clamp provider timestamps). */
  durationMs?: number;
  language?: string;
  signal?: AbortSignal;
}

export interface SttSegment {
  startMs: number;
  endMs: number;
  text: string;
  speaker?: string;
}

export interface SttResult {
  segments: SttSegment[];
  model: string;
}

export interface SttProvider {
  readonly id: string;
  readonly locality: ProviderLocality;
  transcribe(req: SttRequest): Promise<SttResult>;
}

export type SttErrorCode = "STT_FAILED" | "TIMEOUT" | "BAD_OUTPUT" | "INVALID_AUDIO";

export class SttError extends Error {
  constructor(public code: SttErrorCode, message: string, public retryable = false) {
    super(message);
    this.name = "SttError";
  }
}

const EXT: Record<string, string> = {
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "mp4", "audio/mpeg": "mp3", "audio/wav": "wav",
  "audio/x-wav": "wav", "audio/aac": "aac", "audio/flac": "flac", "video/webm": "webm",
};
export const baseMime = (m: string) => (m || "").split(";")[0].trim().toLowerCase();
export const extFor = (m: string) => EXT[baseMime(m)] ?? "webm";

/** Well-known public STT/LLM hosts: their traffic leaves the operator's infrastructure, so they count as cloud. */
const CLOUD_HOSTS = [
  /(^|\.)openai\.com$/, /(^|\.)openai\.azure\.com$/, /(^|\.)groq\.com$/, /(^|\.)together\.xyz$/, /(^|\.)fireworks\.ai$/,
  /(^|\.)deepinfra\.com$/, /(^|\.)openrouter\.ai$/, /(^|\.)mistral\.ai$/, /(^|\.)googleapis\.com$/, /(^|\.)deepgram\.com$/,
  /(^|\.)assemblyai\.com$/,
];

export function inferLocality(baseUrl: string, explicit?: string): ProviderLocality {
  if (explicit === "cloud" || explicit === "self-host" || explicit === "local") return explicit;
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "self-host";
  }
  if (CLOUD_HOSTS.some((re) => re.test(host))) return "cloud";
  return "self-host";
}

const clampSegs = (segs: SttSegment[], durationMs?: number): SttSegment[] =>
  segs
    .map((s) => {
      let startMs = Math.max(0, Math.round(s.startMs));
      let endMs = Math.max(startMs, Math.round(s.endMs));
      if (durationMs && durationMs > 0) {
        startMs = Math.min(startMs, durationMs);
        endMs = Math.min(Math.max(endMs, startMs), durationMs);
      }
      return { ...s, startMs, endMs, text: s.text.replace(/\s+/g, " ").trim() };
    })
    .filter((s) => s.text.length > 0);

async function timedFetch(url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal): Promise<Response> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
  const onAbort = () => ac.abort(outer?.reason);
  outer?.addEventListener("abort", onAbort, { once: true });
  try {
    return await fetch(url, { ...init, signal: ac.signal });
  } catch (e) {
    if (ac.signal.aborted && !outer?.aborted) throw new SttError("TIMEOUT", "Transcription provider timed out.", true);
    throw new SttError("STT_FAILED", `Transcription provider unreachable: ${(e as Error)?.message ?? "network error"}`, true);
  } finally {
    clearTimeout(t);
    outer?.removeEventListener("abort", onAbort);
  }
}

async function failFromResponse(res: Response, who: string): Promise<never> {
  // Do not echo the upstream body: it can contain request details. Status is enough to diagnose.
  await res.arrayBuffer().catch(() => undefined);
  const retryable = res.status >= 500 || res.status === 429;
  if (res.status === 400 || res.status === 415 || res.status === 422) throw new SttError("INVALID_AUDIO", `${who} rejected the audio (${res.status}).`);
  throw new SttError("STT_FAILED", `${who} answered ${res.status}.`, retryable);
}

export interface OpenAiSttOptions {
  id: string;
  baseUrl: string;
  apiKey?: string;
  model?: string;
  locality: ProviderLocality;
  timeoutMs?: number;
}

export class OpenAiCompatibleStt implements SttProvider {
  readonly id: string;
  readonly locality: ProviderLocality;
  constructor(private o: OpenAiSttOptions) {
    this.id = o.id;
    this.locality = o.locality;
  }
  async transcribe(req: SttRequest): Promise<SttResult> {
    const model = this.o.model || "whisper-1";
    const form = new FormData();
    const mime = baseMime(req.mimeType) || "audio/webm";
    form.append("file", new Blob([new Uint8Array(req.audio)], { type: mime }), `chunk.${extFor(mime)}`);
    form.append("model", model);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    if (req.language) form.append("language", req.language);
    const headers: Record<string, string> = {};
    if (this.o.apiKey) headers.Authorization = `Bearer ${this.o.apiKey}`;
    const url = `${this.o.baseUrl.replace(/\/+$/, "")}/audio/transcriptions`;
    const res = await timedFetch(url, { method: "POST", headers, body: form }, this.o.timeoutMs ?? 120_000, req.signal);
    if (!res.ok) await failFromResponse(res, "Transcription provider");
    let body: any;
    try {
      body = await res.json();
    } catch {
      throw new SttError("BAD_OUTPUT", "Transcription provider returned non-JSON output.");
    }
    return { segments: clampSegs(parseOpenAiSegments(body), req.durationMs), model: typeof body?.model === "string" ? body.model : model };
  }
}

/** verbose_json -> segments. Falls back to one segment over the whole chunk when only `text` is returned. */
export function parseOpenAiSegments(body: any): SttSegment[] {
  if (!body || typeof body !== "object") throw new SttError("BAD_OUTPUT", "Transcription provider returned an empty answer.");
  if (Array.isArray(body.segments)) {
    return body.segments
      .filter((s: any) => s && typeof s.text === "string" && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)))
      .map((s: any) => ({
        startMs: Number(s.start) * 1000,
        endMs: Number(s.end) * 1000,
        text: s.text,
        ...(typeof s.speaker === "string" && s.speaker.trim() ? { speaker: s.speaker.trim().slice(0, 60) } : {}),
      }));
  }
  if (typeof body.text === "string") {
    const dur = Number(body.duration);
    return body.text.trim() ? [{ startMs: 0, endMs: Number.isFinite(dur) ? dur * 1000 : 0, text: body.text }] : [];
  }
  throw new SttError("BAD_OUTPUT", "Transcription provider answer has no text.");
}

export interface GeminiSttOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

const GEMINI_PROMPT =
  "Transcribe this audio verbatim. Return JSON only, shaped " +
  '{"segments":[{"start":<seconds>,"end":<seconds>,"speaker":"Speaker 1","text":"..."}]}. ' +
  "One segment per sentence or speaker turn. Label distinct voices Speaker 1, Speaker 2, ... " +
  "Never add words that were not spoken, never summarize. If there is no speech return {\"segments\":[]}.";

export class GeminiStt implements SttProvider {
  readonly id = "gemini-stt";
  readonly locality: ProviderLocality = "cloud";
  constructor(private o: GeminiSttOptions) {}
  async transcribe(req: SttRequest): Promise<SttResult> {
    const model = this.o.model || "gemini-2.5-flash";
    const base = (this.o.baseUrl || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
    const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const body = {
      contents: [{ role: "user", parts: [
        { inline_data: { mime_type: baseMime(req.mimeType) || "audio/webm", data: req.audio.toString("base64") } },
        { text: GEMINI_PROMPT + (req.language ? ` The language is ${req.language}.` : "") },
      ] }],
      generationConfig: { temperature: 0, responseMimeType: "application/json" },
    };
    const res = await timedFetch(url, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": this.o.apiKey }, body: JSON.stringify(body),
    }, this.o.timeoutMs ?? 120_000, req.signal);
    if (!res.ok) await failFromResponse(res, "Gemini");
    let out: any;
    try {
      out = await res.json();
    } catch {
      throw new SttError("BAD_OUTPUT", "Gemini returned non-JSON output.");
    }
    const text = (out?.candidates?.[0]?.content?.parts ?? []).map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("");
    return { segments: clampSegs(parseGeminiSegments(text), req.durationMs), model };
  }
}

export function parseGeminiSegments(text: string): SttSegment[] {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  let v: any;
  try {
    v = JSON.parse(cleaned);
  } catch {
    throw new SttError("BAD_OUTPUT", "Gemini transcription was not valid JSON.");
  }
  const segs = Array.isArray(v) ? v : v?.segments;
  if (!Array.isArray(segs)) throw new SttError("BAD_OUTPUT", "Gemini transcription had no segments array.");
  return segs
    .filter((s: any) => s && typeof s.text === "string")
    .map((s: any) => {
      const start = Number(s.start), end = Number(s.end);
      return {
        startMs: Number.isFinite(start) ? start * 1000 : 0,
        endMs: Number.isFinite(end) ? end * 1000 : Number.isFinite(start) ? start * 1000 : 0,
        text: s.text,
        ...(typeof s.speaker === "string" && s.speaker.trim() ? { speaker: s.speaker.trim().slice(0, 60) } : {}),
      };
    });
}

/** Providers in preference order, from env. [] when nothing is configured. */
export function buildSttProviders(env: NodeJS.ProcessEnv = process.env): SttProvider[] {
  const out: SttProvider[] = [];
  const timeoutMs = Number(env.AURA_STT_TIMEOUT_MS) > 0 ? Number(env.AURA_STT_TIMEOUT_MS) : undefined;
  if (env.AURA_STT_BASE_URL) {
    out.push(new OpenAiCompatibleStt({
      id: "stt", baseUrl: env.AURA_STT_BASE_URL, apiKey: env.AURA_STT_API_KEY, model: env.AURA_STT_MODEL,
      locality: inferLocality(env.AURA_STT_BASE_URL, env.AURA_STT_LOCALITY), timeoutMs,
    }));
  } else if (env.AURA_LLM_BASE_URL) {
    out.push(new OpenAiCompatibleStt({
      id: "self-host-stt", baseUrl: env.AURA_LLM_BASE_URL, apiKey: env.AURA_LLM_API_KEY, model: env.AURA_STT_MODEL,
      locality: inferLocality(env.AURA_LLM_BASE_URL, env.AURA_STT_LOCALITY), timeoutMs,
    }));
  }
  if (env.GEMINI_API_KEY && env.AURA_STT_GEMINI !== "off") {
    out.push(new GeminiStt({ apiKey: env.GEMINI_API_KEY, model: env.GEMINI_STT_MODEL, timeoutMs }));
  }
  return out;
}
