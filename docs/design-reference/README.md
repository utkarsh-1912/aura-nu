# Reference: "floating workspace" layout

Source: two screenshots supplied by the product owner (`reference-full.webp`, `reference-detail.webp`).
We adopt the **layout and interaction patterns**, rendered with Aura tokens and components. We do not copy
its brand, sample content or the fake macOS traffic lights (web has no window chrome).

## Anatomy
1. **Canvas + floating panels.** The app sits on a soft canvas (`bg-canvas`). Sidebar, main area and AI panel
   are separate rounded panels (`rounded-2xl`, 16px) with a hairline border and a very soft shadow, separated
   by a 10-12px gap and inset 10-12px from the viewport. Panels scroll independently.
2. **Sidebar** (≈260px):
   - Top row: collapse toggle (right-aligned).
   - Quick views with right-aligned muted counts: Starred (favorites), Archive, Trash.
   - Second group: Notifications (reminders due / share invites; badge with count in `bg-danger` pill), Settings.
   - "Workspace" label, then a **tree**: workspace rows (chevron + colored square icon + name), expanded to
     folders, expanded to notes (doc icon + title + star when favorite). "Browse all", "+ New workspace".
   - "Recent notes" label, plain list of the last opened notes (title only, star if favorite).
   - Generous 36-40px rows, 15px text, icons 16px, very quiet hover (`hover:bg-nav-hover`), no heavy selection.
3. **Main panel (workspace home / board)**:
   - Header 56px: workspace name (18px, 600), right side: `Share` text button, a Segmented view toggle
     (grid ⬚ / columns ▥ i.e. board vs list+editor), `⋯` menu.
   - Greeting line with the real first name (13-14px, muted).
   - **Omnibox**: large (48px) rounded input "Search notes or ask AI" with an icon button on the right (history).
     Typing filters notes live; Enter with no match (or a leading "?") sends the text to the AI panel.
   - **Sections** (one per folder, or per status when grouped by status): header row with a status-style ring
     icon tinted by the folder color, section title (15px, 500), `+` on the right (new note in that section),
     hairline under the header.
   - **Card grid**: 3 columns ≥1280px, 2 ≥768px, 1 on phones. Card = `bg-panel`, `rounded-xl`, hairline border,
     a 3px **top accent bar in the folder color**, title (15px, 600), Markdown preview (12.5px, muted) rendering
     paragraphs and bullet lists, bottom fade-out mask, footer with relative time (`2 minutes ago`) and a `⋮`
     menu. Fixed card height (~290px). First cell of a section can be a dashed "+ New note" card.
4. **AI panel** (≈380px, right):
   - Top bar: collapse icon left, `Clear chat` pill + history/swap icon + panel toggle on the right.
   - User prompt as a bordered rounded bubble (right-aligned, max 85%), inline links/mentions in accent color,
     small copy/edit icons under it.
   - Assistant: "✦ Answer" label in accent, then rendered Markdown (headings 17px semibold), then action chips:
     `Create a doc` (new note from the answer), `Copy to clipboard`.
   - Composer pinned to the bottom: attachment chips (file icon + name + ×), textarea, bottom row with
     attach, web-search toggle, model pill (provider icon + model name, opens a menu), circular accent send button.

## Token additions (src/index.css)
- `bg-canvas` (`--c-canvas`): the backdrop behind floating panels. Light `#eceef2`, dark `#0b0c0e`. Aura modes may tint it.
- `shadow-panel`: `0 1px 2px rgba(16,17,20,.04), 0 8px 24px rgba(16,17,20,.06)` (dark: stronger, low alpha white ring).
- Panel radius: `rounded-2xl` (16px); card radius `rounded-xl` (12px).

## Honesty rules still apply
No invented notifications, counts or sample notes: every count comes from real data; sections only exist for
real folders; the AI panel only shows real conversations; the model pill only lists providers the server reports
(`GET /api/ai/models`), otherwise it says "Default model".
