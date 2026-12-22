import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  corsHint, createLocalProvider, detectLocalRuntimes, firstAvailable, guessKind, mixedContentProblem, normalizeOllamaRef, probeRuntime, pullCommand,
} from "../../src/ai/adapters/localRuntime";
import { AiError } from "../../src/ai/types";

// One fake server plays Ollama (/api/tags) and LM Studio (/v1/models) on different ports.
let ollama: http.Server, lmstudio: http.Server;
let ollamaUrl = "", lmUrl = "";
let ollamaMode = "ok";
let lastBody: any;

function json(res: http.ServerResponse, body: unknown, status = 200) { res.statusCode = status; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); }

function handler(kind: "ollama" | "lmstudio") {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      lastBody = raw ? JSON.parse(raw) : undefined;
      const url = req.url ?? "";
      if (kind === "ollama" && ollamaMode === "hang") return;
      if (kind === "ollama" && ollamaMode === "500") return json(res, { error: "boom" }, 500);
      if (kind === "ollama" && ollamaMode === "html") { res.setHeader("content-type", "text/html"); return res.end("<html>not ollama</html>"); }
      if (url === "/api/tags") {
        return json(res, { models: [
          { name: "qwen3:8b", size: 5_200_000_000, details: { parameter_size: "8.2B", quantization_level: "Q4_K_M", family: "qwen3" } },
          { name: "bge-m3:latest", size: 1_200_000_000, details: { family: "bert" } },
          { bogus: true },
        ] });
      }
      if (url === "/v1/models") return json(res, { data: [{ id: "qwen/qwen3-8b" }, { id: "text-embedding-nomic-embed-text-v1.5", type: "embeddings" }] });
      if (url === "/v1/embeddings") return json(res, { model: lastBody.model, data: lastBody.input.map((_: string, i: number) => ({ index: i, embedding: [i, 0.5, 1] })) });
      if (url === "/v1/chat/completions") {
        if (lastBody.stream) {
          res.setHeader("content-type", "text/event-stream");
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hel" } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "lo" } }] })}\n\n`);
          res.write("data: [DONE]\n\n");
          return res.end();
        }
        return json(res, { model: lastBody.model, choices: [{ finish_reason: "stop", message: { content: "ready" } }], usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } });
      }
      json(res, { error: "not found" }, 404);
    });
  };
}

