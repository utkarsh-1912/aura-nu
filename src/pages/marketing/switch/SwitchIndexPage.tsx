import React from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { cn } from "../../../ui";
import { CtaBand, PANEL_CLASS, PageHero, Section, StatusPill } from "../../../components/marketing/primitives";
import { usePageMeta } from "../../../components/marketing/usePageMeta";

/** The tools with a switch guide. Kept here (not imported from the guide pages) so /switch stays a small chunk. */
export const SWITCH_TOOLS: { slug: string; name: string; format: string; blurb: string; pill?: string }[] = [
  { slug: "mem", name: "Mem", format: "Markdown .zip from Settings > Exports", blurb: "Collections, tags, dates and links between notes.", pill: "Shuts down 15 January 2027" },
  { slug: "evernote", name: "Evernote", format: ".enex file per notebook", blurb: "Titles, dates, tags, checklists and note links. One folder per notebook." },
  { slug: "notion", name: "Notion", format: "Markdown & CSV .zip", blurb: "Page hierarchy as folders, links between pages as [[wikilinks]]." },
  { slug: "apple-notes", name: "Apple Notes", format: "Markdown files exported on a Mac", blurb: "Note text and #tags. Attachments and locked notes stay behind." },
  { slug: "obsidian", name: "Obsidian", format: "Your vault folder, no export needed", blurb: "Folders, [[wikilinks]], front matter and #tags as they are." },
];

export default function SwitchIndexPage() {
  usePageMeta({
    title: "Switch to Aura",
    description: "Step-by-step guides for moving your notes to Aura from Mem, Evernote, Notion, Apple Notes and Obsidian, with what moves over and what does not.",
    path: "/switch",
  });
  return (
    <>
      <PageHero
        eyebrow="Switch to Aura"
        title="Move your notes from the tool you use now"
        description="Each guide covers how to export from that tool, what Aura imports, and what stays behind. You see a preview before anything is created."
      />
      <Section className="!pt-0">
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {SWITCH_TOOLS.map((t) => (
            <li key={t.slug}>
              <Link
                to={`/switch/${t.slug}`}
                className={cn(
                  PANEL_CLASS,
                  "group flex h-full flex-col gap-3 p-5 transition-colors hover:border-line-strong",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                )}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-[16px] font-semibold text-fg">Switch from {t.name}</h2>
                  {t.pill && <StatusPill className="border-warning/40 bg-warning-soft text-fg">{t.pill}</StatusPill>}
                </div>
                <p className="text-[14px] leading-relaxed text-fg-muted">{t.blurb}</p>
                <p className="text-[12.5px] text-fg-subtle">Export: {t.format}</p>
                <span className="mt-auto inline-flex items-center gap-1 text-[13px] font-medium text-accent">
                  Read the guide <ArrowRight size={14} aria-hidden className="transition-transform motion-safe:group-hover:translate-x-0.5" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="mt-6 max-w-2xl text-[13.5px] leading-relaxed text-fg-muted">
          Using something else? Aura also imports any folder of Markdown files, with front matter, folders and #tags.
        </p>
      </Section>
      <CtaBand title="Create an account, then open Import" description="Your workspace starts empty. Choose Import notes and pick the tool you are moving from." />
    </>
  );
}
