import React from "react";
import { ArrowLeftRight, ArrowRight, Bot, Building2, ClipboardList, Database, Gauge, Globe, Link2, Server, UserCog, UserMinus, Users } from "lucide-react";
import { cn } from "../../ui";
import { CheckList, Container, CtaBand, Eyebrow, LinkButton, PANEL_CLASS, PageHero, Section, SectionHeading } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";

/* ---------- local building blocks (see docs/handoff/marketing-v2-pages.md) ---------- */

type Tone = "accent" | "success" | "warning" | "danger" | "neutral";
const BAR: Record<Tone, string> = { accent: "bg-accent", success: "bg-success", warning: "bg-warning", danger: "bg-danger", neutral: "bg-fg-subtle" };

/** Card in the app's board style: floating panel with a 3px colored top bar. */
function BarCard({ tone, icon, title, children, note }: { tone: Tone; icon: React.ReactNode; title: string; children: React.ReactNode; note?: string }) {
  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-panel">
      <div className={cn("h-[3px] shrink-0", BAR[tone])} aria-hidden />
      <div className="flex flex-1 flex-col gap-3 p-5">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent" aria-hidden>{icon}</span>
          <h3 className="text-[15px] font-semibold text-fg">{title}</h3>
        </div>
        <div className="space-y-2 text-[14px] leading-relaxed text-fg-muted">{children}</div>
        {note && <p className="mt-auto border-t border-line pt-3 text-[12px] leading-relaxed text-fg-subtle">{note}</p>}
      </div>
    </article>
  );
}

/** Canvas section (the layout paints bg-canvas). */
function CanvasBand({ id, children, className }: { id?: string; children: React.ReactNode; className?: string }) {
  return (
    <Section id={id} className={className}>
      {children}
    </Section>
  );
}

/* ---------- architecture diagram (tokens only, no image) ---------- */

function Node({ icon, title, lines, className }: { icon: React.ReactNode; title: string; lines: string[]; className?: string }) {
  return (
    <div className={cn("flex flex-col justify-center rounded-xl border border-line bg-panel p-4 shadow-panel", className)}>
      <div className="flex items-center gap-2">
        <span className="text-accent" aria-hidden>{icon}</span>
        <p className="text-[14px] font-semibold text-fg">{title}</p>
      </div>
      <ul className="mt-2 space-y-1">
        {lines.map((l) => (
          <li key={l} className="text-[12px] leading-snug text-fg-muted">{l}</li>
        ))}
      </ul>
    </div>
  );
}

function Edge({ label, both }: { label: string; both?: boolean }) {
  return (
    <div className="flex min-w-[112px] flex-col items-center justify-center gap-1.5 px-1" aria-hidden>
      <span className="text-center font-mono text-[11px] leading-tight text-fg-subtle">{label}</span>
      <div className="flex w-full items-center text-fg-subtle">
        {both ? <ArrowLeftRight size={14} className="shrink-0" /> : null}
        <div className="h-px flex-1 bg-line-strong" />
        <ArrowRight size={14} className="shrink-0" />
      </div>
    </div>
  );
}

const FLOWS: { from: string; to: string; via: string }[] = [
  { from: "Browser app", to: "API function", via: "HTTPS JSON with a Firebase ID token (notes sync, sharing, admin, AI)" },
  { from: "Browser app", to: "Collab host", via: "WebSocket with Yjs updates, only while co-editing" },
  { from: "API function and collab host", to: "Neon Postgres", via: "One serverless Postgres database over its pooled connection; production refuses to start without it" },
  { from: "Your identity provider", to: "API function", via: "SCIM 2.0 at /scim/v2/<org>, with a per-organisation bearer token" },
];

function ArchitectureDiagram() {
  return (
    <figure className="rounded-2xl border border-line bg-canvas p-4 shadow-panel sm:p-6">
      {/* Desktop: node / edge / node / edge / node grid */}
      <div className="hidden gap-y-4 md:grid md:grid-cols-[1fr_auto_1fr_auto_1fr]">
        <Node
          className="row-span-2"
          icon={<Globe size={16} />}
          title="Browser app"
          lines={["React single-page app", "Local store first, syncs in the background", "Works offline"]}
        />
        <Edge label="HTTPS + ID token" />
        <Node icon={<Server size={16} />} title="API function" lines={["One serverless function", "Auth, rate limits, routes", "/api and /scim/v2"]} />
        <Edge label="driver" />
        <Node className="row-span-2" icon={<Database size={16} />} title="Neon Postgres" lines={["Notes, orgs, audit log", "Shares, SCIM, AI policy, usage", "Collab document log"]} />
        <Edge label="WebSocket (Yjs)" both />
        <Node icon={<ArrowLeftRight size={16} />} title="Collab host" lines={["Always-on Node process", "Same API build", "Live co-editing rooms"]} />
        <Edge label="driver" />
        <Node icon={<Building2 size={16} />} title="Your identity provider" lines={["Creates, updates and", "deactivates users and groups"]} />
        <Edge label="SCIM 2.0 + org token" />
        <div className="col-span-3 flex items-center rounded-xl border border-dashed border-line-strong px-4 text-[12px] leading-relaxed text-fg-muted">
          Provisioning calls land on the same API function, authenticated with a token an organisation admin creates and can revoke in the admin console.
        </div>
      </div>

      {/* Phones and tablets: the same connections as a list */}
      <ol className="space-y-2 md:hidden">
        {FLOWS.map((f) => (
          <li key={f.from + f.to} className="rounded-xl border border-line bg-panel p-3.5 shadow-panel">
            <p className="flex flex-wrap items-center gap-1.5 text-[13px] font-semibold text-fg">
              {f.from} <ArrowRight size={13} className="text-fg-subtle" aria-label="to" /> {f.to}
            </p>
            <p className="mt-1 text-[12px] leading-relaxed text-fg-muted">{f.via}</p>
          </li>
        ))}
      </ol>
      <figcaption className="sr-only">
        Deployment: {FLOWS.map((f) => `${f.from} to ${f.to}: ${f.via}.`).join(" ")}
      </figcaption>
    </figure>
  );
}

