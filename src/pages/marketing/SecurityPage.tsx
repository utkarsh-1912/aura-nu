/// <reference types="vite/client" />
import React from "react";
import { Bot, ClipboardList, Database, Gauge, KeyRound, ScanSearch, ShieldCheck, ShieldOff } from "lucide-react";
import { cn } from "../../ui";
import { CheckList, Container, CtaBand, Eyebrow, LinkButton, PageHero, SectionHeading } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

/** Configured per deployment. When unset we point to the contact page instead of inventing an address. */
const CONTACT_EMAIL: string = ((import.meta.env.VITE_CONTACT_EMAIL as string | undefined) ?? "").trim();
const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(CONTACT_EMAIL);

type Tone = "accent" | "success" | "warning" | "danger" | "neutral";
const BAR: Record<Tone, string> = { accent: "bg-accent", success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-fg-subtle" };

interface Control {
  id: string;
  tone: Tone;
  icon: React.ReactNode;
  title: string;
  items: string[];
  limits?: string;
}

/** Every statement here maps to code: server/auth.ts, server/orgAccess.ts, server/sharesRoutes.ts, src/core/vaultCrypto.ts, src/ai/router.ts, src/ai/retrieval.ts, src/core/dlp.ts, server/app.ts. */
const CONTROLS: Control[] = [
  {
    id: "authentication",
    tone: "accent",
    icon: <KeyRound size={16} />,
    title: "Authentication",
    items: [
      "Accounts are managed with Firebase Authentication.",
      "Every API request carries a Firebase ID token. The server verifies its RS256 signature against Google's published keys, and checks the issuer and audience for this project, before identifying the user.",
      "In production, identity is never taken from a client-supplied header.",
    ],
  },
  {
    id: "authorisation",
    tone: "accent",
    icon: <ShieldCheck size={16} />,
    title: "Authorisation",
    items: [
      "Organisation roles (owner, admin, billing admin, department lead, member) are checked on the server for every organisation route.",
      "Organisation membership is verified on each request. Non-members get a not-found response, so organisation ids cannot be probed.",
      "Notes and folders are shared through per-note grants with viewer, commenter, editor or owner roles and an optional expiry.",
      "Share links are signed, expire after at most 90 days, and can never grant more than the stored share behind them.",
    ],
  },
  {
    id: "data",
    tone: "success",
    icon: <Database size={16} />,
    title: "Your data",
    items: [
      "Notes are Markdown. Any note can be exported as Markdown, HTML or JSON.",
      "Any note can be encrypted with a password: the body is encrypted on your device with AES-256-GCM, using a key derived with PBKDF2-SHA256 (600,000 iterations). Only ciphertext is synced.",
      "Title, folder, tags and dates of an encrypted note stay visible so it can be organised.",
      "There is no recovery. If the password is lost, neither you nor we can open the note.",
    ],
    limits: "PBKDF2 is not memory-hard, so use a long passphrase for encrypted notes.",
  },
  {
    id: "ai",
    tone: "warning",
    icon: <Bot size={16} />,
    title: "AI controls",
    items: [
      "AI is optional and only uses a model your deployment or workspace has connected.",
      "Each organisation sets a policy: cloud allowed, self-hosted only, or local only. Requests that would break it are refused.",
      "Encrypted notes are only processed by a local model and are never indexed on the server.",
      "Note text given to a model is wrapped as clearly delimited untrusted data, and text that looks like a prompt-injection attempt is flagged.",
      "AI actions are metered and the monthly plan limit is enforced on the server.",
    ],
    limits: "Injection handling reduces the risk; it does not eliminate it. Actions proposed by AI still need a person to approve them.",
  },
  {
    id: "dlp",
    tone: "danger",
    icon: <ScanSearch size={16} />,
    title: "DLP scanner",
    items: [
      "Detects secrets (cloud access keys, GitHub and Stripe tokens, Google API keys, JWTs, private key blocks) and personal data (emails, phone numbers, card numbers with a checksum test, IBANs, US social security numbers).",
      "Each finding can allow, warn, redact or block. Workflows can scan a note before it leaves and route findings to an approval step.",
      "Matched values are never copied into findings, errors or logs.",
    ],
    limits: "The scanner runs inside workflows today; it does not scan every edit.",
  },
  {
    id: "audit",
    tone: "neutral",
    icon: <ClipboardList size={16} />,
    title: "Audit logging",
    items: [
      "Written on the server and visible to organisation owners and admins.",
      "Records AI policy changes, SCIM token creation and revocation, and user provisioning and deprovisioning.",
    ],
    limits: "Member invites and role changes are not audited yet, and the log cannot be exported yet.",
  },
  {
    id: "limits",
    tone: "neutral",
    icon: <Gauge size={16} />,
    title: "Rate limits and hardening",
    items: [
      "Rate limits: 300 requests per minute for the API, 30 for AI and 600 for SCIM.",
      "Standard security headers, per-route request size limits, and a request id on every response.",
    ],
    limits: "Rate-limit counters are kept per server instance, so on serverless hosting they damp abuse rather than guarantee a ceiling.",
  },
];

const NOT_CLAIMED = [
  "No security certifications: Aura does not hold SOC 2, ISO 27001, HIPAA or similar attestations.",
  "No published third-party penetration test.",
  "No uptime commitment or service level agreement.",
  "No single sign-on configuration yet (SAML or OIDC).",
  "No audit log export yet.",
  "No bug bounty programme.",
];

function ControlCard({ c }: { c: Control }) {
  return (
    <article id={c.id} aria-labelledby={`${c.id}-h`} className="flex scroll-mt-24 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-panel">
      <div className={cn("h-[3px] shrink-0", BAR[c.tone])} aria-hidden />
      <div className="flex flex-1 flex-col gap-4 p-5 sm:p-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent" aria-hidden>{c.icon}</span>
          <h2 id={`${c.id}-h`} className="text-[16px] font-semibold tracking-tight text-fg">{c.title}</h2>
        </div>
        <CheckList items={c.items} />
        {c.limits && (
          <p className="mt-auto rounded-lg bg-sidebar px-3 py-2 text-[12px] leading-relaxed text-fg-muted">
            <span className="font-medium text-fg">Limits: </span>
            {c.limits}
          </p>
        )}
      </div>
    </article>
  );
}

export default function SecurityPage() {
  usePageMeta({
    title: "Security",
    description:
      "How Aura protects your notes: verified Firebase ID tokens, server-side role and membership checks, per-note grants, per-note encryption, AI policy, DLP scanning, audit logging and rate limits.",
    path: "/security",
  });
  return (
    <>
      <PageHero
        eyebrow="Security"
        title="How Aura protects your notes"
        description="A plain description of the controls in the product today, with their limits. Where something is not built, we say so."
        actions={
          <>
            <a
              href="#disclosure"
              className="inline-flex h-10 items-center justify-center rounded-lg bg-accent px-4 text-[14px] font-medium text-accent-fg shadow-soft hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Report a vulnerability
            </a>
            <LinkButton to="/contact?topic=security">Ask a security question</LinkButton>
          </>
        }
      />

      <nav aria-label="Security topics" className="border-y border-line">
        <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 py-2 sm:px-6">
          {[...CONTROLS.map((c) => ({ id: c.id, title: c.title })), { id: "not-claimed", title: "What we don't claim" }, { id: "disclosure", title: "Disclosure" }].map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              className="shrink-0 rounded-md px-2.5 py-1.5 text-[13px] text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              {s.title}
            </a>
          ))}
        </div>
      </nav>

      <section className="bg-surface py-16 sm:py-20">
        <Container>
          <div className="grid gap-4 md:grid-cols-2">
            {CONTROLS.map((c) => (
              <ControlCard key={c.id} c={c} />
            ))}
          </div>
        </Container>
      </section>

      <section id="not-claimed" className="scroll-mt-20 py-16 sm:py-20">
        <Container className="grid gap-10 md:grid-cols-[0.9fr_1.1fr]">
          <SectionHeading
            eyebrow="Honest gaps"
            title="What we don't claim yet"
            description="If your review needs any of these, tell us early so we can say plainly what is and is not possible today."
          />
          <div className="overflow-hidden rounded-2xl border border-line bg-panel shadow-panel">
            <div className="h-[3px] bg-warning" aria-hidden />
            <ul className="divide-y divide-line">
              {NOT_CLAIMED.map((t) => (
                <li key={t} className="flex gap-3 px-5 py-3.5 text-[14px] leading-relaxed text-fg-muted">
                  <ShieldOff size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
                  <span>{t}</span>
                </li>
              ))}
            </ul>
          </div>
        </Container>
      </section>

      <section id="disclosure" className="scroll-mt-20 bg-surface py-16 sm:py-20">
        <Container>
          <div className="max-w-2xl rounded-2xl border border-line bg-panel p-6 shadow-panel sm:p-8">
            <Eyebrow>Responsible disclosure</Eyebrow>
            <h2 className="mt-3 text-[22px] font-semibold tracking-tight text-fg">Reporting a vulnerability</h2>
            <p className="mt-3 text-[15px] leading-relaxed text-fg-muted">
              Report security issues privately. Describe the affected area and how to reproduce it, and keep exploit details out of public issues and forums until we have
              replied. We read every report; we do not promise a response time.
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {EMAIL_OK ? (
                <>
                  <a
                    href={`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent("Security report")}`}
                    className="inline-flex h-10 items-center justify-center rounded-lg bg-accent px-4 text-[14px] font-medium text-accent-fg shadow-soft hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Email {CONTACT_EMAIL}
                  </a>
                  <LinkButton to="/contact?topic=security">Use the contact form</LinkButton>
                </>
              ) : (
                <>
                  <LinkButton to="/contact?topic=security" variant="primary">Use the contact form</LinkButton>
                  <span className="text-[12px] text-fg-subtle">A security contact address has not been configured for this deployment.</span>
                </>
              )}
            </div>
          </div>
        </Container>
      </section>

      <CtaBand />
    </>
  );
}
