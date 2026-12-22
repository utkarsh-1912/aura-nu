/** Typed client for /api/integrations. `fetchFn` is apiFetch in the app and a stub in tests. */
import type { ActionResult, ActivityEntry, CalendarItem, ConnectionInfo, IncomingEvent, IntegrationsOverview, RevealOnce, UpcomingCalendar } from "./types";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class IntegrationsApiError extends Error {
  constructor(readonly status: number, readonly code: string, readonly detail?: string, readonly body: any = null) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "IntegrationsApiError";
  }
}

const MESSAGES: Record<string, string> = {
  requires_setup: "This connector is not configured on the server yet.",
  encryption_key_missing: "The server has no INTEGRATIONS_ENCRYPTION_KEY, so credentials cannot be stored.",
  credentials_rejected: "The provider rejected these credentials.",
  rate_limited: "Too many requests for this connection. Try again in a minute.",
  connection_limit: "You have reached the maximum number of connections.",
  org_admin_required: "Only organization owners and admins can add organization connections.",
  route_missing: "Integrations are not available on this server.",
  network: "Could not reach the server.",
};
export const describeError = (e: unknown): string => {
  if (e instanceof IntegrationsApiError) return e.detail || MESSAGES[e.code] || e.code;
  return (e as Error)?.message ?? String(e);
};

export function createIntegrationsApi(fetchFn: FetchFn, base = "/api/integrations") {
  async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetchFn(`${base}${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new IntegrationsApiError(0, "network");
    }
    const text = await res.text().catch(() => "");
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok || (data === null && text)) {
      throw new IntegrationsApiError(res.ok ? 404 : res.status, data?.error ?? (res.ok ? "route_missing" : "http_error"), data?.detail ?? (data?.error === undefined ? undefined : data?.message), data);
    }
    return data as T;
  }
  const enc = encodeURIComponent;
  return {
    overview: () => call<IntegrationsOverview>("GET", ""),
    connect: (input: { connectorId: string; label?: string; credentials?: Record<string, string>; config?: Record<string, string>; orgId?: string }) =>
      call<{ connection: ConnectionInfo; reveal?: RevealOnce }>("POST", "/connections", input),
    update: (id: string, patch: { label?: string; config?: Record<string, string> }) => call<{ connection: ConnectionInfo }>("PATCH", `/connections/${enc(id)}`, patch),
    disconnect: (id: string) => call<{ ok: boolean; revoked: boolean }>("DELETE", `/connections/${enc(id)}`),
    test: (id: string) => call<{ ok: boolean; message: string; code?: string }>("POST", `/connections/${enc(id)}/test`, {}),
    rotate: (id: string) => call<{ connection: ConnectionInfo; reveal: RevealOnce }>("POST", `/connections/${enc(id)}/rotate`, {}),
    activity: async (id: string) => (await call<{ activity: ActivityEntry[] }>("GET", `/connections/${enc(id)}/activity`)).activity,
    /** Failed actions come back as { ok:false, error } (the server answers 4xx/5xx with that body). */
    runAction: async (id: string, action: string, args: Record<string, unknown>, idempotencyKey?: string): Promise<ActionResult> => {
      try {
        return await call<ActionResult>("POST", `/connections/${enc(id)}/actions/${enc(action)}`, { args }, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {});
      } catch (e) {
        if (e instanceof IntegrationsApiError && e.body && typeof e.body === "object" && "ok" in e.body) return e.body as ActionResult;
        throw e;
      }
    },
    publishCalendar: (id: string, items: CalendarItem[]) => call<{ ok: boolean; count: number }>("PUT", `/connections/${enc(id)}/calendar-items`, { items }),
    /** Upcoming events from every calendar connection the user can use, merged and sorted by start. */
    upcomingCalendar: (hours = 24) => call<UpcomingCalendar>("GET", `/calendar/upcoming?hours=${Math.min(168, Math.max(1, Math.round(hours)))}`),
    events: (after: number) => call<{ events: IncomingEvent[]; cursor: number }>("GET", `/events?after=${Math.max(0, Math.floor(after))}`),
    /** Starts OAuth: the server sets a short-lived browser-binding cookie, so call it from the app origin. */
    startOAuth: (connectorId: string, input: { label?: string; config?: Record<string, string>; orgId?: string }) =>
      call<{ authorizeUrl: string }>("POST", `/oauth/${enc(connectorId)}/start`, input),
  };
}
export type IntegrationsApi = ReturnType<typeof createIntegrationsApi>;
