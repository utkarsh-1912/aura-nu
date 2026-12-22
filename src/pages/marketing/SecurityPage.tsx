/// <reference types="vite/client" />
import React from "react";
import { Bot, ClipboardList, Database, Download, Gauge, KeyRound, ScanSearch, ShieldCheck, ShieldOff } from "lucide-react";
// Single source: the same Markdown file is the repository doc and the download offered on this page.
import SECURITY_OVERVIEW_MD from "../../../docs/security-overview.md?raw";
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
      "Enterprise single sign-on with SAML or OIDC through Firebase Identity Platform, with DNS-verified email domains and optional enforcement per organisation.",
      "SCIM 2.0 provisioning and deprovisioning with per-organisation tokens.",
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
  "No in-app data residency selector and no customer-managed encryption keys.",
  "No end-to-end encryption for notes that are not individually encrypted: the server can read them.",
  "No audit log export yet.",
  "No bug bounty programme.",
];

/** Derived from the code paths that send data out of the deployment (see docs/security-overview.md section 2). */
interface Processor { name: string; when: string; data: string }
const PROCESSORS: Processor[] = [
  { name: "Google Firebase Authentication", when: "Always", data: "Email, display name and sign-in events. SAML or OIDC sign-ins when single sign-on is configured." },
  { name: "Neon (Postgres)", when: "Hosted setup", data: "All stored application data: notes, organisations, sharing grants, audit log, encrypted integration credentials." },
  { name: "Vercel", when: "Hosted setup on Vercel", data: "HTTP requests and responses in transit, and request logs." },
  { name: "Google Gemini API", when: "Only if the operator sets a Gemini key and the AI policy allows cloud models", data: "Prompt text, including note content a user sends to AI." },
  { name: "OpenAI-compatible model server", when: "Only if the operator configures one; it can be self-hosted", data: "Prompt text and note passages used to answer questions." },
  { name: "Sentry", when: "Only if error reporting is configured", data: "Error reports with stack traces and request metadata." },
  { name: "Stripe", when: "Only if online billing is enabled", data: "Organisation id, billing admin email, plan and seat count. Card details are entered on Stripe's pages and never reach Aura." },
  {
    name: "Integrations a user connects",
    when: "Only when a user connects one and runs an action",
    data: "The note, message or event that action sends. Slack, Microsoft Teams, Discord, Resend, SMTP, GitHub, Linear, Jira, Notion, Google Drive, Google Calendar, Microsoft 365 and outgoing webhooks.",
  },
];

const DATA_FLOW: Array<{ step: string; detail: string }> = [
  { step: "Your device", detail: "The app keeps an offline copy of your notes in the browser and signs you in with Firebase Authentication." },
  { step: "Aura server", detail: "Every API request carries a Firebase ID token that the server verifies before it reads or writes anything." },
  { step: "Database", detail: "Notes and organisation data are stored in Postgres over TLS: Neon in the hosted setup, your own Postgres when self-hosted." },
  { step: "Optional services", detail: "AI providers, integrations, error reporting and billing receive data only when they are configured, as listed below." },
];

function downloadOverview() {
  const url = URL.createObjectURL(new Blob([SECURITY_OVERVIEW_MD], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "aura-security-overview.md";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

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
      "How Aura protects your notes: verified Firebase ID tokens, SSO, server-side role checks, per-note grants and encryption, AI policy, DLP, audit logging, subprocessors and data residency.",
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
            <button
              type="button"
              onClick={downloadOverview}
              className="inline-flex h-10 items-center justify-center gap-2 rounded-lg border border-line bg-panel px-4 text-[14px] font-medium text-fg shadow-soft hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Download size={15} aria-hidden />
              Download security overview
            </button>
          </>
        }
      />

      <nav aria-label="Security topics" className="border-y border-line">
        <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 py-2 sm:px-6">
          {[...CONTROLS.map((c) => ({ id: c.id, title: c.title })), { id: "data-flow", title: "Data flow" }, { id: "subprocessors", title: "Subprocessors" }, { id: "residency", title: "Data residency" }, { id: "not-claimed", title: "What we don't claim" }, { id: "disclosure", title: "Disclosure" }].map((s) => (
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

      <section id="data-flow" className="scroll-mt-20 py-16 sm:py-20">
        <Container>
          <SectionHeading eyebrow="Data flow" title="Where your data goes" description="The path a note takes, from your device to storage." />
          <ol className="mt-10 grid gap-4 md:grid-cols-4">
            {DATA_FLOW.map((d, i) => (
              <li key={d.step} className="rounded-xl border border-line bg-panel p-5 shadow-panel">
                <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-fg-subtle">Step {i + 1}</p>
                <h3 className="mt-1 text-[15px] font-semibold text-fg">{d.step}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-fg-muted">{d.detail}</p>
              </li>
            ))}
          </ol>
        </Container>
      </section>

      <section id="subprocessors" className="scroll-mt-20 bg-surface py-16 sm:py-20">
        <Container>
          <SectionHeading
            eyebrow="Subprocessors"
            title="Services that can receive data"
            description="Only the first three are used by the hosted setup by default. The rest are used only when an operator or user turns them on. Self-hosting replaces Neon and Vercel with your own infrastructure."
          />
          <div className="mt-10 overflow-x-auto rounded-2xl border border-line bg-panel shadow-panel">
            <table className="w-full min-w-[640px] border-collapse text-left text-[13px]">
              <caption className="sr-only">Subprocessors and external services</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="px-5 py-3 font-medium text-fg-muted">Service</th>
                  <th scope="col" className="px-4 py-3 font-medium text-fg-muted">Used when</th>
                  <th scope="col" className="px-4 py-3 font-medium text-fg-muted">Data it receives</th>
                </tr>
              </thead>
              <tbody>
                {PROCESSORS.map((p) => (
                  <tr key={p.name} className="border-t border-line align-top">
                    <th scope="row" className="px-5 py-3 font-medium text-fg">{p.name}</th>
                    <td className="px-4 py-3 text-fg-muted">{p.when}</td>
                    <td className="px-4 py-3 text-fg-muted">{p.data}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Container>
      </section>

      <section id="residency" className="scroll-mt-20 py-16 sm:py-20">
        <Container className="grid gap-10 md:grid-cols-[0.9fr_1.1fr]">
          <SectionHeading
            eyebrow="Data residency"
            title="You choose where data lives"
            description="Aura has no in-app region selector. Region is decided by where the database and server run."
          />
          <div className="space-y-4">
            <div className="rounded-xl border border-line bg-panel p-5 shadow-panel">
              <h3 className="text-[15px] font-semibold text-fg">Hosted setup</h3>
              <CheckList
                className="mt-3"
                items={[
                  "Stored data lives in the region of the Neon Postgres project. The region is chosen when the project is created.",
                  "The Vercel function region is set in the Vercel project.",
                  "Account identity is held by Firebase Authentication under the Firebase project's settings.",
                ]}
              />
            </div>
            <div className="rounded-xl border border-line bg-panel p-5 shadow-panel">
              <h3 className="text-[15px] font-semibold text-fg">Self-hosted</h3>
              <CheckList
                className="mt-3"
                items={[
                  "Run the Docker image and Postgres in the region, cloud or data centre you choose.",
                  "Firebase Authentication is still used for sign-in.",
                  "Set the AI policy to self-hosted or local only to keep note text away from cloud models.",
                ]}
              />
            </div>
          </div>
        </Container>
      </section>

      <section id="not-claimed" className="scroll-mt-20 bg-surface py-16 sm:py-20">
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

      <section id="disclosure" className="scroll-mt-20 py-16 sm:py-20">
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
