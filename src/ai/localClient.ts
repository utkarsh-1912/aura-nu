/**
 * Client-side AI routing between the Aura server and a runtime on this device (Ollama / LM Studio).
 *
 * Rule: when the resolved policy is "local-only" (or the note is locked), quick actions and Ask run against the local
 * runtime and are NEVER sent to the server, because the server's providers may be cloud providers. When no local
 * runtime is available in that case the request is blocked with an explanation, not silently sent elsewhere.
 * Framework-free.
 */
import { AiRouter } from "./router";
import { AiError, type AiPolicy, type AiProvider, type ChatMessage, type Sensitivity } from "./types";
import { Bm25Index, HybridIndex, wrapUntrusted, type Chunk, chunkMarkdown, type Citation, type RetrievalResult } from "./retrieval";

export type ClientRoute =
  | { target: "local"; reason: string }
  | { target: "server"; reason: string }
  | { target: "blocked"; reason: string };

/**
 * Decides where a client AI request goes.
 * - locked note or local-only policy: local runtime, else blocked (never the server).
 * - other policies: the server (it enforces self-host-only itself), unless the user opted into on-device AI and a
 *   runtime is available.
 */
export function resolveClientRoute(input: { policy: AiPolicy | undefined; sensitivity?: Sensitivity; localAvailable: boolean; preferLocal?: boolean }): ClientRoute {
  const policy = input.policy ?? "cloud-allowed";
  const mustStayLocal = input.sensitivity === "locked" || policy === "local-only";
  if (mustStayLocal) {
    if (input.localAvailable) return { target: "local", reason: input.sensitivity === "locked" ? "Locked notes are only processed on this device." : "Your organization's AI policy is local-only." };
    return {
      target: "blocked",
      reason: input.sensitivity === "locked"
        ? "Locked notes can only be processed by a model on this device, and no local runtime (Ollama or LM Studio) was detected."
        : "Your organization's AI policy is local-only, and no local runtime (Ollama or LM Studio) was detected. Open Settings > Local models to set one up.",
    };
  }
  if (input.preferLocal && input.localAvailable) return { target: "local", reason: "On-device AI is turned on for this device." };
  return { target: "server", reason: policy === "self-host-only" ? "Sent to your organization's self-hosted models." : "Sent to the Aura server." };
}

/** A router over local providers only: even if a non-local provider is passed in, the policy filter drops it. */
export function createLocalRouter(providers: AiProvider[], opts: { maxRetries?: number; defaultTimeoutMs?: number } = {}): AiRouter {
  return new AiRouter({ providers: providers.filter((p) => p.locality === "local"), policy: "local-only", maxRetries: opts.maxRetries ?? 0, defaultTimeoutMs: opts.defaultTimeoutMs ?? 120_000 });
}

// ── Quick actions (same prompts as the server's /api/ai/action) ──────────────────────────────────────────────

export const QUICK_ACTION_SYSTEM =
  "You are a concise writing assistant built into Aura, an enterprise notes app. Provide clear markdown. Avoid fluff and repetition.";

export type QuickActionId = "summarize" | "rewrite" | "improve" | "translate" | "action-items" | "meeting-summary" | "checklist" | "tags" | "folders";

const wrap = (c: string) => `"""\n${c}\n"""`;
export const QUICK_ACTION_PROMPTS: Record<QuickActionId, (content: string, language?: string) => string> = {
  summarize: (c) => `Summarize the following note: a bulleted list of 3-5 key takeaways, then a one-sentence TL;DR.\n\nNote content:\n${wrap(c)}`,
  rewrite: (c) => `Rewrite the following note so it reads professionally for an executive audience. Keep every fact. Return only the rewritten note in markdown.\n\nOriginal note:\n${wrap(c)}`,
  improve: (c) => `Proofread and improve the following writing: fix spelling, grammar and phrasing, and tighten it. Return only the improved markdown.\n\nOriginal writing:\n${wrap(c)}`,
  translate: (c, lang) => `Translate the following note into ${lang || "Spanish"}. Keep all markdown headings, lists, checklists and tables. Return only the translation.\n\nContent:\n${wrap(c)}`,
  "action-items": (c) => `Extract the actionable items from this note as a markdown checklist (- [ ] Task). Group them if useful.\n\nNote content:\n${wrap(c)}`,
  "meeting-summary": (c) => `Turn these raw notes into meeting minutes with sections: Title, Date, Attendees, Discussion points, Key decisions, Action items. Leave a section empty rather than inventing details.\n\nRaw notes:\n${wrap(c)}`,
  checklist: (c) => `Write a practical step-by-step checklist, split into phases, for the subject of this note.\n\nNote:\n${wrap(c)}`,
  tags: (c) => `Suggest 3 to 5 relevant tags for the note below.\n\nNote content:\n${wrap(c)}`,
  folders: (c) => `Suggest one folder name for the note below (for example Finance, Personal, Strategy, Development).\n\nNote content:\n${wrap(c)}`,
};

