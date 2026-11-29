import React, { lazy } from "react";
import { ArrowRight } from "lucide-react";
import { Container, Deferred, Eyebrow, LinkButton } from "../../components/marketing/primitives";
import { ProductShot } from "../../components/marketing/mockups";
import { usePageMeta } from "../../components/marketing/usePageMeta";

const HomeSections = lazy(() => import("../../components/marketing/HomeSections"));

export default function HomePage() {
  usePageMeta({
    title: "Aura",
    description:
      "Aura is an open, local-first notes and workflow platform for teams. Markdown notes that work offline, a board of every folder, workflows with approvals, and AI only from the model you choose.",
    path: "/",
  });
  return (
    <>
      <section className="pt-12 pb-14 sm:pt-20 sm:pb-20">
        <Container>
          <div className="mx-auto flex max-w-3xl flex-col items-center gap-5 text-center">
            <Eyebrow>Notes and workflows for teams</Eyebrow>
            <h1 className="text-balance text-[34px] font-semibold leading-[1.08] tracking-tight text-fg sm:text-[56px]">
              Your team's notes, open and local-first. AI only if you want it.
            </h1>
            <p className="max-w-2xl text-pretty text-[16px] leading-relaxed text-fg-muted sm:text-[18px]">
              Plain Markdown that works offline, a board of every folder at a glance, workflows that turn meetings into
              approved work, and an AI panel that uses the model your workspace allows, or none at all.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <LinkButton to="/register" variant="primary">Start free</LinkButton>
              <LinkButton to="/demo">
                See the demo <ArrowRight size={14} aria-hidden />
              </LinkButton>
            </div>
            <p className="text-[12.5px] text-fg-muted">Free personal plan. No card required. The demo needs no account.</p>
          </div>
          <ProductShot className="mt-12 sm:mt-16" />
          <p className="mt-3 text-center text-[12px] text-fg-muted">Illustration of the Aura workspace with sample notes.</p>
        </Container>
      </section>
      <Deferred minHeight={2400}>
        <HomeSections />
      </Deferred>
    </>
  );
}
