/**
 * Trigger runtime (pure core). Turns note diffs + schedules into flow runs while the app is open.
 * Features: per-flow enable, debounce, per-flow serialization, loop protection (self writes and
 * chain depth), rate limit, global kill switch. Timers are injectable so tests use fake timers.
 */
import type { FlowGraph, NoteRef, TriggerKind } from "../../flow/types";
import type { CalendarEvent } from "../integrations/types";

export interface TriggerFlow { id: string; enabled: boolean; graph: FlowGraph }
export interface RunMeta { trigger: TriggerKind; chain: string[]; catchUp?: boolean; missed?: number }
export type StartRun = (flow: TriggerFlow, input: { note?: NoteRef; payload: Record<string, unknown> }, meta: RunMeta) => Promise<unknown>;

export type NoteEventType = "note.created" | "note.updated" | "note.tagged" | "folder.changed";
export interface NoteEvent { type: NoteEventType; note: NoteRef; addedTags?: string[]; fromFolder?: string }

export interface TriggerLogEntry { flowId: string; kind: "started" | "skipped" | "error" | "finished" | "caught_up"; reason?: string; trigger?: TriggerKind }
/** A trigger fired but no run was started (rate limit, queue, kill switch, loop protection). */
export interface SkippedFire { trigger: TriggerKind; reason: string; input: { note?: NoteRef; payload: Record<string, unknown> } }

export interface TriggerOptions {
  startRun: StartRun;
  debounceMs?: number;
  selfWriteWindowMs?: number;
  maxChain?: number;
  maxRunsPerMinute?: number;
  maxQueue?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  onLog?: (e: TriggerLogEntry) => void;
  /** Called for every fire that did not start a run, so hosts can record it in run history. */
  onSkip?: (flow: TriggerFlow, e: SkippedFire) => void;
  /** Last time a schedule fired for this flow (persisted by the host). Enables catch-up on open. */
  lastScheduleFire?: (flowId: string) => number | undefined;
  onScheduleFire?: (flowId: string, at: number) => void;
  /** Upper bound when counting missed occurrences (only one catch-up run is started regardless). */
  maxMissedCount?: number;
  /** calendar.event_starting: whether this fire key already ran (persisted by the host, survives reloads). */
  calendarFired?: (key: string) => boolean;
  onCalendarFire?: (key: string, at: number) => void;
  /** calendar.event_starting still fires this long after the event started (app opened late). Default 10 min. */
  calendarLateMs?: number;
}

// ── calendar.event_starting ───────────────────────────────────────────────

export interface CalendarTriggerConfig { minutesBefore: number; titleContains: string; connectionId: string; includeAllDay: boolean }

/** config.minutesBefore (0..240, default 5), titleContains (case-insensitive), connectionId, includeAllDay ("true"). */
export function calendarTriggerConfig(config: Record<string, string> | undefined): CalendarTriggerConfig {
  const raw = config?.minutesBefore?.trim();
  const n = raw && /^\d{1,3}$/.test(raw) ? Number(raw) : 5;
  return {
    minutesBefore: Math.min(240, n),
    titleContains: (config?.titleContains ?? "").trim().toLowerCase(),
    connectionId: (config?.connectionId ?? "").trim(),
    includeAllDay: config?.includeAllDay === "true",
  };
}
export const calendarEventStartMs = (e: Pick<CalendarEvent, "start" | "allDay">) => Date.parse(e.allDay ? `${e.start}T00:00:00` : e.start);
/** De-duplication key: one run per flow per event occurrence (a rescheduled event fires again). */
export const calendarFireKey = (flowId: string, e: Pick<CalendarEvent, "id" | "start">) => `${flowId}|${e.id}|${e.start}`;
export function calendarMatches(c: CalendarTriggerConfig, e: CalendarEvent): boolean {
  if (e.allDay && !c.includeAllDay) return false;
  if (c.connectionId && e.connectionId !== c.connectionId) return false;
  if (c.titleContains && !e.title.toLowerCase().includes(c.titleContains)) return false;
  return true;
}
/** Furthest ahead the engine arms a timer; later events are re-armed by the next poll. */
const CALENDAR_ARM_HORIZON_MS = 6 * 3_600_000;

