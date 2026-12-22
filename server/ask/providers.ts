/**
 * Builds the AI router for Ask from the same env vars as /api/ai (server/app.ts buildAiRouter):
 * AURA_LLM_BASE_URL (+ AURA_LLM_API_KEY, AURA_LLM_MODEL, AURA_EMBED_MODEL) as a self-host provider, then
 * GEMINI_API_KEY as a cloud provider. Returns null when no provider is configured, so Ask answers AI_UNAVAILABLE
 * honestly instead of reporting a policy block. Adapters are imported lazily (cold-start budget).
 */
import { AiRouter } from "../../src/ai/router";
import type { AiProvider } from "../../src/ai/types";

export async function buildAskAiRouter(env: NodeJS.ProcessEnv = process.env): Promise<AiRouter | null> {
  const providers: AiProvider[] = [];
  if (env.AURA_LLM_BASE_URL) {
    const { OpenAiCompatibleProvider } = await import("../../src/ai/adapters/openaiCompatible");
    providers.push(new OpenAiCompatibleProvider({
      id: "self-host", baseUrl: env.AURA_LLM_BASE_URL, apiKey: env.AURA_LLM_API_KEY, locality: "self-host",
      defaultModel: env.AURA_LLM_MODEL, defaultEmbeddingModel: env.AURA_EMBED_MODEL,
    }) as AiProvider);
  }
  if (env.GEMINI_API_KEY) {
    const { GeminiProvider } = await import("../../src/ai/adapters/gemini");
    providers.push(new GeminiProvider({ apiKey: env.GEMINI_API_KEY }) as AiProvider);
  }
  return providers.length ? new AiRouter({ providers }) : null;
}

/** Caches the router per process (first call builds it; a failed build is retried on the next call). */
export function lazyAskAiRouter(env: NodeJS.ProcessEnv = process.env): () => Promise<AiRouter | null> {
  let p: Promise<AiRouter | null> | null = null;
  return () => {
    p ??= buildAskAiRouter(env).catch((e) => {
      p = null;
      throw e;
    });
    return p;
  };
}
