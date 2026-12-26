/**
 * "Ask your workspace" on this device, for the local-only AI policy (and locked-note sensitivity): retrieval and the
 * answer both run on the user's own runtime (Ollama / LM Studio) through LocalAsk, and nothing is sent to the server.
 * The result is shaped like the server's AskResult so AskPanel renders it the same way.
 */
import type { ClientRoute, LocalAsk, LocalAskNote } from "../../ai/localClient";
import { AskError, type AskResult, type AskSource } from "./askClient";

export interface LocalAskOptions {
  /** Where the request must go (useLocalAi().route). "server" falls through to /api/ask. */
  route: () => ClientRoute;
  /** Creates the on-device Ask engine (useLocalAi().createAsk); only called when the route is "local". */
  createAsk: () => LocalAsk;
  /** Notes to search, already limited to the panel's scope. Locked and trashed notes are skipped by LocalAsk. */
  notes: LocalAskNote[];
}

/** Indexes once per engine + notes list, then answers. */
export function createLocalAskRunner(opts: LocalAskOptions) {
  let engine: LocalAsk | null = null;
  let indexedFor: LocalAskNote[] | null = null;
  return async function run(question: string, signal?: AbortSignal): Promise<AskResult> {
    try {
      if (!engine || indexedFor !== opts.notes) {
        engine = opts.createAsk(); // fresh index when the notes changed
        await engine.index(opts.notes, signal);
        indexedFor = opts.notes;
      }
      const out = await engine.ask(question, { signal });
      const titleOf = new Map(opts.notes.map((n) => [n.id, n.title || "Untitled Note"]));
      const sources: AskSource[] = out.citations.map((c, i) => ({
        n: i + 1, noteId: c.noteId, title: titleOf.get(c.noteId) ?? "Note", quote: c.snippet ?? "",
        heading: c.heading ?? null, startLine: c.startLine, endLine: c.endLine, score: c.score,
      }));
      const noResults = !out.answer && sources.length === 0;
      return {
        answer: out.answer || null, noResults, sources, citations: sources, provider: "local", model: out.model, mode: out.mode,
        searched: engine.indexed, message: noResults ? "No relevant notes found on this device." : undefined,
      };
    } catch (e) {
      if (signal?.aborted) throw new AskError("ABORTED", "Cancelled.");
      if (e instanceof AskError) throw e;
      throw new AskError("AI_UNAVAILABLE", `The model on this device failed: ${(e as Error)?.message ?? "unknown error"}`);
    }
  };
}

/** Throws the policy error for a "blocked" route; returns true when the request must stay on this device. */
export function mustRunLocally(route: ClientRoute): boolean {
  if (route.target === "blocked") throw new AskError("POLICY_BLOCKED", route.reason);
  return route.target === "local";
}
