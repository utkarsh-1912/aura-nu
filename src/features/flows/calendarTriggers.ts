/**
 * calendar.event_starting: while the app is open, polls GET /api/integrations/calendar/upcoming (like the
 * webhook pump) and hands the events to TriggerEngine.ingestCalendarEvents, which fires each matching flow
 * once per event occurrence. The fire ledger is persisted per user so a reload never runs a flow twice for
 * the same event.
 */
import { useEffect, useRef } from "react";
import type { IntegrationsApi } from "../integrations/api";
import type { CalendarEvent } from "../integrations/types";

type S = Pick<Storage, "getItem" | "setItem">;
export const calendarLedgerKey = (email: string) => `aura-flows-calendar-fired-${email}`;
const LEDGER_CAP = 1000;
const LEDGER_TTL_MS = 3 * 86_400_000;

/** Persisted set of fire keys (flowId|eventId|start), FIFO capped and pruned after 3 days. */
export function createCalendarFireLedger(storage: S, email: string, now: () => number = Date.now) {
  const read = (): [string, number][] => {
    try {
      const v = JSON.parse(storage.getItem(calendarLedgerKey(email)) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "number") : [];
    } catch { return []; }
  };
  return {
    has: (key: string) => read().some(([k]) => k === key),
    add: (key: string, at: number) => {
      const cut = now() - LEDGER_TTL_MS;
      const next = [...read().filter(([k, t]) => k !== key && t >= cut), [key, at] as [string, number]].slice(-LEDGER_CAP);
      try { storage.setItem(calendarLedgerKey(email), JSON.stringify(next)); } catch { /* quota: the in-memory set still dedupes */ }
    },
  };
}

/** Hours ahead to poll: covers the largest minutesBefore (240) plus an hour of margin. */
export const CALENDAR_TRIGGER_HOURS = 6;

/** One poll. Resolves to the number of events delivered; failures (offline, not connected) deliver nothing. */
export function createCalendarPump(o: { api: Pick<IntegrationsApi, "upcomingCalendar">; onEvents: (events: CalendarEvent[]) => void }) {
  let busy = false;
  return async function poll(): Promise<number> {
    if (busy) return 0;
    busy = true;
    try {
      const r = await o.api.upcomingCalendar(CALENDAR_TRIGGER_HOURS);
      // status "error" (every source failed): keep the events armed from the last good poll.
      if (r.status === "ok" || r.status === "partial") { o.onEvents(r.events); return r.events.length; }
      if (r.status === "not_connected" || r.status === "requires_setup") o.onEvents([]);
      return 0;
    } finally {
      busy = false;
    }
  };
}

/** Polls every `intervalMs` (default 60 s; the server caches 60 s) while enabled, active() is true and the tab is visible. */
export function useCalendarTriggers(o: {
  api: Pick<IntegrationsApi, "upcomingCalendar">;
  enabled: boolean;
  /** Checked on each tick: poll only when an enabled flow uses calendar.event_starting. */
  active: () => boolean;
  onEvents: (events: CalendarEvent[]) => void;
  intervalMs?: number;
}) {
  const onEvents = useRef(o.onEvents); onEvents.current = o.onEvents;
  const active = useRef(o.active); active.current = o.active;
  useEffect(() => {
    if (!o.enabled) return;
    const poll = createCalendarPump({ api: o.api, onEvents: (e) => onEvents.current(e) });
    const tick = () => { if (document.visibilityState === "visible" && active.current()) void poll().catch(() => undefined); };
    tick();
    const h = setInterval(tick, o.intervalMs ?? 60_000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(h); document.removeEventListener("visibilitychange", tick); };
  }, [o.enabled, o.api, o.intervalMs]);
}
