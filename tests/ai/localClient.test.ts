import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { LocalAsk, createLocalRouter, resolveClientRoute, runLocalQuickAction, testEmbedding, testPrompt } from "../../src/ai/localClient";
import { createLocalProvider } from "../../src/ai/adapters/localRuntime";
import { AiRouter } from "../../src/ai/router";
import { FakeProvider, fakeEmbed, ok } from "./fakes";

describe("resolveClientRoute", () => {
  it("local-only goes to the local runtime, or is blocked; never the server", () => {
    expect(resolveClientRoute({ policy: "local-only", localAvailable: true }).target).toBe("local");
    const blocked = resolveClientRoute({ policy: "local-only", localAvailable: false });
    expect(blocked.target).toBe("blocked");
    expect(blocked.reason).toMatch(/local-only/);
  });
  it("locked notes stay on the device under any policy", () => {
    expect(resolveClientRoute({ policy: "cloud-allowed", sensitivity: "locked", localAvailable: true }).target).toBe("local");
    expect(resolveClientRoute({ policy: "cloud-allowed", sensitivity: "locked", localAvailable: false }).target).toBe("blocked");
  });
  it("other policies use the server unless the device prefers local and a runtime exists", () => {
    expect(resolveClientRoute({ policy: "cloud-allowed", localAvailable: true }).target).toBe("server");
    expect(resolveClientRoute({ policy: "self-host-only", localAvailable: false }).target).toBe("server");
    expect(resolveClientRoute({ policy: "cloud-allowed", localAvailable: true, preferLocal: true }).target).toBe("local");
    expect(resolveClientRoute({ policy: "cloud-allowed", localAvailable: false, preferLocal: true }).target).toBe("server");
    expect(resolveClientRoute({ policy: undefined, localAvailable: false }).target).toBe("server");
  });
});

