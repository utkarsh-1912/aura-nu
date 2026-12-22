# Handoff: Mem importer + "Switch from" pages

Owner of this pass: migration wedge before Mem's shutdown (15 January 2027).

## 1. Routes to add (not done here)

Marketing routes live in `src/pages/marketing/MarketingRouter.tsx` (mounted at `/*` by `src/App.tsx`), so **App.tsx needs no change**.
Add these lazy imports next to the other page imports:

```tsx
const SwitchIndexPage = lazy(() => import("./switch/SwitchIndexPage"));
const SwitchMemPage = lazy(() => import("./switch/SwitchMemPage"));
const SwitchEvernotePage = lazy(() => import("./switch/SwitchEvernotePage"));
const SwitchNotionPage = lazy(() => import("./switch/SwitchNotionPage"));
const SwitchAppleNotesPage = lazy(() => import("./switch/SwitchAppleNotesPage"));
const SwitchObsidianPage = lazy(() => import("./switch/SwitchObsidianPage"));
```

and these routes inside the `<Route element={<MarketingLayout .../>}>` block, before the `*` route:

```tsx
<Route path="switch" element={<SwitchIndexPage />} />
<Route path="switch/mem" element={<SwitchMemPage />} />
<Route path="switch/evernote" element={<SwitchEvernotePage />} />
<Route path="switch/notion" element={<SwitchNotionPage />} />
<Route path="switch/apple-notes" element={<SwitchAppleNotesPage />} />
<Route path="switch/obsidian" element={<SwitchObsidianPage />} />
```

Every page is its own lazy chunk; `SwitchFromPage.tsx`, `sources.ts` and `features.tsx` become a shared chunk. Nothing is
imported by `HomePage`, so the marketing-home budget (`tests/perf/bundleBudget.mjs`, 200 kB gzip) is unaffected apart
from two footer link strings. Re-run `npm run build && node tests/perf/bundleBudget.mjs` after wiring to confirm.
If a sitemap/prerender list exists, add the six paths.

## 2. Nav and footer

- **Done:** `MARKETING_FOOTER` (Product column) in `src/components/marketing/MarketingLayout.tsx` now has
  "Switch to Aura" -> `/switch` and "Switch from Mem" -> `/switch/mem`. These 404 until the routes above are added.
- **Suggested, not done** (header nav is outside this pass's edit rights): no header item; the header is already five items.
  Until 15 January 2027 consider a one-line home-page link "Moving from Mem? Read the guide" -> `/switch/mem`.
- **Suggested:** `src/components/shell/FirstRunPanel.tsx` import card text still says "Markdown, Evernote, Notion or Apple
  Notes exports"; add Mem.

## 3. What was built

| File | Purpose |
|---|---|
| `src/features/import/mem.ts` | Mem importer: ZIP, extracted folder, legacy JSON; sniffing (`detectZipKind`, `isMemExportPaths`, `looksLikeMemJson`) |
| `src/features/import/fixups.ts` | Fixes around the shared importers (Evernote 10 checklists, note links, notebook from file name; Notion callouts; #hashtag tags) |
| `src/features/import/plan.ts` | `mem` source/group; Mem folder auto-detect; `.json` -> Mem; `PlannableNote` type |
| `src/features/import/ImportPanel.tsx` | "Mem export" choice, Mem routing (zip sniff in Auto-detect), fixups wired, `.json` accepted, Markdown imports now take #hashtags as tags |
| `src/components/marketing/features.tsx` | Import claim now lists Mem and names Obsidian vaults (the importer exists) |
| `src/pages/marketing/switch/*` | `SwitchFromPage` template, five guides, `/switch` index, `sources.ts` |
| `tests/import/mem.test.ts`, `fixups.test.ts`, `switchPages.test.tsx`, `fixtures/**` | Synthetic fixtures and tests |

## 4. Mem export format: verified vs not

Verified from Mem's own help (read 2026-12-22):
- Settings > Exports > Start new export > My Computer > Next > Start export > Download (help.mem.ai/migration/save-a-copy).
- ZIP folders `notes/` (one .md per note), `collections/` (index per collection, links to its notes; a note can be in two),
  `attachments/`, optional `export-report.md`. Transcripts included where available; audio is opt-in.
- "Needs attention" status and "Download original ZIP" (help.mem.ai/migration/check-your-move).
- Bear/Evernote destination produces ENEX with collections as tags (help.mem.ai/migration/bear-evernote).
- Read-only from 18 December 2026, shutdown 15 January 2027 (get.mem.ai/pricing).

Not documented by Mem, handled defensively:
- Front matter keys in note files (read if present: title, tags, collections, created/updated spellings).
- `manifest.json` (mentioned only by Capacities' third-party guide); unknown shapes ignored.
- Link syntax between notes: relative `.md` links, `[[wikilinks]]` and `mem.ai/m/<id>` URLs all resolve.
- Trailing #hashtags (Capacities says Mem writes them): all hashtags become tags.
- Legacy JSON shape `{id,title,markdown,tags,created,updated}` from a 2024 Logseq forum sample.
- **Not tested against a real Mem export.** Before launch, import one real export and adjust `mem.ts` if the file layout differs.

Mapping decisions: everything goes under a `Mem` root folder; a note's first collection (alphabetical) is its subfolder; every
collection is also a tag (lower case, spaces -> `-`). File modification times are not used as note dates (they are the export
time). Attachment links become `[attachment: name]` markers and are listed in the preview.

## 5. Other importer gaps fixed (all in `src/features/import/fixups.ts`, `src/import/*` untouched)

- Evernote: `.enex` file name -> notebook folder (was always "General"); Evernote 10 `--en-todo/--en-checked` checklists lost
  their checkboxes; `evernote:///view` and `evernote.com/shard/.../nl/` links were stripped to plain text, now `[[wikilinks]]`;
  literal `[[x]]` was escaped.
- Notion: `<aside>` callouts (Notion's docs say they export as HTML) left as raw HTML, now blockquotes.
- Apple Notes HTML/TXT and Markdown/Obsidian: inline #hashtags were not tags.
- Known remaining gaps (not fixed): attachments are never imported (all importers); Notion CSV databases; Evernote stacks;
  nested `<ul>` inside an Evernote 10 checklist; Markdown front-matter properties other than title/tags/dates are dropped.

## 6. Page content sources

All in `src/pages/marketing/switch/sources.ts` with read dates. Notes:
- Evernote's help article (help.evernote.com/hc/articles/209005557) returned 403 to the fetcher; export steps come from the
  search index's summary of that article. Re-check on the live page.
- Evernote plan change uses the market research read of 2026-12-14 (`docs/research/market-research-2026-12.md` [E2]).
- Apple's guide says File > Export To > Markdown for one note; it does not state a macOS version or bulk export.
- "What Aura does differently" renders `FEATURES` entries only. Migration rows describe the importer code and are covered by
  `tests/import/*`; if an importer changes, update the rows.
