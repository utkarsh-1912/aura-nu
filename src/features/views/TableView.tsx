/**
 * Database-style table over notes: sortable, resizable columns, inline edit of status / tags / folder through
 * `onUpdateNote`, grid keyboard navigation (arrows, Home/End, PageUp/PageDown, Enter to open or edit,
 * Escape to cancel) and windowed rows past VIRTUALIZE_AFTER notes. Props-only; the host owns the data.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Pin, Star, Table2 } from "lucide-react";
import { EmptyState, Input, Select, Skeleton, cn } from "../../ui";
import type { Folder, Note } from "../../types";
import {
  COLUMNS, NOTE_STATUSES, clampWidth, filterNotes, folderNameOf, moveCell, nextSort, parseTags, sortNotes, windowRows,
  type Cell, type ColumnId, type NoteFilter, type SortSpec,
} from "./model";

export type NotePatch = Partial<Pick<Note, "status" | "tags" | "folder">>;

export interface TableViewProps {
  notes: Note[];
  folders: Folder[];
  /** Applied before sorting (trashed and archived notes are hidden unless asked for). */
  filter?: NoteFilter;
  /** Controlled sort; omit to let the table keep its own. */
  sort?: SortSpec | null;
  onSortChange?: (s: SortSpec | null) => void;
  /** Persist an inline edit. Omit to make the table read-only. */
  onUpdateNote?: (id: string, patch: NotePatch) => void;
  onOpenNote: (id: string) => void;
  /** Columns to show, in order (default: all). */
  columns?: ColumnId[];
  loading?: boolean;
  /** Container height; the table scrolls inside it. Default: fill the parent. */
  height?: number | string;
  className?: string;
}

const ROW_H = 36;
const fmtDate = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};

