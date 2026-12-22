/**
 * "Ask your workspace": question answering over the caller's own notes, with citations.
 *
 *   POST /api/ask  { question, scope?: { workspaceIds?, folderIds? }, stream?: boolean }
 *
 * 1. Loads the caller's notes from the v2 note store; trashed, locked and encrypted notes are dropped first and
 *    never reach retrieval, embeddings or a provider.
 * 2. Retrieves with BM25 (always) + cached vectors when an embedding provider is permitted (server/ask/retrieve.ts).
 * 3. Nothing relevant -> "No relevant notes found" with no model call.
 * 4. Otherwise generates through the AI router under the caller's effective (server-side) policy, with the note
 *    text wrapped as untrusted data, and returns numbered citations that map to real notes and verbatim spans.
 *
 * Streaming (stream: true) uses SSE events: `sources`, `delta`*, then `done` or `error`. Failures that happen before
 * the first token (no provider, policy block, quota) are returned as typed JSON errors with an HTTP status instead.
 */
import { Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import { getUserEmail } from "./auth";
import type { AiMeter } from "./ai/router";
import type { NoteStore } from "./noteStore";
import { AiRouter } from "../src/ai/router";
import { AiError, type AiPolicy, type ChatRequest, type StreamChunk, type Usage } from "../src/ai/types";
import { eligibleNotes, loadAllNotes, type AskScope } from "./ask/notes";
import { retrieve, type AskEmbedder } from "./ask/retrieve";
import { NO_RESULTS_MESSAGE, buildAskMessages, citedNumbers, stripInvalidCitations, toSources, type AskSource } from "./ask/prompt";
import type { EmbeddingCache } from "./ask/embeddingCache";

export type { AskSource } from "./ask/prompt";

export interface AskDeps {
  notes: Pick<NoteStore, "changes">;
  /** The AI router, or null when no provider is configured (-> AI_UNAVAILABLE). */
  getAiRouter: () => Promise<AiRouter | null>;
  /** Effective policy for the caller, decided server-side (platform.resolvePolicy). */
  resolvePolicy: (email: string) => Promise<AiPolicy> | AiPolicy;
  /** Token metering (platform.aiMeter). Without it, res.locals.meterTokens from aiGuard is used if present. */
  meter?: AiMeter;
  /** Per-revision chunk embedding cache (PgEmbeddingCache on Postgres). Null/absent: vectors are not cached. */
  embeddingCache?: () => EmbeddingCache | null;
  /** Per-user requests per minute (default 20, 0 disables). Quotas are enforced by aiGuard, not this. */
  perMinute?: number;
  maxNotes?: number;
  topK?: number;
  maxEmbedChunks?: number;
  minVectorScore?: number;
  maxQuestionChars?: number;
}

const STATUS: Record<string, number> = {
  POLICY_BLOCKED: 403, AI_UNAVAILABLE: 503, TIMEOUT: 504, BAD_OUTPUT: 502, INVALID_REQUEST: 400, ABORTED: 499,
};
const MESSAGE: Record<string, string> = {
  POLICY_BLOCKED: "Your workspace AI policy does not allow any configured AI provider to answer this.",
  AI_UNAVAILABLE: "No AI provider is available to answer right now.",
  TIMEOUT: "The AI provider took too long to answer.",
  BAD_OUTPUT: "The AI provider returned an unusable answer.",
  ABORTED: "The request was cancelled.",
};
const EMPTY_USAGE: Usage = { promptTokens: null, completionTokens: null, totalTokens: null };

class BadRequest extends Error {}
const isStrList = (v: unknown, max: number): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === "string" && x.length > 0 && x.length <= 200);