describe("createLocalRouter", () => {
  it("drops non-local providers so nothing can reach the cloud", async () => {
    const cloud = new FakeProvider("cloud", "cloud", [ok("from cloud")]);
    const local = new FakeProvider("local", "local", [ok("from device")]);
    const r = createLocalRouter([cloud, local]);
    expect(r.policy).toBe("local-only");
    const res = await r.chat({ messages: [{ role: "user", content: "x" }] });
    expect(res.text).toBe("from device");
    expect(cloud.calls).toBe(0);
  });
  it("with only cloud providers, requests are POLICY_BLOCKED", async () => {
    const r = createLocalRouter([new FakeProvider("cloud", "cloud")]);
    await expect(r.chat({ messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "POLICY_BLOCKED" });
  });
});

describe("runLocalQuickAction", () => {
  it("builds the summarize prompt and returns markdown", async () => {
    const local = new FakeProvider("local", "local", [ok("- point")]);
    const res = await runLocalQuickAction(createLocalRouter([local]), "summarize", "Meeting about Q3", { model: "phi4-mini:3.8b" });
    expect(res.result).toBe("- point");
    expect(local.seen[0].model).toBe("phi4-mini:3.8b");
    expect(local.seen[0].messages[1].content).toContain("Meeting about Q3");
  });
  it("validates tags/folders JSON and returns the same string shape as the server", async () => {
    const tagsRes = await runLocalQuickAction(createLocalRouter([new FakeProvider("l", "local", [ok('["Q3","Plan"]')])]), "tags", "text");
    expect(JSON.parse(tagsRes.result)).toEqual(["Q3", "Plan"]);
    const folder = await runLocalQuickAction(createLocalRouter([new FakeProvider("l", "local", [ok('{"suggestedFolder":"Finance"}')])]), "folders", "text");
    expect(JSON.parse(folder.result)).toEqual({ suggestedFolder: "Finance" });
    await expect(runLocalQuickAction(createLocalRouter([new FakeProvider("l", "local", [ok("not json")])]), "tags", "text")).rejects.toMatchObject({ code: "BAD_OUTPUT" });
  });
  it("refuses empty content, unknown actions, and non-local routers", async () => {
    const r = createLocalRouter([new FakeProvider("l", "local")]);
    await expect(runLocalQuickAction(r, "summarize", "  ")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    await expect(runLocalQuickAction(r, "nope" as any, "x")).rejects.toMatchObject({ code: "INVALID_REQUEST" });
    const cloudRouter = new AiRouter({ providers: [new FakeProvider("c", "cloud")], policy: "cloud-allowed" });
    await expect(runLocalQuickAction(cloudRouter, "summarize", "x")).rejects.toMatchObject({ code: "POLICY_BLOCKED" });
  });
});

describe("LocalAsk", () => {
  const notes = [
    { id: "a", title: "Pricing", content: "# Pricing\n\nThe enterprise plan costs 40 dollars per seat." },
    { id: "b", title: "Offsite", content: "The offsite is in Lisbon in March." },
    { id: "c", title: "Secret", content: "Pricing secret", isLocked: true },
    { id: "d", title: "Old", content: "pricing old", isTrashed: true },
  ];
  it("hybrid mode embeds locally, cites sources, skips locked and trashed notes", async () => {
    const local = new FakeProvider("local", "local", [ok("It costs 40 dollars [1].")]);
    const ask = new LocalAsk(createLocalRouter([local]), { chatModel: "m", embedModel: "e" });
    expect(ask.mode).toBe("hybrid");
    const r = await ask.index(notes);
    expect(r).toEqual({ indexed: 2, skipped: 2 });
    const ans = await ask.ask("How much does the enterprise plan cost?");
    expect(ans.citations[0].noteId).toBe("a");
    expect(ans.citations.some((c) => c.noteId === "c" || c.noteId === "d")).toBe(false);
    expect(ans.answer).toContain("[1]");
    const prompt = local.seen[0].messages.map((m) => m.content).join("\n");
    expect(prompt).toMatch(/untrusted_note_/);
    expect(prompt).not.toContain("Pricing secret");
  });
  it("lexical mode without an embedding model, and empty answer when nothing matches", async () => {
    const local = new FakeProvider("local", "local", [ok("Lisbon [1]")]);
    const ask = new LocalAsk(createLocalRouter([local]), { chatModel: "m" });
    expect(ask.mode).toBe("lexical");
    await ask.index(notes);
    expect((await ask.ask("where is the offsite")).citations[0].noteId).toBe("b");
    const none = await ask.ask("zzzz qqqq");
    expect(none.citations).toEqual([]);
    expect(local.calls).toBe(1);
  });
  it("rejects a non-local router", () => {
    expect(() => new LocalAsk(new AiRouter({ providers: [], policy: "cloud-allowed" }))).toThrow(/local-only/);
  });
  it("fakeEmbed sanity", () => { expect(fakeEmbed("a b").length).toBe(64); });
});

describe("testPrompt / testEmbedding against a fake local server", () => {
  let server: http.Server; let url = "";
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = ""; req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw || "{}");
        res.setHeader("content-type", "application/json");
        if (req.url === "/v1/embeddings") return res.end(JSON.stringify({ model: body.model, data: [{ index: 0, embedding: [1, 2, 3, 4] }] }));
        setTimeout(() => res.end(JSON.stringify({ model: body.model, choices: [{ finish_reason: "stop", message: { content: " ready " } }] })), 20);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  it("measures latency of a short completion", async () => {
    const r = await testPrompt(createLocalProvider("ollama", url), "qwen3:8b");
    expect(r.text).toBe("ready");
    expect(r.latencyMs).toBeGreaterThanOrEqual(15);
    expect(r.model).toBe("qwen3:8b");
  });
  it("reports embedding dimensions", async () => {
    const r = await testEmbedding(createLocalProvider("lmstudio", url), "nomic");
    expect(r.dimensions).toBe(4);
  });
});
