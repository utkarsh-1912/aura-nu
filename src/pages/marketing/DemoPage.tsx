import React from "react";
import { Container, CtaBand, Eyebrow } from "../../components/marketing/primitives";
import DemoPlayer from "../../components/marketing/demo/DemoPlayer";
import { usePageMeta } from "../../components/marketing/usePageMeta";

export default function DemoPage() {
  usePageMeta({
    title: "Interactive demo",
    description: "A two-minute, self-running walkthrough of Aura: capture meeting notes, extract action items with AI, approve them in a workflow, co-edit, and sync offline.",
    path: "/demo",
  });
  return (
    <>
      <section className="pt-12 pb-16 sm:pt-16 sm:pb-20">
        <Container>
          <div className="mb-10 max-w-2xl space-y-3">
            <Eyebrow>Interactive demo</Eyebrow>
            <h1 className="text-[30px] font-semibold leading-tight tracking-tight text-fg sm:text-[40px]">From meeting notes to approved work</h1>
            <p className="text-[15px] leading-relaxed text-fg-muted sm:text-[16px]">
              A scripted replay of one Aura workflow. It runs in your browser, needs no account, and stores nothing. The
              people and notes in it are samples.
            </p>
          </div>
          <DemoPlayer />
        </Container>
      </section>
      <CtaBand title="Ready to try it with your own notes?" description="Create a private workspace. It starts empty: nothing is pre-filled." />
    </>
  );
}
