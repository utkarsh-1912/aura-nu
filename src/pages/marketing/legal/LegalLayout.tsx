import React, { useEffect, useState } from "react";
import { cn } from "../../../ui";

export interface LegalSection {
  id: string;
  title: string;
  body: React.ReactNode;
}

/** Shown above Privacy and Terms while their text is under legal review (see docs/handoff/marketing-v2-pages.md). */
export const REVISION_NOTICE = "This document is being revised; some statements may not reflect the current product.";

/**
 * Long-form reading layout for Privacy and Terms: a floating 680px reading panel on the canvas,
 * sticky contents on desktop. Rendered inside MarketingLayout. Presentation only: the legal text is passed in unchanged.
 */
export default function LegalLayout({
  title,
  updated,
  intro,
  sections,
  notice,
}: {
  title: string;
  updated: string;
  intro: React.ReactNode;
  sections: LegalSection[];
  /** Prominent notice rendered above the document title. */
  notice?: React.ReactNode;
}) {
  const [active, setActive] = useState(sections[0]?.id);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        const hit = entries.find((e) => e.isIntersecting);
        if (hit) setActive(hit.target.id);
      },
      { rootMargin: "-20% 0px -70% 0px" },
    );
    sections.forEach((s) => {
      const el = document.getElementById(s.id);
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, [sections]);

  return (
    <div>
      <div className="mx-auto flex max-w-5xl gap-10 px-4 py-10 sm:px-6 sm:py-16">
        <div className="min-w-0 max-w-[760px] flex-1">
          {notice && (
            <div role="note" className="mb-4 overflow-hidden rounded-xl border border-warning/40 bg-warning-soft">
              <div className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
                <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
                <div className="text-[14px] leading-relaxed text-fg">
                  <p className="font-semibold">Under revision</p>
                  <p className="mt-0.5 text-fg-muted">{notice}</p>
                </div>
              </div>
            </div>
          )}
          <article className="overflow-hidden rounded-2xl border border-line bg-panel shadow-panel">
            <div className="h-[3px] bg-fg-subtle" aria-hidden />
            <div className="px-5 py-8 sm:px-10 sm:py-10">
              <h1 className="text-[28px] font-semibold tracking-tight text-fg sm:text-[32px]">{title}</h1>
              <p className="mt-1 text-[12px] text-fg-subtle">Last updated {updated}</p>
              <div className="mt-6 max-w-[680px] text-[15px] leading-[1.7] text-fg-muted">{intro}</div>
              {sections.map((s) => (
                <section key={s.id} id={s.id} className="mt-10 max-w-[680px] scroll-mt-24 border-t border-line pt-8">
                  <h2 className="text-[16px] font-semibold text-fg">{s.title}</h2>
                  <div className="mt-2 space-y-3 text-[15px] leading-[1.7] text-fg-muted">{s.body}</div>
                </section>
              ))}
            </div>
          </article>
        </div>

        <aside className="hidden w-52 shrink-0 lg:block">
          <nav aria-label="On this page" className="sticky top-24 rounded-xl border border-line bg-panel p-4 shadow-panel">
            <p className="mb-2 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">On this page</p>
            <ul className="space-y-0.5 border-l border-line">
              {sections.map((s) => (
                <li key={s.id}>
                  <a
                    href={`#${s.id}`}
                    aria-current={active === s.id ? "true" : undefined}
                    className={cn(
                      "-ml-px block border-l py-1.5 pl-3 text-[13px] focus-visible:outline-2 focus-visible:outline-accent",
                      active === s.id ? "border-accent font-medium text-accent" : "border-transparent text-fg-muted hover:text-fg",
                    )}
                  >
                    {s.title}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>
      </div>
    </div>
  );
}
