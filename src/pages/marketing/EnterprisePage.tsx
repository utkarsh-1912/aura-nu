import React from "react";
import { Bot, ClipboardList, KeyRound, Monitor, ScanSearch, Users } from "lucide-react";
import { CheckList, CtaBand, FeatureCard, LinkButton, PageHero, Section, SectionHeading } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

export default function EnterprisePage() {
  usePageMeta({
    title: "Enterprise",
    description: "Aura for organisations: SCIM provisioning, role-based access, audit log, workspace AI policy with metering, and DLP scanning.",
    path: "/enterprise",
  });
  return (
    <>
      <PageHero
        eyebrow="Enterprise"
        title="Governance for the notes your organisation writes"
        description="Admins control who has access, which AI models may see content, and what leaves the workspace. Talk to us about a pilot."
        actions={
          <>
            <LinkButton to="/contact?topic=sales" variant="primary">Contact sales</LinkButton>
            <LinkButton to="/security">Security overview</LinkButton>
          </>
        }
      />
      <Section>
        <SectionHeading eyebrow="Controls" title="What admins get" />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <FeatureCard icon={<Users size={16} />} title="SCIM provisioning">
            A SCIM 2.0 endpoint for users and groups, authenticated with per-organisation tokens, so your identity provider can create and remove accounts.
          </FeatureCard>
          <FeatureCard icon={<KeyRound size={16} />} title="Role-based access">
            Organisation roles are checked on the server for every admin route. Notes are shared with viewer, commenter, editor or owner roles.
          </FeatureCard>
          <FeatureCard icon={<ClipboardList size={16} />} title="Audit log">
            Administrative actions are recorded with who, what and when, and are visible to organisation admins.
          </FeatureCard>
          <FeatureCard icon={<Bot size={16} />} title="AI policy and metering">
            Choose cloud allowed, self-hosted only or local only for each organisation. AI usage is metered and enforced against plan limits.
          </FeatureCard>
          <FeatureCard icon={<ScanSearch size={16} />} title="Data loss prevention">
            A built-in scanner finds secrets (cloud keys, tokens, private keys) and personal data (emails, card numbers, IBANs) so workflows can block or route them for approval.
          </FeatureCard>
          <FeatureCard icon={<Monitor size={16} />} title="Desktop app" status="In development">
            A native desktop app that stores the vault as Markdown files on disk, with a local model runtime.
          </FeatureCard>
        </div>
      </Section>
      <Section className="bg-sidebar">
        <div className="grid gap-10 md:grid-cols-2">
          <SectionHeading title="On the roadmap" description="Not available yet. We list these so you can plan, not as shipped features." />
          <CheckList
            items={[
              "Single sign-on (SAML / OIDC) configuration.",
              "Audit log export.",
              "Live co-editing across the whole app (the collaboration service is built and rolling out).",
              "Custom domains.",
            ]}
          />
        </div>
      </Section>
      <CtaBand title="Plan a pilot with your team" description="Tell us about your organisation and requirements. We reply by email." />
    </>
  );
}
