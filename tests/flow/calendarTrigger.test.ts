import { describe, it, expect, vi, beforeEach } from "vitest";
import { TriggerEngine, calendarFireKey, calendarTriggerConfig, type TriggerFlow } from "../../src/features/flows/triggers";
import { createCalendarFireLedger, createCalendarPump } from "../../src/features/flows/calendarTriggers";
import { validateFlow } from "../../src/flow/schema";
import type { FlowGraph } from "../../src/flow/types";
import type { CalendarEvent, UpcomingCalendar } from "../../src/features/integrations/types";

const T0 = Date.parse("2026-12-22T09:00:00Z");
const graph = (config: Record<string, string> = {}, kind = "calendar.event_starting"): FlowGraph => ({
  id: "f1", name: "Prep", version: 1,
  nodes: [{ id: "trigger", type: "trigger", kind: kind as any, config }, { id: "a", type: "action", tool: "create_note", args: { title: "{{ trigger.payload.event.title }}", content: "x" } }],
  edges: [{ from: "trigger", to: "a" }],
  policy: { allowedTools: ["create_note"], budget: { maxSteps: 10, maxTokens: 1000, maxCostUsd: 1, maxDurationMs: 60_000 }, requireApprovalForUntrusted: true },
} as unknown as FlowGraph);
const ev = (id: string, startIso: string, extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: `conn_a:${id}`, providerEventId: id, connectionId: "conn_a", connectorId: "google_calendar", title: `Meeting ${id}`,
  start: startIso, end: new Date(Date.parse(startIso) + 30 * 60_000).toISOString(), allDay: false, attendees: [], organizer: null,
  conferenceUrl: null, location: null, htmlLink: null, ...extra,
});

function setup(flows: TriggerFlow[], extra: Record<string, unknown> = {}) {
  let now = T0;
  const timers: { fn: () => void; at: number; id: number }[] = [];
  let seq = 0;
  const runs: { flow: string; payload: any; trigger: string }[] = [];
  const fired = new Set<string>();
  const engine = new TriggerEngine({
    startRun: async (f, input, meta) => { runs.push({ flow: f.id, payload: input.payload, trigger: meta.trigger }); },
    now: () => now,
    setTimer: (fn, ms) => { const t = { fn, at: now + ms, id: ++seq }; timers.push(t); return t.id; },
    clearTimer: (h) => { const i = timers.findIndex((t) => t.id === h); if (i >= 0) timers.splice(i, 1); },
    calendarFired: (k) => fired.has(k), onCalendarFire: (k) => { fired.add(k); },
    ...extra,
  });
  engine.setFlows(flows);
  const advance = async (ms: number) => {
    const target = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > target) break;
      timers.shift();
      now = t.at;
      t.fn();
      await Promise.resolve();
    }
    now = target;
    await new Promise((r) => setTimeout(r, 0));
  };
  return { engine, runs, fired, advance, flush: () => new Promise((r) => setTimeout(r, 0)) };
}

