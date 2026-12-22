// @vitest-environment node
import { describe, it, expect, afterEach } from "vitest";
import { FlowExecutor } from "../../src/flow/executor";
import { MemoryRunStore } from "../../src/flow/stores";
import { MemoryWorkspace, MockAiClient } from "../../src/flow/mock";
import { createToolRegistry, requiresApproval, setIntegrationRunner } from "../../src/flow/tools";
import { emptyFlow, validateFlow } from "../../src/flow/schema";
import { INTEGRATION_TOOL_NAMES, type FlowGraph, type FlowNode, type IntegrationActionRequest } from "../../src/flow/types";
import { createIntegrationRunner } from "../../src/features/integrations/runner";

const send: FlowNode = { id: "s", type: "action", tool: "integration_send_message", args: { connectionId: "conn_abcdefgh1234", text: "Deploy done" }, retry: { maxAttempts: 1, baseDelayMs: 0 } };
// Integration tools are opt-in per flow (least privilege), so these flows allow them explicitly.
const base = emptyFlow("f", "F");
const graph = (patch: Partial<FlowGraph> = {}): FlowGraph => ({
  ...base,
  policy: { ...base.policy, allowedTools: [...base.policy.allowedTools, ...INTEGRATION_TOOL_NAMES] },
  nodes: [{ id: "trigger", type: "trigger", kind: "manual" }, send],
  edges: [{ id: "e", from: "trigger", port: "ok", to: "s" }],
  ...patch,
});

function setup() {
  const calls: Array<{ req: IntegrationActionRequest; key: string }> = [];
  setIntegrationRunner(async (req, key) => { calls.push({ req, key }); return { delivered: true }; });
  const store = new MemoryRunStore();
  const ex = new FlowExecutor({ store, tools: createToolRegistry(), workspace: new MemoryWorkspace([]), ai: new MockAiClient(), now: () => 1_000_000, sleep: async () => {} });
  return { ex, calls, store };
}
afterEach(() => setIntegrationRunner(null));

describe("integration workflow tools", () => {
  it("are registered as high-risk, external, always-approved tools", () => {
    const reg = createToolRegistry();
    for (const n of INTEGRATION_TOOL_NAMES) {
      expect(reg[n].risk).toBe("high");
      expect(reg[n].alwaysRequireApproval).toBe(true);
      expect(reg[n].schema.required).toContain("connectionId");
      expect(requiresApproval(reg[n], false, false)).toBe(true); // even trusted input with the untrusted gate off
    }
    expect(requiresApproval(reg.tag_note, false, true)).toBe(false);
  });

  it("pause for approval even with trusted input, and never call the server before approval", async () => {
    const { ex, calls } = setup();
    const r = await ex.start(graph({ policy: { allowedTools: ["integration_send_message"], requireApprovalForUntrusted: false } }));
    expect(r.status).toBe("paused_approval");
    expect(calls).toHaveLength(0);
    const [p] = await ex.pendingApprovals(r.id);
    const done = await ex.resolveApproval(r.id, p.key, { approved: true, by: "lead@example.com" });
    expect(done.status).toBe("completed");
    expect(calls).toHaveLength(1);
    expect(calls[0].req).toEqual({ connectionId: "conn_abcdefgh1234", action: "send_message", args: { text: "Deploy done" } });
    expect(calls[0].key).toContain(r.id); // executor idempotency key is forwarded
  });

  it("a rejected approval never sends", async () => {
    const { ex, calls } = setup();
    const r = await ex.start(graph());
    const [p] = await ex.pendingApprovals(r.id);
    const done = await ex.resolveApproval(r.id, p.key, { approved: false, by: "x" });
    expect(done.status).toBe("failed");
    expect(calls).toHaveLength(0);
  });

  it("dry runs plan the call without sending", async () => {
    const { ex, calls, store } = setup();
    const r = await ex.start(graph(), { dryRun: true });
    for (const p of await ex.pendingApprovals(r.id)) await ex.resolveApproval(r.id, p.key, { approved: true, by: "x" });
    expect(calls).toHaveLength(0);
    const step = (await store.getSteps(r.id)).find((s) => s.nodeId === "s" && s.status === "completed");
    expect(step?.diffs?.[0].kind).toBe("integration_action");
  });

  it("fails clearly when no runner is installed", async () => {
    const { ex } = setup();
    setIntegrationRunner(null);
    const r = await ex.start(graph());
    const [p] = await ex.pendingApprovals(r.id);
    const done = await ex.resolveApproval(r.id, p.key, { approved: true, by: "x" });
    expect(done.status).toBe("failed");
    expect(done.error).toMatch(/integrations are not available/);
  });

  it("validates as a known tool in a flow", () => {
    expect(validateFlow(graph()).filter((i) => i.severity === "error")).toEqual([]);
  });
});

describe("client runner", () => {
  it("posts to the action endpoint with the idempotency key and maps failures", async () => {
    const seen: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn = async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      if (url.includes("bad")) return new Response(JSON.stringify({ ok: false, error: "GitHub rejected the credentials (401)", code: "unauthorized" }), { status: 400 });
      return new Response(JSON.stringify({ ok: true, result: { number: 7 } }), { status: 200 });
    };
    const run = createIntegrationRunner(fetchFn);
    expect(await run({ connectionId: "conn_abcdefgh1234", action: "create_issue", args: { title: "t" } }, "run1:step")).toEqual({ number: 7 });
    expect(seen[0].url).toBe("/api/integrations/connections/conn_abcdefgh1234/actions/create_issue");
    expect((seen[0].init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("run1:step");
    await expect(run({ connectionId: "conn_badbadbad123", action: "create_issue", args: {} }, "k2345678")).rejects.toMatchObject({ nonRetryable: true });
    await expect(run({ connectionId: "nope", action: "x", args: {} }, "k2345678")).rejects.toThrow(/invalid connectionId/);
  });
});

describe("integration tools are opt-in", () => {
  it("new flows do not allow integration tools until the author adds them", () => {
    const allowed = emptyFlow("x", "X").policy.allowedTools as readonly string[];
    for (const t of INTEGRATION_TOOL_NAMES) expect(allowed).not.toContain(t);
  });
});
