/**
 * Incoming webhook events -> workflow runs. Workflows execute in the app, so the server queues verified
 * events (GET /api/integrations/events) and this pump starts matching flows while the app is open.
 *
 * A flow matches when its trigger node is `webhook` and either config.connectionId equals the event's
 * connection, or config.connectionId is empty (any incoming webhook). config.event, when set, must equal
 * the event name.
 */
import { useEffect, useRef } from "react";
import type { FlowGraph } from "../../flow/types";
import type { IntegrationsApi } from "./api";
import type { IncomingEvent } from "./types";

export interface WebhookFlow { id: string; enabled: boolean; graph: FlowGraph }

export function matchWebhookFlows<F extends WebhookFlow>(flows: F[], ev: IncomingEvent): F[] {
  return flows.filter((f) => {
    if (!f.enabled) return false;
    const t = f.graph.nodes.find((n) => n.type === "trigger");
    if (!t || t.type !== "trigger" || t.kind !== "webhook") return false;
    const c = t.config ?? {};
    if (c.connectionId && c.connectionId !== ev.connectionId) return false;
    if (c.event && c.event !== ev.event) return false;
    return true;
  });
}

export interface PumpOptions {
  api: Pick<IntegrationsApi, "events">;
  storage: Pick<Storage, "getItem" | "setItem">;
  userEmail: string;
  onEvent: (ev: IncomingEvent) => void | Promise<void>;
  now?: () => number;
}

const cursorKey = (email: string) => `aura-integrations-events-cursor-${email}`;

/** One poll: fetches events since the stored cursor, delivers each id once, advances the cursor. */
export function createWebhookPump(o: PumpOptions) {
  const seen: string[] = [];
  let busy = false;
  const now = o.now ?? Date.now;
  return async function poll(): Promise<number> {
    if (busy) return 0;
    busy = true;
    try {
      const stored = Number(o.storage.getItem(cursorKey(o.userEmail)));
      // First run on this device: start from now, so old events are not replayed into new runs.
      const after = Number.isFinite(stored) && stored > 0 ? stored : now();
      if (!(stored > 0)) o.storage.setItem(cursorKey(o.userEmail), String(after));
      const { events, cursor } = await o.api.events(after);
      let n = 0;
      for (const ev of events) {
        if (seen.includes(ev.id)) continue;
        seen.push(ev.id);
        if (seen.length > 500) seen.shift();
        n++;
        try { await o.onEvent(ev); } catch { /* a failing flow must not stop delivery of the rest */ }
      }
      if (cursor > after) o.storage.setItem(cursorKey(o.userEmail), String(cursor));
      return n;
    } finally {
      busy = false;
    }
  };
}

/** Polls every `intervalMs` (default 20 s) while enabled and the tab is visible. */
export function useWebhookTriggers(o: Omit<PumpOptions, "storage"> & { enabled: boolean; intervalMs?: number }) {
  const onEvent = useRef(o.onEvent);
  onEvent.current = o.onEvent;
  useEffect(() => {
    if (!o.enabled) return;
    const poll = createWebhookPump({ api: o.api, storage: localStorage, userEmail: o.userEmail, onEvent: (e) => onEvent.current(e) });
    const tick = () => { if (document.visibilityState === "visible") void poll().catch(() => undefined); };
    tick();
    const h = setInterval(tick, o.intervalMs ?? 20_000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(h); document.removeEventListener("visibilitychange", tick); };
  }, [o.enabled, o.api, o.userEmail, o.intervalMs]);
}