describe("calendar.event_starting trigger", () => {
  let flow: TriggerFlow;
  beforeEach(() => { flow = { id: "f1", enabled: true, graph: graph({ minutesBefore: "10" }) }; });

  it("fires N minutes before start with the event in the payload, once per event", async () => {
    const h = setup([flow]);
    h.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:30:00Z")]);
    await h.flush();
    expect(h.runs).toHaveLength(0);
    await h.advance(19 * 60_000);
    expect(h.runs).toHaveLength(0);
    await h.advance(60_000 + 1000);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({ trigger: "calendar.event_starting", payload: { minutesBefore: 10, startsInMinutes: 10, event: { id: "conn_a:e1", title: "Meeting e1" } } });
    // The next poll delivers the same event: no second run.
    h.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:30:00Z")]);
    await h.advance(5 * 60_000);
    expect(h.runs).toHaveLength(1);
  });

  it("fires at once when the window is already open, but not long after the start", async () => {
    const h = setup([flow]);
    h.engine.ingestCalendarEvents([ev("soon", "2026-12-22T09:05:00Z"), ev("started", "2026-12-22T08:55:00Z"), ev("old", "2026-12-22T08:00:00Z")]);
    await h.flush();
    expect(h.runs.map((r) => r.payload.event.providerEventId).sort()).toEqual(["soon", "started"]);
  });

  it("persisted ledger survives a new engine (reload) and a rescheduled event fires again", async () => {
    const h = setup([flow]);
    h.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:05:00Z")]);
    await h.flush();
    expect(h.runs).toHaveLength(1);
    const h2 = setup([flow], { calendarFired: (k: string) => h.fired.has(k) });
    h2.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:05:00Z")]);
    await h2.flush();
    expect(h2.runs).toHaveLength(0);
    h2.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:08:00Z")]);
    await h2.flush();
    expect(h2.runs).toHaveLength(1);
  });

  it("filters by title, connection and all-day; disabled flows and the kill switch never fire", async () => {
    const titled = { id: "f2", enabled: true, graph: { ...graph({ titleContains: "standup", connectionId: "conn_a" }), id: "f2" } };
    const off = { id: "f3", enabled: false, graph: { ...graph(), id: "f3" } };
    const h = setup([titled, off]);
    h.engine.ingestCalendarEvents([
      ev("x", "2026-12-22T09:02:00Z", { title: "Daily Standup" }),
      ev("y", "2026-12-22T09:02:00Z", { title: "Standup", connectionId: "conn_b", id: "conn_b:y" }),
      ev("z", "2026-12-22", { title: "Standup day", allDay: true, end: "2026-12-23" }),
      ev("w", "2026-12-22T09:02:00Z", { title: "Lunch" }),
    ]);
    await h.flush();
    expect(h.runs.map((r) => `${r.flow}:${r.payload.event.providerEventId}`)).toEqual(["f2:x"]);

    const k = setup([flow]);
    k.engine.setKillSwitch(true);
    k.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:05:00Z")]);
    await k.advance(10 * 60_000);
    expect(k.runs).toHaveLength(0);
  });

  it("re-arms when flows change and reports whether calendar flows exist", async () => {
    const h = setup([]);
    expect(h.engine.hasCalendarFlows()).toBe(false);
    h.engine.ingestCalendarEvents([ev("e1", "2026-12-22T09:03:00Z")]);
    await h.flush();
    expect(h.runs).toHaveLength(0);
    h.engine.setFlows([flow]);
    expect(h.engine.hasCalendarFlows()).toBe(true);
    await h.flush();
    expect(h.runs).toHaveLength(1);
  });

  it("config defaults and fire keys", () => {
    expect(calendarTriggerConfig(undefined)).toEqual({ minutesBefore: 5, titleContains: "", connectionId: "", includeAllDay: false });
    expect(calendarTriggerConfig({ minutesBefore: "999" }).minutesBefore).toBe(240);
    expect(calendarTriggerConfig({ minutesBefore: "abc" }).minutesBefore).toBe(5);
    expect(calendarFireKey("f", { id: "c:e", start: "s" })).toBe("f|c:e|s");
  });
});

describe("schema", () => {
  it("accepts the trigger kind and checks minutesBefore", () => {
    // Only the trigger node matters here (the fixture graph omits unrelated required fields).
    const triggerErrors = (g: FlowGraph) => validateFlow(g).filter((i) => i.severity === "error" && i.path.startsWith("nodes[0]"));
    expect(triggerErrors(graph({ minutesBefore: "15" }))).toEqual([]);
    const bad = triggerErrors(graph({ minutesBefore: "-3" }));
    expect(bad.map((i) => i.path)).toContain("nodes[0].config.minutesBefore");
    expect(validateFlow(graph({}, "calendar.unknown")).some((i) => i.code === "trigger_kind")).toBe(true);
  });
});

describe("host pump and ledger", () => {
  const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
  it("ledger persists keys and prunes old ones", () => {
    let now = T0;
    const s = mem();
    const l = createCalendarFireLedger(s, "a@x.com", () => now);
    l.add("k1", now);
    expect(createCalendarFireLedger(s, "a@x.com").has("k1")).toBe(true);
    expect(createCalendarFireLedger(s, "b@x.com").has("k1")).toBe(false);
    now += 4 * 86_400_000;
    l.add("k2", now);
    expect(l.has("k1")).toBe(false);
    expect(l.has("k2")).toBe(true);
  });
  it("pump delivers ok/partial events, clears when disconnected, keeps the last events on error", async () => {
    const answers: Partial<UpcomingCalendar>[] = [
      { status: "ok", events: [ev("e1", "2026-12-22T10:00:00Z")] },
      { status: "error", events: [] },
      { status: "not_connected", events: [] },
    ];
    const got: CalendarEvent[][] = [];
    const api = { upcomingCalendar: vi.fn(async () => answers.shift() as UpcomingCalendar) };
    const poll = createCalendarPump({ api, onEvents: (e) => got.push(e) });
    expect(await poll()).toBe(1);
    expect(await poll()).toBe(0);
    await poll();
    expect(got.map((g) => g.length)).toEqual([1, 0]);
    expect(api.upcomingCalendar).toHaveBeenCalledWith(6);
  });
});
