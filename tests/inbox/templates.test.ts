import { describe, it, expect } from "vitest";
import { FlowExecutor } from "../../src/flow/executor";
import { MemoryRunStore } from "../../src/flow/stores";
import { MemoryWorkspace, MockAiClient } from "../../src/flow/mock";
import { createToolRegistry } from "../../src/flow/tools";
import { validateFlow } from "../../src/flow/schema";
import { FLOW_TEMPLATES, cloneTemplateFlow } from "../../src/flow/templates";
import type { NoteRef } from "../../src/flow/types";

function setup(notes: NoteRef[]) {
  const ws = new MemoryWorkspace(notes);
  const store = new MemoryRunStore();
  const clock = { t: Date.parse("2026-12-21T09:00:00Z") };
  const ex = new FlowExecutor({ store, tools: createToolRegistry(), workspace: ws, ai: new MockAiClient(), now: () => clock.t, sleep: async () => undefined });
  return { ex, ws, store, clock };
}
const waiting = async (store: MemoryRunStore, runId: string) => (await store.getSteps(runId)).filter((s) => s.status === "waiting");

describe("new workflow templates", () => {
  it("are valid and use only existing node and tool types", () => {
    for (const id of ["tpl_doc_review", "tpl_decision_log", "tpl_knowledge_verification"]) {
      const t = FLOW_TEMPLATES.find((x) => x.id === id);
      expect(t, id).toBeTruthy();
      expect(validateFlow(t!.flow).filter((i) => i.severity === "error"), id).toEqual([]);
    }
  });
});

describe("Doc review and approval", () => {
  const doc: NoteRef = { id: "d1", title: "Pricing policy", content: "Draft\nReviewer: Ana@Example.com\nBody", tags: ["review-requested"], folder: "Policies", updatedAt: "2026-12-20T10:00:00Z" };

  it("assigns the approval to the reviewer named in the note, and only they can decide", async () => {
    const { ex, ws, store } = setup([doc]);
    const run = await ex.start(cloneTemplateFlow("tpl_doc_review", "f1"), { input: { note: doc } });
    expect(run.status).toBe("paused_approval");
    expect(ws.notes.get("d1")!.tags).toContain("in-review");
    const [gate] = await waiting(store, run.id);
    expect(gate.approval?.assignee).toBe("ana@example.com");
    await expect(ex.resolveApproval(run.id, gate.key, { approved: true, by: "mallory@example.com" })).rejects.toThrow(/only ana@example.com/);
    const done = await ex.resolveApproval(run.id, gate.key, { approved: true, by: "ANA@example.com", comment: "LGTM" });
    expect(done.status).toBe("completed");
    expect(ws.notes.get("d1")!.tags).toContain("approved");
    const snap = [...ws.notes.values()].find((n) => n.title === "Approved: Pricing policy")!;
    expect(snap.folder).toBe("Approvals");
    expect(snap.content).toContain("Approved by: ANA@example.com");
    expect(snap.content).toContain("Comment: LGTM");
    expect(snap.content).toContain("[[Pricing policy]]");
    expect(snap.content).toContain("Reviewer: Ana@Example.com"); // snapshot of the approved content
  });

  it("on reject tags changes-requested and leaves a reminder with the comment", async () => {
    const { ex, ws, store } = setup([doc]);
    const run = await ex.start(cloneTemplateFlow("tpl_doc_review", "f1"), { input: { note: doc } });
    const [gate] = await waiting(store, run.id);
    const done = await ex.resolveApproval(run.id, gate.key, { approved: false, by: "ana@example.com", comment: "Fix section 2" });
    expect(done.status).toBe("completed");
    expect(ws.notes.get("d1")!.tags).toContain("changes-requested");
    expect(ws.notes.get("d1")!.tags).not.toContain("approved");
    expect(ws.reminders).toHaveLength(1);
    expect(ws.reminders[0].text).toContain("Fix section 2");
    expect(ws.reminders[0].noteId).toBe("d1");
  });

  it("is unassigned (role only) when the note names no reviewer", async () => {
    const plain = { ...doc, content: "No reviewer line" };
    const { ex, store } = setup([plain]);
    const run = await ex.start(cloneTemplateFlow("tpl_doc_review", "f1"), { input: { note: plain } });
    const [gate] = await waiting(store, run.id);
    expect(gate.approval?.assignee).toBeUndefined();
    expect((await ex.resolveApproval(run.id, gate.key, { approved: true, by: "anyone@example.com" })).status).toBe("completed");
  });
});

