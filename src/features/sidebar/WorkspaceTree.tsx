/**
 * Reference-style "Workspace" tree: workspace -> folders -> notes, rendered from flattened visible rows
 * (see tree.ts). Implements the WAI-ARIA tree pattern with a roving tabindex: arrows move, Right/Left
 * expand/collapse or go to child/parent, Home/End jump, Enter/Space activate, Shift+F10 / ContextMenu
 * opens a row's actions.
 */
import React, { useEffect, useRef, useState } from "react";
import { ChevronRight, FileText, Folder as FolderIcon, MoreHorizontal, Plus, Star } from "lucide-react";
import { Menu, cn } from "../../ui";
import type { MenuEntry } from "../../ui";
import type { Folder, Workspace } from "../../types";
import { isFocusable, treeKeyAction, type TreeRow } from "./tree";
import { NAV_IDLE, NAV_ROW, NAV_SELECTED, WorkspaceGlyph } from "./parts";

const INDENT = 16;

export interface WorkspaceTreeProps {
  rows: TreeRow[];
  activeNoteId: string | null;
  /** Folder currently filtering the notes list (highlighted unless a note inside it is highlighted). */
  activeFolderId: string | null;
  activeNoteFolderId: string | null;
  editingFolderId: string | null;
  dragOverFolderId: string | null;
  onToggle: (row: TreeRow, expand: boolean) => void;
  onActivate: (row: TreeRow) => void;
  /** Event props for a folder row (drag/drop, context menu, long press, double-click rename). */
  folderRowProps: (folder: Folder) => React.HTMLAttributes<HTMLDivElement>;
  onFolderActions: (folderId: string, pos: { x: number; y: number }) => void;
  workspaceActions: (ws: Workspace) => MenuEntry[];
  onNewFolder: () => void;
  renderFolderEditor: (folder: Folder) => React.ReactNode;
  renderDraft: (parentFolderId: string | undefined) => React.ReactNode;
}

