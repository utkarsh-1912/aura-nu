import React from "react";
import ComparePage, { type CompareGuide } from "./ComparePage";
import { AURA } from "./auraCells";
import { CMP_SRC as S } from "./sources";

export const EVERNOTE_COMPARE: CompareGuide = {
  slug: "evernote",
  name: "Evernote",
  metaTitle: "Aura vs Evernote",
  metaDescription: "A sourced comparison of Aura and Evernote: plans and limits, AI features, transcription, MCP, SSO, export formats and self-hosting.",
  heroTitle: "Aura and Evernote, compared with sources",
  heroDescription:
    "Evernote is a long-running notes app with AI search, transcription and an MCP connection. Aura stores notes as Markdown, lets your workspace choose or self-host its AI model, and adds approval workflows and self-hosting.",
  fit: {
    other: "You want a familiar personal notes app with mobile clients, AI transcription and summaries, and you are fine with its plan limits.",
    aura: "You want Markdown notes with backlinks, a workspace AI policy that can keep note text off cloud models, team roles and SSO, or a deployment you run yourself.",
  },
  stronger: [
    { text: "AI Transcribe for meeting summaries and transcripts, AI Edit and semantic search, listed as product features. Aura's meeting capture is in beta.", sources: [S.evernotePlans] },
    { text: "Use your notes from Claude, ChatGPT and other MCP-compatible tools.", sources: [S.evernotePlans] },
    { text: "An established product with Free, Starter, Advanced and Flexible plans, a 7-day trial on paid plans and an Enterprise offering.", sources: [S.evernotePlans, S.evernotePlanChanges] },
  ],
  featureIds: ["markdown", "ai", "workflows", "admin", "selfhost", "import"],
  switchSlug: "evernote",
  rows: [
    { capability: "Offline notes", aura: AURA.offline, other: { verdict: "yes", text: "Offline notes are listed as a core feature; the plan breakdown is not shown.", sources: [S.evernotePlans] } },
    { capability: "Free plan", aura: AURA.price, other: { verdict: "partial", text: "Free is limited to 50 notes, 1 notebook and 1 synced device.", sources: [S.evernotePlans] } },
    { capability: "Open file format", aura: AURA.files, other: { verdict: "partial", text: "Export notes and notebooks as ENEX or HTML.", sources: [S.evernoteExport] } },
    { capability: "Meeting transcription", aura: AURA.meetings, other: { verdict: "yes", text: "AI Transcribe for meeting summaries and transcripts.", sources: [S.evernotePlans] } },
    { capability: "AI search and Q&A", aura: AURA.ask, other: { verdict: "yes", text: "AI Assistant and Semantic Search. Whether answers cite notes was not checked.", sources: [S.evernotePlans] } },
    { capability: "Choice of AI model, self-hosted or local", aura: AURA.models, other: { verdict: "unverified", text: "No model choice mentioned on the plans page." } },
    { capability: "MCP", aura: AURA.mcp, other: { verdict: "yes", text: "Use notes from MCP-compatible tools.", sources: [S.evernotePlans] } },
    { capability: "Developer API", aura: AURA.api, other: { verdict: "unverified", text: "Not checked for this comparison." } },
    { capability: "Workflows with approvals", aura: AURA.workflows, other: { verdict: "unverified", text: "Not found on the plans page." } },
    { capability: "SSO", aura: AURA.sso, other: { verdict: "yes", text: "Listed in the Enterprise section.", sources: [S.evernotePlans] } },
    { capability: "Activity or audit log", aura: AURA.audit, other: { verdict: "yes", text: "Activity logs, listed in the Enterprise section.", sources: [S.evernotePlans] } },
    { capability: "SCIM provisioning", aura: AURA.scim, other: { verdict: "unverified", text: "Not found on the plans page." } },
    { capability: "Self-hosting", aura: AURA.selfHost, other: { verdict: "unverified", text: "Not mentioned on the pages read." } },
    { capability: "Price", aura: AURA.price, other: { verdict: "unverified", text: "The plans page did not show prices when read. Personal and Professional were replaced by Starter and Advanced.", sources: [S.evernotePlans, S.evernotePlanChanges] } },
  ],
};

export default function CompareEvernotePage() {
  return <ComparePage guide={EVERNOTE_COMPARE} />;
}
