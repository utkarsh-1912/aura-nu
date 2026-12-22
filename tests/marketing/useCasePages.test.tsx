/** Server-render each use-case page: one h1, CTAs, claims only from the claims file, sample-labelled illustration, limits. */
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { FEATURES } from "../../src/components/marketing/features";
import UseCasesIndexPage, { USE_CASES } from "../../src/pages/marketing/use-cases/UseCasesIndexPage";
import UseCaseMeetingsPage, { MEETINGS_USE_CASE } from "../../src/pages/marketing/use-cases/UseCaseMeetingsPage";
import UseCaseRegulatedPage, { REGULATED_USE_CASE } from "../../src/pages/marketing/use-cases/UseCaseRegulatedPage";
import UseCaseEngineeringPage, { ENGINEERING_USE_CASE } from "../../src/pages/marketing/use-cases/UseCaseEngineeringPage";
import type { UseCaseGuide } from "../../src/pages/marketing/use-cases/UseCasePage";

const render = (el: React.ReactElement, path: string) => renderToStaticMarkup(<MemoryRouter initialEntries={[path]}>{el}</MemoryRouter>);
const text = (html: string) => html.replace(/<[^>]+>/g, " ");
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/'/g, "&#x27;").replace(/"/g, "&quot;");
const EMOJI = /\p{Extended_Pictographic}/u;
const PAGES: [UseCaseGuide, React.ComponentType][] = [
  [MEETINGS_USE_CASE, UseCaseMeetingsPage],
  [REGULATED_USE_CASE, UseCaseRegulatedPage],
  [ENGINEERING_USE_CASE, UseCaseEngineeringPage],
];

describe.each(PAGES)("use-case page %#", (guide, Page) => {
  const html = render(<Page />, `/use-cases/${guide.slug}`);

  it("renders one h1", () => {
    expect(html.match(/<h1\b/g)).toHaveLength(1);
  });

  it("has sign-up and demo CTAs", () => {
    expect(html).toContain('href="/register"');
    expect(html).toContain('href="/demo"');
  });

  it("shows only claims from the claims file, with their details", () => {
    expect(guide.featureIds.length).toBeGreaterThan(0);
    for (const id of guide.featureIds) {
      const f = FEATURES.find((x) => x.id === id);
      expect(f, id).toBeTruthy();
      expect(html).toContain(esc(f!.title));
      for (const d of f!.details) expect(html).toContain(esc(d));
    }
  });

  it("labels the illustration as sample content", () => {
    expect(html).toContain("Illustration with sample content.");
    expect(html).toContain('role="img"');
  });

  it("states limits", () => {
    expect(guide.limits.length).toBeGreaterThan(0);
    expect(html).toContain("What it does not do yet");
    for (const l of guide.limits) expect(html).toContain(esc(l));
  });

  it("uses no emoji", () => {
    expect(EMOJI.test(text(html))).toBe(false);
  });
});

describe("regulated page honesty", () => {
  const html = render(<UseCaseRegulatedPage />, "/use-cases/regulated");
  it("does not claim certifications and states audit limits", () => {
    expect(html).toContain("No SOC 2, ISO 27001, HIPAA");
    expect(html).toContain("Member invites and role changes are not audited yet");
  });
});

describe("/use-cases index", () => {
  const html = render(<UseCasesIndexPage />, "/use-cases");
  it("links every use case, one h1, CTAs", () => {
    expect(USE_CASES.map((u) => u.slug).sort()).toEqual(PAGES.map(([g]) => g.slug).sort());
    for (const u of USE_CASES) expect(html).toContain(`href="/use-cases/${u.slug}"`);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('href="/register"');
    expect(html).toContain('href="/demo"');
  });
});
