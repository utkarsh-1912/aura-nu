import React from "react";
import UseCasePage, { type UseCaseGuide } from "./UseCasePage";
import { EngineeringIllustration } from "./illustrations";

export const ENGINEERING_USE_CASE: UseCaseGuide = {
  slug: "engineering",
  name: "Engineering teams",
  metaTitle: "Notes for engineering teams",
  metaDescription:
    "An MCP server and REST API for your notes, GitHub, Linear and Jira issues from workflows, and signed webhooks in and out.",
  heroTitle: "Your team's notes, reachable from code and agents",
  heroDescription:
    "Point Claude, Cursor or any MCP client at Aura to search and write notes. Script against the REST API. Let workflows file GitHub, Linear or Jira issues once a person approves.",
  illustration: <EngineeringIllustration />,
  steps: [
    { title: "Create a scoped token", body: "In Settings > Developer, create a personal access token with only the scopes you need, and an expiry if you want one." },
    { title: "Connect an agent or script", body: "Add the MCP endpoint to your agent, or call the REST API. The OpenAPI 3.1 description is served by the API itself." },
    { title: "Connect your trackers", body: "Add GitHub, Linear or Jira with an API token. Aura checks the credential with the provider before saving it." },
    { title: "Automate with approval", body: "Workflows can create issues, post messages or call webhooks. Each integration step pauses until a person approves it." },
  ],
  featureIds: ["developer", "integrations", "workflows", "markdown", "ask"],
  limits: [
    "The API and MCP server see only the token owner's own notes, not notes shared with them.",
    "MCP uses a bearer token in a header. OAuth sign-in for MCP clients is not implemented yet, and there is no streaming.",
    "The flows:run scope is reserved; workflows cannot be started through the API yet. Use a signed incoming webhook instead.",
    "Workflows started by webhooks run in the app while it is open.",
    "Rate limits are counted per server instance.",
  ],
  related: [
    { to: "/compare/obsidian", label: "Aura vs Obsidian" },
    { to: "/switch/obsidian", label: "Move an Obsidian vault" },
  ],
};

export default function UseCaseEngineeringPage() {
  return <UseCasePage guide={ENGINEERING_USE_CASE} />;
}
