import { describe, it, expect } from "vitest";
import { FlowExecutor, approvalAssignee } from "../../src/flow/executor";
import { MemoryRunStore } from "../../src/flow/stores";
import { MemoryWorkspace, MockAiClient } from "../../src/flow/mock";
import { createToolRegistry } from "../../src/flow/tools";
import { emptyFlow, validateFlow } from "../../src/flow/schema";
import type { ApprovalNode, FlowGraph } from "../../src/flow/types";

const graph = (approval: Partial<ApprovalNode>): FlowGraph => ({
  ...emptyFlow("f", "F"),
  nodes: [
    { id: "trigger", type: "trigger", kind: "manual" },
    { id: "ap", type: "approval", role: "editor", timeoutMs: 60_000, ...approval } as ApprovalNode,
  ],
  edges: [{ id: "e1", from: "trigger", port: "ok", to: "ap" }],
});

function setup() {
  const store = new MemoryRunStore();
  const clock = { t: 1_000_000 };
  const ex = new FlowExecutor({ store, tools: createToolRegistry(), workspace: new MemoryWorkspace([]), ai: new MockAiClient(), now: () => clock.t, sleep: async () => undefined });
  return { ex, store, clock };
}

describe("approval assignee", () => {
  it("renders and normalises the assignee; non-emails leave the step unassigned", () => {
    const node = (assignee?: string) => ({ id: "a", type: "approval", role: "r", timeoutMs: 1000, assignee }) as ApprovalNode;
    expect(approvalAssignee(node("{{ trigger.payload.who }}"), { trigger: { payload: { who: " Ana@Example.COM " } } })).toBe("ana@example.com");
    expect(approvalAssignee(node("not an email"), {})).toBeUndefined();
    expect(approvalAssignee(node(""), {})).toBeUndefined();
    expect(approvalAssignee(node(undefined), {})).toBeUndefined();
    expect(approvalAssignee(node("{{ trigger.payload.missing }}"), { trigger: { payload: {} } })).toBeUndefined();
  });

  it("schema checks the assignee template", () => {
    expect(validateFlow(graph({ assignee: "{{ trigger.payload.who }}" })).filter((i) => i.severity === "error")).toEqual([]);
    expect(validateFlow(graph({ assignee: "{{ ((( }}" })).some((i) => i.path.endsWith(".assignee"))).toBe(true);
  });

  it("records the assignee on the waiting step and enforces it on decision", async () => {
    const { ex, store } = setup();
    const run = await ex.start(graph({ assignee: "{{ trigger.payload.who }}" }), { input: { payload: { who: "Ana@example.com" } } });
    const [step] = (await store.getSteps(run.id)).filter((s) => s.status === "waiting");
    expect(step.approval?.assignee).toBe("ana@example.com");
    await expect(ex.resolveApproval(run.id, step.key, { approved: true, by: "bob@example.com" })).rejects.toThrow(/only ana@example.com/);
    // the rejected attempt changed nothing
    expect((await store.getSteps(run.id)).find((s) => s.key === step.key)?.status).toBe("waiting");
    const done = await ex.resolveApproval(run.id, step.key, { approved: true, by: "ana@example.com" });
    expect(done.status).toBe("completed");
    const out = (await store.getSteps(run.id)).find((s) => s.key === "ap")?.output as Record<string, unknown>;
    expect(out).toMatchObject({ approved: true, decidedBy: "ana@example.com", assignee: "ana@example.com" });
    expect(typeof out.decidedAt).toBe("string");
  });

  it("without an assignee anyone may decide (previous behaviour)", async () => {
    const { ex, store } = setup();
    const run = await ex.start(graph({}));
    const [step] = (await store.getSteps(run.id)).filter((s) => s.status === "waiting");
    expect(step.approval?.assignee).toBeUndefined();
    expect((await ex.resolveApproval(run.id, step.key, { approved: false, by: "x" })).status).toBe("failed");
  });
});
