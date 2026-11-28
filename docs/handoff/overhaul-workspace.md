# Workspace core overhaul: handoff for the lead

## Needs action outside my files
1. **App.tsx** still hard-codes `/w/ws-aura-core/dashboard`. The first workspace is created with id `ws-aura-core` (`PRIMARY_WORKSPACE_ID` in `src/components/shell/workspaceBootstrap.ts`) so this keeps working, and WorkspacePage redirects any unknown `wsId` to the saved or first workspace. Better: navigate to `/w` + `localStorage["aura-active-workspace-id-<email>"]`.
2. **data.ts dead exports**: WorkspacePage no longer imports `INITIAL_*` or `getCleanInitialWorkspaces` (only `DEFAULT_SETTINGS`). `AgentStudioPage.tsx` still imports `INITIAL_NOTES`. Remove the dead exports after that.
3. **SmartFoldersSection** (`src/features/smartFolders/`, not mine) is rendered inside the sidebar and still uses neutral tokens (`text-fg-muted`, `hover:bg-hover`). On dark Aura modes it needs the nav tokens.
4. **Logo / LogoMark / Kbd** inside the sidebar: check legibility on plum/navy rails (`src/ui`).
5. Org id `org-aura-main` is hard-coded for the invite, workflow and admin links (first-run "Invite your team" goes to `/org/org-aura-main/admin`).
6. Folder color swatches in Sidebar are user-chosen data colors (hex). They are kept, but the emoji icon picker was removed.
7. Promote candidates for `src/ui`: `SyncStatusIndicator`, `ShortcutSheet`.

## Behavior changes
- No seeded notes, folders or workspaces. New users get one workspace from `aura-onboarding-<email>` (fallback "<First>'s workspace") and one empty "General" folder (`f-general`, the default folder id).
- Sample notes left over from earlier builds are removed when untouched (seed id plus `createdAt === updatedAt`), at load time and once more after the first completed sync. Seeded "Projects" and "Strategy" folders are dropped when they are empty and still have their original names.
- The 15 s `/api/health` poll is removed. Online state now comes from `online`/`offline` events; sync state comes from `useNoteSync`.
- The workspace switch has no 250 ms delay, and it no longer forces the per-workspace theme.
- Note mutations no longer run `JSON.stringify` on every note into localStorage or call `syncNow` on each keystroke. The offline cache is written by the existing 400 ms debounce and flushed on `pagehide` and on `visibilitychange` to hidden.
