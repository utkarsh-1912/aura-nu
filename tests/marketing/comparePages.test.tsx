/** Server-render each comparison page and check the content rules: sourced competitor cells, fair tone, CTAs, claims. */
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { FEATURES } from "../../src/components/marketing/features";
import { MARKETING_FOOTER } from "../../src/components/marketing/MarketingLayout";
import CompareIndexPage, { COMPARE_TOOLS } from "../../src/pages/marketing/compare/CompareIndexPage";
import CompareNotionPage, { NOTION_COMPARE } from "../../src/pages/marketing/compare/CompareNotionPage";
import CompareObsidianPage, { OBSIDIAN_COMPARE } from "../../src/pages/marketing/compare/CompareObsidianPage";
import CompareEvernotePage, { EVERNOTE_COMPARE } from "../../src/pages/marketing/compare/CompareEvernotePage";
import CompareAppleNotesPage, { APPLE_NOTES_COMPARE } from "../../src/pages/marketing/compare/CompareAppleNotesPage";
import { guideSources, type CompareGuide } from "../../src/pages/marketing/compare/ComparePage";
import { CMP_SRC } from "../../src/pages/marketing/compare/sources";

const render = (el: React.ReactElement, path: string) => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);
const text = (html: string) => html.replace(/<[^>]+>/g, " ");
const EMOJI = /\p{Extended_Pictographic}/u;
const PAGES: [CompareGuide, React.ComponentType][] = [
  [NOTION_COMPARE, CompareNotionPage],
  [OBSIDIAN_COMPARE, CompareObsidianPage],
  [EVERNOTE_COMPARE, CompareEvernotePage],
  [APPLE_NOTES_COMPARE, CompareAppleNotesPage],
];
const VENDOR_HOST: Record<string, RegExp> = {
  notion: /notion\.com/, obsidian: /obsidian\.md/, evernote: /evernote\.com/, "apple-notes": /support\.apple\.com/,
};

describe.each(PAGES)("compare page %#", (guide, Page) => {
  const html = render(<Page />, `/compare/${guide.slug}`);

  it("renders one h1", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(`Aura vs ${guide.name}`);
  });

  it("every competitor fact cites a source; uncited cells are marked unverified", () => {
    for (const r of guide.rows) {
      if (r.other.verdict !== "unverified") expect(r.other.sources?.length ?? 0, r.capability).toBeGreaterThan(0);
    }
    expect(html).toContain("Unverified");
  });

  it("lists every source with a read date and the vendor's own page among them", () => {
    const sources = guideSources(guide);
    expect(sources.some((s) => VENDOR_HOST[guide.slug].test(s.href))).toBe(true);
    for (const s of sources) {
      expect(s.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(html).toContain(`href="${s.href}"`);
    }
    for (let i = 1; i <= sources.length; i++) expect(html).toContain(`id="source-${i}"`);
    const external = [...html.matchAll(/<a [^>]*href="https?:[^"]*"[^>]*>/g)].map((m) => m[0]);
    for (const a of external) expect(a).toMatch(/rel="noopener noreferrer"/);
  });

  it("says where the competitor is stronger, with sources", () => {
    expect(guide.stronger.length).toBeGreaterThan(0);
    for (const s of guide.stronger) expect(s.sources.length).toBeGreaterThan(0);
    expect(html).toContain(`Where ${guide.name} is stronger`);
  });

  it("has sign-up and demo CTAs", () => {
    expect(html).toContain('href="/register"');
    expect(html).toContain('href="/demo"');
  });

  it("only claims features from the marketing claims file", () => {
    for (const id of guide.featureIds) {
      const f = FEATURES.find((x) => x.id === id);
      expect(f, id).toBeTruthy();
      expect(html).toContain(f!.title.replace(/&/g, "&amp;"));
    }
    for (const r of guide.rows) if (r.aura.featureId) expect(FEATURES.some((f) => f.id === r.aura.featureId), r.aura.featureId).toBe(true);
  });

  it("uses no emoji", () => {
    expect(EMOJI.test(text(html))).toBe(false);
  });
});

describe("compare sources", () => {
  it("all have https links and read dates", () => {
    for (const s of Object.values(CMP_SRC)) {
      expect(s.href).toMatch(/^https:\/\//);
      expect(s.read).toMatch(/^2026-\d{2}-\d{2}$/);
    }
  });
});

describe("/compare index", () => {
  const html = render(<CompareIndexPage />, "/compare");
  it("links every comparison, one h1, CTAs", () => {
    expect(COMPARE_TOOLS.map((t) => t.slug).sort()).toEqual(PAGES.map(([g]) => g.slug).sort());
    for (const t of COMPARE_TOOLS) expect(html).toContain(`href="/compare/${t.slug}"`);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('href="/register"');
    expect(html).toContain('href="/demo"');
    expect(EMOJI.test(text(html))).toBe(false);
  });
});

describe("marketing footer", () => {
  it("links use cases and comparisons", () => {
    const links = MARKETING_FOOTER.flatMap((c) => c.links.map((l) => l.to));
    expect(links).toContain("/use-cases");
    expect(links).toContain("/compare");
  });
});
