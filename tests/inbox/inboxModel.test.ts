import { describe, it, expect } from "vitest";
import { FlowExecutor } from "../../src/flow/executor";
import { MemoryRunStore } from "../../src/flow/stores";
import { MemoryWorkspace, MockAiClient } from "../../src/flow/mock";
import { createToolRegistry } from "../../src/flow/tools";
import { emptyFlow } from "../../src/flow/schema";
import type { FlowGraph, RunRecord } from "../../src/flow/types";
import {
  collectApprovals, collectMeetingActions, completeReminder, decideApproval, noteHref, readReminders, reminderItems, remindersStorageKey,
  type InboxRunStore, type MeetingSource,
} from "../../src/features/inbox/model";
import type { MeetingDetailView, MeetingSummaryView } from "../../src/features/meetings/types";

const ME = "me@example.com";
const T0 = Date.parse("2026-12-22T10:00:00Z");

const approvalFlow = (assignee?: string, id = "flow_a"): FlowGraph => ({
  ...emptyFlow(id, "Publish review"),
  nodes: [
    { id: "trigger", type: "trigger", kind: "manual" },
    { id: "ap", type: "approval", role: "editor", label: "Approve publish", timeoutMs: 3_600_000, message: "Publish {{ trigger.payload.what }}?", ...(assignee ? { assignee } : {}) },
    { id: "tag", type: "action", tool: "tag_note", args: { id: "n1", tags: ["approved"] } },
  ],
  edges: [{ id: "e1", from: "trigger", port: "ok", to: "ap" }, { id: "e2", from: "ap", port: "ok", to: "tag" }],
  policy: { allowedTools: ["tag_note"], requireApprovalForUntrusted: true },
});

function setup() {
  const store = new MemoryRunStore();
  const ws = new MemoryWorkspace([{ id: "n1", title: "Plan", content: "x", tags: [], folder: "Inbox" }]);
  const clock = { t: T0 };
  const ex = new FlowExecutor({ store, tools: createToolRegistry(), workspace: ws, ai: new MockAiClient(), now: () => clock.t, sleep: async () => undefined });
  return { store, ws, clock, ex, executorFor: () => ex };
}

describe("collectApprovals", () => {
  it("lists waiting approval steps of paused runs, assigned-to-me first", async () => {
    const { store, ex } = setup();
    await ex.start(approvalFlow(), { input: { payload: { what: "A" } }, startedBy: ME });
    await ex.start(approvalFlow(ME), { input: { payload: { what: "B" } }, startedBy: ME });
    await ex.start(approvalFlow(), { input: { payload: { what: "dry" } }, dryRun: true }); // dry runs never wait
    const items = await collectApprovals(store, ME, T0);
    expect(items.map((i) => i.reason)).toEqual(["Publish B?", "Publish A?"]);
    expect(items[0]).toMatchObject({ assignee: ME, canDecide: true, blocked: null, title: "Approve publish", flowName: "Publish review", role: "editor" });
    expect(items[1]).toMatchObject({ assignee: null, canDecide: true });
  });

  it("marks steps assigned to someone else, expired, or on another device as not decidable here", async () => {
    const { store, ex } = setup();
    const other = await ex.start(approvalFlow("ana@example.com"), { input: { payload: { what: "X" } } });
    let items = await collectApprovals(store, ME, T0);
    expect(items[0]).toMatchObject({ canDecide: false, blocked: "assigned_elsewhere" });
    items = await collectApprovals(store, "ANA@example.com", T0 + 3_600_001);
    expect(items[0]).toMatchObject({ canDecide: false, blocked: "expired", expired: true });
    const remoteOnly: InboxRunStore = { listRuns: () => store.listRuns(), getSteps: (id) => store.getSteps(id), listLocalRuns: async () => [] as RunRecord[] };
    items = await collectApprovals(remoteOnly, "ana@example.com", T0);
    expect(items[0]).toMatchObject({ runId: other.id, canDecide: false, blocked: "other_device" });
  });

  it("skips runs whose steps cannot be read", async () => {
    const { store, ex } = setup();
    await ex.start(approvalFlow(), { input: { payload: { what: "A" } } });
    const broken: InboxRunStore = { listRuns: () => store.listRuns(), getSteps: async () => { throw new Error("offline"); } };
    expect(await collectApprovals(broken, ME, T0)).toEqual([]);
  });
});

