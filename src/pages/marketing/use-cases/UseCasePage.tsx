import React from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Minus } from "lucide-react";
import { cn } from "../../../ui";
import { CheckList, CtaBand, LinkButton, PANEL_CLASS, PageHero, Section, SectionHeading, StatusPill } from "../../../components/marketing/primitives";
import { FEATURES } from "../../../components/marketing/features";
import { usePageMeta } from "../../../components/marketing/usePageMeta";

/**
 * Reusable use-case page. Content rules:
 * - Capabilities come from the claims file (FEATURES) by id, with their details. No other feature claims.
 * - `steps` describe the real flow in the product; `limits` say plainly what is not built or not verified.
 * - The illustration is a token-styled mockup captioned as sample content (see sourceUi IllustrationFrame).
 */
export interface UseCaseGuide {
  slug: string;
  name: string;
  metaTitle: string;
  metaDescription: string;
  heroTitle: string;
  heroDescription: string;
  illustration: React.ReactNode;
  steps: { title: string; body: string }[];
  featureIds: string[];
  limits: string[];
  related: { to: string; label: string }[];
}

export default function UseCasePage({ guide: g }: { guide: UseCaseGuide }) {
  usePageMeta({ title: g.metaTitle, description: g.metaDescription, path: `/use-cases/${g.slug}` });
  const features = g.featureIds.map((id) => FEATURES.find((f) => f.id === id)).filter((f): f is (typeof FEATURES)[number] => !!f);

  return (
    <>
      <PageHero
        eyebrow={`For ${g.name.toLowerCase()}`}
        title={g.heroTitle}
        description={g.heroDescription}
        actions={
          <>
            <LinkButton to="/register" variant="primary">
              Start free <ArrowRight size={15} aria-hidden />
            </LinkButton>
            <LinkButton to="/demo">See the demo</LinkButton>
          </>
        }
        aside={g.illustration}
      />

      <Section id="how-it-works" tone="surface">
        <SectionHeading eyebrow="How it works" title="From start to finish" />
        <ol className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
          {g.steps.map((s, i) => (
            <li key={s.title} className={cn(PANEL_CLASS, "flex flex-col gap-2 p-5")}>
              <span className="flex h-7 w-7 items-center justify-center rounded-full border border-line bg-surface text-[12.5px] font-semibold tabular-nums text-fg" aria-hidden>
                {i + 1}
              </span>
              <h3 className="text-[15px] font-semibold text-fg">{s.title}</h3>
              <p className="text-[14px] leading-relaxed text-fg-muted">{s.body}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section id="capabilities">
        <SectionHeading eyebrow="What you get" title="Capabilities, as built" />
        <div className="mt-8 grid gap-4 md:grid-cols-2">
          {features.map((f) => (
            <article key={f.id} className={cn(PANEL_CLASS, "flex flex-col gap-3 p-5 sm:p-6")}>
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent" aria-hidden>{f.icon}</span>
                <h3 className="text-[15.5px] font-semibold text-fg">{f.title}</h3>
                {f.status && <StatusPill className="ml-auto">{f.status}</StatusPill>}
              </div>
              <p className="text-[14px] leading-relaxed text-fg-muted">{f.summary}</p>
              <CheckList items={f.details} />
            </article>
          ))}
        </div>
      </Section>

      <Section id="limits" tone="surface">
        <SectionHeading eyebrow="Limits" title="What it does not do yet" description="Stated here so you can judge the fit before you start." />
        <ul className="mt-6 max-w-3xl space-y-2.5">
          {g.limits.map((l) => (
            <li key={l} className="flex gap-2.5 text-[14px] leading-relaxed text-fg">
              <Minus size={16} className="mt-0.5 shrink-0 text-fg-muted" aria-hidden />
              <span>{l}</span>
            </li>
          ))}
        </ul>
        {g.related.length > 0 && (
          <p className="mt-8 flex flex-wrap gap-x-5 gap-y-2 text-[13.5px]">
            {g.related.map((r) => (
              <Link key={r.to} to={r.to} className="inline-flex items-center gap-1 rounded font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                {r.label} <ArrowRight size={13} aria-hidden />
              </Link>
            ))}
          </p>
        )}
      </Section>

      <CtaBand />
    </>
  );
}
