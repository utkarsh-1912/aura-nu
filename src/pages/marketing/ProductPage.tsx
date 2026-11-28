import React from "react";
import { CheckList, CtaBand, LinkButton, PageHero, Section } from "../../components/marketing/primitives";
import { FEATURES } from "../../components/marketing/features";
import { usePageMeta } from "../../components/marketing/usePageMeta";
import { Badge } from "../../ui";

export default function ProductPage() {
  usePageMeta({
    title: "Product",
    description:
      "Offline-first Markdown notes with backlinks and search, imports from Notion, Evernote and Apple Notes, bring-your-own AI, and a workflow designer with approvals.",
    path: "/product",
  });
  return (
    <>
      <PageHero
        eyebrow="Product"
        title="Everything Aura does today, and what is coming next"
        description="Each section describes a feature as it is built. Anything not yet generally available is marked."
        actions={
          <>
            <LinkButton to="/register" variant="primary">Start free</LinkButton>
            <LinkButton to="/demo">See the demo</LinkButton>
          </>
        }
      />
      <nav aria-label="Features on this page" className="border-t border-line">
        <div className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 py-2 sm:px-6">
          {FEATURES.map((f) => (
            <a
              key={f.id}
              href={`#${f.id}`}
              className="shrink-0 rounded-md px-2.5 py-1.5 text-[13px] text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
            >
              {f.title}
            </a>
          ))}
        </div>
      </nav>
      {FEATURES.map((f) => (
        <Section key={f.id} id={f.id} className="scroll-mt-14 !py-14">
          <div className="grid gap-8 md:grid-cols-[1fr_1.2fr]">
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-md bg-accent-soft text-accent" aria-hidden>
                  {f.icon}
                </span>
                {f.status && <Badge tone="neutral">{f.status}</Badge>}
              </div>
              <h2 className="text-[22px] font-semibold tracking-tight text-fg">{f.title}</h2>
              <p className="text-[15px] leading-relaxed text-fg-muted">{f.summary}</p>
            </div>
            <CheckList items={f.details} className="md:pt-11" />
          </div>
        </Section>
      ))}
      <CtaBand />
    </>
  );
}