const listen = (s: http.Server) => new Promise<string>((r) => s.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

beforeAll(async () => {
  ollama = http.createServer(handler("ollama"));
  lmstudio = http.createServer(handler("lmstudio"));
  ollamaUrl = await listen(ollama);
  lmUrl = await listen(lmstudio);
});
afterAll(async () => {
  ollama.closeAllConnections?.(); lmstudio.closeAllConnections?.();
  await Promise.all([new Promise((r) => ollama.close(r)), new Promise((r) => lmstudio.close(r))]);
});
beforeEach(() => { ollamaMode = "ok"; });

describe("probeRuntime / detectLocalRuntimes", () => {
  it("detects Ollama and lists installed models with kinds", async () => {
    const s = await probeRuntime("ollama", { urls: { ollama: ollamaUrl }, origin: "http://localhost:5173" });
    expect(s.state).toBe("available");
    expect(s.models.map((m) => m.id)).toEqual(["qwen3:8b", "bge-m3:latest"]);
    expect(s.models[0]).toMatchObject({ kind: "chat", sizeBytes: 5_200_000_000, parameterSize: "8.2B", quantization: "Q4_K_M" });
    expect(s.models[1].kind).toBe("embedding");
    expect(typeof s.latencyMs).toBe("number");
  });

  it("detects LM Studio through /v1/models, stripping a trailing /v1 from the URL", async () => {
    const s = await probeRuntime("lmstudio", { urls: { lmstudio: `${lmUrl}/v1/` }, origin: "http://localhost:5173" });
    expect(s.state).toBe("available");
    expect(s.baseUrl).toBe(lmUrl);
    expect(s.models.find((m) => m.id.includes("nomic"))?.kind).toBe("embedding");
  });

  it("detects both in parallel and picks Ollama first", async () => {
    const all = await detectLocalRuntimes({ urls: { ollama: ollamaUrl, lmstudio: lmUrl }, origin: "http://localhost:5173" });
    expect(all.map((s) => s.state)).toEqual(["available", "available"]);
    expect(firstAvailable(all)?.kind).toBe("ollama");
  });

  it("times out instead of hanging", async () => {
    ollamaMode = "hang";
    const s = await probeRuntime("ollama", { urls: { ollama: ollamaUrl }, timeoutMs: 80, origin: "http://localhost:5173" });
    expect(s.state).toBe("timeout");
    expect(s.message).toMatch(/80 ms/);
  });

  it("reports HTTP errors and non-runtime answers", async () => {
    ollamaMode = "500";
    expect((await probeRuntime("ollama", { urls: { ollama: ollamaUrl }, origin: "" })).state).toBe("error");
    ollamaMode = "html";
    const s = await probeRuntime("ollama", { urls: { ollama: ollamaUrl }, origin: "" });
    expect(s.state).toBe("error");
    expect(s.message).toMatch(/did not answer like Ollama/);
  });

  it("reports unreachable when nothing listens (closed port)", async () => {
    const tmp = http.createServer();
    const url = await listen(tmp);
    await new Promise((r) => tmp.close(r));
    const fakeNoCorsAlsoFails: typeof fetch = async (input, init) => {
      if (init?.mode === "no-cors") throw new TypeError("Failed to fetch");
      return fetch(input, init);
    };
    const s = await probeRuntime("ollama", { urls: { ollama: url }, origin: "http://localhost:5173", fetchImpl: fakeNoCorsAlsoFails });
    expect(s.state).toBe("unreachable");
    expect(s.hint).toMatch(/ollama serve/);
  });

  it("distinguishes a CORS rejection (no-cors probe succeeds) and explains OLLAMA_ORIGINS", async () => {
    const corsBrowser: typeof fetch = async (_input, init) => {
      if (init?.mode === "no-cors") return new Response(null, { status: 200 }); // opaque in a real browser
      throw new TypeError("Failed to fetch");
    };
    const s = await probeRuntime("ollama", { fetchImpl: corsBrowser, origin: "https://notes.example.com" });
    expect(s.state).toBe("cors-blocked");
    expect(s.hint).toContain('OLLAMA_ORIGINS="https://notes.example.com"');
    const lm = await probeRuntime("lmstudio", { fetchImpl: corsBrowser, origin: "https://notes.example.com" });
    expect(lm.state).toBe("cors-blocked");
    expect(lm.hint).toMatch(/Enable CORS/);
  });

  it("flags mixed content for non-localhost http targets from https pages, but allows localhost", () => {
    expect(mixedContentProblem("http://localhost:11434", "https://app.example")).toBeNull();
    expect(mixedContentProblem("http://127.0.0.1:11434", "https://app.example")).toBeNull();
    expect(mixedContentProblem("http://192.168.1.9:11434", "https://app.example")).toMatch(/blocks plain http/);
    expect(mixedContentProblem("http://192.168.1.9:11434", "http://app.example")).toBeNull();
    expect(corsHint("ollama", "")).toContain("<this app's origin>");
  });
});

describe("createLocalProvider", () => {
  it("chats, streams and embeds against the OpenAI-compatible endpoint with locality local", async () => {
    const p = createLocalProvider("ollama", ollamaUrl, { defaultModel: "qwen3:8b", defaultEmbeddingModel: "bge-m3" });
    expect(p.locality).toBe("local");
    expect(p.id).toBe("local-ollama");
    const r = await p.chat({ messages: [{ role: "user", content: "hi" }] });
    expect(r.text).toBe("ready");
    expect(lastBody.model).toBe("qwen3:8b");
    let text = "";
    for await (const c of p.stream!({ messages: [{ role: "user", content: "hi" }] })) text += c.delta ?? "";
    expect(text).toBe("Hello");
    const e = await p.embed!({ input: ["a", "b"] });
    expect(e.vectors).toEqual([[0, 0.5, 1], [1, 0.5, 1]]);
    expect(lastBody.model).toBe("bge-m3");
  });

  it("uses the prompt JSON fallback for structured output", async () => {
    const p = createLocalProvider("lmstudio", lmUrl, { defaultModel: "m" });
    await p.chat({ messages: [{ role: "user", content: "x" }], jsonSchema: { type: "object" } });
    expect(lastBody.response_format).toBeUndefined();
    expect(lastBody.messages.at(-1).content).toMatch(/Respond with JSON only/);
  });

  it("surfaces a timeout as AiError TIMEOUT", async () => {
    ollamaMode = "hang";
    const p = createLocalProvider("ollama", ollamaUrl, { defaultModel: "m" });
    await expect(p.chat({ messages: [{ role: "user", content: "x" }], timeoutMs: 60 })).rejects.toMatchObject({ code: "TIMEOUT" });
    expect(AiError).toBeDefined();
  });
});

describe("helpers", () => {
  it("pull commands, tag normalisation, kind heuristic", () => {
    expect(pullCommand("qwen3:8b")).toBe("ollama pull qwen3:8b");
    expect(normalizeOllamaRef("bge-m3")).toBe("bge-m3:latest");
    expect(normalizeOllamaRef("Qwen3:8B")).toBe("qwen3:8b");
    expect(normalizeOllamaRef("registry.ollama.ai/library/phi4-mini:3.8b")).toBe("phi4-mini:3.8b");
    expect(guessKind("nomic-embed-text")).toBe("embedding");
    expect(guessKind("qwen3-embedding:0.6b")).toBe("embedding");
    expect(guessKind("llama3.2:3b")).toBe("chat");
  });
});
