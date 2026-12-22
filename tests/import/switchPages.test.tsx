/** Server-render each "Switch from" page and check the content rules (sources, CTA, claims, notice). */
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { FEATURES } from "../../src/components/marketing/features";
import SwitchIndexPage, { SWITCH_TOOLS } from "../../src/pages/marketing/switch/SwitchIndexPage";
import SwitchMemPage, { MEM_GUIDE } from "../../src/pages/marketing/switch/SwitchMemPage";
import SwitchEvernotePage, { EVERNOTE_GUIDE } from "../../src/pages/marketing/switch/SwitchEvernotePage";
import SwitchNotionPage, { NOTION_GUIDE } from "../../src/pages/marketing/switch/SwitchNotionPage";
import SwitchAppleNotesPage, { APPLE_NOTES_GUIDE } from "../../src/pages/marketing/switch/SwitchAppleNotesPage";
import SwitchObsidianPage, { OBSIDIAN_GUIDE } from "../../src/pages/marketing/switch/SwitchObsidianPage";
import type { SwitchGuide } from "../../src/pages/marketing/switch/SwitchFromPage";

const render = (el: React.ReactElement, path: string) => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);
const PAGES: [SwitchGuide, React.ComponentType][] = [
  [MEM_GUIDE, SwitchMemPage],
  [EVERNOTE_GUIDE, SwitchEvernotePage],
  [NOTION_GUIDE, SwitchNotionPage],
  [APPLE_NOTES_GUIDE, SwitchAppleNotesPage],
  [OBSIDIAN_GUIDE, SwitchObsidianPage],
];
const EMOJI = /\p{Extended_Pictographic}/u;
const VENDOR_HOST: Record<string, RegExp> = {
  mem: /mem\.ai/, evernote: /evernote\.com/, notion: /notion\.com/, "apple-notes": /support\.apple\.com/, obsidian: /obsidian\.md/,
};

describe.each(PAGES)("switch page %#", (guide, Page) => {
  const html = render(<Page />, `/switch/${guide.slug}`);

  it("renders one h1 and the export section", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('id="export"');
    expect(html).toContain(`Export from ${guide.name}`);
  });

  it("links the vendor's own docs for the export steps, opening safely in a new tab", () => {
    expect(guide.exportSources.some((s) => VENDOR_HOST[guide.slug].test(s.href))).toBe(true);
    for (const s of guide.exportSources) expect(html).toContain(`href="${s.href}"`);
    const external = [...html.matchAll(/<a [^>]*href="https?:[^"]*"[^>]*>/g)].map((m) => m[0]);
    expect(external.length).toBeGreaterThan(0);
    for (const a of external) expect(a).toMatch(/rel="noopener noreferrer"/);
  });

  it("has a sign-up CTA and points to Import", () => {
    expect(html).toContain('href="/register"');
    expect(html).toContain("Create an account, then open Import");
    expect(html).toContain(guide.importChoice);
  });

  it("lists what migrates and what does not", () => {
    expect(guide.rows.some((r) => r.outcome === "yes")).toBe(true);
    expect(guide.rows.some((r) => r.outcome === "no")).toBe(true);
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");
    for (const r of guide.rows) expect(html).toContain(esc(r.item));
  });

  it("only shows claims from the marketing claims file", () => {
    for (const id of guide.featureIds) {
      const f = FEATURES.find((x) => x.id === id);
      expect(f, id).toBeTruthy();
      expect(html).toContain(f!.title);
    }
  });

  it("uses no emoji in page text", () => {
    expect(EMOJI.test(html.replace(/<[^>]+>/g, ""))).toBe(false);
  });

  it("every source has a read date", () => {
    for (const s of [...guide.exportSources, ...(guide.context ?? []).map((c) => c.source), ...(guide.otherSources ?? [])]) {
      expect(s.read).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe("Mem page notice", () => {
  const html = render(<SwitchMemPage />, "/switch/mem");
  it("states the shutdown with dates and a source link", () => {
    expect(html).toContain("Mem shuts down on 15 January 2027");
    expect(html).toContain("18 December 2026");
    expect(html).toContain('href="https://get.mem.ai/pricing"');
    expect(html).toMatch(/<time dateTime="2026-12-22">22 December 2026<\/time>/);
  });
});

describe("/switch index", () => {
  const html = render(<SwitchIndexPage />, "/switch");
  it("links every guide, and every guide is listed", () => {
    expect(SWITCH_TOOLS.map((t) => t.slug).sort()).toEqual(PAGES.map(([g]) => g.slug).sort());
    for (const t of SWITCH_TOOLS) expect(html).toContain(`href="/switch/${t.slug}"`);
  });
  it("has a sign-up CTA", () => {
    expect(html).toContain('href="/register"');
  });
});
