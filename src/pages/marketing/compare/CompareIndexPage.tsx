import React from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { cn } from "../../../ui";
import { CtaBand, PANEL_CLASS, PageHero, Section } from "../../../components/marketing/primitives";
import { usePageMeta } from "../../../components/marketing/usePageMeta";

/** Tools with a comparison page. Kept here (not imported from the pages) so /compare stays a small chunk. */
export const COMPARE_TOOLS: { slug: string; name: string; blurb: string }[] = [
  { slug: "notion", name: "Notion", blurb: "Databases, agents and certifications, against offline-first notes, model choice and self-hosting." },
  { slug: "obsidian", name: "Obsidian", blurb: "Local Markdown files and encrypted Sync, against team roles, SSO and live co-editing." },
  { slug: "evernote", name: "Evernote", blurb: "AI transcription and plan limits, against Markdown, workspace AI policy and approvals." },
  { slug: "apple-notes", name: "Apple Notes", blurb: "Built into Apple devices, against a cross-platform workspace with team controls and an API." },
];

export default function CompareIndexPage() {
  usePageMeta({
    title: "Compare Aura",
    description: "Sourced comparisons of Aura with Notion, Obsidian, Evernote and Apple Notes, including where each of them is stronger.",
    path: "/compare",
  });
  return (
    <>
      <PageHero
        eyebrow="Compare"
        title="How Aura compares, with sources"
        description="Each comparison cites the vendor's own pages, with the date we read them, and says where the other tool is stronger. When we found no source, the cell says unverified instead of guessing."
      />
      <Section className="!pt-0">
        <ul className="grid gap-4 sm:grid-cols-2">
          {COMPARE_TOOLS.map((t) => (
            <li key={t.slug}>
              <Link
                to={`/compare/${t.slug}`}
                className={cn(
                  PANEL_CLASS,
                  "group flex h-full flex-col gap-3 p-5 transition-colors hover:border-line-strong",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                )}
              >
                <h2 className="text-[16px] font-semibold text-fg">Aura vs {t.name}</h2>
                <p className="text-[14px] leading-relaxed text-fg-muted">{t.blurb}</p>
                <span className="mt-auto inline-flex items-center gap-1 text-[13px] font-medium text-accent">
                  Read the comparison <ArrowRight size={14} aria-hidden className="transition-transform motion-safe:group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-6 max-w-2xl text-[13.5px] leading-relaxed text-fg-muted">
          Moving from one of these tools? The <Link to="/switch" className="text-accent underline underline-offset-2">switch guides</Link> cover export and import step by step.
        </p>
      </Section>
      <CtaBand />
    </>
  );
}
