import React, { lazy } from "react";
import { ArrowRight } from "lucide-react";
import { Container, Deferred, Eyebrow, LinkButton } from "../../components/marketing/primitives";
import ProductPreview from "../../components/marketing/ProductPreview";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const HomeSections = lazy(() => import("../../components/marketing/HomeSections"));

export default function HomePage() {
  usePageMeta({
    title: "Aura",
    description:
      "Aura is an open, local-first notes and workflow platform for teams. Markdown notes that work offline, workflows with approvals, and AI only from the model you choose.",
    path: "/",
  });
  return (
    <>
      <section className="pt-14 pb-16 sm:pt-24 sm:pb-20">
        <Container>
          <div className="max-w-3xl space-y-5">
            <Eyebrow>Notes and workflows for teams</Eyebrow>
            <h1 className="text-balance text-[34px] font-semibold leading-[1.1] tracking-tight text-fg sm:text-[52px]">
              Your team's notes, open and local-first. AI only if you want it.
            </h1>
            <p className="max-w-2xl text-[16px] leading-relaxed text-fg-muted sm:text-[18px]">
              Aura keeps notes in plain Markdown, works offline, and turns meetings into assigned, approved work with
              workflows. Connect your own AI model, or none at all.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <LinkButton to="/register" variant="primary">Start free</LinkButton>
              <LinkButton to="/demo">
                See the demo <ArrowRight size={14} />
              </LinkButton>
            </div>
            <p className="text-[12px] text-fg-subtle">Free personal plan. No card required. The demo needs no account.</p>
          </div>
          <ProductPreview className="mt-14" />
        </Container>
      </section>
      <Deferred minHeight={1400}>
        <HomeSections />
      </Deferred>
    </>
  );
}
