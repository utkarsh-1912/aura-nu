/**
 * Client for POST /api/ask. Framework-free (unit-tested); useAsk() wraps it for React.
 *
 * Streaming responses are SSE with events `sources`, `delta`, `done`, `error`. Errors that happen before streaming
 * starts arrive as JSON with an HTTP status and a typed `code`; both paths end up as an AskError.
 */
export interface AskSource {
  n: number;
  noteId: string;
  title: string;
  quote: string;
  heading: string | null;
  startLine: number;
  endLine: number;
  score: number;
}

export interface AskScope {
  workspaceIds?: string[];
  folderIds?: string[];
}

export interface AskResult {
  answer: string | null;
  noResults: boolean;
  message?: string;
  sources: AskSource[];
  citations: AskSource[];
  provider?: string;
  model?: string;
  mode?: "hybrid" | "lexical";
  searched?: number;
  excluded?: { trashed: number; locked: number; encrypted: number };
}

export type AskErrorCode =
  | "AI_UNAVAILABLE"
  | "POLICY_BLOCKED"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "FEATURE_UNAVAILABLE"
  | "INVALID_REQUEST"
  | "UNAUTHENTICATED"
  | "TIMEOUT"
  | "BAD_OUTPUT"
  | "NETWORK"
  | "ABORTED"
  | "ASK_FAILED";

export class AskError extends Error {
  constructor(readonly code: AskErrorCode, message: string, readonly sources: AskSource[] = [], readonly resetsAt?: string) {
    super(message);
    this.name = "AskError";
  }
}

export type AskEvent =
  | { type: "sources"; sources: AskSource[] }
  | { type: "delta"; text: string }
  | { type: "done"; result: AskResult };

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

const KNOWN: AskErrorCode[] = ["AI_UNAVAILABLE", "POLICY_BLOCKED", "QUOTA_EXCEEDED", "RATE_LIMITED", "INVALID_REQUEST", "UNAUTHENTICATED", "TIMEOUT", "BAD_OUTPUT", "ABORTED", "ASK_FAILED"];

/** Maps an HTTP error response body (/api/ask, aiGuard quota, auth) to a typed AskError. */
export function errorFromResponse(status: number, body: any): AskError {
  const sources: AskSource[] = Array.isArray(body?.sources) ? body.sources : [];
  const code = typeof body?.code === "string" ? body.code : "";
  if (status === 429 && body?.error === "quota_exceeded") {
    return new AskError("QUOTA_EXCEEDED", "Your workspace has used its AI quota for this period.", sources, typeof body?.resetsAt === "string" ? body.resetsAt : undefined);
  }
  if (status === 403 && body?.error === "feature_unavailable") return new AskError("FEATURE_UNAVAILABLE", "AI answers are not included in this plan.", sources);
  if (status === 401) return new AskError("UNAUTHENTICATED", "Sign in to ask questions about your notes.", sources);
  if ((KNOWN as string[]).includes(code)) return new AskError(code as AskErrorCode, typeof body?.error === "string" ? body.error : code, sources);
  if (status === 429) return new AskError("RATE_LIMITED", "Too many questions. Wait a minute and try again.", sources);
  return new AskError("ASK_FAILED", typeof body?.error === "string" ? body.error : "Ask failed. Try again.", sources);
}

/** Incremental SSE parser: feed() text as it arrives; complete events are passed to onEvent. */
export function createSseParser(onEvent: (event: string, data: string) => void) {
  let buf = "";
  const dispatch = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const i = line.indexOf(":");
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? "" : line.slice(i + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length) onEvent(event, data.join("\n"));
  };
  return {
    feed(chunk: string) {
      buf += chunk.replace(/\r\n?/g, "\n");
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        dispatch(block);
      }
    },
    end() {
      if (buf.trim()) dispatch(buf);
      buf = "";
    },
  };
}

