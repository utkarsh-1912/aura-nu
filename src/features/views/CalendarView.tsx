/**
 * Calendar over notes and reminders: month / week grid on tablet and desktop, an agenda list on phones.
 * The date field is selectable (reminders, created, updated). Items can be dragged to another day when
 * the field is editable (see model.isFieldEditable) and `onMoveItem` is provided. Props-only.
 */
import React, { useMemo, useState } from "react";
import { Bell, CalendarDays, ChevronLeft, ChevronRight, FileText } from "lucide-react";
import { Button, EmptyState, IconButton, Segmented, Select, Skeleton, cn } from "../../ui";
import type { Note, Reminder } from "../../types";
import {
  DATE_FIELDS, agenda, calendarItems, dayKey, groupByDay, isFieldEditable, monthGrid, moveDateToDay, parseDayKey, shiftAnchor, weekDays,
  type CalendarItem, type DateField,
} from "./model";

export interface CalendarViewProps {
  notes: Note[];
  reminders: Reminder[];
  /** Controlled date field; omit to keep internal state (default "reminder"). */
  field?: DateField;
  onFieldChange?: (f: DateField) => void;
  /** Fields whose items may be dragged to another day (default ["reminder"]; "updatedAt" is never editable). */
  editableFields?: DateField[];
  /** Persist a move: `newDate` keeps the time of day and the stored format of `item.date`. */
  onMoveItem?: (item: CalendarItem, newDate: string) => void;
  onOpenNote: (id: string) => void;
  /** Open a reminder without a note (e.g. the reminders panel). */
  onOpenReminder?: (id: string) => void;
  weekStartsOn?: 0 | 1;
  loading?: boolean;
  /** Override "today" (tests). */
  today?: Date;
  className?: string;
}

const MAX_PER_DAY = 3;

