import React from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { cn } from "../../../ui";
import { CtaBand, PANEL_CLASS, PageHero, Section } from "../../../components/marketing/primitives";
import { usePageMeta } from "../../../components/marketing/usePageMeta";

/** Use cases with a page. Kept here (not imported from the pages) so /use-cases stays a small chunk. */
export const USE_CASES: { slug: string; name: string; blurb: string }[] = [
  { slug: "meetings", name: "Meetings", blurb: "Bot-free recording, notes whose decisions cite the transcript, and tasks after approval." },
  { slug: "regulated", name: "Regulated teams", blurb: "A local-only AI policy, SSO and SCIM, an audit log and self-hosting, with the limits stated." },
  { slug: "engineering", name: "Engineering teams", blurb: "An MCP server, a REST API, GitHub, Linear and Jira from workflows, and signed webhooks." },
];

export default function UseCasesIndexPage() {
  usePageMeta({
    title: "Use cases",
    description: "How teams use Aura for meetings, for regulated work and for engineering, with what is built and what is not yet.",
    path: "/use-cases",
  });
  return (
    <>
      <PageHero
        eyebrow="Use cases"
        title="What teams use Aura for"
        description="Each page walks through the real flow in the product, lists the capabilities involved, and says what it does not do yet."
      />
      <Section className="!pt-0">
        <ul className="grid gap-4 md:grid-cols-3">
          {USE_CASES.map((u) => (
            <li key={u.slug}>
              <Link
                to={`/use-cases/${u.slug}`}
                className={cn(
                  PANEL_CLASS,
                  "group flex h-full flex-col gap-3 p-5 transition-colors hover:border-line-strong",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                )}
              >
                <h2 className="text-[16px] font-semibold text-fg">{u.name}</h2>
                <p className="text-[14px] leading-relaxed text-fg-muted">{u.blurb}</p>
                <span className="mt-auto inline-flex items-center gap-1 text-[13px] font-medium text-accent">
                  Read more <ArrowRight size={14} aria-hidden className="transition-transform motion-safe:group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>
      <CtaBand />
    </>
  );
}