const TAGS_SCHEMA = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 8 };
const FOLDER_SCHEMA = { type: "object", properties: { suggestedFolder: { type: "string" } }, required: ["suggestedFolder"] };

export interface LocalActionResult {
  /** Same shape the server returns in `{ result }`: markdown, or a JSON string for tags/folders. */
  result: string;
  model: string;
  provider: string;
  latencyMs: number | null;
}

export async function runLocalQuickAction(
  router: AiRouter,
  action: QuickActionId,
  content: string,
  opts: { model?: string; language?: string; signal?: AbortSignal; sensitivity?: Sensitivity } = {},
): Promise<LocalActionResult> {
  const build = QUICK_ACTION_PROMPTS[action];
  if (!build) throw new AiError("INVALID_REQUEST", `Unsupported AI action: ${action}`);
  if (!content.trim()) throw new AiError("INVALID_REQUEST", "Content is required for AI actions.");
  if (router.policy !== "local-only") throw new AiError("POLICY_BLOCKED", "runLocalQuickAction needs a local-only router (createLocalRouter).");
  const jsonSchema = action === "tags" ? TAGS_SCHEMA : action === "folders" ? FOLDER_SCHEMA : undefined;
  const system = action === "action-items" ? `${QUICK_ACTION_SYSTEM} Focus strictly on checklist items and assignable actions.` : QUICK_ACTION_SYSTEM;
  const res = await router.chat({
    messages: [{ role: "system", content: system }, { role: "user", content: build(content, opts.language) }],
    model: opts.model, temperature: 0.2, jsonSchema, signal: opts.signal, sensitivity: opts.sensitivity,
  });
  const result = jsonSchema ? JSON.stringify(res.json) : res.text;
  return { result, model: res.model, provider: res.provider, latencyMs: res.latencyMs ?? null };
}

/** Test prompt for the model manager: one short completion, with the measured round-trip latency. */
export async function testPrompt(provider: AiProvider, model: string, opts: { signal?: AbortSignal; timeoutMs?: number; now?: () => number } = {}) {
  const now = opts.now ?? (() => Date.now());
  const started = now();
  const res = await provider.chat({
    model, maxTokens: 32, temperature: 0, timeoutMs: opts.timeoutMs ?? 60_000, signal: opts.signal,
    messages: [{ role: "user", content: "Reply with the single word: ready" }],
  });
  return { text: res.text.trim(), latencyMs: now() - started, usage: res.usage, model: res.model };
}

/** Embedding test: returns the vector dimension and latency. */
export async function testEmbedding(provider: AiProvider, model: string, opts: { signal?: AbortSignal; timeoutMs?: number; now?: () => number } = {}) {
  if (!provider.embed) throw new AiError("AI_UNAVAILABLE", `${provider.id} does not support embeddings.`);
  const now = opts.now ?? (() => Date.now());
  const started = now();
  const res = await provider.embed({ model, input: ["Aura local embedding test"], signal: opts.signal, timeoutMs: opts.timeoutMs ?? 60_000 });
  return { dimensions: res.vectors[0]?.length ?? 0, latencyMs: now() - started, model: res.model };
}

// ── Ask on this device ───────────────────────────────────────────────────────────────────────────────────────