describe("decideApproval", () => {
  it("approves through the executor and the run continues", async () => {
    const { store, ws, ex, executorFor } = setup();
    const run = await ex.start(approvalFlow(), { input: { payload: { what: "A" } } });
    const [item] = await collectApprovals(store, ME, T0);
    const done = await decideApproval(executorFor, item, { approved: true, by: ME, comment: "  ok  " });
    expect(done.status).toBe("completed");
    expect(ws.notes.get("n1")!.tags).toContain("approved");
    const gate = (await store.getSteps(run.id)).find((s) => s.key === item.stepKey)!;
    expect(gate.approval).toMatchObject({ decidedBy: ME, comment: "ok" });
    expect(await collectApprovals(store, ME, T0)).toEqual([]);
  });

  it("rejects without an error path: the run fails, nothing is written", async () => {
    const { store, ws, executorFor, ex } = setup();
    await ex.start(approvalFlow(), { input: { payload: { what: "A" } } });
    const [item] = await collectApprovals(store, ME, T0);
    const done = await decideApproval(executorFor, item, { approved: false, by: ME });
    expect(done.status).toBe("failed");
    expect(ws.notes.get("n1")!.tags).not.toContain("approved");
  });

  it("refuses steps assigned elsewhere or on another device, and the executor double-checks the assignee", async () => {
    const { store, ex, executorFor } = setup();
    await ex.start(approvalFlow("ana@example.com"), { input: { payload: { what: "A" } } });
    const [item] = await collectApprovals(store, ME, T0);
    await expect(decideApproval(executorFor, item, { approved: true, by: ME })).rejects.toThrow(/Only ana@example.com/);
    await expect(decideApproval(executorFor, { ...item, blocked: "other_device", canDecide: false }, { approved: true, by: ME })).rejects.toThrow(/another device/);
    // Even if the UI state were stale, the executor enforces the assignee.
    await expect(decideApproval(executorFor, { ...item, blocked: null, canDecide: true }, { approved: true, by: ME })).rejects.toThrow(/only ana@example.com/);
  });

  it("closes an expired step as a timed-out rejection instead of approving it", async () => {
    const { store, ws, ex, clock, executorFor } = setup();
    const run = await ex.start(approvalFlow(), { input: { payload: { what: "A" } } });
    clock.t = T0 + 3_600_001;
    const [item] = await collectApprovals(store, ME, clock.t);
    expect(item.blocked).toBe("expired");
    const done = await decideApproval(executorFor, item, { approved: true, by: ME });
    expect(done.status).toBe("failed");
    expect(ws.notes.get("n1")!.tags).not.toContain("approved");
    expect((await store.getSteps(run.id)).find((s) => s.key === item.stepKey)!.approval).toMatchObject({ decidedBy: "system", comment: "timed out" });
  });

  it("a decision is recorded once: a second decision on the same step fails", async () => {
    const { store, ex, executorFor } = setup();
    await ex.start(approvalFlow(), { input: { payload: { what: "A" } } });
    const [item] = await collectApprovals(store, ME, T0);
    await decideApproval(executorFor, item, { approved: true, by: ME });
    await expect(decideApproval(executorFor, item, { approved: false, by: ME })).rejects.toThrow(/no pending approval/);
  });
});

class FakeStorage {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

describe("reminders", () => {
  const today = new Date(2026, 11, 22, 15, 0).getTime();
  const list = [
    { id: "r1", workspaceId: "w", text: "Old", date: "2026-12-20", completed: false, noteId: "n1" },
    { id: "r2", workspaceId: "w", text: "Today", date: "2026-12-22", completed: false },
    { id: "r3", workspaceId: "w", text: "Later", date: "2026-12-30", completed: false },
    { id: "r4", workspaceId: "w", text: "Done", date: "2026-12-01", completed: true },
  ];
  it("lists due reminders, oldest first, flagging overdue", () => {
    const items = reminderItems(list, today);
    expect(items.map((r) => [r.id, r.overdue])).toEqual([["r1", true], ["r2", false]]);
  });
  it("reads tolerant of bad storage and marks one done in place", () => {
    const s = new FakeStorage();
    expect(readReminders(s, ME)).toEqual([]);
    s.setItem(remindersStorageKey(ME), "{not json");
    expect(readReminders(s, ME)).toEqual([]);
    s.setItem(remindersStorageKey(ME), JSON.stringify([...list, null, { id: 5 }]));
    expect(readReminders(s, ME)).toHaveLength(4);
    completeReminder(s, ME, "r1");
    const saved = JSON.parse(s.getItem(remindersStorageKey(ME))!);
    expect(saved.find((r: { id: string }) => r.id === "r1").completed).toBe(true);
    expect(reminderItems(readReminders(s, ME), today).map((r) => r.id)).toEqual(["r2"]);
  });
});

describe("meeting action items", () => {
  const summary = (id: string, updatedAt: string, hasNote = true): MeetingSummaryView => ({
    id, title: `Meeting ${id}`, status: "ended", createdAt: updatedAt, updatedAt, durationMs: 1, systemAudio: false, keepAudio: false,
    chunks: { total: 1, pending: 0, transcribed: 1, failed: 0 }, hasNote,
  });
  const detail = (s: MeetingSummaryView, items: string[]): MeetingDetailView => ({
    ...s, consent: { confirmedAt: s.createdAt, systemAudio: false }, segments: [], failures: [],
    note: {
      title: `Notes ${s.id}`, markdown: "", summary: null, decisions: [], generatedAt: s.updatedAt, droppedUncited: 0,
      ai: { status: "generated", message: "" },
      actionItems: items.map((text) => ({ text, owner: "Ana", due: null, citations: [] })),
    },
  });
  it("collects items from recent meetings with notes, newest first", async () => {
    const list = [summary("a", "2026-12-21T10:00:00Z"), summary("b", "2026-12-01T10:00:00Z"), summary("c", "2026-12-20T10:00:00Z", false), summary("d", "2026-12-22T09:00:00Z")];
    const gets: string[] = [];
    const src: MeetingSource = {
      list: async () => list,
      get: async (id) => { gets.push(id); if (id === "d") throw new Error("gone"); return detail(list.find((m) => m.id === id)!, [`do ${id}`]); },
    };
    const items = await collectMeetingActions(src, { now: T0, sinceDays: 14 });
    expect(gets).toEqual(["d", "a"]); // old meeting and the one without a note are not fetched
    expect(items).toEqual([expect.objectContaining({ key: "a:0", text: "do a", owner: "Ana", meetingTitle: "Notes a" })]);
  });
});

describe("noteHref", () => {
  it("builds the workspace URL of a local note, null when unknown or trashed", () => {
    const notes = [{ id: "n 1", workspaceId: "ws-1" }, { id: "n2", workspaceId: "ws-1", isTrashed: true }, { id: "n3" }];
    expect(noteHref(notes, "n 1")).toBe("/w/ws-1/note/n%201?f_id=all");
    expect(noteHref(notes, "n2")).toBeNull();
    expect(noteHref(notes, "n3")).toBeNull();
    expect(noteHref(notes, "zz")).toBeNull();
  });
});