export function TableView(props: TableViewProps) {
  const cols = useMemo(() => (props.columns ?? COLUMNS.map((c) => c.id)).map((id) => COLUMNS.find((c) => c.id === id)!).filter(Boolean), [props.columns]);
  const [ownSort, setOwnSort] = useState<SortSpec | null>({ column: "updatedAt", dir: "desc" });
  const sort = props.sort !== undefined ? props.sort : ownSort;
  const setSort = (s: SortSpec | null) => {
    if (props.sort === undefined) setOwnSort(s);
    props.onSortChange?.(s);
  };
  const [widths, setWidths] = useState<Record<string, number>>({});
  const folderName = useMemo(() => folderNameOf(props.folders), [props.folders]);
  const rows = useMemo(() => sortNotes(filterNotes(props.notes, props.filter), sort, folderName), [props.notes, props.filter, sort, folderName]);

  const [cell, setCell] = useState<Cell>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<Cell | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, h: 600 });

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setScroll({ top: el.scrollTop, h: el.clientHeight });
    update();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);
  useEffect(() => {
    setCell((c) => ({ row: Math.min(c.row, Math.max(0, rows.length - 1)), col: Math.min(c.col, cols.length - 1) }));
  }, [rows.length, cols.length]);

  const win = windowRows(scroll.top, scroll.h, ROW_H, rows.length);
  const editable = (id: ColumnId) => !!props.onUpdateNote && !!COLUMNS.find((c) => c.id === id)?.editable;
  const width = (id: ColumnId) => widths[id] ?? COLUMNS.find((c) => c.id === id)!.width;
  const template = cols.map((c) => `${width(c.id)}px`).join(" ");
  const totalW = cols.reduce((s, c) => s + width(c.id), 0);

  const focusCell = (c: Cell) => {
    setCell(c);
    const el = scroller.current;
    if (el) {
      const top = c.row * ROW_H;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW_H > el.scrollTop + el.clientHeight - ROW_H) el.scrollTop = top + 2 * ROW_H - el.clientHeight;
    }
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-cell="${c.row}:${c.col}"]`)?.focus());
  };

  const onGridKey = (e: React.KeyboardEvent) => {
    if (editing) return;
    if (e.key === "Enter" || e.key === "F2") {
      const note = rows[cell.row];
      if (!note) return;
      e.preventDefault();
      const col = cols[cell.col];
      if (editable(col.id) && (e.key === "F2" || col.id !== "title")) setEditing(cell);
      else onOpen(note.id);
      return;
    }
    const next = moveCell(cell, e.key, rows.length, cols.length, { ctrl: e.ctrlKey || e.metaKey, page: Math.floor(scroll.h / ROW_H) });
    if (next !== cell) {
      e.preventDefault();
      focusCell(next);
    }
  };
  const onOpen = (id: string) => props.onOpenNote(id);

  const commit = (note: Note, col: ColumnId, value: string) => {
    setEditing(null);
    if (!props.onUpdateNote) return;
    if (col === "status") {
      const v = value as Note["status"] | "";
      if ((v || undefined) !== note.status) props.onUpdateNote(note.id, { status: v || undefined });
    } else if (col === "tags") {
      const tags = parseTags(value);
      if (tags.join("\n") !== (note.tags ?? []).join("\n")) props.onUpdateNote(note.id, { tags });
    } else if (col === "folder") {
      if (value && value !== note.folder) props.onUpdateNote(note.id, { folder: value });
    }
    requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>(`[data-cell="${cell.row}:${cell.col}"]`)?.focus());
  };

  const startResize = (id: ColumnId, e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const start = width(id);
    const min = COLUMNS.find((c) => c.id === id)!.minWidth;
    const move = (ev: PointerEvent) => setWidths((w) => ({ ...w, [id]: clampWidth(start + ev.clientX - startX, min) }));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const resizeKey = (id: ColumnId, e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    e.stopPropagation();
    const min = COLUMNS.find((c) => c.id === id)!.minWidth;
    setWidths((w) => ({ ...w, [id]: clampWidth(width(id) + (e.key === "ArrowRight" ? 16 : -16), min) }));
  };

  if (props.loading) {
    return (
      <div className={cn("flex flex-col gap-2 p-3", props.className)} aria-busy="true" aria-label="Loading notes">
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-7 w-full" />)}
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col rounded-lg border border-line bg-panel", props.className)} style={{ height: props.height ?? "100%" }}>
      <div
        ref={scroller}
        role="grid"
        aria-label="Notes table"
        aria-rowcount={rows.length + 1}
        aria-colcount={cols.length}
        onKeyDown={onGridKey}
        onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}
        className="min-h-0 flex-1 overflow-auto"
      >
        <div style={{ width: totalW, minWidth: "100%" }}>
          <div role="row" aria-rowindex={1} className="sticky top-0 z-10 grid border-b border-line bg-sidebar" style={{ gridTemplateColumns: template }}>
            {cols.map((c) => {
              const active = sort?.column === c.id;
              return (
                <div
                  key={c.id}
                  role="columnheader"
                  aria-sort={active ? (sort!.dir === "asc" ? "ascending" : "descending") : "none"}
                  className="relative flex h-8 items-center border-r border-line last:border-r-0"
                >
                  <button
                    type="button"
                    onClick={() => setSort(nextSort(sort, c.id))}
                    className={cn(
                      "flex h-full min-w-0 flex-1 items-center gap-1 px-2.5 text-[12px] font-medium text-fg-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent",
                      c.align === "end" && "justify-end",
                    )}
                  >
                    <span className="truncate">{c.label}</span>
                    {active && (sort!.dir === "asc" ? <ArrowUp size={12} aria-hidden /> : <ArrowDown size={12} aria-hidden />)}
                  </button>
                  <span
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`Resize ${c.label} column`}
                    aria-valuenow={width(c.id)}
                    tabIndex={0}
                    onPointerDown={(e) => startResize(c.id, e)}
                    onKeyDown={(e) => resizeKey(c.id, e)}
                    onDoubleClick={() => setWidths((w) => { const n = { ...w }; delete n[c.id]; return n; })}
                    className="absolute right-0 top-0 z-10 h-full w-1.5 cursor-col-resize hover:bg-accent/40 focus-visible:bg-accent focus-visible:outline-none"
                  />
                </div>
              );
            })}
          </div>

          {rows.length === 0 ? (
            <EmptyState icon={<Table2 size={18} />} title="No notes match" description="Notes in this view appear here. Change the filter or create a note." />
          ) : (
            <div role="rowgroup">
              {win.padTop > 0 && <div style={{ height: win.padTop }} aria-hidden />}
              {rows.slice(win.start, win.end).map((note, i) => {
                const r = win.start + i;
                return (
                  <div
                    key={note.id}
                    role="row"
                    aria-rowindex={r + 2}
                    className={cn("grid border-b border-line hover:bg-hover", cell.row === r && "bg-hover")}
                    style={{ gridTemplateColumns: template, height: ROW_H }}
                  >
                    {cols.map((c, ci) => {
                      const focused = cell.row === r && cell.col === ci;
                      const isEditing = editing?.row === r && editing.col === ci;
                      return (
                        <div
                          key={c.id}
                          role="gridcell"
                          aria-colindex={ci + 1}
                          aria-readonly={!editable(c.id) || undefined}
                          data-cell={`${r}:${ci}`}
                          tabIndex={focused ? 0 : -1}
                          onClick={() => setCell({ row: r, col: ci })}
                          onDoubleClick={() => (editable(c.id) ? setEditing({ row: r, col: ci }) : onOpen(note.id))}
                          className={cn(
                            "flex min-w-0 items-center border-r border-line px-2.5 text-[13px] text-fg last:border-r-0 focus:outline-none",
                            focused && "outline-2 outline-offset-[-2px] outline-accent",
                            c.align === "end" && "justify-end",
                          )}
                        >
                          {isEditing ? (
                            <CellEditor column={c.id} note={note} folders={props.folders} onCommit={(v) => commit(note, c.id, v)} onCancel={() => { setEditing(null); focusCell({ row: r, col: ci }); }} />
                          ) : (
                            <CellValue column={c.id} note={note} folderName={folderName} onOpen={() => onOpen(note.id)} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              {win.padBottom > 0 && <div style={{ height: win.padBottom }} aria-hidden />}
            </div>
          )}
        </div>
      </div>
      <div className="flex h-7 shrink-0 items-center border-t border-line px-2.5 text-[11px] text-fg-subtle" aria-live="polite">
        {rows.length} {rows.length === 1 ? "note" : "notes"}
        {props.onUpdateNote ? " · Enter or double-click a Folder, Tags or Status cell to edit" : ""}
      </div>
    </div>
  );
}

function CellValue({ column, note, folderName, onOpen }: { column: ColumnId; note: Note; folderName: (id: string) => string; onOpen: () => void }) {
  switch (column) {
    case "title":
      return (
        <button type="button" tabIndex={-1} onClick={onOpen} className="min-w-0 truncate text-left font-medium hover:underline">
          {note.title || "Untitled"}
        </button>
      );
    case "folder":
      return <span className="truncate text-fg-muted">{folderName(note.folder)}</span>;
    case "tags":
      return (
        <span className="flex min-w-0 gap-1 overflow-hidden">
          {(note.tags ?? []).map((t) => (
            <span key={t} className="shrink-0 rounded-full bg-accent-soft px-1.5 text-[11px] leading-5 text-accent">{t}</span>
          ))}
        </span>
      );
    case "status":
      return note.status ? <span className="truncate">{note.status}</span> : <span className="text-fg-subtle">None</span>;
    case "createdAt":
      return <span className="truncate text-fg-muted">{fmtDate(note.createdAt)}</span>;
    case "updatedAt":
      return <span className="truncate text-fg-muted">{fmtDate(note.updatedAt)}</span>;
    case "wordCount":
      return <span className="tabular-nums text-fg-muted">{(note.wordCount ?? 0).toLocaleString()}</span>;
    case "flags":
      return (
        <span className="flex items-center gap-1.5 text-fg-muted">
          <Pin size={13} aria-label={note.isPinned ? "Pinned" : "Not pinned"} className={note.isPinned ? "text-accent" : "opacity-25"} />
          <Star size={13} aria-label={note.isFavorite ? "Favourite" : "Not favourite"} className={note.isFavorite ? "text-warning" : "opacity-25"} />
        </span>
      );
  }
}

function CellEditor({ column, note, folders, onCommit, onCancel }: { column: ColumnId; note: Note; folders: Folder[]; onCommit: (v: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLInputElement & HTMLSelectElement>(null);
  const [value, setValue] = useState(column === "tags" ? (note.tags ?? []).join(", ") : column === "status" ? note.status ?? "" : note.folder);
  useEffect(() => ref.current?.focus(), []);
  const keys = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); onCancel(); }
    if (e.key === "Enter") { e.preventDefault(); onCommit(value); }
  };
  if (column === "tags") {
    return <Input ref={ref} size="sm" value={value} aria-label="Tags, comma separated" onChange={(e) => setValue(e.target.value)} onKeyDown={keys} onBlur={() => onCommit(value)} />;
  }
  const options = column === "status"
    ? [{ v: "", l: "None" }, ...NOTE_STATUSES.map((s) => ({ v: s, l: s }))]
    : folders.map((f) => ({ v: f.id, l: f.name }));
  return (
    <Select
      ref={ref}
      value={value}
      aria-label={column === "status" ? "Status" : "Folder"}
      onChange={(e) => { setValue(e.target.value); onCommit(e.target.value); }}
      onKeyDown={keys}
      onBlur={() => onCancel()}
      className="h-7"
    >
      {options.map((o) => <option key={o.v} value={o.v}>{o.l}</option>)}
    </Select>
  );
}

export default TableView;