export interface LocalAskNote { id: string; title: string; content: string; isLocked?: boolean; isTrashed?: boolean }
export interface LocalAskAnswer { answer: string; citations: Citation[]; flagged: string[]; model: string; mode: "hybrid" | "lexical" }

/** Caps keep the on-device index bounded (embedding thousands of chunks on a laptop takes minutes). */
export const LOCAL_ASK_LIMITS = { maxNotes: 500, maxChunks: 3000, embedBatch: 32 } as const;

/**
 * Retrieval + answer entirely on this device. With an embedding model, the index is hybrid (BM25 + vectors from the
 * local runtime); without one it is lexical only. Locked and trashed notes are skipped.
 */
export class LocalAsk {
  private hybrid: HybridIndex | null;
  private lexical = new Bm25Index();
  private chunks = new Map<string, Chunk>();
  indexed = 0;
  skipped = 0;

  constructor(private router: AiRouter, private opts: { chatModel?: string; embedModel?: string } = {}) {
    if (router.policy !== "local-only") throw new AiError("POLICY_BLOCKED", "LocalAsk needs a local-only router (createLocalRouter).");
    this.hybrid = opts.embedModel
      ? new HybridIndex(async (texts) => {
        const out: number[][] = [];
        for (let i = 0; i < texts.length; i += LOCAL_ASK_LIMITS.embedBatch) {
          const r = await this.router.embed({ input: texts.slice(i, i + LOCAL_ASK_LIMITS.embedBatch), model: opts.embedModel });
          out.push(...r.vectors);
        }
        return out;
      })
      : null;
  }

  get mode(): "hybrid" | "lexical" { return this.hybrid ? "hybrid" : "lexical"; }

  async index(notes: LocalAskNote[], signal?: AbortSignal): Promise<{ indexed: number; skipped: number }> {
    const eligible = notes.filter((n) => !n.isLocked && !n.isTrashed && n.content.trim());
    const take = eligible.slice(0, LOCAL_ASK_LIMITS.maxNotes);
    this.skipped = notes.length - take.length;
    let chunkCount = 0;
    for (const n of take) {
      if (signal?.aborted) throw new AiError("ABORTED", "Indexing cancelled.");
      const cs = chunkMarkdown(n.id, n.content);
      if (chunkCount + cs.length > LOCAL_ASK_LIMITS.maxChunks) { this.skipped += 1; continue; }
      chunkCount += cs.length;
      if (this.hybrid) await this.hybrid.indexNote({ id: n.id, title: n.title, text: n.content });
      else for (const c of cs) { this.chunks.set(c.id, c); this.lexical.add(c.id, c.noteId, `${n.title} ${c.heading ?? ""} ${c.text}`); }
      this.indexed += 1;
    }
    return { indexed: this.indexed, skipped: this.skipped };
  }

  async retrieve(question: string, k = 5): Promise<RetrievalResult[]> {
    if (this.hybrid) return this.hybrid.search(question, { k });
    return this.lexical.search(question, k).flatMap((h) => {
      const chunk = this.chunks.get(h.id);
      return chunk ? [{ chunk, citation: { noteId: chunk.noteId, chunkId: chunk.id, startLine: chunk.startLine, endLine: chunk.endLine, heading: chunk.heading, score: h.score, snippet: chunk.text.slice(0, 160) } }] : [];
    });
  }

  async ask(question: string, opts: { k?: number; signal?: AbortSignal } = {}): Promise<LocalAskAnswer> {
    const hits = await this.retrieve(question, opts.k ?? 5);
    if (!hits.length) return { answer: "", citations: [], flagged: [], model: this.opts.chatModel ?? "", mode: this.mode };
    const { block, instruction, flagged } = wrapUntrusted(hits);
    const messages: ChatMessage[] = [
      { role: "system", content: `Answer only from the provided notes. Cite sources as [n] using the n attribute. If the notes do not contain the answer, say so. ${instruction}` },
      { role: "user", content: `${block}\n\nQuestion: ${question}` },
    ];
    const res = await this.router.chat({ messages, model: this.opts.chatModel, temperature: 0.1, signal: opts.signal });
    return { answer: res.text, citations: hits.map((h) => h.citation), flagged, model: res.model, mode: this.mode };
  }
}
