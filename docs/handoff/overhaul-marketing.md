# Handoff: marketing site + demo walkthrough (overhaul)

## What exists
- `src/pages/marketing/MarketingRouter.tsx` (contract: default export `{ theme, onSetTheme }`): layout route + lazy pages for `/`, `/product`, `/enterprise`, `/security`, `/pricing`, `/demo`, `/contact`, `/status`, `/privacy`, `/terms`, 404.
- Shared: `src/components/marketing/{MarketingLayout,primitives,features,HomeSections,ProductPreview,usePageMeta}.tsx|ts`.
- Demo: `src/components/marketing/demo/{script.ts,useDemoPlayer.ts,AppFrame.tsx,scenes.tsx,DemoPlayer.tsx}`. In-memory only; no fetch, no storage.
- Feature claims live in one file: `src/components/marketing/features.tsx`. Edit claims there.
- Legal pages moved to `src/pages/marketing/legal/` (text unchanged). Old `src/pages/{LandingPage,PrivacyPage,TermsPage,NetworkStatusPage,LegalLayout}.tsx` and `src/components/LandingPage.tsx` deleted.
- `public/og-image.svg` (1200x630).
- Auth CTAs (`/login`, `/register`) call `prefetchAuth()` on hover, focus and touch start (dynamic import only, no Firebase in marketing chunks).

## Needed from the lead (shared files I did not touch)
1. `index.html`: replace the old title, description and OG tags ("Premium Enterprise Workspace", "Gemini completes") with neutral defaults. `usePageMeta` sets the per-page tags at runtime. Point `og:image` at `/og-image.svg`. Some crawlers (X, LinkedIn, Facebook) do not render SVG, so export a 1200x630 PNG as well.
2. Env: set `VITE_CONTACT_EMAIL` (for example in `.env.example`). Without it, the Contact page shows a warning and only lets visitors compose and copy a message.
3. The legal text (unchanged as instructed) is inaccurate about the product as built. It mentions "zero-compromise encryption architecture", a "5MB quota", "Gemini Assistant" only, and `security@aura.io`. It needs a legal/product review.
4. The old NetworkStatusPage local-cache purge and diagnostics were app-only tools and were dropped from the public `/status` page. Re-home them in app settings if they are wanted.
5. `TIER_PRICES` in `src/lib/tierPermissions.ts` (12/9/49/39) is not shown anywhere, because no billing exists. Remove it, or confirm the prices.
6. Promote candidates to `src/ui`: `LinkButton` (Button styles on a router Link), `CheckList`.
7. Admin console "Export CSV" (audit) button has no handler. Pricing and Enterprise therefore say "Audit log export: coming soon".
