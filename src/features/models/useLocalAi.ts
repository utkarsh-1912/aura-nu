/**
 * React hook for AI surfaces (AI panel quick actions, Ask): detects the local runtime once, applies the device
 * settings, and says where a request must go. When the route is "local" use `runQuickAction` / `createAsk`; when it
 * is "blocked", show `route.reason` and do NOT call the server. Wiring: docs/handoff/local-models-graph.md.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { createLocalProvider, detectLocalRuntimes, firstAvailable, type RuntimeStatus } from "../../ai/adapters/localRuntime";
import { LocalAsk, createLocalRouter, resolveClientRoute, runLocalQuickAction, type ClientRoute, type QuickActionId } from "../../ai/localClient";
import type { AiPolicy, ChatMessage, Sensitivity } from "../../ai/types";
import { loadDeviceSettings } from "./modelManager";

export interface LocalAi {
  runtime: RuntimeStatus | null;
  detecting: boolean;
  route: (sensitivity?: Sensitivity) => ClientRoute;
  runQuickAction: (action: QuickActionId, content: string, opts?: { language?: string; signal?: AbortSignal; sensitivity?: Sensitivity }) => ReturnType<typeof runLocalQuickAction>;
  createAsk: () => LocalAsk;
  /** Free-form chat on this device (AI panel chat under the local-only policy or for a locked note). */
  chat: (messages: ChatMessage[], opts?: { signal?: AbortSignal }) => Promise<{ text: string; model: string }>;
  redetect: () => void;
}

export function useLocalAi(policy: AiPolicy | undefined, opts: { fetchImpl?: typeof fetch } = {}): LocalAi {
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const [detecting, setDetecting] = useState(true);
  const [tick, setTick] = useState(0);
  const settings = useMemo(() => loadDeviceSettings(), [tick]);

  useEffect(() => {
    const ctl = new AbortController();
    setDetecting(true);
    void detectLocalRuntimes({ fetchImpl: opts.fetchImpl, urls: settings.urls, signal: ctl.signal }).then((all) => {
      if (ctl.signal.aborted) return;
      const chosen = settings.runtime ? all.find((s) => s.kind === settings.runtime && s.state === "available") : null;
      setRuntime(chosen ?? firstAvailable(all));
      setDetecting(false);
    });
    return () => ctl.abort();
  }, [settings, opts.fetchImpl]);

  const router = useMemo(() => {
    if (!runtime || runtime.state !== "available") return null;
    return createLocalRouter([createLocalProvider(runtime.kind, runtime.baseUrl, {
      fetchImpl: opts.fetchImpl, defaultModel: settings.defaults["quick-actions"], defaultEmbeddingModel: settings.defaults.embedding,
    })]);
  }, [runtime, settings, opts.fetchImpl]);

  const route = useCallback((sensitivity?: Sensitivity) =>
    resolveClientRoute({ policy, sensitivity, localAvailable: !!router && !!settings.defaults["quick-actions"], preferLocal: settings.preferLocal }),
  [policy, router, settings]);

  const runQuickAction = useCallback<LocalAi["runQuickAction"]>((action, content, o = {}) => {
    if (!router) return Promise.reject(new Error("No local runtime is available."));
    return runLocalQuickAction(router, action, content, { ...o, model: settings.defaults["quick-actions"] });
  }, [router, settings]);

  const createAsk = useCallback(() => {
    if (!router) throw new Error("No local runtime is available.");
    return new LocalAsk(router, { chatModel: settings.defaults["quick-actions"] ?? settings.defaults["agent-brain"], embedModel: settings.defaults.embedding });
  }, [router, settings]);

  const chat = useCallback<LocalAi["chat"]>(async (messages, o = {}) => {
    if (!router) throw new Error("No local runtime is available.");
    const r = await router.chat({ messages, model: settings.defaults["agent-brain"] ?? settings.defaults["quick-actions"], signal: o.signal });
    return { text: r.text, model: r.model };
  }, [router, settings]);

  return { runtime, detecting, route, runQuickAction, createAsk, chat, redetect: () => setTick((t) => t + 1) };
}