export async function askWorkspace(opts: {
  question: string;
  scope?: AskScope;
  stream?: boolean;
  signal?: AbortSignal;
  fetchFn?: FetchFn;
  onEvent?: (e: AskEvent) => void;
}): Promise<AskResult> {
  const f: FetchFn = opts.fetchFn ?? (async (i, o) => (await import("../../lib/apiClient")).apiFetch(i, o));
  const stream = opts.stream ?? true;
  let res: Response;
  try {
    res = await f("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: stream ? "text/event-stream" : "application/json" },
      body: JSON.stringify({ question: opts.question, ...(opts.scope ? { scope: opts.scope } : {}), stream }),
      signal: opts.signal,
    });
  } catch (e) {
    if ((e as Error)?.name === "AbortError") throw new AskError("ABORTED", "Cancelled.");
    throw new AskError("NETWORK", "Network error. Check your connection and try again.");
  }
  const type = res.headers.get("Content-Type") ?? "";
  if (!res.ok || !type.includes("text/event-stream")) {
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw errorFromResponse(res.status, body);
    const result = body as AskResult;
    opts.onEvent?.({ type: "sources", sources: result.sources ?? [] });
    if (result.answer) opts.onEvent?.({ type: "delta", text: result.answer });
    opts.onEvent?.({ type: "done", result });
    return result;
  }

  let done: AskResult | null = null;
  let failure: AskError | null = null;
  let sources: AskSource[] = [];
  const parser = createSseParser((event, data) => {
    let payload: any;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    if (event === "sources") {
      sources = Array.isArray(payload.sources) ? payload.sources : [];
      opts.onEvent?.({ type: "sources", sources });
    } else if (event === "delta" && typeof payload.text === "string") {
      opts.onEvent?.({ type: "delta", text: payload.text });
    } else if (event === "done") {
      done = payload as AskResult;
      opts.onEvent?.({ type: "done", result: done });
    } else if (event === "error") {
      failure = errorFromResponse(500, { ...payload, sources });
    }
  });

  const reader = res.body?.getReader();
  if (!reader) throw new AskError("ASK_FAILED", "The answer stream could not be read.");
  const dec = new TextDecoder();
  try {
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      parser.feed(dec.decode(value, { stream: true }));
    }
    parser.feed(dec.decode());
    parser.end();
  } catch (e) {
    if ((e as Error)?.name === "AbortError" || opts.signal?.aborted) throw new AskError("ABORTED", "Cancelled.", sources);
    throw new AskError("NETWORK", "The connection dropped before the answer finished.", sources);
  }
  if (failure) throw failure;
  if (!done) throw new AskError("ASK_FAILED", "The answer stream ended unexpectedly.", sources);
  return done;
}

/** Answer + numbered sources as Markdown (for Copy and Save as note). */
export function answerToMarkdown(question: string, result: Pick<AskResult, "answer" | "citations" | "sources">): string {
  const cited = result.citations.length ? result.citations : result.sources;
  const lines = [`**Question:** ${question}`, "", result.answer ?? "", ""];
  if (cited.length) {
    lines.push("**Sources**", "");
    for (const s of cited) lines.push(`${s.n}. [[${s.title}]]: "${s.quote.replace(/\s+/g, " ").trim()}"`);
  }
  return lines.join("\n").trim() + "\n";
}

/** Splits answer text into text and citation-marker parts for rendering. Only markers of known sources become links. */
export function splitCitations(answer: string, sources: AskSource[]): Array<{ text: string } | { n: number; source: AskSource }> {
  const byN = new Map(sources.map((s) => [s.n, s]));
  const out: Array<{ text: string } | { n: number; source: AskSource }> = [];
  let last = 0;
  for (const m of answer.matchAll(/\[(\d{1,3})\]/g)) {
    const s = byN.get(Number(m[1]));
    if (!s) continue;
    if (m.index! > last) out.push({ text: answer.slice(last, m.index) });
    out.push({ n: s.n, source: s });
    last = m.index! + m[0].length;
  }
  if (last < answer.length) out.push({ text: answer.slice(last) });
  return out;
}
