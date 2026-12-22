import React from "react";
import ComparePage, { type CompareGuide } from "./ComparePage";
import { AURA } from "./auraCells";
import { CMP_SRC as S } from "./sources";

export const OBSIDIAN_COMPARE: CompareGuide = {
  slug: "obsidian",
  name: "Obsidian",
  metaTitle: "Aura vs Obsidian",
  metaDescription: "A sourced comparison of Aura and Obsidian: local Markdown files, sync and encryption, live co-editing, team permissions, SSO and AI.",
  heroTitle: "Aura and Obsidian, compared with sources",
  heroDescription:
    "Obsidian keeps your notes as Markdown files in a folder you own, with end-to-end encrypted Sync as an add-on. Aura is also Markdown, and adds team features: roles, live co-editing, SSO, SCIM and approval workflows.",
  fit: {
    other: "You work mostly alone or in a small group, want every note as a plain file on your own disk today, and like extending the app with plugins.",
    aura: "Your team needs per-note roles, single sign-on, provisioning and an audit log, or workflows with approval steps, while keeping notes in Markdown.",
  },
  stronger: [
    { text: "Notes are plain Markdown files in a local folder today. Aura's on-disk desktop vault is still in development.", sources: [S.obsidianStorage] },
    { text: "Sync is end-to-end encrypted, with version history. Aura encrypts only notes you lock with a password; the server can read the rest.", sources: [S.obsidianPricing] },
    { text: "The app is free, including for commercial use. A commercial licence is optional.", sources: [S.obsidianPricing] },
    { text: "Bases gives table views over your own note properties, with an API for plugins. Aura's table view covers built-in fields only.", sources: [S.obsidianBases, S.obsidianBasesApi] },
  ],
  featureIds: ["collab", "admin", "sso", "workflows", "ask", "meetings"],
  switchSlug: "obsidian",
  rows: [
    { capability: "Offline editing", aura: AURA.offline, other: { verdict: "yes", text: "The vault is a local folder.", sources: [S.obsidianStorage] } },
    { capability: "Plain files on disk", aura: AURA.files, other: { verdict: "yes", text: "Markdown files in a folder on your device.", sources: [S.obsidianStorage] } },
    { capability: "End-to-end encryption", aura: AURA.encryption, other: { verdict: "yes", text: "Sync is end-to-end encrypted.", sources: [S.obsidianPricing] } },
    { capability: "Live co-editing", aura: AURA.coedit, other: { verdict: "no", text: "Shared vaults sync between collaborators; there is no live co-editing.", sources: [S.obsidianCollab] } },
    { capability: "Roles and permissions", aura: { verdict: "yes", text: "Viewer, commenter, editor and owner roles per note, with expiring share links.", featureId: "collab" }, other: { verdict: "no", text: "Collaborators on a shared vault get the same access; only the owner invites.", sources: [S.obsidianCollab] } },
    { capability: "Database and table views", aura: AURA.views, other: { verdict: "yes", text: "Bases: table views over note properties.", sources: [S.obsidianBases] } },
    { capability: "Workspace Q&A with citations", aura: AURA.ask, other: { verdict: "unverified", text: "Possible through community plugins; not checked." } },
    { capability: "Meeting transcription", aura: AURA.meetings, other: { verdict: "unverified", text: "Not checked for this comparison." } },
    { capability: "MCP server", aura: AURA.mcp, other: { verdict: "unverified", text: "No official MCP server found; community plugins not checked." } },
    { capability: "Developer API", aura: AURA.api, other: { verdict: "partial", text: "A plugin API inside the app, including a Bases API. No hosted REST API checked.", sources: [S.obsidianBasesApi] } },
    { capability: "SAML SSO", aura: AURA.sso, other: { verdict: "unverified", text: "The pricing page does not mention SSO.", sources: [S.obsidianPricing] } },
    { capability: "SCIM and audit log", aura: { verdict: "yes", text: "SCIM 2.0 provisioning, and an audit log of AI policy, SCIM and API write events (no export yet).", featureId: "admin" }, other: { verdict: "unverified", text: "Not found on the pages read." } },
    { capability: "Self-hosting", aura: AURA.selfHost, other: { verdict: "partial", text: "The vault is local files you can keep anywhere; Sync and Publish are Obsidian's hosted services.", sources: [S.obsidianStorage, S.obsidianPricing] } },
    { capability: "Price", aura: AURA.price, other: { verdict: "yes", text: "App free. Sync $4 per user per month billed yearly ($5 monthly). Publish $8 per site per month billed yearly. Commercial licence $50 per user per year, optional.", sources: [S.obsidianPricing] } },
  ],
};

export default function CompareObsidianPage() {
  return <ComparePage guide={OBSIDIAN_COMPARE} />;
}
