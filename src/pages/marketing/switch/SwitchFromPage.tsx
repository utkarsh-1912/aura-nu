import React from "react";
import { AlertTriangle, ArrowRight, Check, ExternalLink, Minus } from "lucide-react";
import { cn } from "../../../ui";
import { CtaBand, LinkButton, PANEL_CLASS, PageHero, Section, SectionHeading, StatusPill } from "../../../components/marketing/primitives";
import { FEATURES } from "../../../components/marketing/features";
import { usePageMeta } from "../../../components/marketing/usePageMeta";

/**
 * Reusable "Switch from <tool>" page. Content rules (see docs/handoff/switch-pages.md):
 * - Migration rows describe what Aura's importer actually does (src/import/*, src/features/import/*, tests/import/*).
 * - Export steps paraphrase the vendor's own help page, linked in `exportSources`, with the date it was read.
 * - "What Aura does differently" renders entries from the marketing claims file (FEATURES), nothing else.
 * - Facts about the other tool (`context`) each carry their source link.
 */

export interface SourceLink {
  label: string;
  href: string;
  /** Who published it ("Mem", "Notion", "Capacities (third party)"). */
  publisher: string;
  /** ISO date the page was read. */
  read: string;
}

export type Outcome = "yes" | "partial" | "no";
export interface MigrationRow {
  item: string;
  outcome: Outcome;
  detail: string;
}

export interface SwitchGuide {
  slug: string;
  /** Product name, e.g. "Mem". */
  name: string;
  metaTitle: string;
  metaDescription: string;
  heroTitle: string;
  heroDescription: string;
  /** Time-bound notice (e.g. a shutdown), shown above everything else. */
  notice?: { heading: string; body: string; updated: string; source: SourceLink };
  rows: MigrationRow[];
  rowsFootnote?: string;
  exportIntro: string;
  exportSteps: string[];
  exportNotes?: string[];
  exportSources: SourceLink[];
  /** Label of the matching choice in Aura's Import panel. */
  importChoice: string;
  /** "files" or "folder": which picker to use in Aura. */
  importPick: string;
  /** Sourced facts about the other tool that commonly prompt a move. */
  context?: { text: string; source: SourceLink }[];
  /** FEATURES ids to show under "What Aura does differently". */
  featureIds: string[];
  /** Extra sources (beyond export/notice/context) to list at the end. */
  otherSources?: SourceLink[];
}

const OUTCOME: Record<Outcome, { label: string; className: string; icon: React.ReactNode }> = {
  yes: { label: "Moves over", className: "bg-success-soft text-success", icon: <Check size={13} aria-hidden /> },
  partial: { label: "Partly", className: "bg-warning-soft text-warning", icon: <AlertTriangle size={13} aria-hidden /> },
  no: { label: "Not imported", className: "bg-hover text-fg-muted", icon: <Minus size={13} aria-hidden /> },
};

