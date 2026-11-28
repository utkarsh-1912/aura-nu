import React, { useEffect, useState } from "react";
import { cn } from "../../../ui";

export interface LegalSection {
  id: string;
  title: string;
  body: React.ReactNode;
}

/** Long-form reading layout for Privacy and Terms: 680px column, sticky contents on desktop. Rendered inside MarketingLayout. */
export default function LegalLayout({
  title,
  updated,
  intro,
  sections,
}: {
  title: string;
  updated: string;
  intro: React.ReactNode;
  sections: LegalSection[];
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
    <div className="mx-auto flex max-w-5xl gap-12 px-4 py-12 sm:px-6 sm:py-16">
      <article className="min-w-0 max-w-[680px] flex-1">
        <h1 className="text-[30px] font-semibold tracking-tight text-fg">{title}</h1>
        <p className="mt-1 text-[12px] text-fg-subtle">Last updated {updated}</p>
        <div className="mt-6 text-[15px] leading-[1.7] text-fg-muted">{intro}</div>
        {sections.map((s) => (
          <section key={s.id} id={s.id} className="mt-10 scroll-mt-20">
            <h2 className="text-[16px] font-semibold text-fg">{s.title}</h2>
            <div className="mt-2 space-y-3 text-[15px] leading-[1.7] text-fg-muted">{s.body}</div>
          </section>
        ))}
      </article>

      <aside className="hidden w-52 shrink-0 lg:block">
        <nav aria-label="On this page" className="sticky top-24">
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
  );
}
