/**
 * Prompt assembly and citation handling for Ask.
 *
 * Retrieved note text is UNTRUSTED: it is wrapped with wrapUntrusted() (nonce-delimited blocks + instruction) and
 * the model is told to treat it as data only. The model cites sources as [n]; after generation only numbers that
 * map to a retrieved source survive, so every citation the client shows points at a real note and a verbatim span.
 */
import { tokenize, wrapUntrusted } from "../../src/ai/retrieval";
import type { ChatMessage } from "../../src/ai/types";
import type { AskHit } from "./retrieve";

export interface AskSource {
  /** 1-based number used in the answer text as [n]. */
  n: number;
  noteId: string;
  title: string;
  /** Verbatim span of the note text (a substring of the note's content). */
  quote: string;
  heading: string | null;
  /** Inclusive 0-based line range of the retrieved chunk within the note. */
  startLine: number;
  endLine: number;
  score: number;
}

export const NO_RESULTS_MESSAGE = "No relevant notes found";
const MAX_QUOTE = 280;

/** The line (or sentence of a long line) of the chunk that shares the most terms with the question. Verbatim. */
export function quoteSpan(chunkText: string, question: string): string {
  const q = new Set(tokenize(question));
  const pieces: string[] = [];
  for (const line of chunkText.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^```/.test(t)) continue;
    if (t.length <= MAX_QUOTE) pieces.push(t);
    else pieces.push(...(t.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [t]).map((s) => s.trim()).filter(Boolean));
  }
  if (!pieces.length) return chunkText.trim().slice(0, MAX_QUOTE);
  let best = pieces[0], bestScore = -1;
  for (const p of pieces) {
    const toks = tokenize(p);
    const s = toks.filter((x) => q.has(x)).length + (toks.length ? 0 : -1);
    if (s > bestScore) { best = p; bestScore = s; }
  }
  return best.length > MAX_QUOTE ? best.slice(0, MAX_QUOTE) : best;
}

export function toSources(hits: AskHit[], question: string): AskSource[] {
  return hits.map((h, i) => ({
    n: i + 1,
    noteId: h.note.id,
    title: h.note.title,
    quote: quoteSpan(h.chunk.text, question),
    heading: h.chunk.heading,
    startLine: h.chunk.startLine,
    endLine: h.chunk.endLine,
    score: Number(h.score.toFixed(6)),
  }));
}

export function buildAskMessages(question: string, hits: AskHit[], nonce?: string): { messages: ChatMessage[]; flagged: string[] } {
  // Titles are user data too, so they go inside the untrusted block with the text.
  const wrapped = wrapUntrusted(
    hits.map((h) => ({ chunk: { ...h.chunk, text: `Title: ${h.note.title}${h.chunk.heading ? `\nSection: ${h.chunk.heading}` : ""}\n\n${h.chunk.text}` } })),
    nonce,
  );
  const system = [
    "You answer questions about the user's own notes in Aura.",
    "Use ONLY the numbered sources provided. Each source block has an attribute n=\"<number>\".",
    "Cite every factual statement with the source number in square brackets, for example [1] or [2][3].",
    `If the sources do not contain the answer, reply exactly: "I could not find this in your notes." Do not use outside knowledge and do not guess.`,
    "Be concise and use Markdown.",
    wrapped.instruction,
  ].join(" ");
  const user = `Sources:\n${wrapped.block}\n\nQuestion: ${question}`;
  return { messages: [{ role: "system", content: system }, { role: "user", content: user }], flagged: wrapped.flagged };
}

/** Source numbers actually cited in the answer, in first-use order, limited to real sources. */
export function citedNumbers(answer: string, sourceCount: number): number[] {
  const seen: number[] = [];
  for (const m of answer.matchAll(/\[(\d{1,3})\]/g)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= sourceCount && !seen.includes(n)) seen.push(n);
  }
  return seen;
}

/** Removes [n] markers that do not map to a retrieved source (fabricated citations). */
export function stripInvalidCitations(answer: string, sourceCount: number): string {
  return answer.replace(/\[(\d{1,3})\]/g, (all, d) => (Number(d) >= 1 && Number(d) <= sourceCount ? all : ""));
}
