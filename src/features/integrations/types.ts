/**
 * Wire types for /api/integrations (server/integrations/router.ts). Pure types: imported by the server,
 * the Integrations page, the "Send to..." menu and the workflow tool runner.
 * Secrets never appear in any of these shapes.
 */

export type ConnectorCategory = "messaging" | "email" | "developer" | "docs" | "calendar" | "automation" | "webhooks";
export type ConnectorAuth = "none" | "api_key" | "webhook_url" | "oauth2";

/** Canonical action ids. Workflow tools and the "Send to..." menu address actions by these ids. */
export type IntegrationActionId =
  | "send_message"
  | "send_email"
  | "send_event"
  | "create_issue"
  | "add_comment"
  | "list_repos"
  | "list_teams"
  | "create_event"
  | "list_events"
  | "export_note"
  | "import_note";

export interface ConnectorField {
  key: string;
  label: string;
  type: "text" | "password" | "url" | "email" | "number" | "select";
  required: boolean;
  /** Stored encrypted server-side and never returned. */
  secret: boolean;
  placeholder?: string;
  hint?: string;
  options?: { value: string; label: string }[];
  maxLength?: number;
}

export interface ConnectorActionInfo {
  id: IntegrationActionId;
  name: string;
  description: string;
  /** Sends data outside Aura. Every such action needs approval when run from a workflow. */
  external: boolean;
  fields: ConnectorField[];
}

export interface ConnectorInfo {
  id: string;
  name: string;
  category: ConnectorCategory;
  description: string;
  auth: ConnectorAuth;
  fields: ConnectorField[];
  actions: ConnectorActionInfo[];
  /** "webhook" when the connector can start workflows. */
  triggers: { id: "webhook"; name: string; description: string }[];
  /** Server environment variables this connector needs before it can be used. */
  envVars: string[];
  /** available: can be connected now. requires_setup: env vars (listed in missingEnv) are not set on the server. */
  status: "available" | "requires_setup";
  missingEnv: string[];
  setup: string[];
  docsUrl?: string;
}

export interface ActivityEntry {
  at: string;
  kind: "connect" | "test" | "action" | "webhook" | "oauth" | "refresh" | "rotate" | "update";
  ok: boolean;
  action?: string;
  status?: number;
  message: string;
  durationMs?: number;
}

export interface ConnectionInfo {
  id: string;
  connectorId: string;
  label: string;
  scope: "user" | "org";
  orgId: string | null;
  ownerEmail: string;
  /** Non-secret settings (default repo, channel, team...). */
  config: Record<string, string>;
  /** Which secret fields are stored, never their values. */
  secretFields: string[];
  /** Short non-secret hint, e.g. the webhook host or the account name. */
  account: string | null;
  status: "active" | "error" | "needs_reauth";
  createdAt: string;
  updatedAt: string;
  lastTest: { at: string; ok: boolean; message: string } | null;
  /** Public endpoint for incoming webhooks (no secret in it). */
  incomingUrl?: string;
  /** Whether the current user may change or remove it. */
  canManage: boolean;
}

/** Shown exactly once, in the response that created or rotated it. */
export interface RevealOnce {
  signingSecret?: string;
  feedUrl?: string;
}

export interface IntegrationsOverview {
  connectors: ConnectorInfo[];
  connections: ConnectionInfo[];
  encryptionConfigured: boolean;
  publicUrlConfigured: boolean;
}

export interface ActionResult {
  ok: boolean;
  result?: unknown;
  error?: string;
  /** True when this response replays an earlier run with the same Idempotency-Key. */
  replayed?: boolean;
}

export interface IncomingEvent {
  id: string;
  connectionId: string;
  receivedAt: number;
  event: string;
  payload: unknown;
}

export interface CalendarItem {
  id: string;
  title: string;
  /** ISO date (YYYY-MM-DD, all-day) or date-time. */
  start: string;
  end?: string;
  description?: string;
  completed?: boolean;
}

// ── Calendar events (GET /api/integrations/calendar/upcoming) ─────────────

export interface CalendarAttendee {
  name: string | null;
  email: string | null;
  response: "accepted" | "declined" | "tentative" | "none";
  organizer: boolean;
  /** The connected account itself (Google reports it; Microsoft does not). */
  self: boolean;
}

/** One upcoming event from a connected Google Calendar or Microsoft 365 account. */
export interface CalendarEvent {
  /** `<connectionId>:<providerEventId>`: unique across connections; trigger de-duplication uses it. */
  id: string;
  providerEventId: string;
  connectionId: string;
  connectorId: string;
  title: string;
  /** ISO date-time (UTC), or YYYY-MM-DD when allDay. */
  start: string;
  end: string;
  allDay: boolean;
  attendees: CalendarAttendee[];
  organizer: { name: string | null; email: string | null } | null;
  /** https join link (Meet, Teams, Zoom...) when the provider or the location/description has one. */
  conferenceUrl: string | null;
  location: string | null;
  /** https link to the event in the provider's calendar. */
  htmlLink: string | null;
}

export interface CalendarSourceStatus {
  connectionId: string;
  connectorId: string;
  label: string;
  account: string | null;
  ok: boolean;
  code?: string;
  message?: string;
  count: number;
}

export interface UpcomingCalendar {
  /**
   * ok: every connection answered. partial: some failed (see sources). error: all failed.
   * not_connected: a calendar connector can be connected but none is. requires_setup: no calendar connector is configured on the server.
   */
  status: "ok" | "partial" | "error" | "not_connected" | "requires_setup";
  window: { from: string; to: string; hours: number };
  events: CalendarEvent[];
  sources: CalendarSourceStatus[];
  /** Calendar connectors and the server env vars each still needs (empty = can be connected now). */
  connectors: { connectorId: string; name: string; available: boolean; missingEnv: string[] }[];
}
