// @vitest-environment node
import { describe, it, expect } from "vitest";
import { emptyFlow } from "../../src/flow/schema";
import type { FlowGraph } from "../../src/flow/types";
import { createWebhookPump, matchWebhookFlows } from "../../src/features/integrations/webhookTriggers";
import { remindersToCalendarItems } from "../../src/features/integrations/calendarFeed";
import { createIntegrationsApi, describeError, IntegrationsApiError } from "../../src/features/integrations/api";
import type { IncomingEvent } from "../../src/features/integrations/types";

const wf = (id: string, config?: Record<string, string>, kind: "webhook" | "manual" = "webhook", enabled = true) => {
  const g: FlowGraph = { ...emptyFlow(id, id), nodes: [{ id: "trigger", type: "trigger", kind, config }] };
  return { id, enabled, graph: g };
};
const ev = (over: Partial<IncomingEvent> = {}): IncomingEvent => ({ id: "e1", connectionId: "conn_a1234567", receivedAt: 100, event: "build", payload: {}, ...over });

describe("webhook trigger matching", () => {
  it("matches by connection and event, ignores disabled and non-webhook flows", () => {
    const flows = [wf("any"), wf("mine", { connectionId: "conn_a1234567" }), wf("other", { connectionId: "conn_b1234567" }), wf("evt", { event: "deploy" }), wf("off", {}, "webhook", false), wf("man", {}, "manual")];
    expect(matchWebhookFlows(flows, ev()).map((f) => f.id)).toEqual(["any", "mine"]);
    expect(matchWebhookFlows(flows, ev({ event: "deploy" })).map((f) => f.id)).toEqual(["any", "mine", "evt"]);
  });
});

describe("webhook pump", () => {
  it("starts from now on a new device, delivers each event once and advances the cursor", async () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    const asked: number[] = [];
    const batches = [[ev({ id: "a", receivedAt: 1000 }), ev({ id: "b", receivedAt: 1001 })], [ev({ id: "b", receivedAt: 1001 })]];
    const api = { events: async (after: number) => { asked.push(after); const e = batches.shift() ?? []; return { events: e, cursor: e.length ? e[e.length - 1].receivedAt : after }; } };
    const got: string[] = [];
    const poll = createWebhookPump({ api, storage, userEmail: "a@x.co", onEvent: (e) => void got.push(e.id), now: () => 900 });
    await poll();
    await poll();
    expect(asked).toEqual([900, 1001]);
    expect(got).toEqual(["a", "b"]);
  });
});

describe("calendar items and API errors", () => {
  it("maps reminders and drops invalid dates", () => {
    expect(remindersToCalendarItems([{ id: "1", text: "Pay", date: "2026-12-30" }, { id: "2", text: "x", date: "never" }, { id: "3", text: "Done", date: "2026-12-01", completed: true }]))
      .toEqual([{ id: "1", title: "Pay", start: "2026-12-30" }, { id: "3", title: "Done", start: "2026-12-01", completed: true }]);
  });
  it("turns an HTML fallback into route_missing and keeps server details", async () => {
    const api = createIntegrationsApi(async () => new Response("<!doctype html>", { status: 200 }));
    await expect(api.overview()).rejects.toMatchObject({ code: "route_missing" });
    const api2 = createIntegrationsApi(async () => new Response(JSON.stringify({ error: "credentials_rejected", detail: "GitHub rejected the credentials (401)" }), { status: 400 }));
    const e = await api2.connect({ connectorId: "github" }).catch((x) => x);
    expect(e).toBeInstanceOf(IntegrationsApiError);
    expect(describeError(e)).toBe("GitHub rejected the credentials (401)");
  });
});
