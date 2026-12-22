import React from "react";
import { Check, Minus } from "lucide-react";
import { cn } from "../../ui";
import { Container, CtaBand, FaqList, LinkButton, PageHero, SectionHeading } from "../../components/marketing/primitives";
import { usePageMeta } from "../../components/marketing/usePageMeta";
import { FAQ, GROUPS, HERO, META_DESCRIPTION, PLANS, TABLE_FOOTNOTE, TIERS, planBullets, type Cell } from "./pricingConfig";

/** All plan display data (names, prices from VITE_PRICING_*, table rows, FAQ) lives in ./pricingConfig.ts. */

function CellView({ v }: { v: Cell }) {
  if (v === true) return <><Check size={16} className="inline text-accent" aria-hidden /><span className="sr-only">Included</span></>;
  if (v === false) return <><Minus size={16} className="inline text-fg-subtle" aria-hidden /><span className="sr-only">Not included</span></>;
  if (v === "soon") return <span className="rounded-full border border-line px-2 py-0.5 text-[11px] font-medium text-fg-muted">Coming soon</span>;
  return <span className="tabular-nums text-fg">{v}</span>;
}

export default function PricingPage() {
  usePageMeta({
    title: "Pricing",
    description: META_DESCRIPTION,
    path: "/pricing",
  });
  return (
    <>
      <PageHero
        eyebrow="Pricing"
        title={HERO.title}
        description={HERO.description}
      />

      <section className="py-14 sm:py-20">
        <Container>
          <div className="grid gap-4 md:grid-cols-3">
            {TIERS.map((t) => {
              const c = PLANS[t];
              return (
                <article key={t} className={cn("flex flex-col overflow-hidden rounded-2xl border bg-panel shadow-panel", t === "team" ? "border-line-strong" : "border-line")}>
                  <div className={cn("h-[3px]", c.bar)} aria-hidden />
                  <div className="flex flex-1 flex-col p-6">
                    <h2 className="text-[15px] font-semibold text-fg">{c.name}</h2>
                    <p className="mt-3 text-[26px] font-semibold tracking-tight text-fg">{c.price}</p>
                    {c.unit && <p className="text-[12px] text-fg-muted">{c.unit}</p>}
                    <p className="mt-2 min-h-[42px] text-[13px] leading-relaxed text-fg-muted">{c.blurb}</p>
                    <ul className="mt-5 flex-1 space-y-2.5 border-t border-line pt-5 text-[13px] text-fg-muted">
                      {planBullets(t).map((li) => (
                        <li key={li} className="flex gap-2">
                          <Check size={15} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                          <span>{li}</span>
                        </li>
                      ))}
                    </ul>
                    <LinkButton to={c.cta.to} variant={c.cta.primary ? "primary" : "secondary"} className="mt-6 w-full">
                      {c.cta.label}
                    </LinkButton>
                  </div>
                </article>
              );
            })}
          </div>
        </Container>
      </section>

      <section id="compare" className="scroll-mt-20 bg-surface py-16 sm:py-20">
        <Container>
          <SectionHeading title="Compare plans" description="Limits are read from the same plan definitions the product uses." />
          <div className="mt-10 overflow-x-auto rounded-2xl border border-line bg-panel shadow-panel">
            <table className="w-full min-w-[620px] border-collapse text-left text-[13px]">
              <caption className="sr-only">Plan comparison</caption>
              <thead>
                <tr className="border-b border-line">
                  <th scope="col" className="w-[40%] px-5 py-4 font-medium text-fg-muted">Feature</th>
                  {TIERS.map((t) => (
                    <th key={t} scope="col" className="px-4 py-4 text-[14px] font-semibold text-fg">{PLANS[t].name}</th>
                  ))}
                </tr>
              </thead>
              {GROUPS.map((g) => (
                <tbody key={g.title}>
                  <tr className="bg-sidebar">
                    <th scope="colgroup" colSpan={4} className="px-5 py-2 text-[11px] font-medium uppercase tracking-[0.08em] text-fg-subtle">{g.title}</th>
                  </tr>
                  {g.rows.map((r) => (
                    <tr key={r.label} className="border-t border-line">
                      <th scope="row" className="px-5 py-3 font-normal text-fg-muted">
                        {r.label}
                        {r.hint && <span className="block text-[11px] text-fg-subtle">{r.hint}</span>}
                      </th>
                      {TIERS.map((t) => (
                        <td key={t} className="px-4 py-3"><CellView v={r.values[t]} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p className="mt-3 text-[12px] text-fg-muted">
            {TABLE_FOOTNOTE}
          </p>
        </Container>
      </section>

      <section id="faq" className="scroll-mt-20 py-16 sm:py-20">
        <Container className="grid gap-10 md:grid-cols-[0.8fr_1.2fr]">
          <SectionHeading eyebrow="FAQ" title="Questions about plans" />
          <FaqList items={FAQ} />
        </Container>
      </section>

      <CtaBand />
    </>
  );
}