function parseBody(body: unknown, maxQ: number): { question: string; scope: AskScope; stream: boolean } {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new BadRequest("JSON body required");
  const b = body as Record<string, unknown>;
  const question = typeof b.question === "string" ? b.question.trim() : "";
  if (!question) throw new BadRequest("question is required");
  if (question.length > maxQ) throw new BadRequest(`question is too long (max ${maxQ} characters)`);
  const scope: AskScope = {};
  if (b.scope !== undefined) {
    if (!b.scope || typeof b.scope !== "object" || Array.isArray(b.scope)) throw new BadRequest("scope must be an object");
    const s = b.scope as Record<string, unknown>;
    if (s.workspaceIds !== undefined) {
      if (!isStrList(s.workspaceIds, 50)) throw new BadRequest("scope.workspaceIds must be a list of ids");
      scope.workspaceIds = s.workspaceIds;
    }
    if (s.folderIds !== undefined) {
      if (!isStrList(s.folderIds, 200)) throw new BadRequest("scope.folderIds must be a list of ids");
      scope.folderIds = s.folderIds;
    }
  }
  if (b.stream !== undefined && typeof b.stream !== "boolean") throw new BadRequest("stream must be boolean");
  return { question, scope, stream: b.stream === true };
}

function sendError(res: Response, code: string, extra: Record<string, unknown> = {}) {
  if (res.headersSent) return void res.end();
  res.status(STATUS[code] ?? 500).json({ error: MESSAGE[code] ?? "Ask failed.", code, ...extra });
}