function WorkspaceTree(p: WorkspaceTreeProps) {
  const { rows } = p;
  const ref = useRef<HTMLDivElement>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);

  // Keep the roving tab stop on a row that exists: the focused one, else the active note, else the first row.
  const focusable = rows.filter(isFocusable);
  const tabKey =
    (focusKey && focusable.some((r) => r.key === focusKey) && focusKey) ||
    (p.activeNoteId && focusable.find((r) => r.key === `n:${p.activeNoteId}`)?.key) ||
    focusable[0]?.key ||
    null;

  const pendingFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!pendingFocus.current) return;
    const el = ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(pendingFocus.current)}"]`);
    pendingFocus.current = null;
    el?.focus();
  });

  const focusRow = (key: string) => {
    setFocusKey(key);
    pendingFocus.current = key;
    const el = ref.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (el) {
      pendingFocus.current = null;
      el.focus();
    }
  };

  const openActions = (row: TreeRow, el: HTMLElement) => {
    if (row.kind === "folder") {
      const r = el.getBoundingClientRect();
      p.onFolderActions(row.folder.id, { x: r.left + 24, y: r.bottom });
    } else if (row.kind === "workspace") {
      el.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.click();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, [role='menu']")) return;
    const rowEl = t.closest<HTMLElement>("[data-key]");
    const current = rowEl?.dataset.key ?? tabKey;
    const row = rows.find((r) => r.key === current);
    if (row && rowEl && (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) {
      e.preventDefault();
      openActions(row, rowEl);
      return;
    }
    const action = treeKeyAction(rows, current, e.key);
    if (!action) return;
    e.preventDefault();
    if (action.type === "focus") focusRow(action.key);
    else {
      const target = rows.find((r) => r.key === action.key);
      if (!target) return;
      if (action.type === "toggle") p.onToggle(target, action.expand);
      else p.onActivate(target);
      setFocusKey(action.key);
      pendingFocus.current = action.key;
    }
  };

  return (
    <div ref={ref} role="tree" aria-label="Workspaces" onKeyDown={onKeyDown} className="flex flex-col gap-px">
      {rows.map((row) => {
        const pad = { paddingLeft: 4 + (row.level - 1) * INDENT };

        if (row.kind === "draft") {
          return (
            <div key={row.key} style={pad} className="py-0.5 pr-1">
              {p.renderDraft(row.parentFolderId)}
            </div>
          );
        }
        if (row.kind === "empty") {
          return (
            <div key={row.key} style={pad} className="flex h-[30px] items-center gap-1 pr-2 text-[12.5px] text-nav-muted max-md:h-10">
              <span className="truncate pl-[22px]">No folders yet.</span>
              <button
                type="button"
                onClick={p.onNewFolder}
                className="shrink-0 rounded text-nav-fg underline-offset-2 outline-none hover:underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                New folder
              </button>
            </div>
          );
        }

        const common = {
          "data-key": row.key,
          role: "treeitem",
          "aria-level": row.level,
          tabIndex: row.key === tabKey ? 0 : -1,
          onFocus: () => setFocusKey(row.key),
          style: pad,
        } as const;

        if (row.kind === "more") {
          return (
            <div
              key={row.key}
              {...common}
              onClick={() => p.onActivate(row)}
              className={cn(NAV_ROW, "cursor-pointer text-nav-muted hover:bg-nav-hover hover:text-nav-fg")}
            >
              <span className="w-4 shrink-0" aria-hidden />
              <span className="truncate text-[13px]">Show all ({row.hidden} more)</span>
            </div>
          );
        }

        if (row.kind === "note") {
          const n = row.note;
          const selected = n.id === p.activeNoteId;
          return (
            <div
              key={row.key}
              {...common}
              aria-selected={selected}
              title={n.title || "Untitled note"}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", JSON.stringify([n.id]));
                e.dataTransfer.setData("type", "notes");
                e.dataTransfer.effectAllowed = "move";
              }}
              onClick={() => p.onActivate(row)}
              className={cn(NAV_ROW, "cursor-pointer", selected ? NAV_SELECTED : NAV_IDLE)}
            >
              <span className="w-4 shrink-0" aria-hidden />
              <FileText size={16} aria-hidden className={cn("shrink-0", selected ? "" : "text-nav-muted")} />
              <span className="min-w-0 flex-1 truncate">{n.title?.trim() || "Untitled note"}</span>
              {n.isFavorite && <Star size={14} aria-label="Starred" className="shrink-0 fill-current text-warning" />}
            </div>
          );
        }

        if (row.kind === "folder") {
          const f = row.folder;
          if (p.editingFolderId === f.id) {
            return (
              <div key={row.key} style={pad} className="py-0.5 pr-1">
                {p.renderFolderEditor(f)}
              </div>
            );
          }
          const selected =
            p.activeFolderId === f.id && !(row.expanded && p.activeNoteFolderId === f.id && p.activeNoteId);
          const dragTarget = p.dragOverFolderId === f.id;
          return (
            <div
              key={row.key}
              {...common}
              {...p.folderRowProps(f)}
              aria-expanded={row.expandable ? row.expanded : undefined}
              aria-selected={selected}
              onClick={() => p.onActivate(row)}
              className={cn(
                NAV_ROW,
                "cursor-pointer pr-1",
                selected ? NAV_SELECTED : dragTarget ? "bg-nav-active outline-1 outline-dashed outline-accent" : NAV_IDLE,
              )}
            >
              <Chevron row={row} expandable={row.expandable} expanded={row.expanded} onToggle={p.onToggle} />
              <FolderIcon size={16} aria-hidden className="shrink-0 text-nav-muted" style={f.color ? { color: f.color } : undefined} />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <button
                type="button"
                tabIndex={-1}
                aria-label={`Folder actions for ${f.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  p.onFolderActions(f.id, { x: e.clientX, y: e.clientY });
                }}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-nav-muted outline-none hover:bg-nav-active hover:text-nav-fg max-md:h-9 max-md:w-9 md:opacity-0 md:group-hover:opacity-100"
              >
                <MoreHorizontal size={15} />
              </button>
            </div>
          );
        }

        // workspace
        const w = row.workspace;
        return (
          <div
            key={row.key}
            {...common}
            aria-expanded={row.expanded}
            aria-current={row.isActive ? "true" : undefined}
            onClick={() => p.onActivate(row)}
            className={cn(NAV_ROW, "cursor-pointer pr-1", NAV_IDLE, row.isActive && "font-medium")}
          >
            <Chevron row={row} expandable expanded={row.expanded} onToggle={p.onToggle} />
            <WorkspaceGlyph id={w.id} name={w.name} />
            <span className="min-w-0 flex-1 truncate">{w.name}</span>
            <span className="flex shrink-0 items-center md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
              {row.isActive && (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={`New folder in ${w.name}`}
                  onClick={p.onNewFolder}
                  className="flex h-6 w-6 items-center justify-center rounded text-nav-muted outline-none hover:bg-nav-active hover:text-nav-fg max-md:h-9 max-md:w-9"
                >
                  <Plus size={16} />
                </button>
              )}
              <Menu
                align="end"
                className="w-52"
                items={p.workspaceActions(w)}
                trigger={({ props }) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={`Workspace actions for ${w.name}`}
                    {...props}
                    className="flex h-6 w-6 items-center justify-center rounded text-nav-muted outline-none hover:bg-nav-active hover:text-nav-fg max-md:h-9 max-md:w-9"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                )}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Chevron({
  row,
  expandable,
  expanded,
  onToggle,
}: {
  row: TreeRow;
  expandable: boolean;
  expanded: boolean;
  onToggle: (row: TreeRow, expand: boolean) => void;
}) {
  if (!expandable) return <span className="w-4 shrink-0" aria-hidden />;
  return (
    <span
      aria-hidden
      onClick={(e) => {
        e.stopPropagation();
        onToggle(row, !expanded);
      }}
      className="-mx-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded text-nav-muted hover:bg-nav-active hover:text-nav-fg"
    >
      <ChevronRight size={14} className={cn("transition-transform duration-150", expanded && "rotate-90")} />
    </span>
  );
}

export default React.memo(WorkspaceTree);
