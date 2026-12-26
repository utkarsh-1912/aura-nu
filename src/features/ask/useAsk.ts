import { useCallback, useEffect, useRef, useState } from "react";
import { AskError, askWorkspace, type AskResult, type AskScope, type AskSource } from "./askClient";
import { createLocalAskRunner, mustRunLocally, type LocalAskOptions } from "./localAsk";

export type AskStatus = "idle" | "searching" | "streaming" | "done" | "error";

export interface AskState {
  status: AskStatus;
  question: string;
  /** Streamed text so far; replaced by the server's cleaned answer when done. */
  answer: string;
  sources: AskSource[];
  result: AskResult | null;
  error: AskError | null;
}

const INITIAL: AskState = { status: "idle", question: "", answer: "", sources: [], result: null, error: null };

/** React state for one Ask conversation turn. ask() cancels any request in flight. */
export function useAsk(opts: {
  scope?: AskScope;
  fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  /** On-device Ask for the local-only policy: when set, the route decides local / blocked / server per question. */
  local?: LocalAskOptions;
} = {}) {
  const [state, setState] = useState<AskState>(INITIAL);
  const ctl = useRef<AbortController | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const localRunner = useRef<{ key: LocalAskOptions; run: ReturnType<typeof createLocalAskRunner> } | null>(null);

  useEffect(() => () => ctl.current?.abort(), []);

  const ask = useCallback(async (question: string, scope?: AskScope) => {
    const q = question.trim();
    if (!q) return;
    ctl.current?.abort();
    const ac = new AbortController();
    ctl.current = ac;
    setState({ ...INITIAL, status: "searching", question: q });
    try {
      const local = optsRef.current.local;
      if (local && mustRunLocally(local.route())) {
        if (!localRunner.current || localRunner.current.key.notes !== local.notes || localRunner.current.key.createAsk !== local.createAsk) {
          localRunner.current = { key: local, run: createLocalAskRunner(local) };
        }
        const result = await localRunner.current.run(q, ac.signal);
        if (ac.signal.aborted) return;
        setState((s) => ({ ...s, status: "done", result, answer: result.answer ?? "", sources: result.sources }));
        return;
      }
      const result = await askWorkspace({
        question: q,
        scope: scope ?? optsRef.current.scope,
        signal: ac.signal,
        fetchFn: optsRef.current.fetchFn,
        onEvent: (e) => {
          if (ac.signal.aborted) return;
          if (e.type === "sources") setState((s) => ({ ...s, sources: e.sources }));
          else if (e.type === "delta") setState((s) => ({ ...s, status: "streaming", answer: s.answer + e.text }));
        },
      });
      if (ac.signal.aborted) return;
      setState((s) => ({ ...s, status: "done", result, answer: result.answer ?? "", sources: result.sources }));
    } catch (e) {
      if (ac.signal.aborted) return;
      const err = e instanceof AskError ? e : new AskError("ASK_FAILED", "Ask failed. Try again.");
      setState((s) => ({ ...s, status: "error", error: err, sources: err.sources.length ? err.sources : s.sources }));
    }
  }, []);

  const cancel = useCallback(() => {
    ctl.current?.abort();
    setState((s) => (s.status === "searching" || s.status === "streaming" ? { ...s, status: s.answer ? "done" : "idle" } : s));
  }, []);

  const reset = useCallback(() => {
    ctl.current?.abort();
    setState(INITIAL);
  }, []);

  return { ...state, busy: state.status === "searching" || state.status === "streaming", ask, cancel, reset };
}
