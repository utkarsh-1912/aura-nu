import React from "react";
import { AlertTriangle, ArrowRight, Check, HelpCircle, Minus } from "lucide-react";
import { cn } from "../../../ui";
import { CtaBand, LinkButton, PANEL_CLASS, PageHero, Section, SectionHeading, StatusPill } from "../../../components/marketing/primitives";
import { FEATURES } from "../../../components/marketing/features";
import { usePageMeta } from "../../../components/marketing/usePageMeta";
import type { SourceLink } from "../switch/SwitchFromPage";
import { ExternalA, formatReadDate, uniqueSources } from "../sourceUi";

/**
 * Reusable "Aura vs <tool>" page. Content rules:
 * - Every competitor cell that states a fact cites at least one vendor or press page with the date it was read
 *   (compare/sources.ts). A cell no source supports is "unverified" and says so; it is never a guessed "no".
 * - Aura cells describe what the code does today; when they name a feature it must exist in the claims file (FEATURES).
 * - "Where <tool> is stronger" is required and sourced. Keep the tone factual.
 */

export type Verdict = "yes" | "partial" | "no" | "unverified";

export interface CompareCell {
  verdict: Verdict;
  text: string;
  sources?: SourceLink[];
}

export interface AuraCell {
  verdict: Exclude<Verdict, "unverified">;
  text: string;
  /** FEATURES id this cell relies on, if any. */
  featureId?: string;
}

export interface CompareRow {
  capability: string;
  aura: AuraCell;
  other: CompareCell;
}

export interface CompareGuide {
  slug: string;
  name: string;
  metaTitle: string;
  metaDescription: string;
  heroTitle: string;
  heroDescription: string;
  /** Plain statement of who each product suits. */
  fit: { other: string; aura: string };
  stronger: { text: string; sources: SourceLink[] }[];
  /** FEATURES ids for "Where Aura differs". */
  featureIds: string[];
  rows: CompareRow[];
  /** Slug of the matching /switch guide, if there is one. */
  switchSlug?: string;
}

const VERDICT: Record<Verdict, { label: string; className: string; icon: React.ReactNode }> = {
  yes: { label: "Yes", className: "bg-success-soft text-success", icon: <Check size={13} aria-hidden /> },
  partial: { label: "Partly", className: "bg-warning-soft text-warning", icon: <AlertTriangle size={13} aria-hidden /> },
  no: { label: "No", className: "bg-hover text-fg-muted", icon: <Minus size={13} aria-hidden /> },
  unverified: { label: "Unverified", className: "border border-dashed border-line-strong text-fg-muted", icon: <HelpCircle size={13} aria-hidden /> },
};

function VerdictPill({ v }: { v: Verdict }) {
  const o = VERDICT[v];
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] font-medium", o.className)}>
      {o.icon}
      {o.label}
    </span>
  );
}

/** All sources a guide cites, in first-use order (stronger list, then table). */
export function guideSources(g: CompareGuide): SourceLink[] {
  return uniqueSources([...g.stronger.flatMap((s) => s.sources), ...g.rows.flatMap((r) => r.other.sources ?? [])]);
}

function Refs({ sources, index }: { sources?: SourceLink[]; index: Map<string, number> }) {
  if (!sources || sources.length === 0) return null;
  return (
    <span className="ml-1 whitespace-nowrap text-[12px]">
      {sources.map((s) => {
        const n = index.get(s.href)!;
        return (
          <a
            key={s.href}
            href={`#source-${n}`}
            className="ml-0.5 rounded text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={`Source ${n}: ${s.label}`}
          >
            [{n}]
          </a>
        );
      })}
    </span>
  );
}

