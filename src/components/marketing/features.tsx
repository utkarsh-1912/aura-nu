import React from "react";
import { Bot, Cloud, FileInput, Link2, Lock, Monitor, ShieldCheck, Users, Workflow } from "lucide-react";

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
      "Starter templates, including meeting notes to action items to reminders.",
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
    summary: "Role-based access, SCIM user provisioning and an audit log for organisations.",
    details: ["Role checks enforced on the server for every organisation route.", "SCIM 2.0 provisioning endpoint with per-organisation tokens.", "Audit log of administrative actions."],
  },
  {
    id: "encryption",
    icon: <Lock size={16} />,
    title: "Per-note encryption",
    summary: "Encrypt the body of any note with a password. The key never leaves your device.",
    details: ["AES-GCM with a PBKDF2-SHA256 derived key.", "Title, folder and tags stay visible; the body is ciphertext.", "There is no recovery: a forgotten password means the note cannot be opened."],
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
