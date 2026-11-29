# Marketing v2 foundation (owner: foundation/home/product/demo engineer)

The marketing site now uses the app's "floating workspace" language: the page is painted `bg-canvas` by
`MarketingLayout`; content sits in floating `rounded-2xl border border-line bg-panel shadow-panel` panels.
All existing exports keep their names and props. Import from `src/components/marketing/primitives`.

## Layout (`MarketingLayout.tsx`)
- Page background is `bg-canvas` (not `bg-surface`). Sticky translucent nav (`bg-canvas/90`, hairline once scrolled),
  nav: Product, Demo, Enterprise, Security, Pricing. Mobile menu is a floating panel; Esc closes and returns focus.
- Footer is one floating panel. `MARKETING_NAV` and `MARKETING_FOOTER` are exported (read-only use).

## Existing primitives (unchanged API, refreshed look)
| Export | Notes |
|---|---|
| `Container` | max-w-6xl, 16/24px gutters |
| `Section({ id, className, bordered, tone?, containerClassName? })` | **`bordered` now defaults to `false`** (sections separate by whitespace). New `tone`: `"canvas"` (default, transparent), `"surface"` (full-width neutral band), `"panel"` (content inside one floating panel). Has `scroll-mt-16` for anchors. |
| `Eyebrow` | now a small pill (`bg-panel`, accent text) so it keeps 4.5:1 on the canvas |
| `SectionHeading({ eyebrow, title, description, align, as, actions?, className? })` | new optional `actions` row |
| `PageHero({ eyebrow, title, description, actions, aside? })` | new optional `aside` visual (2 columns from lg) |
| `FeatureCard({ icon, title, status, className })` | floating panel card |
| `CheckList`, `LinkButton`, `Deferred`, `isAuthPath`, `authPrefetchProps` | as before (LinkButton lg is now h-11) |
| `CtaBand({ title, description, actions? })` | one floating panel; `actions` replaces the default Start free / See the demo |

## New primitives
- `PANEL_CLASS` string constant: the panel chrome, for custom boxes.
- `FloatingPanel({ as?, padded?=true, className, ...htmlProps })`.
- `StatusPill` – neutral qualifier ("Rolling out", "In development").
- `BentoGrid({ cols?: 3 | 4 })` + `BentoCard({ icon, title, status?, visual?, span?: "default"|"wide"|"tall"|"full", footer? })`.
  `visual` is decorative (rendered aria-hidden in a canvas well).
- `ComparisonTable({ caption, columns, rows: { label, values: (boolean|string)[], note? }[], footnote? })` – first value
  column is highlighted; true/false render as check/dash with sr-only Yes/No.
- `FaqList({ items: { q, a }[] })` – native `<details>` accordion.
- `BuiltForStrip({ title?="Built for", items: { icon?, label, detail? }[] })` – roles/use cases only, never company logos.

## Product visuals
Token-built mock-ups of the real UI live in `src/components/marketing/mockups.tsx` (aria-hidden, sample data only):
`ProductShot` (canvas + tree sidebar + board + AI panel; accepts `mode` to preview an Aura mode),
`MiniBoard`, `MiniTree`, `MiniChat`, `MiniEditor`, `MiniWorkflow`, `MiniShare`, `MiniAdmin`. Use them freely on your pages.

## Guidance
- Prefer `text-fg-muted` over `text-fg-subtle` for readable text on the canvas (`fg-subtle` is below 4.5:1 there).
- No backdrop blur, gradients, logos, testimonials, counts or prices that are not real (Enterprise bar, docs/design-system.md).
- `cn` does not merge classes: override Section padding with `!` (e.g. `className="!py-10"`).
