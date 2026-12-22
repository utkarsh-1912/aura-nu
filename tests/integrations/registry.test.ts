// @vitest-environment node
import { describe, it, expect } from "vitest";
import { CONNECTORS, describeConnector, getConnector, missingEnv } from "../../server/integrations/registry";

const ACTION_IDS = ["send_message", "send_email", "send_event", "create_issue", "add_comment", "list_repos", "list_teams", "create_event", "list_events", "export_note", "import_note"];

describe("connector registry", () => {
  it("has unique ids and canonical action ids", () => {
    const ids = CONNECTORS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CONNECTORS) for (const a of c.actions) expect(ACTION_IDS).toContain(a.id);
  });
  it("includes every connector of the brief", () => {
    for (const id of ["webhook_out", "webhook_in", "slack_webhook", "teams_webhook", "discord_webhook", "resend", "smtp", "github", "linear", "jira", "notion", "zapier", "make", "n8n", "calendar_ics", "google_drive", "google_calendar", "slack_app", "microsoft365"]) {
      expect(getConnector(id), id).toBeDefined();
    }
  });
  it("marks OAuth connectors 'requires_setup' with their env vars until configured", () => {
    const d = describeConnector(getConnector("google_drive")!, {}, true);
    expect(d.status).toBe("requires_setup");
    expect(d.missingEnv).toEqual(["GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "AURA_PUBLIC_URL"]);
    const ok = describeConnector(getConnector("google_drive")!, { GOOGLE_OAUTH_CLIENT_ID: "a", GOOGLE_OAUTH_CLIENT_SECRET: "b", AURA_PUBLIC_URL: "https://app.example" }, true);
    expect(ok.status).toBe("available");
  });
  it("requires the encryption key for every connector that stores secrets (not the ICS feed)", () => {
    expect(missingEnv(getConnector("github")!, {}, false)).toEqual(["INTEGRATIONS_ENCRYPTION_KEY"]);
    expect(missingEnv(getConnector("calendar_ics")!, {}, false)).toEqual([]);
    expect(describeConnector(getConnector("slack_webhook")!, {}, true).status).toBe("available");
  });
  it("descriptors are plain JSON (no functions) and every external action is flagged", () => {
    for (const c of CONNECTORS) {
      const d = describeConnector(c, {}, true);
      expect(JSON.parse(JSON.stringify(d))).toEqual(d);
      for (const a of d.actions) if (["send_message", "send_email", "send_event", "create_issue", "add_comment", "create_event", "export_note"].includes(a.id)) expect(a.external).toBe(true);
      expect(d.setup.length).toBeGreaterThan(0);
    }
  });
  it("secret fields are declared secret", () => {
    for (const c of CONNECTORS) for (const f of c.fields) if (/token|apiKey|password|^url$/i.test(f.key)) expect(f.secret, `${c.id}.${f.key}`).toBe(true);
  });
});
