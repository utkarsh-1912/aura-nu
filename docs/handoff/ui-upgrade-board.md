# UI upgrade: board, notes list, sidebar (handoff)

Changes outside this agent's scope that finish the lean-up. Apply as written.

## 1. View switcher as one compact dropdown (`src/features/views/ViewSwitcher.tsx`)

The board header (and the Table/Calendar header in WorkspacePage `altViewEl`) still shows a
4-segment Board/Table/Calendar/List control. Replace the `ViewSwitcher` function body (keep the
props and `useViewPreference` unchanged) so it becomes one ghost button with a menu:

```tsx
import { CalendarDays, Check, ChevronDown, LayoutGrid, List, Table2 } from "lucide-react";
import { Button, Menu } from "../../ui";
import type { MenuEntry, TabItem } from "../../ui";

export function ViewSwitcher({ value, onChange, views = VIEW_KINDS, size = "sm", compact, className }: ViewSwitcherProps) {
  const cur = ITEMS[value];
  const items: MenuEntry[] = views.map((v) => ({
    id: `view-${v}`,
    label: ITEMS[v].label,
    icon: v === value ? <Check size={14} /> : ITEMS[v].icon,
    onSelect: () => onChange(v),
  }));
  return (
    <div className={className}>
      <Menu
        align="end"
        items={items}
        trigger={({ props }) => (
          <Button
            {...props}
            variant="ghost"
            size={size}
            aria-label={`View: ${cur.label}`}
            leadingIcon={cur.icon}
            trailingIcon={<ChevronDown size={12} aria-hidden />}
            className="max-md:!h-10"
          >
            {compact ? null : cur.label}
          </Button>
        )}
      />
    </div>
  );
}
```

(`Segmented` import can go.)

## 2. Sidebar sections owned elsewhere: match the new 30px row grid

`NAV_ROW` (src/features/sidebar/parts.tsx) is now `h-[30px] rounded-md px-2 gap-2 text-[13.5px]`
and sections are spaced `mt-2.5`.

- `src/features/smartFolders/SmartFoldersSection.tsx`
  - `<div id="smart-folders-section" className="mt-3">` -> `className="mt-2.5"`
  - row wrapper `"group flex h-9 items-center rounded-lg pr-1 ... max-md:h-10"` ->
    `"group flex h-[30px] items-center rounded-md pr-0.5 ... max-md:h-10"`
  - section "+" button: add `!h-6 !w-6 max-md:!h-9 max-md:!w-9` to its className, icon `size={15}`.
  - edit pencil button: add `!h-6 !w-6` to its className.
- `src/features/sharing/SharedWithMeSection.tsx`
  - `<div id="shared-with-me-section" className="mt-3">` -> `className="mt-2.5"`

## 3. Optional: WorkspacePage `altViewEl` header

Title `text-[18px]` -> `text-[16px]` and header `h-14` -> `h-12`, to match the board header.
