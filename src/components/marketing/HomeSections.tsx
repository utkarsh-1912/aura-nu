import React, { useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Briefcase, Check, ClipboardList, Code2, GraduationCap, Palette, PenLine, ShieldCheck } from "lucide-react";
import { AURA_MODES, Button, cn, useAuraMode } from "../../ui";
import type { AuraModeId } from "../../ui";
import {
  BentoCard,
  BentoGrid,
  BuiltForStrip,
  CheckList,
  ComparisonTable,
  CtaBand,
  FaqList,
  LinkButton,
  PANEL_CLASS,
  Section,
  SectionHeading,
} from "./primitives";
import { FEATURES } from "./features";
import { DEMO_STEPS } from "./demo/script";
import { AnswerChips, AnswerLabel, MiniCard, MiniEditor, MiniSync, MiniWorkflow, ProductShot, PromptBubble, TINT } from "./mockups";

const feature = (id: string) => {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown feature claim: ${id}`);
  return f;
};

/** Everything below the home hero. Loaded lazily when the visitor scrolls near it. */
export default function HomeSections() {
  return (
    <>
      <Section className="!pt-0 !pb-6">
        <BuiltForStrip
          items={[
            { icon: <Briefcase size={14} />, label: "Product teams" },
            { icon: <PenLine size={14} />, label: "Meeting notes" },
            { icon: <ClipboardList size={14} />, label: "Operations" },
            { icon: <Code2 size={14} />, label: "Engineering docs" },
            { icon: <GraduationCap size={14} />, label: "Research" },
            { icon: <ShieldCheck size={14} />, label: "Security-reviewed teams" },
          ]}
        />
      </Section>

      <FeatureBento />
      <AuraModesSection />
      <DemoTeaser />
      <SecurityTeaser />
      <Comparison />
      <Faq />
      <CtaBand />
    </>
  );
}

function FeatureBento() {
  const offline = feature("offline");
  const markdown = feature("markdown");
  const imports = feature("import");
  const ai = feature("ai");
  const flows = feature("workflows");
  const collab = feature("collab");
  return (
    <Section id="features">
      <SectionHeading
        eyebrow="What you get"
        title="One workspace for notes and the work that comes out of them"
        description="Every card below describes something that is built today. Anything still rolling out says so."
      />
      <BentoGrid className="mt-10">
        <BentoCard
          span="wide"
          icon={markdown.icon}
          title={markdown.title}
          visual={<MiniEditor className="max-h-[230px] shadow-none" />}
        >
          {markdown.summary}
        </BentoCard>
        <BentoCard icon={offline.icon} title={offline.title} visual={<MiniSync />}>
          {offline.summary} Edits from two devices are merged; a real clash becomes a conflict copy, never a silent overwrite.
        </BentoCard>
        <BentoCard
          icon={ai.icon}
          title={ai.title}
          visual={
            <div className="space-y-2">
              <PromptBubble>What did we decide about imports?</PromptBubble>
              <AnswerLabel />
              <p className="text-[11.5px] leading-relaxed text-fg-muted">They ship in the next release, per Weekly product sync.</p>
              <AnswerChips />
            </div>
          }
        >
          {ai.summary}
        </BentoCard>
        <BentoCard span="wide" icon={flows.icon} title={flows.title} visual={<MiniWorkflow className="border-0 shadow-none" />}>
          {flows.summary}
        </BentoCard>
        <BentoCard icon={imports.icon} title={imports.title}>
          {imports.summary}
        </BentoCard>
        <BentoCard
          icon={collab.icon}
          title={collab.title}
          status={collab.status}
          visual={
            <div className="grid grid-cols-2 gap-2">
              <MiniCard card={{ title: "Launch checklist", bullets: ["Docs ready", "Support briefed"], time: "Just now" }} tint={TINT.accent} height={120} />
              <MiniCard card={{ title: "Security review", p: "Questionnaire answers.", time: "1 hour ago" }} tint={TINT.success} height={120} />
            </div>
          }
        >
          {collab.summary}
        </BentoCard>
        <BentoCard
          icon={<Palette size={16} />}
          title="Aura modes"
          footer={
            <a href="#modes" className="inline-flex items-center gap-1 rounded text-[13px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent">
              Try them below <ArrowRight size={13} aria-hidden />
            </a>
          }
        >
          {AURA_MODES.length} color modes recolor the sidebar and accent, independent of light and dark, including a high-contrast mode for accessibility.
        </BentoCard>
      </BentoGrid>
      <div className="mt-8">
        <LinkButton to="/product" variant="ghost" size="md">
          Explore the product <ArrowRight size={14} aria-hidden />
        </LinkButton>
      </div>
    </Section>
  );
}

/** Interactive Aura mode preview: recolors only the product shot; "Apply" sets the visitor's own mode. */
function AuraModesSection() {
  const [current, setCurrent] = useAuraMode();
  const [preview, setPreview] = useState<AuraModeId>(current);
  const mode = AURA_MODES.find((m) => m.id === preview) ?? AURA_MODES[0];
  const ids = AURA_MODES.map((m) => m.id);
  const applied = current === preview;

  const onKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = ids[(ids.indexOf(preview) + step + ids.length) % ids.length] as AuraModeId;
    setPreview(next);
    (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <Section id="modes">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,340px)_1fr] lg:items-start">
        <div className="space-y-6">
          <SectionHeading
            eyebrow="Aura modes"
            title="Make the workspace yours"
            description="Pick a mode to preview it on the workspace. Light and dark stay a separate choice. Nothing changes for you until you apply it."
          />
          <div role="radiogroup" aria-label="Preview an Aura mode" onKeyDown={onKey} className="grid grid-cols-3 gap-2">
            {AURA_MODES.map((m) => {
              const selected = m.id === preview;
              return (
                <button
                  key={m.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-mode={m.id}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => setPreview(m.id)}
                  className={cn(
                    "flex min-h-11 flex-col items-start gap-1.5 rounded-lg border bg-panel p-2 text-left transition-colors",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                    selected ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong",
                  )}
                >
                  <span className="flex h-4 w-full overflow-hidden rounded" aria-hidden>
                    <span className="w-1/2" style={{ background: m.swatch.nav }} />
                    <span className="w-1/4 bg-surface" />
                    <span className="w-1/4" style={{ background: m.swatch.accent }} />
                  </span>
                  <span className="text-[12px] font-medium text-fg">{m.name}</span>
                </button>
              );
            })}
          </div>
          <div className={cn(PANEL_CLASS, "flex flex-wrap items-center justify-between gap-3 p-4")}>
            <p className="min-w-0 text-[13px] leading-relaxed text-fg-muted" aria-live="polite">
              <span className="font-medium text-fg">{mode.name}</span>: {mode.description}
            </p>
            <Button
              variant={applied ? "secondary" : "primary"}
              disabled={applied}
              onClick={() => setCurrent(preview)}
              leadingIcon={applied ? <Check size={14} /> : undefined}
            >
              {applied ? "Applied" : "Apply to this site"}
            </Button>
          </div>
          <p className="text-[12.5px] leading-relaxed text-fg-muted">
            Applying stores the mode in this browser and uses it here and in the app. Change it any time in Settings.
          </p>
        </div>
        <ProductShot mode={mode} label={`Workspace illustration in the ${mode.name} mode`} />
      </div>
    </Section>
  );
}

function DemoTeaser() {
  return (
    <Section id="workflow">
      <div className="grid gap-12 lg:grid-cols-[1fr_1.1fr] lg:items-start">
        <SectionHeading
          eyebrow="From meeting to done"
          title="Watch one note turn into assigned, approved work"
          description="The interactive demo replays an Aura workflow step by step. It needs no account and stores nothing."
          actions={
            <>
              <LinkButton to="/demo" variant="primary">See the demo</LinkButton>
              <LinkButton to="/register">Start free</LinkButton>
            </>
          }
        />
        <ol className={cn(PANEL_CLASS, "divide-y divide-line p-2")}>
          {DEMO_STEPS.map((s, i) => (
            <li key={s.id} className="flex gap-4 p-3.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-[12px] font-semibold tabular-nums text-accent">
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
  );
}

function SecurityTeaser() {
  const admin = feature("admin");
  const enc = feature("encryption");
  return (
    <Section id="security-teaser">
      <div className={cn(PANEL_CLASS, "grid gap-10 p-6 sm:p-10 lg:grid-cols-2 lg:items-center")}>
        <SectionHeading
          eyebrow="Security and enterprise"
          title="Built for review by your security team"
          description="We describe exactly what is built, and say so when something is not."
          actions={
            <>
              <LinkButton to="/security" size="md">Security overview</LinkButton>
              <LinkButton to="/enterprise" variant="ghost" size="md">
                Enterprise <ArrowRight size={14} aria-hidden />
              </LinkButton>
            </>
          }
        />
        <CheckList
          items={[
            "Every API request is authenticated with a verified Firebase ID token.",
            admin.summary,
            "Workspace AI policy: cloud allowed, self-hosted only, or local only.",
            "Sensitive-data (DLP) scanning for secrets and personal data.",
            enc.summary,
          ]}
        />
      </div>
    </Section>
  );
}

function Comparison() {
  return (
    <Section id="compare">
      <SectionHeading
        eyebrow="Compared"
        title="Aura and Apple Notes"
        description="Apple Notes is a great personal notebook. Aura is built for teams that need open files, automation and admin control."
      />
      <ComparisonTable
        className="mt-10"
        caption="Feature comparison between Aura and Apple Notes"
        columns={["Aura", "Apple Notes"]}
        rows={[
          { label: "Notes stored as plain Markdown", values: [true, false] },
          { label: "Wikilinks with backlinks", values: [true, "Note links, no backlinks view"] },
          { label: "Works offline", values: [true, true] },
          { label: "Runs in any modern browser", values: [true, "Via iCloud.com"] },
          { label: "Choose your AI model, including self-hosted", values: [true, "Apple Intelligence only"] },
          { label: "Workflows with approval steps", values: [true, false] },
          { label: "Share with roles and edit together", values: ["Rolling out", true] },
          { label: "Password-protected notes", values: [true, true] },
          { label: "Organisation admin: SCIM and audit log", values: [true, false] },
        ]}
        footnote="Apple Notes features are summarised from Apple's public documentation and change with each OS release. Spotted something out of date? Tell us via the Contact page."
      />
    </Section>
  );
}

function Faq() {
  return (
    <Section id="faq">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,340px)_1fr]">
        <SectionHeading eyebrow="Questions" title="Frequently asked" description={<>Anything else? <Link className="rounded text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent" to="/contact">Contact us</Link>.</>} />
        <FaqList
          items={[
            { q: "Do I have to use AI?", a: "No. AI is off until you connect a model. Workspace admins can also restrict it to self-hosted or local models only." },
            { q: "What happens when I lose my connection?", a: "Nothing stops. Every edit is saved on your device first and synced in the background when you are back online. If the same text changed in two places, Aura keeps yours and saves the other version as a conflict copy." },
            { q: "Can I bring my existing notes?", a: "Yes. Import Notion export archives, Evernote .enex files, Apple Notes exports and folders of Markdown files." },
            { q: "Can I get my notes out again?", a: "Yes. Notes are Markdown, and any note can be exported as Markdown, HTML or JSON." },
            { q: "Is there a desktop app?", a: "A desktop app that keeps your vault as plain Markdown files on disk is in development. Today Aura runs in the browser." },
          ]}
        />
      </div>
    </Section>
  );
}

