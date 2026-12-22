import type { AuraCell } from "./ComparePage";

/**
 * Aura's side of every comparison table, written once so the pages never disagree.
 * Each cell states what the code on main does (see docs/*.md); featureId must exist in the claims file.
 */
export const AURA: Record<string, AuraCell> = {
  offline: { verdict: "yes", text: "Every note is saved on the device first and synced in the background. No per-page opt-in.", featureId: "offline" },
  files: {
    verdict: "partial",
    text: "Notes are Markdown and export as Markdown (with attachments, as a .zip), PDF, HTML or JSON. A desktop app that keeps the vault as files on disk is in development.",
    featureId: "markdown",
  },
  coedit: { verdict: "partial", text: "Live co-editing with presence is rolling out. It needs an always-on server, not a serverless host.", featureId: "collab" },
  views: { verdict: "partial", text: "Board, table, calendar and list views over built-in note fields (status, tags, folder, dates). No custom properties.", },
  meetings: {
    verdict: "partial",
    text: "Bot-free capture in the browser, in beta. Decisions and action items cite transcript timestamps. Needs a speech-to-text provider.",
    featureId: "meetings",
  },
  ask: { verdict: "yes", text: "Ask your workspace returns answers that cite notes with a verbatim quote, or passages only when no model is set up.", featureId: "ask" },
  models: {
    verdict: "yes",
    text: "Any OpenAI-compatible endpoint (vLLM, Ollama, LM Studio) or Gemini. Workspace policy: cloud allowed, self-hosted only, or local only.",
    featureId: "ai",
  },
  mcp: { verdict: "yes", text: "Built-in MCP server over HTTP with scoped tokens. No OAuth for MCP yet.", featureId: "developer" },
  api: { verdict: "yes", text: "REST API v1 with an OpenAPI 3.1 description and scoped personal access tokens.", featureId: "developer" },
  integrations: {
    verdict: "yes",
    text: "Slack, Teams, GitHub, Linear, Jira, Notion, Google Drive and Calendar, Microsoft 365, email and webhooks. Each workflow step that uses one waits for approval.",
    featureId: "integrations",
  },
  workflows: { verdict: "yes", text: "Visual workflow designer with triggers, AI steps and human approval steps.", featureId: "workflows" },
  sso: { verdict: "yes", text: "SAML or OIDC through Firebase Identity Platform, DNS-verified domains, optional enforcement.", featureId: "sso" },
  scim: { verdict: "yes", text: "SCIM 2.0 provisioning with per-organisation tokens.", featureId: "admin" },
  audit: { verdict: "partial", text: "Audit log of AI policy, SCIM, API write, retention and legal hold events, exportable as CSV or JSON on Enterprise. Member invites and role changes are not audited yet.", featureId: "admin" },
  encryption: { verdict: "partial", text: "Optional per-note password encryption on the device. Notes that are not encrypted can be read by the server.", featureId: "encryption" },
  selfHost: { verdict: "yes", text: "Docker image with Postgres, in the region you choose. Sign-in still uses Firebase Authentication.", featureId: "selfhost" },
  certs: { verdict: "no", text: "No SOC 2, ISO 27001 or HIPAA certification or attestation." },
  retention: { verdict: "yes", text: "Per-organisation retention for trash, versions, AI data and the audit log, with a dry run before any purge, and legal hold on users or the whole organisation.", featureId: "admin" },
  platforms: { verdict: "partial", text: "Web app that installs as a PWA on desktop and phone. The native desktop app is in development." },
  price: { verdict: "yes", text: "Free workspace to start. Paid plans are on the pricing page." },
};
