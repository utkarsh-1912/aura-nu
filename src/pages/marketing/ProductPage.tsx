import React from "react";
import { CheckList, Container, CtaBand, LinkButton, PageHero, Section, StatusPill } from "../../components/marketing/primitives";
import { FEATURES, type FeatureClaim } from "../../components/marketing/features";
import { MiniAdmin, MiniBoard, MiniChat, MiniEditor, MiniShare, MiniTree, MiniWorkflow, ProductShot } from "../../components/marketing/mockups";
import { usePageMeta } from "../../components/marketing/usePageMeta";
import { cn } from "../../ui";

const byId = (id: string): FeatureClaim => {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) throw new Error(`Unknown feature claim: ${id}`);
  return f;
};

interface Pillar {
  id: string;
  name: string;
  title: string;
  lede: string;
  /** Extra, code-backed points that are not in FEATURES (UI facts). */
  points?: string[];
  features: string[];
  visual: React.ReactNode;
}

const WELL = "overflow-hidden rounded-[28px] border border-line bg-canvas p-2.5 shadow-pop sm:p-3";
const PANEL = "overflow-hidden rounded-2xl border border-line bg-panel shadow-panel";

const PILLARS: Pillar[] = [
  {
    id: "write",
    name: "Write",
    title: "Write in plain Markdown, online or not",
    lede: "A fast Markdown editor that saves to your device first, links notes together and asks AI only when you do.",
    features: ["markdown", "offline", "import", "encryption"],
    visual: (
      <div className={cn(WELL, "grid gap-2.5 sm:grid-cols-[1.2fr_1fr]")}>
        <MiniEditor />
        <div className={cn(PANEL, "hidden h-[360px] sm:block")}>
          <MiniChat composer={false} />
        </div>
      </div>
    ),
  },
  {
    id: "organize",
    name: "Organize",
    title: "Every folder on one board",
    lede: "Workspaces and folders in a tree on the left; the board shows each folder as a section of note cards, tinted by the folder's color.",
    points: [
      "Tree sidebar with Starred, Archive and Trash, workspaces, folders and recent notes.",
      "Board view with a card per note and a Markdown preview, or a list and editor view.",
      "One search box: type to filter notes live, or send the question to the AI panel.",
    ],
    features: [],
    visual: (
      <div className={cn(WELL, "flex h-[400px] gap-2.5")}>
        <div className={cn(PANEL, "hidden w-[200px] shrink-0 sm:block")}>
          <MiniTree compact />
        </div>
        <div className={cn(PANEL, "min-w-0 flex-1")}>
          <div className="h-full lg:hidden"><MiniBoard cols={1} cardHeight={140} /></div>
          <div className="hidden h-full lg:block"><MiniBoard cols={2} cardHeight={150} /></div>
        </div>
      </div>
    ),
  },
  {
    id: "automate",
    name: "Automate",
    title: "Turn notes into work with workflows",
    lede: "A visual designer for triggers, AI steps, branches, loops and human approvals, with an AI panel that uses the model your workspace allows.",
    features: ["workflows", "ai"],
    visual: (
      <div className={WELL}>
        <MiniWorkflow />
      </div>
    ),
  },
  {
    id: "collaborate",
    name: "Collaborate",
    title: "Share with roles, edit together",
    lede: "Invite people as viewers, commenters, editors or owners and see each other live while you write.",
    features: ["collab"],
    visual: (
      <div className={WELL}>
        <MiniShare />
      </div>
    ),
  },
  {
    id: "admin",
    name: "Admin",
    title: "Controls an organisation can review",
    lede: "Server-enforced roles, SCIM provisioning, an audit log and a workspace AI policy.",
    features: ["admin"],
    points: ["Workspace AI policy: cloud allowed, self-hosted only, or local only."],
    visual: (
      <div className={WELL}>
        <MiniAdmin />
      </div>
    ),
  },
];

function FeatureBlock({ f }: { f: FeatureClaim }) {
  return (
    <div className="space-y-2.5 border-t border-line pt-5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent-soft text-accent" aria-hidden>{f.icon}</span>
        <h3 className="text-[15.5px] font-semibold text-fg">{f.title}</h3>
        {f.status && <StatusPill>{f.status}</StatusPill>}
      </div>
      <p className="text-[14px] leading-relaxed text-fg-muted">{f.summary}</p>
      <CheckList items={f.details} />
    </div>
  );
}

export default function ProductPage() {
  usePageMeta({
    title: "Product",
    description:
      "Write, organize, automate, collaborate and administer: offline-first Markdown notes, a board of every folder, bring-your-own AI, workflows with approvals, sharing and admin controls.",
    path: "/product",
  });
  const roadmap = FEATURES.filter((f) => f.status === "In development");
  return (
    <>
      <PageHero
        eyebrow="Product"
        title="Everything Aura does today, and what is coming next"
        description="Five pillars, each shown as it looks in the app. Anything not yet generally available is marked."
        actions={
          <>
            <LinkButton to="/register" variant="primary">Start free</LinkButton>
            <LinkButton to="/demo">See the demo</LinkButton>
          </>
        }
      />
      <Container>
        <ProductShot />
      </Container>

      <nav aria-label="Product pillars" className="sticky top-14 z-40 mt-12 bg-canvas/90">
        <Container>
          <div className="flex gap-1 overflow-x-auto border-b border-line py-2">
            {PILLARS.map((p) => (
              <a
                key={p.id}
                href={`#${p.id}`}
                className="inline-flex h-9 shrink-0 items-center rounded-md px-3 text-[13px] font-medium text-fg-muted hover:bg-panel hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
              >
                {p.name}
              </a>
            ))}
          </div>
        </Container>
      </nav>

      {PILLARS.map((p, i) => (
        <Section key={p.id} id={p.id} className="!scroll-mt-28">
          <div className="grid gap-10 lg:grid-cols-2 lg:items-start">
            <div className={cn("space-y-6", i % 2 === 1 && "lg:order-2")}>
              <div className="space-y-3">
                <p className="text-[13px] font-semibold text-accent">{String(i + 1).padStart(2, "0")} · {p.name}</p>
                <h2 className="text-balance text-[26px] font-semibold leading-tight tracking-tight text-fg sm:text-[32px]">{p.title}</h2>
                <p className="text-[15.5px] leading-relaxed text-fg-muted">{p.lede}</p>
              </div>
              {p.points && <CheckList items={p.points} />}
              {p.features.map((id) => (
                <FeatureBlock key={id} f={byId(id)} />
              ))}
            </div>
            <div className={cn("min-w-0 lg:sticky lg:top-32", i % 2 === 1 && "lg:order-1")}>{p.visual}</div>
          </div>
        </Section>
      ))}

      {roadmap.length > 0 && (
        <Section id="roadmap">
          <div className="max-w-2xl space-y-4">
            <h2 className="text-[22px] font-semibold tracking-tight text-fg">In development</h2>
            {roadmap.map((f) => (
              <FeatureBlock key={f.id} f={f} />
            ))}
          </div>
        </Section>
      )}
      <CtaBand />
    </>
  );
}