// ── cron-lite ──────────────────────────────────────────────────────────────

export type ScheduleSpec = { kind: "interval"; ms: number } | { kind: "cron"; fields: Set<number>[] };

const UNIT: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const RANGES: [number, number][] = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

function parseField(f: string, [lo, hi]: [number, number]): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.split(",")) {
    const m = /^(\*|\d+)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    if (step < 1) return null;
    const start = m[1] === "*" ? lo : Number(m[1]);
    const end = m[1] === "*" || m[2] ? hi : start;
    if (start < lo || start > hi) return null;
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out;
}

/** config.every = "30s|15m|2h|1d" (min 10s) or config.cron = 5-field cron-lite (`*`, n, a,b, *\/n). */
export function parseSchedule(config: Record<string, string> | undefined): ScheduleSpec | null {
  const every = config?.every?.trim();
  if (every) {
    const m = /^(\d+)([smhd])$/.exec(every);
    if (!m) return null;
    const ms = Number(m[1]) * UNIT[m[2]];
    return ms >= 10_000 ? { kind: "interval", ms } : null;
  }
  const cron = config?.cron?.trim();
  if (!cron) return null;
  const parts = cron.split(/\s+/);
  if (parts.length !== 5) return null;
  const fields: Set<number>[] = [];
  for (let i = 0; i < 5; i++) { const f = parseField(parts[i], RANGES[i]); if (!f) return null; fields.push(f); }
  return { kind: "cron", fields };
}

/** Next fire time strictly after `from` (ms). Local time. Returns null when none within ~13 months. */
export function nextRun(spec: ScheduleSpec, from: number): number | null {
  if (spec.kind === "interval") return from + spec.ms;
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setMinutes(d.getMinutes() + 1);
  const [mi, ho, dom, mo, dow] = spec.fields;
  for (let i = 0; i < 600_000; i++) {
    if (mo.has(d.getMonth() + 1) && (dom.has(d.getDate()) && dow.has(d.getDay())) && ho.has(d.getHours()) && mi.has(d.getMinutes())) return d.getTime();
    // skip whole days/hours when impossible
    if (!mo.has(d.getMonth() + 1) || !dom.has(d.getDate()) || !dow.has(d.getDay())) { d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + 1); }
    else if (!ho.has(d.getHours())) { d.setMinutes(0, 0, 0); d.setHours(d.getHours() + 1); }
    else d.setMinutes(d.getMinutes() + 1);
  }
  return null;
}

// ── engine ─────────────────────────────────────────────────────────────────

const key = (n: NoteRef) => JSON.stringify([n.title, n.content, n.tags, n.folder]);
const triggerOf = (g: FlowGraph) => g.nodes.find((n) => n.type === "trigger") as Extract<FlowGraph["nodes"][number], { type: "trigger" }> | undefined;

export class TriggerEngine {
  private flows: TriggerFlow[] = [];
  private killed = false;
  private prev: Map<string, NoteRef> | null = null;
  private selfWrites = new Map<string, { flows: Set<string>; at: number }>();
  private pending = new Map<string, { flow: TriggerFlow; ev: NoteEvent; chain: string[]; timer: unknown }>();
  private queues = new Map<string, { chain: () => Promise<void>; n: number }>();
  private sched = new Map<string, unknown>();
  private recent = new Map<string, number[]>();
  private caughtUp = new Set<string>();
  private calEvents: CalendarEvent[] = [];
  private calTimers = new Map<string, unknown>();
  private calFired = new Set<string>();
  private o: Required<Omit<TriggerOptions, "onLog" | "onSkip" | "lastScheduleFire" | "onScheduleFire" | "calendarFired" | "onCalendarFire">> & Pick<TriggerOptions, "onLog" | "onSkip" | "lastScheduleFire" | "onScheduleFire" | "calendarFired" | "onCalendarFire">;

