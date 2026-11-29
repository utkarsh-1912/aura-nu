# Reference UI: sidebar (handoff)

Files: `src/components/Sidebar.tsx` (render rewritten, logic kept), `src/features/sidebar/{tree.ts,expansion.ts,parts.tsx,WorkspaceTree.tsx}`,
restyled `SmartFoldersSection.tsx` / `SharedWithMeSection.tsx`, tests `tests/sidebar/tree.test.ts`.

## Contract (all optional on `SidebarProps`)
`recentNotes`, `notificationCount`, `onOpenNotifications`, `onBrowseAll`, `onOpenNote`.
- Notifications row only renders when `onOpenNotifications` is passed; badge hidden at 0.
- `onBrowseAll` absent -> "Browse all" selects the All Notes view. `onOpenNote` absent -> `setActiveNoteId`.
- Recent notes section hidden when `recentNotes` is absent/empty (max 8, trashed skipped).

## Lead / WorkspacePage to-dos
1. **Other workspaces' folders/notes**: Sidebar only receives the active workspace's `folders`/`notes`, so only the active
   workspace expands; expanding/clicking another workspace switches to it. To show all trees at once, pass all folders/notes
   (needs a contract change; `buildTreeIndex` would need grouping by workspace).
2. **Floating panel**: the sidebar keeps `border-r border-nav-line` and `bg-nav`. If WorkspacePage wraps it in a rounded floating
   panel, drop the border from outside (`[&>#sidebar-container]:border-r-0`) and clip with `overflow-hidden rounded-2xl`.
3. Width is now 260px expanded / 60px collapsed.
4. Token request: a `danger-fg` token (notification pill text is `text-white` for now).
5. Promote candidates for `src/ui`: `SectionLabel`, `RailButton` (icon button + right tooltip) in `features/sidebar/parts.tsx`.
6. Workspace colors are derived from the id (workspaces have no stored color); a `color` field on `Workspace` would let users pick.

## Behaviour notes
- Expansion state (workspaces, folders, sections) persists per user in localStorage `aura.sidebar.expanded.v1:<email>`;
  folder toggles also still call `onUpdateFolderExpanded` (existing server-side flag is the fallback).
- Pinned / Drafts / Published / Shared / Home / All notes moved into a collapsible "Views" group (collapsed by default);
  Tags kept as a collapsible section; Org/Agent/Workflow links remain in the account menu.
- Search (Ctrl+K) and New note are icon buttons in the top row next to the collapse toggle (ids unchanged).
