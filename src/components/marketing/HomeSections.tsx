import React from "react";
import { ArrowRight } from "lucide-react";
import { CheckList, CtaBand, FeatureCard, LinkButton, Section, SectionHeading } from "./primitives";
import { FEATURES } from "./features";
import { DEMO_STEPS } from "./demo/script";

/** Everything below the home hero. Loaded lazily when the visitor scrolls near it. */
export default function HomeSections() {
  return (
    <>
      <Section id="features">
        <SectionHeading
          eyebrow="What you get"
          title="One workspace for notes and the work that comes out of them"
          description="Built on open formats and a local-first engine, with admin controls a security team can review."
        />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <FeatureCard key={f.id} icon={f.icon} title={f.title} status={f.status}>
              {f.summary}
            </FeatureCard>
          ))}
        </div>
        <div className="mt-8">
          <LinkButton to="/product" variant="ghost" size="md">
            Explore the product <ArrowRight size={14} />
          </LinkButton>
        </div>
      </Section>

      <Section id="workflow" className="bg-sidebar">
        <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:items-start">
          <div className="space-y-6">
            <SectionHeading
              eyebrow="From meeting to done"
              title="Watch one note turn into assigned, approved work"
              description="The interactive demo replays a real Aura workflow step by step. It needs no account and stores nothing."
            />
            <div className="flex flex-wrap gap-3">
              <LinkButton to="/demo" variant="primary">See the demo</LinkButton>
              <LinkButton to="/register">Start free</LinkButton>
            </div>
          </div>
          <ol className="space-y-2">
            {DEMO_STEPS.map((s, i) => (
              <li key={s.id} className="flex gap-4 rounded-lg border border-line bg-panel p-4">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line text-[12px] font-medium tabular-nums text-fg-muted">
                  {i + 1}
                </span>
                <div className="space-y-0.5">
                  <p className="text-[14px] font-medium text-fg">{s.title}</p>
                  <p className="text-[13px] leading-relaxed text-fg-muted">{s.summary}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </Section>

      <Section id="principles">
        <div className="grid gap-10 md:grid-cols-3">
          {[
            {
              title: "Your data stays portable",
              body: "Notes are Markdown. Export any note, and import from the tools you use today.",
            },
            {
              title: "AI on your terms",
              body: "Off until you connect a model. Admins decide whether notes may reach a cloud provider at all.",
            },
            {
              title: "Honest by default",
              body: "No fabricated AI output, no silent overwrites. Conflicts are kept as copies; unavailable models say so.",
            },
          ].map((p) => (
            <div key={p.title} className="space-y-2">
              <h3 className="text-[15px] font-semibold text-fg">{p.title}</h3>
              <p className="text-[14px] leading-relaxed text-fg-muted">{p.body}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section id="security-teaser" className="bg-sidebar">
        <div className="grid gap-10 lg:grid-cols-2 lg:items-center">
          <SectionHeading
            eyebrow="Security"
            title="Built for review by your security team"
            description="We describe exactly what is built, and say so when something is not."
          />
          <div className="space-y-6">
            <CheckList
              items={[
                "Every API request is authenticated with a verified Firebase ID token.",
                "Role-based access checked on the server, plus an audit log.",
                "Sensitive-data (DLP) scanning for secrets and personal data.",
                "Per-note encryption with a key that never leaves the device.",
              ]}
            />
            <LinkButton to="/security" variant="ghost" size="md">
              Read the security overview <ArrowRight size={14} />
            </LinkButton>
          </div>
        </div>
      </Section>

      <CtaBand />
    </>
  );
}