/* ---------- page ---------- */

export default function EnterprisePage() {
  usePageMeta({
    title: "Enterprise",
    description:
      "Aura for organisations: members and roles, departments, audit log, workspace AI policy, SCIM provisioning and deprovisioning, metered AI usage and sharing controls.",
    path: "/enterprise",
  });
  return (
    <>
      <PageHero
        eyebrow="Enterprise"
        title="Run Aura for your whole organisation"
        description="An admin console for people, roles, AI policy and provisioning, on a small deployment you can reason about. Everything below is in the product today unless it is marked otherwise."
        actions={
          <>
            <LinkButton to="/contact?topic=pilot" variant="primary">Talk to us</LinkButton>
            <LinkButton to="/security">Security overview</LinkButton>
          </>
        }
      />

      <CanvasBand id="admin">
        <SectionHeading eyebrow="Admin console" title="What organisation admins can do" description="Who may use each control is checked by the server, not only hidden in the interface." />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <BarCard tone="accent" icon={<Users size={16} />} title="Members and roles">
            <p>Invite people and assign one of five roles: owner, admin, billing admin, department lead or member.</p>
            <p>Roles are checked on every organisation route. Admins cannot create owners, and people outside the organisation get a not-found response.</p>
          </BarCard>
          <BarCard tone="success" icon={<Building2 size={16} />} title="Departments" note="Departments are part of the Enterprise plan.">
            <p>Group members into departments with their own leads, so structure in Aura matches how your organisation works.</p>
          </BarCard>
          <BarCard
            tone="warning"
            icon={<ClipboardList size={16} />}
            title="Audit log"
            note="Member invites and role changes are not recorded yet. Audit log export is on the roadmap."
          >
            <p>Written on the server and readable by owners and admins: AI policy changes, SCIM token creation and revocation, and every provisioning and deprovisioning event.</p>
          </BarCard>
          <BarCard tone="accent" icon={<Bot size={16} />} title="AI policy">
            <p>Choose cloud allowed, self-hosted only, or local only. Requests that would send content to a provider outside the policy are refused.</p>
            <p>Encrypted notes are only ever processed by a local model, whatever the policy.</p>
          </BarCard>
          <BarCard tone="success" icon={<UserMinus size={16} />} title="SCIM provisioning and deprovisioning">
            <p>A SCIM 2.0 endpoint for users and groups. Admins create and revoke per-organisation tokens in the console.</p>
            <p>Deactivating or deleting a user removes their membership, revokes the shares they were given on members' notes, and records the event.</p>
          </BarCard>
          <BarCard tone="neutral" icon={<Gauge size={16} />} title="Usage limits">
            <p>AI actions are metered per organisation per month and checked on the server before a request runs. Admins see current usage against the plan limit.</p>
          </BarCard>
          <BarCard tone="accent" icon={<Link2 size={16} />} title="Sharing controls" note="Organisation-wide sharing policies are not available yet.">
            <p>Notes and folders are shared with viewer, commenter, editor or owner roles, optionally with an expiry.</p>
            <p>Share links are signed, expire after at most 90 days, and can never grant more than the share they came from.</p>
          </BarCard>
          <BarCard tone="neutral" icon={<UserCog size={16} />} title="Plan facts, not invoices" note="No payment provider is integrated.">
            <p>The console shows your plan, seats in use and plan limits. Plans are arranged with our team rather than through self-serve checkout.</p>
          </BarCard>
        </div>
      </CanvasBand>

      <section id="deployment" className="scroll-mt-20 bg-surface py-16 sm:py-20">
        <Container>
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.6fr] lg:items-start">
            <div className="space-y-4">
              <Eyebrow>Deployment shape</Eyebrow>
              <h2 className="text-[24px] font-semibold leading-tight tracking-tight text-fg sm:text-[30px]">Three moving parts</h2>
              <p className="text-[15px] leading-relaxed text-fg-muted">
                A single serverless API function, one Neon Postgres database, and a separate always-on host for live co-editing. Static files are served from a CDN.
              </p>
              <CheckList
                items={[
                  "Identity comes from Firebase ID tokens, verified by the API on every request.",
                  "Production requires Postgres and never falls back to local files.",
                  "Rate limits are kept per instance today; a shared store can be plugged in.",
                ]}
              />
            </div>
            <ArchitectureDiagram />
          </div>
        </Container>
      </section>

      <CanvasBand id="roadmap">
        <div className="grid gap-10 md:grid-cols-2">
          <SectionHeading title="Not available yet" description="Listed so you can plan. None of these are shipped, and we will not describe them as if they were." />
          <div className={cn(PANEL_CLASS, "p-6")}>
            <CheckList
              items={[
                "Single sign-on configuration (SAML or OIDC).",
                "Audit log export, and audit entries for invites and role changes.",
                "Custom domains.",
                "Live co-editing everywhere in the app (the collaboration service is built and rolling out).",
                "The desktop app (in development).",
              ]}
            />
          </div>
        </div>
      </CanvasBand>

      <CtaBand title="Plan a pilot with your team" description="Tell us about your organisation and what you need. We reply by email." />
    </>
  );
}
