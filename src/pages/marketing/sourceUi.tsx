import React from "react";
import { ExternalLink } from "lucide-react";
import { cn } from "../../ui";
import { PANEL_CLASS } from "../../components/marketing/primitives";
import type { SourceLink } from "./switch/SwitchFromPage";

/**
 * Small shared pieces for the use-case and comparison pages: external links, read dates, an illustration frame.
 * Local to these pages so their chunks do not pull in the switch-guide template.
 */

export function formatReadDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

export function ExternalA({ href, children, className }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn(
        "inline-flex items-center gap-1 rounded text-accent underline decoration-line-strong underline-offset-2 hover:decoration-accent",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
        className,
      )}
    >
      {children}
      <ExternalLink size={12} aria-hidden className="shrink-0" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

/** De-duplicated list of sources in first-use order. */
export function uniqueSources(list: SourceLink[]): SourceLink[] {
  const seen = new Set<string>();
  return list.filter((s) => (seen.has(s.href) ? false : (seen.add(s.href), true)));
}

/**
 * Frame for a product illustration built from token-styled mockups. Always captioned as sample content,
 * so nothing inside reads as a real customer, number or meeting.
 */
export function IllustrationFrame({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <figure className={cn(PANEL_CLASS, "overflow-hidden", className)}>
      <div className="flex items-center gap-1.5 border-b border-line bg-surface px-4 py-2.5" aria-hidden>
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
        <span className="h-2.5 w-2.5 rounded-full bg-line-strong" />
      </div>
      <div className="p-4 sm:p-5" role="img" aria-label={label}>
        {children}
      </div>
      <figcaption className="border-t border-line px-4 py-2.5 text-[12px] text-fg-muted">Illustration with sample content. {label}</figcaption>
    </figure>
  );
}

/** Small "Sample" tag placed on mock content inside an illustration. */
export function SampleTag() {
  return (
    <span className="inline-flex h-5 items-center rounded-full border border-line bg-surface px-2 text-[10.5px] font-semibold uppercase tracking-[0.06em] text-fg-muted">
      Sample
    </span>
  );
}
