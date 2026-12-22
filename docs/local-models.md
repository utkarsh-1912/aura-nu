# Local models (Ollama, LM Studio)

Aura can run AI features against a model runtime the user runs on their own machine. Aura never downloads or starts
models: it detects a runtime, lists what is installed, and shows a `ollama pull <tag>` command to copy.

## Runtimes

| Runtime | Default URL | Detection | OpenAI-compatible API |
|---|---|---|---|
| Ollama | `http://localhost:11434` | `GET /api/tags` (installed models, size, quantization) | `/v1/chat/completions`, `/v1/embeddings` |
| LM Studio | `http://localhost:1234` | `GET /v1/models` | `/v1/chat/completions`, `/v1/embeddings` |

Code: `src/ai/adapters/localRuntime.ts`.

- `detectLocalRuntimes()` probes both in parallel with a 1.5 s timeout each. States: `available`, `cors-blocked`,
  `timeout`, `unreachable`, `error`.
- CORS and "not running" look the same to a browser (`TypeError: Failed to fetch`). After a network failure the probe
  repeats the request with `mode: "no-cors"`: an opaque success means the runtime is running and refused this origin.
- `createLocalProvider(kind, baseUrl)` returns an `OpenAiCompatibleProvider` with `locality: "local"`. Chat,
  streaming (SSE), tool calls and embeddings come from the existing adapter. Structured output uses the prompt
  fallback, and the router validates the JSON.
- The embedding/chat kind of an installed model is a guess from its name (and Ollama's `bert` family). Neither
  runtime's list API marks it reliably.

### Letting the browser reach the runtime

- **Ollama** accepts browser requests only from origins in `OLLAMA_ORIGINS`. Set it to the app origin and restart
  Ollama: macOS `launchctl setenv OLLAMA_ORIGINS "https://your-aura-host"`, Windows as a user environment variable,
  Linux/systemd `Environment="OLLAMA_ORIGINS=https://your-aura-host"` in the service. The UI shows the command with
  the current origin filled in.
- **LM Studio**: Developer tab > start the server > turn on "Enable CORS".
- **Mixed content**: a page served over https can call `http://localhost` / `127.0.0.1` in Chrome and Firefox, but not
  plain-http LAN addresses. Safari blocks http calls even to localhost. Chrome's Private Network Access checks may
  also need the runtime to answer preflights; this has not been tested against a deployed origin.

## Policy routing

`src/ai/localClient.ts`, `resolveClientRoute()`:

| Policy / note | Local runtime available | Route |
|---|---|---|
| `local-only`, or a locked note under any policy | yes | local runtime |
| `local-only`, or a locked note under any policy | no | **blocked** with an explanation, never the server |
| `cloud-allowed` / `self-host-only` | user turned on "Prefer on-device AI" and a runtime is available | local runtime |
| `cloud-allowed` / `self-host-only` | otherwise | server (`/api/ai/*`, which enforces policy again) |

`createLocalRouter()` builds an `AiRouter` with policy `local-only` and drops any provider that is not local, so a
wrong provider list still cannot reach the cloud.

- Quick actions: `runLocalQuickAction(router, action, content)` uses the same actions and prompts as the server's
  `/api/ai/action` (summarize, rewrite, improve, translate, action-items, meeting-summary, checklist, tags, folders).
  It returns the same `result` string; tags and folders are checked against a JSON schema.
- Ask on this device: `LocalAsk` indexes notes on the device (hybrid BM25 + local embeddings when an embedding default
  is set, BM25 only otherwise). It skips locked and trashed notes, wraps retrieved text as untrusted data, and answers
  with `[n]` citations. Caps: 500 notes and 3,000 chunks per index, embedded in batches of 32.
- React: `useLocalAi(policy)` in `src/features/models/useLocalAi.ts` gives `route()`, `runQuickAction()` and
  `createAsk()`. A runtime counts as available for routing only once a quick-actions default model is set.

## Model manager

`src/features/models/ModelManagerSection.tsx` (Settings > Local models) shows:

- the state of each runtime (with the CORS or start-up hint), an editable URL, and which runtime is in use;
- a "Prefer on-device AI" switch;
- the default model per role on this device (quick actions, agent, embeddings), chosen from installed models, with a
  test button;
- the catalog: model, role, confirmed parameter count, license, commercial-use badge, gated flag, min RAM ("Not
  measured" until measured), whether it is installed (matched by `ollamaTag`; `x` equals `x:latest`), a copyable
  pull command, and a test button that reports latency.

Device settings are stored in `localStorage["aura-local-models-v1"]` and are cleaned up when loaded. Nothing is
synced to the server.

## Catalog changes (re-checked 2026-12-22)

The `ollamaTag` (string or null) and `unverifiedFields` (fields that could not be confirmed) fields were added to
`models/catalog.json`, `catalog.schema.json` and the validator in `models/catalog.ts`.

Sources: `https://huggingface.co/api/models/<repo>` (license / license_name, `safetensors.total`, gated, file list),
the Qwen2.5-VL `LICENSE` file, and `https://ollama.com/library/<name>/tags`.

| Entry | Result |
|---|---|
| Phi-4-mini-instruct | mit, 3,836,021,760 params confirmed. `ollamaTag: phi4-mini:3.8b` |
| SmolLM3-3B | apache-2.0, 3,075,098,624 confirmed. No Ollama library entry (404). Third-party GGUF repos exist, not adopted |
| Llama-3.2-3B-Instruct | llama3.2, gated manual, 3,212,749,824 confirmed. `llama3.2:3b` |
| Qwen3-8B | apache-2.0, 8,190,735,360 confirmed. `qwen3:8b` |
| Qwen3-Embedding-0.6B | apache-2.0, 595,776,512 confirmed. `qwen3-embedding:0.6b` |
| bge-m3 | mit confirmed. **Fixed** formats to `onnx, pytorch-bin` (the repo has `pytorch_model.bin`, no safetensors). Parameters unconfirmed, still `verified: false`. `bge-m3:567m` (Ollama's label) |
| embeddinggemma-300m | gemma (custom terms), gated manual, 302,863,104 confirmed. `embeddinggemma:300m` |
| Qwen3-Reranker-0.6B | apache-2.0, 595,776,512 confirmed. No Ollama entry, and Ollama has no rerank endpoint |
| bge-reranker-v2-m3 | apache-2.0, 567,755,777 confirmed. No Ollama tag |
| whisper-large-v3-turbo | mit, 808,878,080 confirmed. Not an Ollama model |
| Qwen2.5-VL-3B-Instruct | qwen-research. The LICENSE text confirms use "for non-commercial purposes only", so `commercialUse: no` stands. `qwen2.5vl:3b` |
| granite-guardian-3.2-5b | apache-2.0, 5,779,996,672 confirmed. No Ollama tag for this model (the library has only granite3-guardian 2b/8b) |

These were never measured: `sizeBytes`, `sha256`, `minRamMb` (listed in `unverifiedFields` for every entry). Ollama
tags point to Ollama's own quantized builds, which have not been hashed or benchmarked.

## Tests

- `tests/ai/localRuntime.test.ts`: fake Ollama and LM Studio HTTP servers; covers detection, timeout, HTTP errors,
  unreachable vs CORS, mixed content, chat, streaming, embeddings and the JSON fallback.
- `tests/ai/localClient.test.ts`: routing table, local-only router, quick actions, LocalAsk, and test-prompt latency.
- `tests/models/*`: catalog re-verification, the validator and schema staying in sync, the installed-model join,
  device settings, and a render smoke test.
