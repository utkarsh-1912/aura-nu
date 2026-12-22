import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { OLLAMA_TAG_RE, validateCatalog, type CatalogModel } from "../../models/catalog";
import {
  DEVICE_SETTINGS_KEY, buildRows, candidatesForRole, catalog, findInstalled, formatBytes, formatParams, loadDeviceSettings, saveDeviceSettings,
  setRoleDefault, suggestDefault,
} from "../../src/features/models/modelManager";
import type { RuntimeStatus } from "../../src/ai/adapters/localRuntime";

const raw = JSON.parse(readFileSync("models/catalog.json", "utf8"));
const schema = JSON.parse(readFileSync("models/catalog.schema.json", "utf8"));
const byId = (id: string) => (raw.models as CatalogModel[]).find((m) => m.id === id)!;

describe("catalog re-verification (2026-12-22)", () => {
  it("is valid and every entry carries ollamaTag and unverifiedFields", () => {
    expect(validateCatalog(raw).errors).toEqual([]);
    for (const m of raw.models as CatalogModel[]) {
      expect(m).toHaveProperty("ollamaTag");
      expect(Array.isArray(m.unverifiedFields)).toBe(true);
      expect(m.dateChecked).toBe("2026-12-22");
      if (m.ollamaTag) expect(OLLAMA_TAG_RE.test(m.ollamaTag)).toBe(true);
    }
  });
  it("records the confirmed Ollama tags and none for models Ollama cannot serve", () => {
    expect(byId("quick-phi-4-mini").ollamaTag).toBe("phi4-mini:3.8b");
    expect(byId("brain-qwen3-8b").ollamaTag).toBe("qwen3:8b");
    expect(byId("embed-qwen3-0-6b").ollamaTag).toBe("qwen3-embedding:0.6b");
    expect(byId("rerank-bge-v2-m3").ollamaTag).toBeNull();
    expect(byId("stt-whisper-large-v3-turbo").ollamaTag).toBeNull();
    expect(byId("safety-granite-guardian-3-2-5b").ollamaTag).toBeNull();
  });
  it("fixes bge-m3 formats and marks its unconfirmed parameter count", () => {
    const m = byId("embed-bge-m3");
    expect(m.formats).toEqual(["onnx", "pytorch-bin"]);
    expect(m.verified).toBe(false);
    expect(m.unverifiedFields).toContain("parameters");
  });
  it("keeps the schema in sync with the validator fields", () => {
    const props = schema.properties.models.items.properties;
    expect(props.ollamaTag.type).toEqual(["string", "null"]);
    expect(new RegExp(props.ollamaTag.pattern).source).toBe(OLLAMA_TAG_RE.source);
    expect(props.unverifiedFields.items.enum).toContain("minRamMb");
  });
  it("validator rejects bad tags and contradictory unverifiedFields", () => {
    const base = { ...byId("quick-phi-4-mini") };
    const wrap = (m: unknown) => ({ schemaVersion: 1, models: [m] });
    expect(validateCatalog(wrap({ ...base, ollamaTag: "Bad Tag!" })).ok).toBe(false);
    expect(validateCatalog(wrap({ ...base, ollamaTag: "hf.co/ggml-org/SmolLM3-3B-GGUF:Q4_K_M" })).ok).toBe(true);
    expect(validateCatalog(wrap({ ...base, unverifiedFields: ["license"] })).ok).toBe(false);
    expect(validateCatalog(wrap({ ...base, unverifiedFields: ["nonsense"] })).ok).toBe(false);
  });
});

const ollama = (ids: string[]): RuntimeStatus => ({
  kind: "ollama", baseUrl: "http://localhost:11434", state: "available",
  models: ids.map((id) => ({ id, sizeBytes: 2e9, parameterSize: null, quantization: null, family: null, kind: /embed|bge/.test(id) ? "embedding" : "chat" })),
});

