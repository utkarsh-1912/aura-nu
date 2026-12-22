import React from "react";
import UseCasePage, { type UseCaseGuide } from "./UseCasePage";
import { RegulatedIllustration } from "./illustrations";

export const REGULATED_USE_CASE: UseCaseGuide = {
  slug: "regulated",
  name: "Regulated teams",
  metaTitle: "Notes for regulated teams",
  metaDescription:
    "Workspace AI policy with a local-only mode, SAML or OIDC single sign-on, SCIM provisioning, an audit log, retention policies, legal hold and self-hosting, with the limits stated plainly.",
  heroTitle: "Notes and AI under your own rules",
  heroDescription:
    "Choose where note text may go: any cloud model, only self-hosted models, or only local ones. Sign people in through your identity provider, provision them with SCIM, and run Aura on infrastructure you choose.",
  illustration: <RegulatedIllustration />,
  steps: [
    { title: "Set the AI policy", body: "Pick cloud allowed, self-hosted only or local only for the organisation. The server enforces it for Ask, meeting transcription and meeting notes." },
    { title: "Connect your identity provider", body: "Register a SAML or OIDC provider, verify your email domains by DNS, run a test sign-in, then require SSO for those domains." },
    { title: "Provision, retain and audit", body: "Create and remove users through SCIM 2.0. Set retention for trash, versions and AI data, place legal holds, and export the audit log as CSV or JSON on Enterprise." },
    { title: "Choose where it runs", body: "Use the hosted service, or run the Docker image with Postgres in the region or on the premises you choose." },
  ],
  featureIds: ["ai", "sso", "admin", "selfhost", "encryption", "meetings"],
  limits: [
    "No SOC 2, ISO 27001, HIPAA or other certification or attestation, and no published third-party penetration test.",
    "Member invites and role changes are not audited yet. Retention runs daily, not continuously.",
    "No in-app data-residency selector and no customer-managed encryption keys. Data lives where your Postgres database runs.",
    "Sign-in uses Firebase Authentication, also when self-hosted.",
    "Notes that are not individually encrypted can be read by the server.",
    "No uptime commitment or SLA.",
  ],
  related: [
    { to: "/security", label: "Security overview" },
    { to: "/enterprise", label: "Enterprise" },
  ],
};

export default function UseCaseRegulatedPage() {
  return <UseCasePage guide={REGULATED_USE_CASE} />;
}
