import React from "react";
import ComparePage, { type CompareGuide } from "./ComparePage";
import { AURA } from "./auraCells";
import { CMP_SRC as S } from "./sources";

export const APPLE_NOTES_COMPARE: CompareGuide = {
  slug: "apple-notes",
  name: "Apple Notes",
  metaTitle: "Aura vs Apple Notes",
  metaDescription: "A sourced comparison of Aura and Apple Notes: sharing and collaboration, locked notes, recording and transcription, Markdown export and team controls.",
  heroTitle: "Aura and Apple Notes, compared with sources",
  heroDescription:
    "Apple Notes is built into Apple devices, with iCloud sharing, locked notes, and recording with transcripts in recent releases. Aura is a cross-platform Markdown workspace with team roles, SSO, an API and approval workflows.",
  fit: {
    other: "Everyone involved uses Apple devices and an Apple Account, and you want quick capture with nothing to set up.",
    aura: "Your team uses a mix of devices, needs single sign-on, provisioning and an audit log, or wants notes in Markdown with backlinks, an API and workflows.",
  },
  stronger: [
    { text: "Sharing with edit or view-only access, co-owners, and an activity view of who changed what and when.", sources: [S.appleNotesShare] },
    { text: "Locked notes can use the device passcode with Face ID or Touch ID, across devices on the same Apple Account.", sources: [S.appleNotesLock] },
    { text: "Call recordings and transcripts saved into Notes on iOS 26, according to press coverage.", sources: [S.appleNotes9to5] },
  ],
  featureIds: ["markdown", "admin", "sso", "developer", "workflows", "offline"],
  switchSlug: "apple-notes",
  rows: [
    { capability: "Sharing and collaboration", aura: { verdict: "yes", text: "Per-note roles and expiring share links; live co-editing is rolling out.", featureId: "collab" }, other: { verdict: "yes", text: "Share with chosen people or anyone with the link; collaborators need an Apple Account with Notes in iCloud.", sources: [S.appleNotesShare] } },
    { capability: "Locked or encrypted notes", aura: AURA.encryption, other: { verdict: "yes", text: "Lock notes with the device passcode or a separate password. Apple cannot recover a forgotten password. Locked notes cannot be shared.", sources: [S.appleNotesLock, S.appleNotesShare] } },
    { capability: "Meeting or call transcription", aura: AURA.meetings, other: { verdict: "yes", text: "Call recordings and transcripts in Notes on iOS 26 (third-party report).", sources: [S.appleNotes9to5] } },
    { capability: "Markdown", aura: { verdict: "yes", text: "Notes are Markdown, with [[wikilinks]] and backlinks.", featureId: "markdown" }, other: { verdict: "partial", text: "Export as Markdown on recent macOS. Markdown import is reported differently by different sources.", sources: [S.appleNotesExport, S.appleNotesInsider] } },
    { capability: "Platforms", aura: AURA.platforms, other: { verdict: "unverified", text: "Apple devices; access from other platforms not checked." } },
    { capability: "Workspace Q&A with citations", aura: AURA.ask, other: { verdict: "unverified", text: "Not checked for this comparison." } },
    { capability: "Choice of AI model, self-hosted or local", aura: AURA.models, other: { verdict: "unverified", text: "Not checked for this comparison." } },
    { capability: "MCP server or developer API", aura: AURA.api, other: { verdict: "unverified", text: "No API found on the pages read." } },
    { capability: "Workflows with approvals", aura: AURA.workflows, other: { verdict: "unverified", text: "Not checked for this comparison." } },
    { capability: "SSO, SCIM and audit log", aura: { verdict: "yes", text: "SAML or OIDC SSO, SCIM 2.0, and an audit log of policy, SCIM and API events.", featureId: "sso" }, other: { verdict: "unverified", text: "No organisation controls found on the pages read." } },
    { capability: "Self-hosting", aura: AURA.selfHost, other: { verdict: "unverified", text: "Notes sync through iCloud; self-hosting not found." } },
  ],
};

export default function CompareAppleNotesPage() {
  return <ComparePage guide={APPLE_NOTES_COMPARE} />;
}
