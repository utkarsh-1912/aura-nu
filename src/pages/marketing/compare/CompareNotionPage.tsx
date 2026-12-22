import React from "react";
import ComparePage, { type CompareGuide } from "./ComparePage";
import { AURA } from "./auraCells";
import { CMP_SRC as S } from "./sources";

export const NOTION_COMPARE: CompareGuide = {
  slug: "notion",
  name: "Notion",
  metaTitle: "Aura vs Notion",
  metaDescription: "A sourced comparison of Aura and Notion: offline use, AI model choice, meeting capture, API and MCP, SSO, self-hosting and certifications.",
  heroTitle: "Aura and Notion, compared with sources",
  heroDescription:
    "Notion is a mature connected workspace with databases, agents and enterprise certifications. Aura is a Markdown notes workspace that works offline first, lets you pick or self-host the AI model, and can run on your own servers.",
  fit: {
    other: "You want databases with custom properties, a large template and integration ecosystem, and a vendor with SOC 2, ISO 27001 and a HIPAA BAA on Enterprise.",
    aura: "You want notes that work offline without choosing pages, AI that can be limited to self-hosted or local models, approval steps in workflows, or a deployment on your own infrastructure.",
  },
  stronger: [
    { text: "Independent audits: SOC 2, ISO 27001, ISMAP and BSI C5, with ISO 27701 and 27018 privacy attestations. Aura has none.", sources: [S.notionSecurity] },
    { text: "A HIPAA Business Associate Agreement and data residency on Enterprise.", sources: [S.notionSecurity] },
    { text: "AI connectors that answer from Slack, Google Drive, GitHub, Jira and more, with citations that respect source permissions. Aura's Ask answers from Aura notes only.", sources: [S.notionConnectors] },
    { text: "Databases with column permissions, and agents with a Skills library and an Agent SDK in beta.", sources: [S.notionReleases] },
    { text: "Customer-managed encryption keys on Enterprise. Aura has no customer-managed keys.", sources: [S.notionSecurity] },
  ],
  featureIds: ["offline", "ai", "workflows", "selfhost", "meetings", "developer"],
  switchSlug: "notion",
  rows: [
    {
      capability: "Offline editing",
      aura: AURA.offline,
      other: { verdict: "partial", text: "Offline view and edit on desktop and mobile. On Free you choose pages to download; paid plans also download recents and favourites.", sources: [S.notionOffline, S.notionPricing] },
    },
    { capability: "Open file format", aura: AURA.files, other: { verdict: "partial", text: "Export to Markdown & CSV or HTML on request.", sources: [S.notionExport] } },
    { capability: "Live co-editing", aura: AURA.coedit, other: { verdict: "unverified", text: "Not checked against a Notion page for this comparison." } },
    { capability: "Database and table views", aura: AURA.views, other: { verdict: "yes", text: "Databases, including column permissions.", sources: [S.notionReleases] } },
    { capability: "Meeting transcription", aura: AURA.meetings, other: { verdict: "yes", text: "AI Meeting Notes on Enterprise; Notetaker syncs with the calendar.", sources: [S.notionPricing, S.notionReleases] } },
    { capability: "Workspace Q&A with citations", aura: AURA.ask, other: { verdict: "yes", text: "Answers cite sources, including connected tools.", sources: [S.notionConnectors] } },
    {
      capability: "Choice of AI model, self-hosted or local",
      aura: AURA.models,
      other: { verdict: "partial", text: "Admin model controls and an Auto model router; bring-your-own-key is a private alpha on Enterprise.", sources: [S.notionReleases] },
    },
    { capability: "MCP server", aura: AURA.mcp, other: { verdict: "yes", text: "Notion MCP server, shipped with release 2.53.", sources: [S.notionOffline] } },
    { capability: "Developer API", aura: AURA.api, other: { verdict: "yes", text: "HTTP API documented on the developer site.", sources: [S.notionDevelopers] } },
    { capability: "SAML SSO", aura: AURA.sso, other: { verdict: "yes", text: "SAML SSO on Enterprise.", sources: [S.notionPricing] } },
    { capability: "SCIM provisioning", aura: AURA.scim, other: { verdict: "yes", text: "SCIM on Enterprise.", sources: [S.notionPricing] } },
    { capability: "Audit log", aura: AURA.audit, other: { verdict: "yes", text: "Audit log on Enterprise, with DLP and SIEM connections.", sources: [S.notionPricing, S.notionSecurity] } },
    { capability: "Self-hosting", aura: AURA.selfHost, other: { verdict: "unverified", text: "The pricing page does not mention self-hosting.", sources: [S.notionPricing] } },
    { capability: "Certifications", aura: AURA.certs, other: { verdict: "yes", text: "SOC 2, ISO 27001, ISMAP, BSI C5; HIPAA BAA on Enterprise.", sources: [S.notionSecurity] } },
    { capability: "Data residency", aura: { verdict: "partial", text: "Data lives in the region of the Postgres database you choose, hosted or self-hosted. No in-app region selector." }, other: { verdict: "yes", text: "Store data in a chosen region on Enterprise.", sources: [S.notionSecurity] } },
    { capability: "Price", aura: AURA.price, other: { verdict: "yes", text: "Free $0, Plus $10, Business $20 per seat per month; Enterprise custom.", sources: [S.notionPricing] } },
  ],
};

export default function CompareNotionPage() {
  return <ComparePage guide={NOTION_COMPARE} />;
}
