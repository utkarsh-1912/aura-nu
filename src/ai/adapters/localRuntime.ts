/**
 * Local model runtimes the user runs themselves: Ollama and LM Studio. Both expose an OpenAI-compatible API, so chat,
 * streaming and embeddings reuse OpenAiCompatibleProvider with locality "local"; this file adds detection (with
 * timeouts), installed-model listing and plain-language explanations for the usual browser failures (CORS, mixed
 * content, not running). Framework-free: runs in the browser, desktop shell and tests.
 *
 * Ollama:    GET {base}/api/tags lists installed models; OpenAI API at {base}/v1. Default http://localhost:11434.
 * LM Studio: GET {base}/v1/models lists loaded/downloaded models; OpenAI API at {base}/v1. Default http://localhost:1234.
 */
import { OpenAiCompatibleProvider } from "./openaiCompatible";
import type { AiProvider, ModelInfo } from "../types";

export type LocalRuntimeKind = "ollama" | "lmstudio";
export type RuntimeState = "available" | "unreachable" | "cors-blocked" | "timeout" | "error";

export const DEFAULT_RUNTIME_URLS: Record<LocalRuntimeKind, string> = {
  ollama: "http://localhost:11434",
  lmstudio: "http://localhost:1234",
};
export const RUNTIME_LABEL: Record<LocalRuntimeKind, string> = { ollama: "Ollama", lmstudio: "LM Studio" };

export interface InstalledModel {
  /** Name the runtime accepts as `model` (Ollama "qwen3:8b", LM Studio "qwen/qwen3-8b"). */
  id: string;
  sizeBytes: number | null;
  parameterSize: string | null;
  quantization: string | null;
  family: string | null;
  /** Neither runtime's listing API marks embedding models reliably; this is a name heuristic. */
  kind: "chat" | "embedding";
}

export interface RuntimeStatus {
  kind: LocalRuntimeKind;
  baseUrl: string;
  state: RuntimeState;
  models: InstalledModel[];
  /** Short user-facing explanation when state is not "available". */
  message?: string;
  /** What the user can do about it (a command or a setting), when known. */
  hint?: string;
  latencyMs?: number;
}

export interface DetectOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Origin of the page making requests (for the OLLAMA_ORIGINS hint). Defaults to window.location.origin. */
  origin?: string;
  urls?: Partial<Record<LocalRuntimeKind, string>>;
  signal?: AbortSignal;
  now?: () => number;
}

const EMBED_NAME = /(embed|bge-|bge_|e5-|gte-|minilm|nomic-embed|mxbai-embed|arctic-embed|granite-embedding)/i;
export const guessKind = (name: string): InstalledModel["kind"] => (EMBED_NAME.test(name) ? "embedding" : "chat");

export const trimBase = (u: string) => u.trim().replace(/\/+$/, "").replace(/\/v1$/, "");

function pageOrigin(explicit?: string): string {
  if (explicit) return explicit;
  try { return typeof window !== "undefined" && window.location ? window.location.origin : ""; } catch { return ""; }
}

/** Instructions for letting this page's origin call the runtime. */
export function corsHint(kind: LocalRuntimeKind, origin: string): string {
  const o = origin || "<this app's origin>";
  if (kind === "ollama") {
    return `Ollama only accepts browser requests from origins listed in OLLAMA_ORIGINS. Quit Ollama, then start it with ` +
      `OLLAMA_ORIGINS="${o}" (macOS: launchctl setenv OLLAMA_ORIGINS "${o}" and restart the app; Windows: set it as a user ` +
      `environment variable and restart Ollama; Linux/systemd: add Environment="OLLAMA_ORIGINS=${o}" to the service).`;
  }
  return `In LM Studio open the Developer tab, start the server and turn on "Enable CORS", then retry.`;
}

/** Browsers block http:// calls from https:// pages unless the host is localhost/127.0.0.1 (and Safari blocks even that). */
export function mixedContentProblem(baseUrl: string, origin: string): string | null {
  try {
    const target = new URL(baseUrl);
    if (!origin.startsWith("https:") || target.protocol !== "http:") return null;
    const h = target.hostname;
    if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1") return null;
    return `This page is served over https, so the browser blocks plain http calls to ${target.host}. Use http://localhost or put the runtime behind https.`;
  } catch {
    return "The runtime URL is not a valid URL.";
  }
}

async function timedFetch(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number, outer?: AbortSignal) {
  const ctl = new AbortController();
  let timedOut = false;
  const t = setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs);
  const onAbort = () => ctl.abort();
  if (outer) { if (outer.aborted) ctl.abort(); else outer.addEventListener("abort", onAbort, { once: true }); }
  try {
    return { res: await f(url, { ...init, signal: ctl.signal }), timedOut: false as const, error: null };
  } catch (error) {
    return { res: null, timedOut, error };
  } finally {
    clearTimeout(t);
    outer?.removeEventListener("abort", onAbort);
  }
}

function parseOllamaTags(data: any): InstalledModel[] {
  const rows = Array.isArray(data?.models) ? data.models : [];
  return rows
    .filter((m: any) => typeof (m?.name ?? m?.model) === "string")
    .map((m: any) => {
      const id = String(m.name ?? m.model);
      return {
        id,
        sizeBytes: typeof m.size === "number" && m.size > 0 ? m.size : null,
        parameterSize: typeof m.details?.parameter_size === "string" ? m.details.parameter_size : null,
        quantization: typeof m.details?.quantization_level === "string" ? m.details.quantization_level : null,
        family: typeof m.details?.family === "string" ? m.details.family : null,
        kind: guessKind(id) === "embedding" || /bert/i.test(String(m.details?.family ?? "")) ? "embedding" : "chat",
      } satisfies InstalledModel;
    });
}

