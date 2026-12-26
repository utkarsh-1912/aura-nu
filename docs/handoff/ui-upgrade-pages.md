# UI upgrade: standalone pages (handoff)

Changes outside this agent's scope that would finish the lean-page pass. None are required for the build.

1. `src/ui/Layout.tsx` `DataTable`: add `dense?: boolean`. When set, body cells use `h-9` instead of `h-11`
   (skeleton rows too). Then pass `dense` from the admin tables (members, audit, SCIM, legal hold, departments)
   and the Agent Studio tables.
2. `src/ui/Button.tsx` `IconButton`: when `loading`, render the spinner instead of the icon
   (`{loading ? <Spinner size={14} /> : children}`); today Button shows spinner and icon side by side,
   so pages spin the icon by hand.
3. `src/ui/Layout.tsx` `PageHeader`: the standalone pages no longer use it; they use
   `src/components/org/PageBar.tsx` (48px bar: back, title, meta, one primary action, More menu). If you want
   one source of truth, move `PageBar`, `MoreMenu`, `SectionBar` and `StatStrip` into `src/ui` and export them.
4. `src/ui/Layout.tsx` `Alert`: when there are no children, use `py-2` and centre the dot
   (`items-center`) so one-line notices are 32px tall.
