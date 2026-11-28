import React from "react";
import { Alert } from "../../ui";
import { CheckList, CtaBand, LinkButton, PageHero, Section } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const SECTIONS: { id: string; title: string; items: string[] }[] = [
  {
    id: "auth",
    title: "Authentication",
    items: [
      "Accounts are managed with Firebase Authentication.",
      "Every API request must carry a Firebase ID token. The server verifies its signature, issuer and audience before identifying the user. In production, identity is never taken from a client-supplied header.",
      "API routes are rate limited and standard security headers are set.",
    ],
  },
  {
    id: "access",
    title: "Access control",
    items: [
      "Organisation roles are checked on the server for admin routes; non-members get a not-found response.",
      "Notes are shared with viewer, commenter, editor or owner roles. Share links are signed and expire.",
      "A share can never grant more access than the person sharing has.",
    ],
  },
  {
    id: "audit",
    title: "Audit log",
    items: ["Administrative actions are written to an audit log on the server and shown to organisation admins.", "Audit log export is on the roadmap."],
  },
  {
    id: "encryption",
    title: "Per-note encryption",
    items: [
      "Any note can be encrypted with a password. Its body is encrypted on your device with AES-GCM, using a key derived with PBKDF2-SHA256 (600,000 iterations).",
      "The password and key never leave the device; only the ciphertext of the body is synced. Title, folder, tags and dates stay visible so the note can be organised.",
      "There is no recovery. If the password is lost, the note cannot be opened by you or by us.",
    ],
  },
  {
    id: "dlp",
    title: "Data loss prevention",
    items: [
      "A scanner detects secrets such as cloud access keys, API tokens and private keys, and personal data such as emails, phone numbers, card numbers and IBANs.",
      "Workflows can scan a note before it is published and route findings to an approval step.",
    ],
  },
  {
    id: "ai",
    title: "AI policy",
    items: [
      "AI is optional and works only with a model your workspace has connected.",
      "Each organisation sets a policy: cloud allowed, self-hosted only, or local only. Requests that would break the policy are refused.",
      "Note content sent to a model is marked as untrusted input, and AI usage is metered per organisation.",
      "When no model is available the product says so; it does not generate placeholder answers.",
    ],
  },
  {
    id: "data",
    title: "Your data",
    items: [
      "Notes are stored as Markdown. Any note can be exported as Markdown, HTML or JSON.",
      "Offline edits are kept on the device and synced later. Conflicting edits are preserved as conflict copies, never silently dropped.",
    ],
  },
];

export default function SecurityPage() {
  usePageMeta({
    title: "Security",
    description:
      "How Aura protects your notes: verified Firebase ID tokens, server-side role checks, audit log, per-note encryption, DLP scanning and workspace AI policy.",
    path: "/security",
  });
  return (
    <>
      <PageHero
        eyebrow="Security"
        title="How Aura protects your notes"
        description="A plain description of the controls in the product today. Where something is not built yet, we say so."
        actions={<LinkButton to="/contact?topic=security">Ask a security question</LinkButton>}
      />
      <Section>
        <Alert tone="info" title="No certifications claimed">
          Aura does not hold SOC 2, ISO 27001 or similar certifications today. If you need a security questionnaire answered, contact us.
        </Alert>
        <div className="mt-12 grid gap-x-12 gap-y-12 md:grid-cols-2">
          {SECTIONS.map((s) => (
            <section key={s.id} id={s.id} className="scroll-mt-20 space-y-4" aria-labelledby={`${s.id}-h`}>
              <h2 id={`${s.id}-h`} className="text-[18px] font-semibold tracking-tight text-fg">{s.title}</h2>
              <CheckList items={s.items} />
            </section>
          ))}
        </div>
      </Section>
      <Section className="bg-sidebar">
        <div className="max-w-2xl space-y-3">
          <h2 className="text-[20px] font-semibold tracking-tight text-fg">Reporting a vulnerability</h2>
          <p className="text-[15px] leading-relaxed text-fg-muted">
            Report security issues privately through the contact page with the Security topic. Please do not put exploit details in public issues.
          </p>
          <LinkButton to="/contact?topic=security" size="md">Report an issue</LinkButton>
        </div>
      </Section>
      <CtaBand />
    </>
  );
}