export default function ComparePage({ guide: g }: { guide: CompareGuide }) {
  usePageMeta({ title: g.metaTitle, description: g.metaDescription, path: `/compare/${g.slug}` });
  const sources = guideSources(g);
  const index = new Map(sources.map((s, i) => [s.href, i + 1]));
  const features = g.featureIds.map((id) => FEATURES.find((f) => f.id === id)).filter((f): f is (typeof FEATURES)[number] => !!f);
  const latestRead = sources.map((s) => s.read).sort().at(-1);

  return (
    <>
      <PageHero
        eyebrow={`Aura vs ${g.name}`}
        title={g.heroTitle}
        description={g.heroDescription}
        actions={
          <>
            <LinkButton to="/register" variant="primary">
              Create account <ArrowRight size={15} aria-hidden />
            </LinkButton>
            <LinkButton to="/demo">See the demo</LinkButton>
          </>
        }
      />

      <Section className="!pt-0">
        <div className="grid gap-4 md:grid-cols-2">
          <div className={cn(PANEL_CLASS, "p-5 sm:p-6")}>
            <h2 className="text-[15px] font-semibold text-fg">{g.name} suits you if</h2>
            <p className="mt-2 text-[14px] leading-relaxed text-fg-muted">{g.fit.other}</p>
          </div>
          <div className={cn(PANEL_CLASS, "p-5 sm:p-6")}>
            <h2 className="text-[15px] font-semibold text-fg">Aura suits you if</h2>
            <p className="mt-2 text-[14px] leading-relaxed text-fg-muted">{g.fit.aura}</p>
          </div>
        </div>
      </Section>

      <Section id="table" tone="surface">
        <SectionHeading
          eyebrow="Side by side"
          title={`Aura and ${g.name}, capability by capability`}
          description={`Each ${g.name} cell cites the page it comes from. "Unverified" means we found no source for this comparison, not that the feature is missing.`}
        />
        <div className={cn(PANEL_CLASS, "mt-8 overflow-hidden")}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-left">
              <caption className="sr-only">Aura compared with {g.name}</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="w-[24%] px-4 py-3 text-[12.5px] font-medium text-fg-muted sm:px-6">Capability</th>
                  <th scope="col" className="w-[38%] bg-accent-soft px-3 py-3 text-[13px] font-semibold text-accent">Aura</th>
                  <th scope="col" className="px-3 py-3 text-[13px] font-semibold text-fg sm:pr-6">{g.name}</th>
                </tr>
              </thead>
              <tbody>
                {g.rows.map((r) => (
                  <tr key={r.capability} className="border-b border-line last:border-0">
                    <th scope="row" className="px-4 py-3.5 align-top text-[14px] font-medium text-fg sm:px-6">{r.capability}</th>
                    <td className="bg-accent-soft/40 px-3 py-3.5 align-top">
                      <VerdictPill v={r.aura.verdict} />
                      <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">{r.aura.text}</p>
                    </td>
                    <td className="px-3 py-3.5 align-top sm:pr-6">
                      <VerdictPill v={r.other.verdict} />
                      <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">
                        {r.other.text}
                        <Refs sources={r.other.sources} index={index} />
                      </p>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-3 text-[12.5px] leading-relaxed text-fg-muted sm:px-6">
            Aura cells describe what Aura's code does today. {g.name} cells were checked against the sources below
            {latestRead ? `, last read ${formatReadDate(latestRead)}` : ""}. Vendors change their products; if a cell is out of date, the vendor's page wins.
          </p>
        </div>
      </Section>

      <Section id="stronger">
        <SectionHeading eyebrow="Fair comparison" title={`Where ${g.name} is stronger`} />
        <ul className="mt-6 max-w-3xl space-y-3">
          {g.stronger.map((s) => (
            <li key={s.text} className="flex gap-2.5 text-[14.5px] leading-relaxed text-fg">
              <Check size={16} className="mt-1 shrink-0 text-fg-muted" aria-hidden />
              <span>
                {s.text}
                <Refs sources={s.sources} index={index} />
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section id="differences" tone="surface">
        <SectionHeading eyebrow="What Aura adds" title="Where Aura differs" />
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {features.map((f) => (
            <article key={f.id} className={cn(PANEL_CLASS, "flex flex-col gap-2 p-5")}>
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent-soft text-accent" aria-hidden>{f.icon}</span>
                <h3 className="text-[15px] font-semibold text-fg">{f.title}</h3>
                {f.status && <StatusPill className="ml-auto">{f.status}</StatusPill>}
              </div>
              <p className="text-[14px] leading-relaxed text-fg-muted">{f.summary}</p>
            </article>
          ))}
        </div>
      </Section>

      <Section id="sources" className="!py-10">
        <h2 className="text-[16px] font-semibold text-fg">Sources</h2>
        <p className="mt-1 text-[13px] text-fg-muted">Third-party articles are marked as such. Prices are list prices as shown on the page when read.</p>
        <ol className="mt-4 space-y-1.5">
          {sources.map((s, i) => (
            <li key={s.href} id={`source-${i + 1}`} className="scroll-mt-20 text-[13px] text-fg-muted">
              [{i + 1}] <ExternalA href={s.href}>{s.label}</ExternalA> ({s.publisher}, read {formatReadDate(s.read)})
            </li>
          ))}
        </ol>
      </Section>

      <CtaBand
        title={`Try Aura next to ${g.name}`}
        description="Create a free workspace, or watch the demo first. You can import your notes when you are ready."
        actions={
          <>
            <LinkButton to="/register" variant="primary">Create account</LinkButton>
            <LinkButton to="/demo">See the demo</LinkButton>
            {g.switchSlug && <LinkButton to={`/switch/${g.switchSlug}`} variant="ghost">Switch guide</LinkButton>}
          </>
        }
      />
    </>
  );
}
