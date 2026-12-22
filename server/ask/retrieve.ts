/**
 * Ask retrieval: the existing hybrid primitives from src/ai/retrieval.ts (chunkMarkdown, Bm25Index,
 * InMemoryVectorStore, reciprocalRankFusion) over the caller's eligible notes.
 *
 *  - BM25 always.
 *  - Vectors when an embedder is available under the caller's policy. Chunk vectors are cached per note revision
 *    (EmbeddingCache); each request embeds at most `maxEmbedChunks` missing chunks, BM25 candidates first, then the
 *    most recently updated notes, so the cache fills over time without a huge first request.
 *  - Relevance gate: a chunk is kept only if BM25 matched it or its cosine is >= minVectorScore. If nothing passes,
 *    the result is empty and the caller answers "No relevant notes found" instead of asking a model to guess.
 */
import { createHash } from "node:crypto";
import { Bm25Index, InMemoryVectorStore, chunkMarkdown, reciprocalRankFusion, tokenize, type Chunk } from "../../src/ai/retrieval";
import type { Usage } from "../../src/ai/types";
import type { AskNote } from "./notes";
import type { CachedVector, EmbeddingCache } from "./embeddingCache";

export interface AskEmbedder {
  embed(texts: string[]): Promise<{ vectors: number[][]; provider: string; model: string; usage: Usage }>;
}

export interface AskHit {
  chunk: Chunk;
  note: AskNote;
  score: number;
  via: Array<"lexical" | "vector">;
}

export interface RetrieveOptions {
  question: string;
  notes: AskNote[];
  email: string;
  k?: number;
  candidates?: number;
  embedder?: AskEmbedder | null;
  cache?: EmbeddingCache | null;
  maxEmbedChunks?: number;
  minVectorScore?: number;
  chunkMaxChars?: number;
  onEmbedUsage?: (ev: { provider: string; model: string; usage: Usage; ok: boolean; errorCode?: string }) => void;
}

export interface RetrieveResult {
  hits: AskHit[];
  mode: "hybrid" | "lexical";
  /** Set when vectors were wanted but the embedder failed (retrieval fell back to BM25). */
  embedError?: string;
}

const hashOf = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
const embedText = (note: AskNote, c: Chunk) => `${note.title}\n${c.heading ?? ""}\n${c.text}`;

export async function retrieve(o: RetrieveOptions): Promise<RetrieveResult> {
  const k = o.k ?? 6;
  const cand = o.candidates ?? 40;
  const minVec = o.minVectorScore ?? 0.45;
  const byId = new Map<string, { chunk: Chunk; note: AskNote }>();
  const lexical = new Bm25Index();
  for (const note of o.notes) {
    const chunks = chunkMarkdown(note.id, note.text, { maxChars: o.chunkMaxChars ?? 900, overlapChars: 120 });
    // A titled note with no body is still findable by title.
    if (!chunks.length && note.title) chunks.push({ id: `${note.id}#0`, noteId: note.id, index: 0, text: note.title, heading: null, startLine: 0, endLine: 0 });
    for (const c of chunks) {
      byId.set(c.id, { chunk: c, note });
      lexical.add(c.id, c.noteId, `${note.title} ${c.heading ?? ""} ${c.text}`);
    }
  }
  if (!byId.size || !tokenize(o.question).length) return { hits: [], mode: "lexical" };

  const lex = lexical.search(o.question, cand);
  let vec: { id: string; score: number }[] = [];
  let mode: RetrieveResult["mode"] = "lexical";
  let embedError: string | undefined;

  if (o.embedder) {
    try {
      vec = await vectorSearch(o, byId, lex.map((h) => h.id), cand);
      mode = "hybrid";
    } catch (e) {
      embedError = (e as { code?: string })?.code ?? "AI_UNAVAILABLE";
      vec = [];
    }
  }

  const strongVec = vec.filter((h) => h.score >= minVec);
  const lexIds = new Set(lex.map((h) => h.id));
  const vecIds = new Set(strongVec.map((h) => h.id));
  const fused = reciprocalRankFusion([lex.map((h) => h.id), strongVec.map((h) => h.id)]);
  const hits: AskHit[] = [];
  for (const f of fused) {
    const entry = byId.get(f.id);
    if (!entry) continue;
    const via: AskHit["via"] = [];
    if (lexIds.has(f.id)) via.push("lexical");
    if (vecIds.has(f.id)) via.push("vector");
    if (!via.length) continue;
    hits.push({ ...entry, score: f.score, via });
    if (hits.length >= k) break;
  }
  return { hits, mode, ...(embedError ? { embedError } : {}) };
}