export function formatReadDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function ExternalA({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex items-center gap-1 rounded text-accent underline decoration-line-strong underline-offset-2 hover:decoration-accent",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      {children}
      <ExternalLink size={12} aria-hidden className="shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

function SourceLine({ source }: { source: SourceLink }) {
  return (
    <span className="text-[12.5px] text-fg-muted">
      Source: <ExternalA href={source.href}>{source.label}</ExternalA> ({source.publisher}, read {formatReadDate(source.read)})
    </span>
  );
}

function MigrationTable({ name, rows, footnote }: { name: string; rows: MigrationRow[]; footnote?: string }) {
  return (
    <div className={cn(PANEL_CLASS, "overflow-hidden")}>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-left">
          <caption className="sr-only">What moves from {name} to Aura</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="w-[28%] px-4 py-3 text-[12.5px] font-medium text-fg-muted sm:px-6">In {name}</th>
              <th scope="col" className="w-[18%] px-3 py-3 text-[12.5px] font-medium text-fg-muted">In Aura</th>
              <th scope="col" className="px-3 py-3 text-[12.5px] font-medium text-fg-muted sm:pr-6">Details</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const o = OUTCOME[r.outcome];
              return (
                <tr key={r.item} className="border-b border-line last:border-0">
                  <th scope="row" className="px-4 py-3 align-top text-[14px] font-medium text-fg sm:px-6">{r.item}</th>
                  <td className="px-3 py-3 align-top">
                    <span className={cn("inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[12px] font-medium", o.className)}>
                      {o.icon}
                      {o.label}
                    </span>
                  </td>
                  <td className="px-3 py-3 align-top text-[13.5px] leading-relaxed text-fg-muted sm:pr-6">{r.detail}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {footnote && <p className="border-t border-line px-4 py-3 text-[12.5px] leading-relaxed text-fg-muted sm:px-6">{footnote}</p>}
    </div>
  );
}

function Steps({ steps }: { steps: React.ReactNode[] }) {
  return (
    <ol className="space-y-3">
      {steps.map((s, i) => (
        <li key={i} className="flex gap-3">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-line bg-panel text-[12px] font-semibold text-fg tabular-nums" aria-hidden>
            {i + 1}
          </span>
          <span className="pt-0.5 text-[14.5px] leading-relaxed text-fg">{s}</span>
        </li>
      ))}
    </ol>
  );
}

function allSources(g: SwitchGuide): SourceLink[] {
  const list = [...(g.notice ? [g.notice.source] : []), ...g.exportSources, ...(g.context ?? []).map((c) => c.source), ...(g.otherSources ?? [])];
  const seen = new Set<string>();
  return list.filter((s) => (seen.has(s.href) ? false : (seen.add(s.href), true)));
}

export default function SwitchFromPage({ guide: g }: { guide: SwitchGuide }) {
  usePageMeta({ title: g.metaTitle, description: g.metaDescription, path: `/switch/${g.slug}` });
  const features = g.featureIds.map((id) => FEATURES.find((f) => f.id === id)).filter((f): f is (typeof FEATURES)[number] => !!f);
  const importSteps = [
    "Create an Aura account. Your workspace starts empty.",
    "Open Import: choose Import existing notes on the welcome screen, run Import notes from the command palette, or go to Settings > Workspace > Import.",
    `Pick "${g.importChoice}" (Auto-detect also works), then use ${g.importPick}.`,
    "Check the preview: note count, the folders that will be created, and notices about anything skipped. Nothing is created until you confirm.",
    "Click Import. Then spot-check a few notes and links before you close your old account.",
  ];

  return (
    <>
      <PageHero
        eyebrow={`Switch from ${g.name}`}
        title={g.heroTitle}
        description={g.heroDescription}
        actions={
          <>
            <LinkButton to="/register" variant="primary">
              Create account <ArrowRight size={15} aria-hidden />
            </LinkButton>
            <a
              href="#export"
              className="inline-flex h-11 items-center justify-center rounded-md border border-line bg-panel px-5 text-[14px] font-medium text-fg shadow-soft transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Export steps
            </a>
          </>
        }
      />

      {g.notice && (
        <section aria-labelledby="switch-notice" className="pb-4">
          <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
            <div role="note" className="flex gap-3 rounded-2xl border border-line bg-warning-soft p-5 sm:p-6">
              <AlertTriangle size={18} className="mt-0.5 shrink-0 text-warning" aria-hidden />
              <div className="space-y-1.5">
                <h2 id="switch-notice" className="text-[15px] font-semibold text-fg">{g.notice.heading}</h2>
                <p className="text-[14px] leading-relaxed text-fg">{g.notice.body}</p>
                <p className="text-[12.5px] text-fg-muted">
                  Updated <time dateTime={g.notice.updated}>{formatReadDate(g.notice.updated)}</time>. <SourceLine source={g.notice.source} />
                </p>
              </div>
            </div>
          </div>
        </section>
      )}

      <Section id="what-moves">
        <SectionHeading eyebrow="What moves over" title={`${g.name} to Aura, item by item`} description="What Aura's importer keeps, converts or leaves behind. Anything not imported is listed in the preview before you confirm." />
        <div className="mt-8">
          <MigrationTable name={g.name} rows={g.rows} footnote={g.rowsFootnote} />
        </div>
      </Section>

      <Section id="export" tone="surface">
        <div className="grid gap-10 lg:grid-cols-2">
          <div>
            <SectionHeading eyebrow="Step 1" title={`Export from ${g.name}`} description={g.exportIntro} />
            <div className="mt-6">
              <Steps steps={g.exportSteps} />
            </div>
            {g.exportNotes && g.exportNotes.length > 0 && (
              <ul className="mt-5 space-y-1.5 border-l-2 border-line pl-4">
                {g.exportNotes.map((n) => (
                  <li key={n} className="text-[13.5px] leading-relaxed text-fg-muted">{n}</li>
                ))}
              </ul>
            )}
            <ul className="mt-5 space-y-1">
              {g.exportSources.map((s) => (
                <li key={s.href}><SourceLine source={s} /></li>
              ))}
            </ul>
          </div>
          <div>
            <SectionHeading eyebrow="Step 2" title="Import into Aura" description="The files are read in your browser tab and shown as a preview first." />
            <div className="mt-6">
              <Steps steps={importSteps} />
            </div>
          </div>
        </div>
      </Section>

      <Section id="differences">
        <SectionHeading eyebrow="What changes" title="What Aura does differently" />
        {g.context && g.context.length > 0 && (
          <ul className="mt-6 max-w-3xl space-y-3">
            {g.context.map((c) => (
              <li key={c.text} className="text-[14.5px] leading-relaxed text-fg">
                {c.text} <SourceLine source={c.source} />
              </li>
            ))}
          </ul>
        )}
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
        <p className="mt-1 text-[13px] text-fg-muted">Vendor pages change. If a step above no longer matches, follow the vendor's page.</p>
        <ul className="mt-4 space-y-1.5">
          {allSources(g).map((s) => (
            <li key={s.href} className="text-[13px] text-fg-muted">
              <ExternalA href={s.href}>{s.label}</ExternalA> ({s.publisher}, read {formatReadDate(s.read)})
            </li>
          ))}
        </ul>
      </Section>

      <CtaBand
        title="Create an account, then open Import"
        description={`Choose Import notes, pick "${g.importChoice}", and review the preview before anything is created.`}
        actions={
          <>
            <LinkButton to="/register" variant="primary">Create account</LinkButton>
            <LinkButton to="/switch">Other tools</LinkButton>
          </>
        }
      />
    </>
  );
}