export function createAskRouter(deps: AskDeps): Router {
  const r = Router();
  const maxNotes = deps.maxNotes ?? 5000;
  const maxQ = deps.maxQuestionChars ?? 2000;

  r.use((req, res, next) => (getUserEmail(req) ? next() : void res.status(401).json({ error: "Authentication required", code: "UNAUTHENTICATED" })));
  if ((deps.perMinute ?? 20) > 0) {
    r.use(rateLimit({
      windowMs: 60_000, limit: deps.perMinute ?? 20, standardHeaders: true, legacyHeaders: false,
      keyGenerator: (req) => `ask:${getUserEmail(req)}`,
      message: { error: "Too many questions. Wait a minute and try again.", code: "RATE_LIMITED" },
    }));
  }

  r.post("/", async (req: Request, res: Response) => {
    const email = getUserEmail(req);
    let input: ReturnType<typeof parseBody>;
    try {
      input = parseBody(req.body, maxQ);
    } catch (e) {
      return void res.status(400).json({ error: (e as Error).message, code: "INVALID_REQUEST" });
    }
    const ac = new AbortController();
    res.on("close", () => { if (!res.writableFinished) ac.abort(); });

    const meterTokens = (provider: string, model: string, kind: "chat" | "embed", usage: Usage, ok: boolean, errorCode?: string) => {
      if (deps.meter) return void Promise.resolve(deps.meter.record(email, { kind, provider, model, usage, ok, errorCode })).catch(() => undefined);
      if (ok) res.locals.meterTokens?.(usage.promptTokens ?? 0, usage.completionTokens ?? 0);
    };

    try {
      if (deps.meter) {
        const c = await deps.meter.check(email, "chat");
        if (!c.allowed) return void res.status(429).json({ error: c.reason ?? "AI usage limit reached.", code: "QUOTA_EXCEEDED" });
      }

      // 1. Notes the caller owns, minus trashed / locked / encrypted.
      const all = await loadAllNotes(deps.notes, email, maxNotes);
      const { notes, excluded } = eligibleNotes(all, input.scope);

      // 2. Policy + router (embeddings only from providers the policy permits; locked notes were dropped above).
      const policy = await deps.resolvePolicy(email);
      const base = await deps.getAiRouter().catch(() => null);
      const routed = base ? base.withPolicy(policy) : null;
      const embedder: AskEmbedder | null = routed
        ? { embed: async (texts) => routed.embed({ input: texts, sensitivity: "normal", signal: ac.signal }) }
        : null;

      const found = await retrieve({
        question: input.question, notes, email, k: deps.topK ?? 6, embedder,
        cache: deps.embeddingCache?.() ?? null, maxEmbedChunks: deps.maxEmbedChunks, minVectorScore: deps.minVectorScore,
        onEmbedUsage: (ev) => meterTokens(ev.provider, ev.model, "embed", ev.usage, ev.ok, ev.errorCode),
      });
      const sources: AskSource[] = toSources(found.hits, input.question);
      const meta = { mode: found.mode, excluded, searched: notes.length };

      // 3. Nothing relevant: say so, never ask a model to improvise.
      if (!sources.length) {
        const payload = { answer: null, noResults: true, message: NO_RESULTS_MESSAGE, sources: [], citations: [], ...meta };
        if (!input.stream) return void res.json(payload);
        startSse(res);
        sse(res, "sources", { sources: [], ...meta });
        sse(res, "done", payload);
        return void res.end();
      }

      // 4. Generate. Pre-flight failures are typed JSON errors (sources included so the UI can still list them).
      if (!routed) return sendError(res, "AI_UNAVAILABLE", { sources, ...meta });
      const { messages, flagged } = buildAskMessages(input.question, found.hits);
      const chatReq: ChatRequest = { messages, sensitivity: "normal", temperature: 0.1, maxTokens: 1200, signal: ac.signal };
      const finish = (answer: string, provider: string, model: string, usage: Usage) => {
        const clean = stripInvalidCitations(answer, sources.length).trim();
        const used = citedNumbers(clean, sources.length);
        return {
          answer: clean, noResults: false, sources, citations: sources.filter((s) => used.includes(s.n)),
          provider, model, usage, flaggedSources: flagged.length, ...meta,
        };
      };

      if (!input.stream) {
        const out = await routed.chat(chatReq);
        meterTokens(out.provider, out.model, "chat", out.usage, true);
        return void res.json(finish(out.text, out.provider, out.model, out.usage));
      }

      // Pull the first chunk before committing to SSE so policy/provider failures keep their HTTP status.
      let it: AsyncIterator<StreamChunk>;
      let first: IteratorResult<StreamChunk>;
      try {
        it = routed.stream(chatReq)[Symbol.asyncIterator]();
        first = await it.next();
      } catch (e) {
        if (e instanceof AiError && e.code === "AI_UNAVAILABLE" && /supports stream/.test(e.message)) {
          // No permitted provider can stream: answer in one piece over the same SSE framing.
          const out = await routed.chat(chatReq);
          meterTokens(out.provider, out.model, "chat", out.usage, true);
          const done = finish(out.text, out.provider, out.model, out.usage);
          startSse(res);
          sse(res, "sources", { sources, ...meta });
          sse(res, "delta", { text: out.text });
          sse(res, "done", done);
          return void res.end();
        }
        throw e;
      }

      startSse(res);
      sse(res, "sources", { sources, ...meta });
      let text = "", provider = "", usage: Usage = EMPTY_USAGE;
      const take = (c: StreamChunk) => {
        provider = c.provider ?? provider;
        if (c.usage) usage = c.usage;
        if (c.delta) { text += c.delta; sse(res, "delta", { text: c.delta }); }
      };
      try {
        if (!first.done) take(first.value);
        for (let n = first.done ? null : await it.next(); n && !n.done; n = await it.next()) take(n.value);
        meterTokens(provider, "", "chat", usage, true);
        sse(res, "done", finish(text, provider, "", usage));
      } catch (e) {
        const code = e instanceof AiError ? e.code : "AI_UNAVAILABLE";
        meterTokens(provider, "", "chat", usage, false, code);
        if (!res.writableEnded) sse(res, "error", { code, error: MESSAGE[code] ?? "Ask failed." });
      }
      if (!res.writableEnded) res.end();
    } catch (e) {
      // Non-AI failures (note store, cache) are reported as ASK_FAILED, not as a provider outage.
      const code = e instanceof AiError ? e.code : "ASK_FAILED";
      if (!(e instanceof AiError)) console.error("ask failed:", (e as Error)?.message);
      if (res.headersSent) {
        if (!res.writableEnded) { sse(res, "error", { code, error: MESSAGE[code] ?? "Ask failed." }); res.end(); }
        return;
      }
      sendError(res, code);
    }
  });

  return r;
}

function startSse(res: Response) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
}

function sse(res: Response, event: string, data: unknown) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