describe("Decision log", () => {
  const decision: NoteRef = { id: "x1", title: "Adopt Postgres", content: "We decided.", tags: ["decision"], folder: "Eng", updatedAt: "2026-12-18T08:00:00Z" };

  it("creates the log on first use with a dated link", async () => {
    const { ex, ws } = setup([decision]);
    const run = await ex.start(cloneTemplateFlow("tpl_decision_log", "f2"), { input: { note: decision } });
    expect(run.status).toBe("completed");
    const log = [...ws.notes.values()].find((n) => n.tags.includes("decision-log"))!;
    expect(log.title).toBe("Decision log");
    expect(log.content).toContain("- 2026-12-18: [[Adopt Postgres]]");
    expect(ws.notes.get("x1")!.tags).toContain("decision-logged");
  });

  it("appends to the existing log after approval (text comes from note content)", async () => {
    const log: NoteRef = { id: "log", title: "Decision log", content: "# Decision log\n", tags: ["decision-log"], folder: "Decisions" };
    const { ex, ws, store } = setup([decision, log]);
    const run = await ex.start(cloneTemplateFlow("tpl_decision_log", "f2"), { input: { note: decision } });
    expect(run.status).toBe("paused_approval");
    const [gate] = await waiting(store, run.id);
    const done = await ex.resolveApproval(run.id, gate.key, { approved: true, by: "me@example.com" });
    expect(done.status).toBe("completed");
    expect(ws.notes.get("log")!.content).toBe("# Decision log\n\n- 2026-12-18: [[Adopt Postgres]]");
  });
});

describe("Knowledge verification", () => {
  const stale: NoteRef = { id: "k1", title: "VPN setup", content: "Owner: raj@example.com\nReview by: 2026-11-30\nSteps...", tags: [], folder: "IT" };
  const fresh: NoteRef = { id: "k2", title: "Laptop policy", content: "Owner: ana@example.com\nReview by: 2027-03-01", tags: [], folder: "IT" };
  const noOwner: NoteRef = { id: "k3", title: "Old review notes", content: "Review by: 2020-01-01", tags: [], folder: "IT" };
  const badDate: NoteRef = { id: "k4", title: "Review soon", content: "Owner: x@example.com\nReview by: next month", tags: [], folder: "IT" };

  it("asks approval only for overdue notes with an owner, then reminds", async () => {
    const { ex, ws, store } = setup([stale, fresh, noOwner, badDate]);
    const run = await ex.start(cloneTemplateFlow("tpl_knowledge_verification", "f3"), { input: { payload: { scheduledFor: "2026-12-21T09:00:00.000Z" } } });
    expect(run.status).toBe("paused_approval");
    const gates = await waiting(store, run.id);
    expect(gates).toHaveLength(1);
    expect(gates[0].approval?.reason).toContain("VPN setup");
    expect(gates[0].approval?.reason).toContain("raj@example.com");
    const done = await ex.resolveApproval(run.id, gates[0].key, { approved: true, by: "me@example.com" });
    expect(done.status).toBe("completed");
    expect(ws.reminders).toHaveLength(1);
    expect(ws.reminders[0]).toMatchObject({ noteId: "k1", date: "2026-12-21T09:00:00.000Z" });
    expect(ws.reminders[0].text).toContain("owner: raj@example.com");
  });

  it("a rejection skips that note without failing the run", async () => {
    const { ex, ws, store } = setup([stale]);
    const run = await ex.start(cloneTemplateFlow("tpl_knowledge_verification", "f3"), { input: { payload: { scheduledFor: "2026-12-21T09:00:00.000Z" } } });
    const [gate] = await waiting(store, run.id);
    const done = await ex.resolveApproval(run.id, gate.key, { approved: false, by: "me@example.com" });
    expect(done.status).toBe("completed");
    expect(ws.reminders).toHaveLength(0);
  });

  it("does nothing without a reference date (manual run with no asOf)", async () => {
    const { ex, ws } = setup([stale]);
    const run = await ex.start(cloneTemplateFlow("tpl_knowledge_verification", "f3"));
    expect(run.status).toBe("completed");
    expect(ws.reminders).toHaveLength(0);
  });
});
