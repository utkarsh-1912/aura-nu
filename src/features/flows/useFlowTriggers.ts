import { useEffect, useMemo, useRef } from "react";
import { apiFetch } from "../../lib/apiClient";
import type { AiClient } from "../../flow/types";
import { createRealAiClient } from "./aiClient";
import { createFlowRuntime } from "./services";
import { getFlowSession, readScheduleFires, writeScheduleFire } from "./session";
import { TriggerEngine } from "./triggers";
import { toNoteRef, StorageIdempotencyStore, type NoteLike } from "./workspaceApi";
import { installIntegrationRunner } from "../integrations/runner";
import { matchWebhookFlows, useWebhookTriggers } from "../integrations/webhookTriggers";
import { createIntegrationsApi } from "../integrations/api";
import { createCalendarFireLedger, useCalendarTriggers } from "./calendarTriggers";

/**
 * Always the real Aura AI API (every session is a signed-in account). When the API is unavailable
 * the request fails and the run records the error; there is no stand-in model.
 */
export function lazyAiClient(): AiClient {
  return createRealAiClient({ fetchFn: apiFetch });
}

interface Options<N extends NoteLike> {
  userEmail: string;
  notes: N[];
  /** Same function the UI uses to change notes (e.g. handleUpdateNotesAndSync). */
  updateNotes: (next: N[]) => void;
  /** False until notes are hydrated for this user: avoids treating the initial load as "created". */
  enabled: boolean;
  workspaceId?: string;
}

/**
 * Runs enabled flows from note changes and schedules while the app is open.
 * One-line wiring in WorkspacePage:
 *   useFlowTriggers({ userEmail, notes, updateNotes: handleUpdateNotesAndSync, enabled: notesHydratedFor === userEmail });
 */
export function useFlowTriggers<N extends NoteLike>({ userEmail, notes, updateNotes, enabled, workspaceId }: Options<N>) {
  const notesRef = useRef(notes); notesRef.current = notes;
  const updRef = useRef(updateNotes); updRef.current = updateNotes;

  const rt = useMemo(() => {
    const session = getFlowSession(userEmail);
    const library = session.library;
    const engine: { current?: TriggerEngine } = {};
    const runtime = createFlowRuntime<N>({
      email: userEmail, storage: localStorage, library, ai: lazyAiClient(), store: session.runs, mcp: session.mcp.registry,
      binding: {
        workspaceId,
        getNotes: () => notesRef.current,
        updateNotes: (next) => { notesRef.current = next; updRef.current(next); },
        onWrite: (e) => { if (e.noteId && e.flowId) engine.current?.recordSelfWrite(e.flowId, e.noteId); },
      },
    });
    const calendarLedger = createCalendarFireLedger(localStorage, userEmail);
    const eng = new TriggerEngine({
      calendarFired: (k) => calendarLedger.has(k),
      onCalendarFire: (k, at) => calendarLedger.add(k, at),
      startRun: async (flow, input, meta) => {
        await runtime.start(flow.graph, input, {
          startedBy: meta.catchUp ? "trigger:schedule (caught up)" : `trigger:${meta.trigger}`,
          trigger: { kind: meta.trigger, ...(meta.catchUp ? { catchUp: true, missed: meta.missed } : {}) },
        });
      },
      // Every fire gets a run-history entry, including the ones that were not executed.
      onSkip: (flow, e) => { void runtime.recordSkipped(flow.graph, { trigger: { kind: e.trigger }, reason: e.reason, input: e.input }).catch(() => undefined); },
      lastScheduleFire: (id) => readScheduleFires(localStorage, userEmail)[id],
      onScheduleFire: (id, at) => writeScheduleFire(localStorage, userEmail, id, at),
    });
    engine.current = eng;
    return { library, engine: eng, runtime, session };
  }, [userEmail, workspaceId]);

  useEffect(() => {
    if (!enabled) return;
    rt.session.ensureStarted();
    const sync = () => {
      rt.library.reload();
      const killed = rt.library.isKilled();
      const flows = rt.library.list();
      // Paused or disabled flows lose their schedule baseline so re-enabling never replays the gap.
      const fires = readScheduleFires(localStorage, userEmail);
      for (const id of Object.keys(fires)) if (killed || !flows.some((f) => f.id === id && f.enabled)) writeScheduleFire(localStorage, userEmail, id, null);
      rt.engine.setKillSwitch(killed);
      rt.engine.setFlows(flows.map((f) => ({ id: f.id, enabled: f.enabled, graph: f.graph })));
    };
    sync();
    const unsub = rt.library.subscribe(sync);
    const onStorage = (e: StorageEvent) => { if (e.key?.startsWith("aura-flows-")) sync(); };
    window.addEventListener("storage", onStorage);
    void rt.runtime.recover().catch(() => undefined);
    return () => { unsub(); window.removeEventListener("storage", onStorage); rt.engine.dispose(); };
  }, [rt, enabled, userEmail]);

  useEffect(() => {
    if (!enabled) return;
    rt.engine.ingestNotes(notes.filter((n) => !n.isTrashed).map(toNoteRef));
  }, [notes, enabled, rt]);

  // Integration actions (Slack, email, issue trackers...) need the runner; without it they fail loudly, never silently.
  useEffect(() => { if (enabled) void installIntegrationRunner().catch(() => undefined); }, [enabled]);

  // Incoming webhooks are queued on the server; while the app is open, matching enabled flows run on each event.
  const integrationsApi = useMemo(() => createIntegrationsApi(apiFetch), []);
  useWebhookTriggers({
    api: integrationsApi,
    userEmail,
    enabled,
    onEvent: async (ev) => {
      if (rt.library.isKilled()) return;
      for (const f of matchWebhookFlows(rt.library.list(), ev)) {
        await rt.runtime.start(
          f.graph,
          { payload: { event: ev.event, connectionId: ev.connectionId, data: ev.payload as Record<string, unknown> } },
          { startedBy: "trigger:webhook", trigger: { kind: "webhook" } },
        );
      }
    },
  });

  // calendar.event_starting: upcoming events from connected calendars, polled only while such a flow is enabled.
  useCalendarTriggers({
    api: integrationsApi,
    enabled,
    active: () => !rt.library.isKilled() && rt.engine.hasCalendarFlows(),
    onEvents: (events) => rt.engine.ingestCalendarEvents(events),
  });

  return { library: rt.library, runtime: rt.runtime };
}

export { StorageIdempotencyStore };
