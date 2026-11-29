# Reference UI: floating shell + board home (handoff)

## Files
- `src/pages/WorkspacePage.tsx`: floating layout, board wiring, recent notes, notifications, AI hand-off.
- `src/components/shell/lazyPanels.tsx`: `LazyBoardView` plus the `board` prefetch (warmed when idle).
- `src/features/board/boardModel.ts`: pure logic (scopes, sections, preview, relative time, omnibox, reminders, recent notes, windowing).
- `src/features/board/BoardView.tsx`, `NoteCard.tsx`, `NotificationsSheet.tsx`
- `tests/board/boardModel.test.ts`: 18 tests.

## Behavior
- View choice is stored per user in `aura-board-view-<email>` (`board` is the default). In board view, Dashboard, All Notes, folders and filter views (Pinned, Drafts, Published, Favorites, Shared) open as a board. Opening a folder no longer jumps into its first note. Trash, Archive and smart folders keep the list.
- Opening a card opens the editor in the main panel, with a "Back to ..." bar. The route keeps the scope in `f_id`.
- In board view, the old Dashboard is reachable from the `⋯` menu ("Overview") and has a back bar.
- Recent notes are tracked in `aura-recent-notes-<email>` (up to 30 stored; the 8 most recent from the active workspace are passed on).
- The notification count is open reminders whose date has passed, across all of the user's workspaces. They are listed in a Sheet with "Mark done" and "Open note".
- `onCreateDoc` creates the note in the active folder, else the active note's folder, else General, then opens it. It shows no toast, because AiPanel shows its own.

## Deviations
- **Card columns:** set from the board's own width (3 from 880px, 2 from 520px, else 1), not the viewport. With the sidebar and AI panel open at 1280px, three columns would be too narrow.
- **Omnibox right button:** asks the AI or opens the AI panel instead of showing "history". We have no search history to show.
- **Share on the board:** opens the org invite page (`/org/org-aura-main/admin`). The board only shows when no note is open, and the editor already has its own Share button for notes.
- **Greeting:** "Good morning, <first name>" with no emoji. The first name comes from the Firebase display name, falling back to the email.

## Lead to-dos
- Sidebar still sets `border-r` on its root. WorkspacePage hides it with `[&>*]:border-r-0` on the floating wrapper. Removing it from the floating variant in Sidebar itself would be cleaner.
- Sidebar receives only the active workspace's notes and folders, so other workspaces cannot expand in the tree. Passing every workspace's data was not done, because Sidebar's counts assume workspace-scoped data.
- The `SidePanelSkeleton` (AI loading state) still has `border-l`, so the loading state looks slightly off.
- Not checked in a browser: the floating layout, how the card menu sits at the bottom of a card, and virtualization with more than 60 cards in one section.
