import React from "react";
import { Bot, Cloud, FileInput, Inbox, KeyRound, Link2, Lock, MessageSquare, Mic, Monitor, Plug, Server, ShieldCheck, Terminal, Users, Workflow } from "lucide-react";

/**
 * Single source for feature claims on the marketing site. Every entry describes something that exists
 * in this codebase; `status` marks anything not yet generally available. Keep it that way.
 */
export interface FeatureClaim {
  id: string;
  icon: React.ReactNode;
  title: string;
  summary: string;
  details: string[];
  status?: string;
}

export const FEATURES: FeatureClaim[] = [
  {
    id: "offline",
    icon: <Cloud size={16} />,
    title: "Offline-first sync",
    summary: "Every edit is saved on your device first and synced in the background, so a dropped connection never stops work.",
    details: [
      "Notes stay readable and editable with no connection.",
      "Changes from two devices are merged field by field.",
      "When the same text changed in two places, Aura keeps yours and saves the other version as a conflict copy. Nothing is silently overwritten.",
    ],
  },
  {
    id: "markdown",
    icon: <Link2 size={16} />,
    title: "Markdown, backlinks and search",
    summary: "Notes are Markdown. Link them with [[wikilinks]], see backlinks, and find anything with fast full-text search.",
    details: [
      "Backlinks and unlinked mentions for every note; renaming a note updates links to it.",
      "Typo-tolerant, ranked full-text search with filters.",
      "Smart folders built from rules on tags, folders and dates.",
      "Export any note as Markdown, HTML or JSON.",
    ],
  },
  {
    id: "import",
    icon: <FileInput size={16} />,
    title: "Bring your notes with you",
    summary: "Import exports from Notion, Evernote, Mem and Apple Notes, or a folder of Markdown files.",
    details: ["Notion export archives (.zip).", "Evernote exports (.enex).", "Mem exports (.zip, extracted folder or legacy .json).", "Apple Notes exports and plain Markdown files, such as an Obsidian vault."],
  },
  {
    id: "ai",
    icon: <Bot size={16} />,
    title: "AI that you choose, or none",
    summary: "AI is optional. Connect a self-hosted, OpenAI-compatible model or a cloud provider, and set a workspace AI policy.",
    details: [
      "Works with OpenAI-compatible endpoints such as vLLM, Ollama or LM Studio, and with Gemini.",
      "Workspace policy: cloud allowed, self-hosted only, or local only.",
      "AI usage is metered against your plan. When no model is available, Aura says so instead of inventing an answer.",
    ],
  },
  {
    id: "workflows",
    icon: <Workflow size={16} />,
    title: "Workflow designer with approvals",
    summary: "Turn notes into work: triggers, AI steps, branches, loops and human approval steps on a visual canvas.",
    details: [
      "Starter templates, including meeting notes to action items to reminders, doc review and approval, a decision log and knowledge verification.",
      "Approval steps can be assigned to a named person.",
      "Approval steps that pause a run until the right role approves.",
      "Durable runs that resume after a crash, with per-run budgets and history.",
    ],
  },
  {
    id: "collab",
    icon: <Users size={16} />,
    title: "Sharing and live co-editing",
    summary: "Share notes with roles and edit together with live presence, backed by a conflict-free document model.",
    details: ["Viewer, commenter, editor and owner roles with inheritance.", "Signed, expiring share links.", "Live cursors and presence while co-editing."],
    status: "Rolling out",
  },
  {
    id: "admin",
    icon: <ShieldCheck size={16} />,
    title: "Admin controls",
    summary: "Role-based access, SCIM user provisioning, an audit log, retention policies and legal hold for organisations.",
    details: ["Role checks enforced on the server for every organisation route.", "SCIM 2.0 provisioning endpoint with per-organisation tokens.", "Audit log of administrative actions, exportable as CSV or JSON on Enterprise.", "Retention policies with a dry run before purging, and legal hold on users or the whole organisation."],
  },
  {
    id: "encryption",
    icon: <Lock size={16} />,
    title: "Per-note encryption",
    summary: "Encrypt the body of any note with a password. The key never leaves your device.",
    details: ["AES-GCM with a PBKDF2-SHA256 derived key.", "Title, folder and tags stay visible; the body is ciphertext.", "There is no recovery: a forgotten password means the note cannot be opened."],
  },
  {
    id: "meetings",
    icon: <Mic size={16} />,
    title: "Bot-free meeting capture",
    summary: "Record a meeting from your own device. No bot joins the call. The transcript becomes a meeting note whose decisions and action items link back to the moments they came from.",
    details: [
      "Recording starts only after you confirm that everyone in the meeting knows and agrees. A visible indicator shows while it runs.",
      "Records the microphone and, where the browser allows it, the audio of a shared tab.",
      "Transcribed by the speech-to-text provider your workspace configured, under the workspace AI policy. Self-hosted Whisper-compatible servers work.",
      "Raw audio is deleted after transcription unless you choose to keep it.",
      "A decision or action item with no valid transcript citation is dropped, and the note says how many were dropped.",
      "With no AI provider, the note holds the timestamped transcript only and says why.",
      "A Meetings page lists the next 24 hours from a connected Google or Microsoft 365 calendar, starts a note from an event, and collects open action items from meeting notes.",
    ],
    status: "Beta",
  },
  {
    id: "ask",
    icon: <MessageSquare size={16} />,
    title: "Ask your workspace, with citations",
    summary: "Ask a question across your notes and get an answer that cites the notes it used, with the quoted passage for each citation.",
    details: [
      "Every citation maps to a real note and a verbatim quote.",
      "Uses the models your workspace AI policy allows.",
      "Without an AI provider, Aura returns the most relevant passages and no answer.",
    ],
  },
  {
    id: "inbox",
    icon: <Inbox size={16} />,
    title: "Inbox for approvals and mentions",
    summary: "One place for the workflow approvals waiting on you, unread @mentions, due reminders and recent meeting action items.",
    details: [
      "Approve or reject a waiting workflow step, with an optional comment.",
      "Steps assigned to someone else cannot be decided by you.",
      "Approvals are decided on the device where the workflow run started.",
    ],
  },
  {
    id: "sso",
    icon: <KeyRound size={16} />,
    title: "Enterprise single sign-on",
    summary: "SAML or OpenID Connect sign-in with your identity provider, on DNS-verified domains, with an option to require it.",
    details: [
      "Setup guides for Okta, Microsoft Entra ID and Google Workspace.",
      "Require SSO can only be turned on after a domain is verified and a test sign-in succeeded.",
      "Break-glass accounts outside the enforced domains keep admins from being locked out.",
    ],
  },
  {
    id: "developer",
    icon: <Terminal size={16} />,
    title: "REST API and MCP server",
    summary: "Read, search and write notes from scripts and from AI agents that speak the Model Context Protocol, with scoped personal access tokens.",
    details: [
      "REST API v1 with an OpenAPI 3.1 description, cursor pagination and revision checks.",
      "MCP tools: search_notes, get_note, create_note, append_to_note, list_folders and ask_workspace.",
      "Tokens have scopes and optional expiry and can be revoked. Only a hash is stored.",
      "Locked and encrypted notes are never returned. Note content is passed to agents marked as untrusted data.",
    ],
  },
  {
    id: "integrations",
    icon: <Plug size={16} />,
    title: "Integrations and webhooks",
    summary: "Connect Slack, Microsoft Teams, GitHub, Linear, Jira, Notion, Google Drive and Calendar, Microsoft 365, email and webhooks, and use them from workflows.",
    details: [
      "Workflows can create GitHub, Linear and Jira issues, post messages, send email and export notes.",
      "Every integration step in a workflow waits for a person to approve it.",
      "Signed outgoing webhooks, and signed incoming webhooks that start workflows.",
      "Credentials are sealed with AES-256-GCM on the server and never sent back to the browser.",
    ],
  },
  {
    id: "selfhost",
    icon: <Server size={16} />,
    title: "Self-hosting",
    summary: "Run Aura on your own infrastructure as a Docker image with Postgres, in the region or on the premises you choose.",
    details: [
      "Docker Compose setup, or Node 22 with Postgres 14 or later.",
      "Sign-in still uses Firebase Authentication, also when self-hosted.",
    ],
  },
  {
    id: "desktop",
    icon: <Monitor size={16} />,
    title: "Desktop app",
    summary: "A native desktop app that keeps your vault as plain Markdown files on disk.",
    details: ["Vault on disk, editable in any editor.", "Quick capture from anywhere.", "Local model runtime."],
    status: "In development",
  },
];
