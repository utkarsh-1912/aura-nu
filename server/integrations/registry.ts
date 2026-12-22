/** Connector registry and the public (function-free, secret-free) descriptors sent to the client. */
import type { ConnectorInfo } from "../../src/features/integrations/types";
import { github, jira, linear } from "./connectors/devtools";
import { resend, smtp } from "./connectors/email";
import { calendarFeed } from "./connectors/ics";
import { notion } from "./connectors/notion";
import { googleCalendar, googleDrive, microsoft365, slackApp } from "./connectors/oauthConnectors";
import { discordWebhook, incomingWebhook, make, n8n, outgoingWebhook, slackWebhook, teamsWebhook, zapier } from "./connectors/webhooks";
import type { ConnectorDef } from "./types";

export const CONNECTORS: ConnectorDef[] = [
  slackWebhook, teamsWebhook, discordWebhook, slackApp,
  resend, smtp,
  github, linear, jira,
  notion, googleDrive, microsoft365,
  calendarFeed, googleCalendar,
  outgoingWebhook, incomingWebhook,
  zapier, make, n8n,
];

const byId = new Map(CONNECTORS.map((c) => [c.id, c]));
export const getConnector = (id: string): ConnectorDef | undefined => byId.get(id);

/** Env vars a connector needs that are not set. Everything except the ICS feed also needs the encryption key. */
export function missingEnv(def: ConnectorDef, env: Record<string, string | undefined>, encryptionConfigured: boolean): string[] {
  const need = [...(def.envVars ?? [])];
  const storesSecrets = def.id !== "calendar_ics";
  const missing = need.filter((k) => !env[k]?.trim());
  if (storesSecrets && !encryptionConfigured) missing.unshift("INTEGRATIONS_ENCRYPTION_KEY");
  return missing;
}

export function describeConnector(def: ConnectorDef, env: Record<string, string | undefined>, encryptionConfigured: boolean): ConnectorInfo {
  const missing = missingEnv(def, env, encryptionConfigured);
  return {
    id: def.id, name: def.name, category: def.category, description: def.description, auth: def.auth,
    fields: def.fields,
    actions: def.actions.map(({ run: _run, ...a }) => a),
    triggers: def.triggers ?? [],
    envVars: [...(def.id === "calendar_ics" ? [] : ["INTEGRATIONS_ENCRYPTION_KEY"]), ...(def.envVars ?? [])],
    status: missing.length ? "requires_setup" : "available",
    missingEnv: missing,
    setup: def.setup,
    ...(def.docsUrl ? { docsUrl: def.docsUrl } : {}),
  };
}