  constructor(opts: TriggerOptions) {
    this.o = {
      debounceMs: 2000, selfWriteWindowMs: 15_000, maxChain: 3, maxRunsPerMinute: 10, maxQueue: 20, maxMissedCount: 1000, calendarLateMs: 10 * 60_000,
      now: Date.now, setTimer: (f: () => void, ms: number) => setTimeout(f, ms), clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>), ...opts,
    } as any;
  }

  private log(e: TriggerLogEntry) { this.o.onLog?.(e); }
  private skip(flow: TriggerFlow, trigger: TriggerKind, reason: string, input: { note?: NoteRef; payload: Record<string, unknown> }) {
    this.log({ flowId: flow.id, kind: "skipped", reason, trigger });
    try { this.o.onSkip?.(flow, { trigger, reason, input }); } catch { /* host error must not break the engine */ }
  }

  setKillSwitch(on: boolean) {
    this.killed = on;
    if (on) { this.clearPending(); this.clearSchedules(); this.clearCalendar(); } else { this.armSchedules(); this.armCalendar(); }
  }
  isKilled() { return this.killed; }

  setFlows(flows: TriggerFlow[]) {
    this.flows = flows;
    for (const [id, p] of this.pending) if (!flows.some((f) => f.id === p.flow.id && f.enabled)) { this.o.clearTimer(p.timer); this.pending.delete(id); }
    this.clearSchedules();
    this.armSchedules();
    this.armCalendar();
  }

  dispose() { this.clearPending(); this.clearSchedules(); this.clearCalendar(); }
  private clearCalendar() { for (const h of this.calTimers.values()) this.o.clearTimer(h); this.calTimers.clear(); }

  /** True when an enabled flow starts on calendar.event_starting (hosts poll the calendar only then). */
  hasCalendarFlows() { return this.flows.some((f) => f.enabled && triggerOf(f.graph)?.kind === "calendar.event_starting"); }

  /**
   * Latest upcoming events (GET /api/integrations/calendar/upcoming). Each matching flow runs once per event
   * occurrence, `minutesBefore` before it starts; due fires run now, later ones get a timer.
   */
  ingestCalendarEvents(events: CalendarEvent[]) {
    this.calEvents = events.slice(0, 500);
    this.armCalendar();
  }

  private armCalendar() {
    this.clearCalendar();
    if (this.killed) return;
    const now = this.o.now();
    for (const flow of this.flows) {
      const t = triggerOf(flow.graph);
      if (!flow.enabled || t?.kind !== "calendar.event_starting") continue;
      const c = calendarTriggerConfig(t.config);
      for (const ev of this.calEvents) {
        if (!calendarMatches(c, ev)) continue;
        const start = calendarEventStartMs(ev);
        if (!Number.isFinite(start) || now >= start + this.o.calendarLateMs) continue;
        const k = calendarFireKey(flow.id, ev);
        if (this.calFired.has(k) || this.o.calendarFired?.(k)) continue;
        const fireAt = start - c.minutesBefore * 60_000;
        if (fireAt <= now) { this.fireCalendar(flow, ev, c, k); continue; }
        if (fireAt - now > CALENDAR_ARM_HORIZON_MS) continue;
        const step = () => {
          this.calTimers.delete(k);
          if (this.killed) return;
          const left = fireAt - this.o.now();
          if (left > 1000) { this.calTimers.set(k, this.o.setTimer(step, Math.min(left, 60_000))); return; }
          this.fireCalendar(flow, ev, c, k);
        };
        this.calTimers.set(k, this.o.setTimer(step, Math.min(fireAt - now, 60_000)));
      }
    }
  }

  private fireCalendar(flow: TriggerFlow, ev: CalendarEvent, c: CalendarTriggerConfig, k: string) {
    if (this.calFired.has(k)) return;
    const at = this.o.now();
    this.calFired.add(k);
    if (this.calFired.size > 2000) this.calFired.delete(this.calFired.values().next().value as string);
    try { this.o.onCalendarFire?.(k, at); } catch { /* host persistence failure must not block the run */ }
    const payload = { event: { ...ev }, minutesBefore: c.minutesBefore, startsInMinutes: Math.round((calendarEventStartMs(ev) - at) / 60_000) };
    void this.enqueue(flow, { payload }, { trigger: "calendar.event_starting", chain: [flow.id] });
  }
  private clearPending() { for (const p of this.pending.values()) this.o.clearTimer(p.timer); this.pending.clear(); }
  private clearSchedules() { for (const h of this.sched.values()) this.o.clearTimer(h); this.sched.clear(); }

  /** Called by the workspace API after every flow write. */
  recordSelfWrite(flowId: string, noteId: string, chain: string[] = []) {
    const cur = this.selfWrites.get(noteId);
    const flows = cur && this.o.now() - cur.at < this.o.selfWriteWindowMs ? cur.flows : new Set<string>();
    flows.add(flowId);
    for (const c of chain) flows.add(c);
    this.selfWrites.set(noteId, { flows, at: this.o.now() });
  }

  /** Manual runs bypass the enable switch but never the kill switch. */
  async runManual(flow: TriggerFlow, note?: NoteRef, payload: Record<string, unknown> = {}) {
    if (this.killed) { this.skip(flow, "manual", "kill switch", { note, payload }); return; }
    await this.enqueue(flow, { note, payload }, { trigger: "manual", chain: [flow.id] });
  }

  /** Feed the full current note list. The first call is a baseline and fires nothing. */
  ingestNotes(notes: NoteRef[]) {
    const cur = new Map(notes.map((n) => [n.id, n]));
    const prev = this.prev;
    this.prev = cur;
    if (!prev) return;
    for (const [id, n] of cur) {
      const o = prev.get(id);
      if (!o) { this.emit({ type: "note.created", note: n }); continue; }
      if (key(o) === key(n)) continue;
      const added = n.tags.filter((t) => !o.tags.includes(t));
      if (added.length) this.emit({ type: "note.tagged", note: n, addedTags: added });
      if (o.folder !== n.folder) this.emit({ type: "folder.changed", note: n, fromFolder: o.folder });
      if (o.title !== n.title || o.content !== n.content) this.emit({ type: "note.updated", note: n });
    }
  }

  private matches(flow: TriggerFlow, ev: NoteEvent): boolean {
    const t = triggerOf(flow.graph);
    if (!t || t.kind !== ev.type) return false;
    const c = t.config ?? {};
    if (c.folder && ev.note.folder !== c.folder) return false;
    if (c.tag) {
      if (ev.type === "note.tagged") { if (!ev.addedTags?.includes(c.tag)) return false; }
      else if (!ev.note.tags.includes(c.tag)) return false;
    }
    return true;
  }

  emit(ev: NoteEvent) {
    if (this.killed) return;
    const sw = this.selfWrites.get(ev.note.id);
    const selfFlows = sw && this.o.now() - sw.at < this.o.selfWriteWindowMs ? sw.flows : undefined;
    for (const flow of this.flows) {
      if (!flow.enabled || !this.matches(flow, ev)) continue;
      const evInput = { note: ev.note, payload: { event: ev.type, addedTags: ev.addedTags ?? [], fromFolder: ev.fromFolder ?? null } };
      if (selfFlows?.has(flow.id)) { this.skip(flow, ev.type, "loop protection: change made by this flow", evInput); continue; }
      const chain = selfFlows ? [...selfFlows] : [];
      if (chain.length >= this.o.maxChain) { this.skip(flow, ev.type, "loop protection: chain too deep", evInput); continue; }
      const pk = `${flow.id}|${ev.note.id}|${ev.type}`;
      const old = this.pending.get(pk);
      if (old) this.o.clearTimer(old.timer);
      const timer = this.o.setTimer(() => {
        this.pending.delete(pk);
        if (this.killed) return;
        void this.enqueue(flow, evInput, { trigger: ev.type, chain: [...chain, flow.id] });
      }, this.o.debounceMs);
      this.pending.set(pk, { flow, ev, chain, timer });
    }
  }

  private armSchedules() {
    if (this.killed) return;
    for (const flow of this.flows) {
      const t = triggerOf(flow.graph);
      if (!flow.enabled || t?.kind !== "schedule") continue;
      const spec = parseSchedule(t.config);
      if (!spec) { this.log({ flowId: flow.id, kind: "error", reason: "invalid schedule", trigger: "schedule" }); continue; }
      if (!this.caughtUp.has(flow.id)) { this.caughtUp.add(flow.id); this.catchUp(flow, spec); }
      this.armOne(flow, spec);
    }
  }

  /**
   * Runs once per flow per engine (app open): if at least one scheduled time passed since the last
   * recorded fire, starts ONE run marked as a catch-up (payload.catchUp, payload.missed). Without a
   * recorded fire it only records a baseline so the next open can catch up.
   */
  private catchUp(flow: TriggerFlow, spec: ScheduleSpec) {
    const now = this.o.now();
    const last = this.o.lastScheduleFire?.(flow.id);
    if (last === undefined || !Number.isFinite(last) || last > now) { this.o.onScheduleFire?.(flow.id, now); return; }
    let due = nextRun(spec, last);
    if (due === null || due > now) return;
    let missed = 0, latest = due;
    while (due !== null && due <= now && missed < this.o.maxMissedCount) { missed++; latest = due; due = nextRun(spec, due); }
    this.o.onScheduleFire?.(flow.id, now);
    this.log({ flowId: flow.id, kind: "caught_up", reason: `${missed} missed run${missed === 1 ? "" : "s"}; running once`, trigger: "schedule" });
    void this.enqueue(flow, { payload: { scheduledFor: new Date(latest).toISOString(), catchUp: true, missed } }, { trigger: "schedule", chain: [flow.id], catchUp: true, missed });
  }
  private armOne(flow: TriggerFlow, spec: ScheduleSpec) {
    const at = nextRun(spec, this.o.now());
    if (at === null) return;
    const step = () => {
      if (this.killed) return;
      const left = at - this.o.now();
      if (left > 1000) { this.sched.set(flow.id, this.o.setTimer(step, Math.min(left, 60_000))); return; }
      this.o.onScheduleFire?.(flow.id, at);
      void this.enqueue(flow, { payload: { scheduledFor: new Date(at).toISOString() } }, { trigger: "schedule", chain: [flow.id] });
      this.armOne(flow, spec);
    };
    this.sched.set(flow.id, this.o.setTimer(step, Math.min(Math.max(at - this.o.now(), 0), 60_000)));
  }

  private rateOk(flowId: string) {
    const t = this.o.now();
    const arr = (this.recent.get(flowId) ?? []).filter((x) => t - x < 60_000);
    if (arr.length >= this.o.maxRunsPerMinute) { this.recent.set(flowId, arr); return false; }
    arr.push(t);
    this.recent.set(flowId, arr);
    return true;
  }

  /** Serializes runs per flow. */
  private enqueue(flow: TriggerFlow, input: { note?: NoteRef; payload: Record<string, unknown> }, meta: RunMeta): Promise<void> {
    const q = this.queues.get(flow.id) ?? { chain: () => Promise.resolve(), n: 0 };
    if (q.n >= this.o.maxQueue) { this.skip(flow, meta.trigger, "queue full", input); return Promise.resolve(); }
    if (!this.rateOk(flow.id)) { this.skip(flow, meta.trigger, "rate limit", input); return Promise.resolve(); }
    q.n++;
    const prevP = (q as any).p ?? Promise.resolve();
    const p: Promise<void> = prevP.then(async () => {
      if (this.killed) { this.skip(flow, meta.trigger, "kill switch", input); return; }
      this.log({ flowId: flow.id, kind: "started", trigger: meta.trigger });
      try { await this.o.startRun(flow, input, meta); this.log({ flowId: flow.id, kind: "finished", trigger: meta.trigger }); }
      catch (e) { this.log({ flowId: flow.id, kind: "error", reason: (e as Error).message, trigger: meta.trigger }); }
    }).finally(() => { q.n--; });
    (q as any).p = p;
    this.queues.set(flow.id, q);
    return p;
  }
}
