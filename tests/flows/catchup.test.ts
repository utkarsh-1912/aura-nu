import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { TriggerEngine, type TriggerFlow } from "../../src/features/flows/triggers";
import { emptyFlow } from "../../src/flow/schema";
import { createFlowRuntime } from "../../src/features/flows/services";
import { FlowLibrary } from "../../src/features/flows/flowLibrary";
import { MemoryRunStore } from "../../src/flow/stores";
import { MockAiClient } from "../../src/flow/mock";

const flow = (id: string, config: Record<string, string>, enabled = true): TriggerFlow => {
  const g = emptyFlow(id, id);
  g.nodes[0] = { id: "trigger", type: "trigger", kind: "schedule", config };
  return { id, enabled, graph: g };
};
const HOUR = 3_600_000;

let runs: any[];
let fires: Record<string, number>;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(2030, 0, 1, 8, 0, 0)); runs = []; fires = {}; });
afterEach(() => vi.useRealTimers());

const mk = (extra: any = {}) => new TriggerEngine({
  startRun: async (f, input, meta) => { runs.push({ flow: f.id, payload: input.payload, meta }); },
  lastScheduleFire: (id) => fires[id],
  onScheduleFire: (id, at) => { fires[id] = at; },
  ...extra,
});

describe("schedule catch-up", () => {
  it("first open only records a baseline", async () => {
    const e = mk();
    e.setFlows([flow("a", { every: "1h" })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([]);
    expect(fires.a).toBe(Date.now());
    e.dispose();
  });

  it("runs ONE caught-up run for many missed occurrences, once per open", async () => {
    fires.a = Date.now() - 5.5 * HOUR;
    const logs: any[] = [];
    const e = mk({ onLog: (l: any) => logs.push(l) });
    e.setFlows([flow("a", { every: "1h" })]);
    e.setFlows([flow("a", { every: "1h" })]); // library change: no second catch-up
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toHaveLength(1);
    expect(runs[0].payload).toMatchObject({ catchUp: true, missed: 5 });
    expect(runs[0].meta).toMatchObject({ trigger: "schedule", catchUp: true, missed: 5 });
    expect(logs.some((l) => l.kind === "caught_up")).toBe(true);
    // the regular schedule continues afterwards
    await vi.advanceTimersByTimeAsync(HOUR + 1000);
    expect(runs).toHaveLength(2);
    expect(runs[1].payload.catchUp).toBeUndefined();
    e.dispose();
  });

  it("nothing missed, disabled or killed => no catch-up", async () => {
    fires = { a: Date.now() - 10 * 60_000, b: Date.now() - 5 * HOUR };
    const e = mk();
    e.setFlows([flow("a", { every: "1h" }), flow("b", { every: "1h" }, false)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([]);
    const k = mk();
    k.setKillSwitch(true);
    k.setFlows([flow("b", { every: "1h" })]);
    await vi.advanceTimersByTimeAsync(0);
    expect(runs).toEqual([]);
    e.dispose(); k.dispose();
  });

  it("every fire that is not executed is reported through onSkip", async () => {
    const skipped: any[] = [];
    const e = mk({ maxRunsPerMinute: 1, onSkip: (f: TriggerFlow, s: any) => skipped.push({ flow: f.id, ...s }) });
    const f = flow("m", { every: "1h" });
    await e.runManual(f);
    await e.runManual(f);
    e.setKillSwitch(true);
    await e.runManual(f);
    expect(runs).toHaveLength(1);
    expect(skipped.map((s) => s.reason)).toEqual(["rate limit", "kill switch"]);
    e.dispose();
  });
});

describe("runtime run-history records", () => {
  const mkStorage = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  it("recordSkipped writes a terminal record; start() keeps trigger info", async () => {
    vi.useRealTimers();
    const storage = mkStorage();
    const store = new MemoryRunStore();
    const rt = createFlowRuntime({ email: "u@x.io", storage, library: new FlowLibrary(storage, "u@x.io"), ai: new MockAiClient(), store, binding: { getNotes: () => [], updateNotes: () => undefined } });
    const g = emptyFlow("f", "F");
    await rt.recordSkipped(g, { trigger: { kind: "schedule" }, reason: "rate limit", input: { payload: {} } });
    const r = await rt.start(g, { payload: { catchUp: true } }, { trigger: { kind: "schedule", catchUp: true, missed: 3 } });
    const all = await store.listRuns("f");
    expect(all).toHaveLength(2);
    expect(all.find((x) => x.trigger?.skipped)).toMatchObject({ status: "cancelled", error: "Not run: rate limit" });
    expect(r.trigger).toEqual({ kind: "schedule", catchUp: true, missed: 3 });
  });
});