async function vectorSearch(
  o: RetrieveOptions,
  byId: Map<string, { chunk: Chunk; note: AskNote }>,
  lexRanked: string[],
  cand: number,
): Promise<{ id: string; score: number }[]> {
  const embedder = o.embedder!;
  let q: Awaited<ReturnType<AskEmbedder["embed"]>>;
  try {
    q = await embedder.embed([o.question]);
    o.onEmbedUsage?.({ provider: q.provider, model: q.model, usage: q.usage, ok: true });
  } catch (e) {
    o.onEmbedUsage?.({ provider: "", model: "", usage: { promptTokens: null, completionTokens: null, totalTokens: null }, ok: false, errorCode: (e as { code?: string })?.code });
    throw e;
  }
  const { provider, model } = q;
  const qv = q.vectors[0];
  if (!qv?.length) return [];

  const store = new InMemoryVectorStore();
  const noteIds = [...new Set([...byId.values()].map((x) => x.note.id))];
  const cached = o.cache ? await o.cache.load(o.email, provider, model, noteIds).catch(() => [] as CachedVector[]) : [];
  const cachedById = new Map(cached.map((c) => [`${c.noteId}#${c.chunkIndex}`, c]));

  const missing: string[] = [];
  for (const [id, { chunk, note }] of byId) {
    const c = cachedById.get(id);
    if (c && c.rev === note.rev && c.hash === hashOf(embedText(note, chunk)) && c.vector.length === qv.length) {
      store.upsert([{ id, vector: c.vector, noteId: chunk.noteId }]);
    } else missing.push(id);
  }

  // Embed missing chunks: BM25 candidates first, then the most recently updated notes.
  const lexRank = new Map(lexRanked.map((id, i) => [id, i]));
  missing.sort((a, b) => {
    const la = lexRank.get(a) ?? Infinity, lb = lexRank.get(b) ?? Infinity;
    if (la !== lb) return la - lb;
    return byId.get(b)!.note.updatedAt.localeCompare(byId.get(a)!.note.updatedAt);
  });
  const todo = missing.slice(0, Math.max(0, o.maxEmbedChunks ?? 128));
  const fresh: CachedVector[] = [];
  for (let i = 0; i < todo.length; i += 64) {
    const batch = todo.slice(i, i + 64);
    const texts = batch.map((id) => embedText(byId.get(id)!.note, byId.get(id)!.chunk));
    const out = await embedder.embed(texts);
    o.onEmbedUsage?.({ provider: out.provider, model: out.model, usage: out.usage, ok: true });
    // A fallback to another provider/model would mix vector spaces: skip those vectors.
    if (out.provider !== provider || out.model !== model || out.vectors.length !== batch.length) continue;
    batch.forEach((id, j) => {
      const { chunk, note } = byId.get(id)!;
      store.upsert([{ id, vector: out.vectors[j], noteId: chunk.noteId }]);
      fresh.push({ noteId: note.id, rev: note.rev, chunkIndex: chunk.index, hash: texts[j] ? hashOf(texts[j]) : "", vector: out.vectors[j] });
    });
  }
  if (fresh.length && o.cache) await o.cache.save(o.email, provider, model, fresh).catch(() => undefined);
  return store.search(qv, cand);
}