function parseOpenAiModels(data: any): InstalledModel[] {
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows
    .filter((m: any) => typeof m?.id === "string")
    .map((m: any) => ({
      id: String(m.id), sizeBytes: null, parameterSize: null, quantization: null, family: null,
      kind: m.type === "embeddings" ? "embedding" : guessKind(String(m.id)),
    }));
}

/**
 * Probes one runtime. A CORS rejection and "nothing listening" both surface in the browser as the same TypeError, so
 * on a network failure we send a `no-cors` probe: an opaque success means something IS listening and the browser
 * refused to let us read it (CORS), while a second failure means nothing is running there.
 */
export async function probeRuntime(kind: LocalRuntimeKind, opts: DetectOptions = {}): Promise<RuntimeStatus> {
  const f = opts.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const timeoutMs = opts.timeoutMs ?? 1500;
  const now = opts.now ?? (() => Date.now());
  const baseUrl = trimBase(opts.urls?.[kind] ?? DEFAULT_RUNTIME_URLS[kind]);
  const origin = pageOrigin(opts.origin);
  const label = RUNTIME_LABEL[kind];
  const base: RuntimeStatus = { kind, baseUrl, state: "unreachable", models: [] };

  const mixed = mixedContentProblem(baseUrl, origin);
  if (mixed) return { ...base, state: "error", message: mixed };

  const listUrl = kind === "ollama" ? `${baseUrl}/api/tags` : `${baseUrl}/v1/models`;
  const started = now();
  const r = await timedFetch(f, listUrl, { method: "GET" }, timeoutMs, opts.signal);
  if (r.res) {
    if (!r.res.ok) {
      return { ...base, state: "error", message: `${label} answered HTTP ${r.res.status} at ${listUrl}.`, hint: kind === "lmstudio" ? "Start the server in LM Studio's Developer tab." : undefined };
    }
    let data: unknown;
    try { data = await r.res.json(); } catch {
      return { ...base, state: "error", message: `Something is listening at ${baseUrl}, but it did not answer like ${label}.` };
    }
    const models = kind === "ollama" ? parseOllamaTags(data) : parseOpenAiModels(data);
    return { ...base, state: "available", models, latencyMs: now() - started };
  }
  if (r.timedOut) {
    return { ...base, state: "timeout", message: `${label} did not answer within ${timeoutMs} ms at ${baseUrl}.`, hint: `Check that ${label} is running and not busy loading a model.` };
  }
  if (opts.signal?.aborted) return { ...base, state: "error", message: "Detection was cancelled." };

  // Network-level failure: distinguish CORS from "not running".
  const probe = await timedFetch(f, listUrl, { method: "GET", mode: "no-cors" }, timeoutMs, opts.signal);
  if (probe.res) {
    return { ...base, state: "cors-blocked", message: `${label} is running at ${baseUrl}, but it refused this page's origin (CORS).`, hint: corsHint(kind, origin) };
  }
  return {
    ...base, state: "unreachable",
    message: `${label} is not reachable at ${baseUrl}.`,
    hint: kind === "ollama" ? "Install Ollama from ollama.com and run `ollama serve`, or change the URL." : "Open LM Studio, go to the Developer tab and start the server, or change the URL.",
  };
}

/** Probes Ollama and LM Studio in parallel. */
export async function detectLocalRuntimes(opts: DetectOptions = {}): Promise<RuntimeStatus[]> {
  return Promise.all((["ollama", "lmstudio"] as const).map((k) => probeRuntime(k, opts)));
}

/** First available runtime (Ollama first), or null. */
export const firstAvailable = (statuses: RuntimeStatus[]) => statuses.find((s) => s.state === "available") ?? null;

export interface LocalProviderOptions {
  defaultModel?: string;
  defaultEmbeddingModel?: string;
  fetchImpl?: typeof fetch;
}

/**
 * OpenAI-compatible provider for a runtime on this machine (locality "local", so the router's local-only and
 * locked-note rules allow it). Structured output uses the prompt fallback: both runtimes accept response_format, but
 * support for json_schema varies by version and model, and the router validates the JSON either way.
 */
export function createLocalProvider(kind: LocalRuntimeKind, baseUrl: string, opts: LocalProviderOptions = {}): AiProvider & { listModels(signal?: AbortSignal): Promise<ModelInfo[]> } {
  return new OpenAiCompatibleProvider({
    id: `local-${kind}`,
    baseUrl: `${trimBase(baseUrl)}/v1`,
    locality: "local",
    defaultModel: opts.defaultModel,
    defaultEmbeddingModel: opts.defaultEmbeddingModel,
    jsonMode: "prompt",
    fetchImpl: opts.fetchImpl,
  });
}

/** `ollama pull <tag>` for copying; the app never downloads models itself. */
export function pullCommand(tag: string): string {
  return `ollama pull ${tag}`;
}

/** Normalises an Ollama reference for comparison: "bge-m3" == "bge-m3:latest"; case-insensitive. */
export function normalizeOllamaRef(ref: string): string {
  const r = ref.trim().toLowerCase().replace(/^registry\.ollama\.ai\/library\//, "").replace(/^library\//, "");
  return r.includes(":") ? r : `${r}:latest`;
}