export function CalendarView(props: CalendarViewProps) {
  const today = props.today ?? new Date();
  const [ownField, setOwnField] = useState<DateField>("reminder");
  const field = props.field ?? ownField;
  const setField = (f: DateField) => {
    if (props.field === undefined) setOwnField(f);
    props.onFieldChange?.(f);
  };
  const [mode, setMode] = useState<"month" | "week">("month");
  const [anchor, setAnchor] = useState(() => new Date(today.getFullYear(), today.getMonth(), today.getDate()));
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const wsOn = props.weekStartsOn ?? 1;

  const items = useMemo(() => calendarItems(props.notes, props.reminders, field), [props.notes, props.reminders, field]);
  const byDay = useMemo(() => groupByDay(items), [items]);
  const days = mode === "month" ? monthGrid(anchor, wsOn) : weekDays(anchor, wsOn);
  const canDrag = isFieldEditable(field, props.editableFields) && !!props.onMoveItem;
  const todayKey = dayKey(today);
  const upcoming = useMemo(() => agenda(items, today, 60), [items, todayKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const title = mode === "month"
    ? anchor.toLocaleDateString(undefined, { month: "long", year: "numeric" })
    : `${days[0].toLocaleDateString(undefined, { month: "short", day: "numeric" })} – ${days[6].toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}`;

  const open = (it: CalendarItem) => {
    if (it.noteId) props.onOpenNote(it.noteId);
    else if (it.kind === "reminder") props.onOpenReminder?.(it.id);
  };

  const drop = (day: string, e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(null);
    if (!canDrag) return;
    const key = e.dataTransfer.getData("application/x-aura-calendar-item");
    const it = items.find((x) => x.key === key);
    if (it && it.day !== day) props.onMoveItem!(it, moveDateToDay(it.date, day));
  };

  const weekdayLabels = weekDays(today, wsOn).map((d) => d.toLocaleDateString(undefined, { weekday: "short" }));

  return (
    <div className={cn("flex min-h-0 flex-col rounded-lg border border-line bg-panel", props.className)}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
        <div className="flex items-center gap-1">
          <IconButton label={mode === "month" ? "Previous month" : "Previous week"} size="sm" onClick={() => setAnchor((a) => shiftAnchor(a, mode, -1))}>
            <ChevronLeft size={14} />
          </IconButton>
          <IconButton label={mode === "month" ? "Next month" : "Next week"} size="sm" onClick={() => setAnchor((a) => shiftAnchor(a, mode, 1))}>
            <ChevronRight size={14} />
          </IconButton>
          <Button size="sm" variant="ghost" onClick={() => setAnchor(new Date(today.getFullYear(), today.getMonth(), today.getDate()))}>Today</Button>
        </div>
        <h2 className="text-[14px] font-semibold text-fg" aria-live="polite">{title}</h2>
        <div className="ml-auto flex items-center gap-2">
          <Select value={field} onChange={(e) => setField(e.target.value as DateField)} aria-label="Date field" className="h-7 w-auto">
            {DATE_FIELDS.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
          </Select>
          <Segmented
            size="sm"
            className="hidden md:inline-flex"
            items={[{ id: "month", label: "Month" }, { id: "week", label: "Week" }]}
            value={mode}
            onChange={(v) => setMode(v as "month" | "week")}
          />
        </div>
      </div>

      {props.loading ? (
        <div className="grid grid-cols-7 gap-px p-3" aria-busy="true" aria-label="Loading calendar">
          {Array.from({ length: 35 }, (_, i) => <Skeleton key={i} className="h-16" />)}
        </div>
      ) : (
        <>
          {/* Grid: tablet and desktop */}
          <div className="hidden min-h-0 flex-1 flex-col md:flex">
            <div className="grid grid-cols-7 border-b border-line bg-sidebar">
              {weekdayLabels.map((w) => <div key={w} className="px-2 py-1 text-[11px] font-medium text-fg-muted">{w}</div>)}
            </div>
            <div role="grid" aria-label={title} className={cn("grid min-h-0 flex-1 grid-cols-7", mode === "month" ? "auto-rows-fr" : "")}>
              {days.map((d) => {
                const k = dayKey(d);
                const list = byDay.get(k) ?? [];
                const outside = mode === "month" && d.getMonth() !== anchor.getMonth();
                const showAll = expanded === k || mode === "week";
                const shown = showAll ? list : list.slice(0, MAX_PER_DAY);
                return (
                  <div
                    key={k}
                    role="gridcell"
                    aria-label={`${d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}, ${list.length} ${list.length === 1 ? "item" : "items"}`}
                    onDragOver={canDrag ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setDragOver(k); } : undefined}
                    onDragLeave={canDrag ? () => setDragOver((x) => (x === k ? null : x)) : undefined}
                    onDrop={canDrag ? (e) => drop(k, e) : undefined}
                    className={cn(
                      "flex min-h-[96px] min-w-0 flex-col gap-0.5 border-b border-r border-line p-1",
                      outside && "bg-sidebar/50",
                      dragOver === k && "bg-accent-soft",
                      mode === "week" && "min-h-[320px]",
                    )}
                  >
                    <span className={cn(
                      "mb-0.5 inline-flex h-5 min-w-5 items-center justify-center self-start rounded-full px-1 text-[11px]",
                      k === todayKey ? "bg-accent font-semibold text-accent-fg" : outside ? "text-fg-subtle" : "text-fg-muted",
                    )}>
                      {d.getDate()}
                    </span>
                    {shown.map((it) => <Chip key={it.key} item={it} draggable={canDrag} onOpen={() => open(it)} />)}
                    {!showAll && list.length > MAX_PER_DAY && (
                      <button type="button" onClick={() => setExpanded(k)} className="self-start rounded px-1 text-[11px] text-fg-muted hover:bg-hover hover:text-fg">
                        +{list.length - MAX_PER_DAY} more
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {items.length === 0 && (
              <p className="border-t border-line px-3 py-2 text-[12px] text-fg-muted">
                {field === "reminder" ? "No open reminders. Add a reminder to a note to see it here." : "No notes have this date yet."}
              </p>
            )}
          </div>

          {/* Agenda: phones */}
          <div className="min-h-0 flex-1 overflow-y-auto md:hidden">
            {upcoming.length === 0 ? (
              <EmptyState
                icon={<CalendarDays size={18} />}
                title="Nothing scheduled"
                description={field === "reminder" ? "Upcoming reminders for the next 60 days appear here." : "Notes dated in the next 60 days appear here."}
              />
            ) : (
              <ul className="divide-y divide-line">
                {upcoming.map((g) => (
                  <li key={g.day} className="px-3 py-2">
                    <p className={cn("mb-1 text-[12px] font-medium", g.day === todayKey ? "text-accent" : "text-fg-muted")}>
                      {g.day === todayKey ? "Today · " : ""}
                      {parseDayKey(g.day).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}
                    </p>
                    <ul className="flex flex-col gap-1">
                      {g.items.map((it) => (
                        <li key={it.key}>
                          <button type="button" onClick={() => open(it)} className="flex min-h-10 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg hover:bg-hover">
                            {it.kind === "reminder" ? <Bell size={14} className="shrink-0 text-warning" aria-hidden /> : <FileText size={14} className="shrink-0 text-fg-muted" aria-hidden />}
                            <span className="min-w-0 flex-1 truncate">{it.title}</span>
                            {/T\d{2}:\d{2}/.test(it.date) && (
                              <span className="text-[11px] text-fg-subtle">{new Date(it.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Chip({ item, draggable, onOpen }: { item: CalendarItem; draggable: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={draggable ? (e) => { e.dataTransfer.setData("application/x-aura-calendar-item", item.key); e.dataTransfer.effectAllowed = "move"; } : undefined}
      onClick={onOpen}
      title={item.title}
      className={cn(
        "flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left text-[11px] leading-4 focus-visible:outline-2 focus-visible:outline-accent",
        item.kind === "reminder" ? "bg-warning-soft text-fg" : "bg-hover text-fg",
        draggable && "cursor-grab active:cursor-grabbing",
      )}
    >
      {item.kind === "reminder" ? <Bell size={10} className="shrink-0" aria-hidden /> : <FileText size={10} className="shrink-0" aria-hidden />}
      <span className="truncate">{item.title}</span>
    </button>
  );
}

export default CalendarView;
