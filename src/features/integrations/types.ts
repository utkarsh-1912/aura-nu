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