describe("buildRows", () => {
  it("marks installed models by tag (with :latest normalisation) and gives pull commands", () => {
    const rows = buildRows(catalog.models, ollama(["phi4-mini:3.8b", "bge-m3:567m", "qwen3-embedding:0.6b"]));
    const phi = rows.find((r) => r.model.id === "quick-phi-4-mini")!;
    expect(phi.installState).toBe("installed");
    expect(phi.pull).toBe("ollama pull phi4-mini:3.8b");
    expect(phi.sizeLabel).toBe("3.8B");
    expect(phi.allowListEligible).toBe(true);
    expect(rows.find((r) => r.model.id === "brain-qwen3-8b")!.installState).toBe("not-installed");
    expect(rows.find((r) => r.model.id === "rerank-bge-v2-m3")!.installState).toBe("no-tag");
    expect(rows.find((r) => r.model.id === "rerank-bge-v2-m3")!.servableLocally).toBe(false);
    expect(rows.find((r) => r.model.id === "vision-qwen2-5-vl-3b")!.commercial).toBe("no");
  });
  it("without a runtime or with LM Studio, nothing claims to be installed", () => {
    expect(buildRows(catalog.models, null).every((r) => r.installState === "no-runtime" || r.installState === "no-tag")).toBe(true);
    const lm: RuntimeStatus = { ...ollama(["phi4-mini:3.8b"]), kind: "lmstudio" };
    expect(buildRows(catalog.models, lm).some((r) => r.installState === "installed")).toBe(false);
    expect(buildRows(catalog.models, { ...ollama([]), state: "cors-blocked" }).every((r) => r.installed === null)).toBe(true);
  });
  it("suggests defaults only from installed, allow-list eligible models", () => {
    const rows = buildRows(catalog.models, ollama(["llama3.2:3b", "phi4-mini:latest"]));
    expect(suggestDefault("quick-actions", rows)).toBeNull(); // llama is custom-terms; phi4-mini:latest != :3.8b
    const rows2 = buildRows(catalog.models, ollama(["phi4-mini:3.8b"]));
    expect(suggestDefault("quick-actions", rows2)).toBe("phi4-mini:3.8b");
  });
  it("candidatesForRole filters by kind with a fallback", () => {
    const rt = ollama(["qwen3:8b", "bge-m3:567m"]);
    expect(candidatesForRole("embedding", rt).map((m) => m.id)).toEqual(["bge-m3:567m"]);
    expect(candidatesForRole("quick-actions", rt).map((m) => m.id)).toEqual(["qwen3:8b"]);
    expect(candidatesForRole("reranker", rt)).toEqual([]);
    expect(candidatesForRole("embedding", ollama(["qwen3:8b"])).map((m) => m.id)).toEqual(["qwen3:8b"]);
  });
  it("findInstalled and formatters", () => {
    expect(findInstalled("bge-m3", ollama(["bge-m3:latest"]).models)?.id).toBe("bge-m3:latest");
    expect(formatParams(595776512)).toBe("596M");
    expect(formatParams(null)).toBeNull();
    expect(formatBytes(5.2 * 1024 ** 3)).toBe("5.2 GB");
    expect(formatBytes(0)).toBeNull();
  });
});

describe("device settings", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
  it("round-trips and sanitises", () => {
    const s = mem();
    expect(loadDeviceSettings(s)).toMatchObject({ runtime: null, preferLocal: false, defaults: {} });
    const next = setRoleDefault({ ...loadDeviceSettings(s), runtime: "ollama", preferLocal: true, urls: { ollama: "http://localhost:11434" } }, "quick-actions", "phi4-mini:3.8b");
    expect(saveDeviceSettings(next, s)).toBe(true);
    expect(loadDeviceSettings(s)).toEqual(next);
    expect(setRoleDefault(next, "quick-actions", null).defaults).toEqual({});
  });
  it("ignores corrupt and hostile values", () => {
    const s = mem();
    s.m.set(DEVICE_SETTINGS_KEY, JSON.stringify({ runtime: "evil", urls: { ollama: "javascript:alert(1)" }, preferLocal: "yes", defaults: { magic: "x", embedding: 5 } }));
    expect(loadDeviceSettings(s)).toEqual({ version: 1, runtime: null, urls: {}, preferLocal: false, defaults: {} });
    s.m.set(DEVICE_SETTINGS_KEY, "{not json");
    expect(loadDeviceSettings(s).runtime).toBeNull();
  });
});
