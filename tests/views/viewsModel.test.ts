import { describe, it, expect } from "vitest";
import type { Note, Reminder } from "../../src/types";
import {
  VIRTUALIZE_AFTER, agenda, calendarItems, dayKey, filterNotes, groupByDay, isFieldEditable, monthGrid, moveCell, moveDateToDay,
  nextSort, parseTags, readViewPref, shiftAnchor, sortNotes, viewPrefKey, weekDays, windowRows, writeViewPref, clampWidth,
} from "../../src/features/views/model";

const note = (id: string, over: Partial<Note> = {}): Note => ({
  id, workspaceId: "ws", title: id, content: "", tags: [], isPinned: false, isShared: false, isFavorite: false, folder: "f1",
  createdAt: "2026-01-01T10:00:00Z", updatedAt: "2026-01-01T10:00:00Z", wordCount: 0, readingTime: 0, ...over,
});

describe("sorting and filtering", () => {
  const notes = [
    note("b", { title: "Beta", wordCount: 5, status: "Published", updatedAt: "2026-02-01T00:00:00Z", folder: "f2" }),
    note("a", { title: "alpha", wordCount: 50, status: "Draft", updatedAt: "2026-03-01T00:00:00Z", isPinned: true }),
    note("c", { title: "Gamma 10", wordCount: 5, updatedAt: "2026-01-01T00:00:00Z", isTrashed: true }),
    note("d", { title: "Gamma 9", tags: ["Ops"], isArchived: true }),
  ];
  const folder = (id: string) => ({ f1: "Work", f2: "Archive" } as Record<string, string>)[id] ?? id;

  it("sorts case-insensitively and numerically, ties by most recently updated", () => {
    expect(sortNotes(notes, { column: "title", dir: "asc" }).map((n) => n.id)).toEqual(["a", "b", "d", "c"]);
    expect(sortNotes(notes, { column: "wordCount", dir: "desc" }).map((n) => n.id)).toEqual(["a", "b", "c", "d"]);
    expect(sortNotes(notes, { column: "status", dir: "asc" }).map((n) => n.id)).toEqual(["d", "c", "a", "b"]);
    expect(sortNotes(notes, { column: "folder", dir: "asc" }, folder)[0].id).toBe("b");
    expect(sortNotes(notes, null)[0].id).toBe("a");
    expect(notes[0].id).toBe("b"); // not mutated
  });

  it("cycles header sort and starts dates descending", () => {
    expect(nextSort(null, "title")).toEqual({ column: "title", dir: "asc" });
    expect(nextSort({ column: "title", dir: "asc" }, "title")).toEqual({ column: "title", dir: "desc" });
    expect(nextSort({ column: "title", dir: "desc" }, "title")).toBeNull();
    expect(nextSort(null, "updatedAt")).toEqual({ column: "updatedAt", dir: "desc" });
  });

  it("hides trashed and archived notes by default and filters by fields", () => {
    expect(filterNotes(notes).map((n) => n.id)).toEqual(["b", "a"]);
    expect(filterNotes(notes, { includeArchived: true, tag: "ops" }).map((n) => n.id)).toEqual(["d"]);
    expect(filterNotes(notes, { status: "none", includeArchived: true }).map((n) => n.id)).toEqual(["d"]);
    expect(filterNotes(notes, { pinnedOnly: true }).map((n) => n.id)).toEqual(["a"]);
    expect(filterNotes(notes, { query: "BET" }).map((n) => n.id)).toEqual(["b"]);
  });

  it("parses tag input", () => {
    expect(parseTags(" a, #b ,A,, c\nd")).toEqual(["a", "b", "c", "d"]);
  });

  it("clamps column widths", () => {
    expect(clampWidth(20, 64)).toBe(64);
    expect(clampWidth(5000, 64)).toBe(640);
  });
});

describe("virtualisation and keyboard", () => {
  it("renders everything for small lists and a window for large ones", () => {
    expect(windowRows(0, 500, 36, 50)).toEqual({ start: 0, end: 50, padTop: 0, padBottom: 0 });
    const w = windowRows(36 * 500, 360, 36, 1000);
    expect(w.start).toBe(492);
    expect(w.end).toBe(518);
    expect(w.padTop + (w.end - w.start) * 36 + w.padBottom).toBe(36 * 1000);
    expect(VIRTUALIZE_AFTER).toBeLessThan(1000);
  });

  it("moves focus within the grid bounds", () => {
    expect(moveCell({ row: 0, col: 0 }, "ArrowUp", 5, 3)).toEqual({ row: 0, col: 0 });
    expect(moveCell({ row: 0, col: 2 }, "ArrowRight", 5, 3)).toEqual({ row: 0, col: 2 });
    expect(moveCell({ row: 1, col: 1 }, "End", 5, 3)).toEqual({ row: 1, col: 2 });
    expect(moveCell({ row: 1, col: 1 }, "End", 5, 3, { ctrl: true })).toEqual({ row: 4, col: 2 });
    expect(moveCell({ row: 1, col: 1 }, "PageDown", 50, 3, { page: 10 })).toEqual({ row: 11, col: 1 });
  });
});

describe("calendar", () => {
  const reminders: Reminder[] = [
    { id: "r1", workspaceId: "ws", text: "", date: "2026-03-10", completed: false, noteId: "a" },
    { id: "r2", workspaceId: "ws", text: "Call", date: "2026-03-10T09:30", completed: false },
    { id: "r3", workspaceId: "ws", text: "Done", date: "2026-03-11", completed: true },
    { id: "r4", workspaceId: "ws", text: "Bad", date: "soon", completed: false },
  ];
  const notes = [note("a", { title: "Plan", createdAt: "2026-03-02T12:00:00" }), note("t", { isTrashed: true })];

  it("builds reminder items (open, parseable) titled from their note when untitled", () => {
    const items = calendarItems(notes, reminders, "reminder");
    expect(items.map((i) => i.key)).toEqual(["reminder:r1", "reminder:r2"]);
    expect(items[0].title).toBe("Plan");
    expect(items[0].day).toBe("2026-03-10");
    expect(calendarItems(notes, reminders, "reminder", { showCompleted: true })).toHaveLength(3);
  });

  it("builds note items from a date field and skips trash", () => {
    const items = calendarItems(notes, [], "createdAt");
    expect(items.map((i) => i.id)).toEqual(["a"]);
    expect(groupByDay(items).get("2026-03-02")).toHaveLength(1);
  });

  it("only allows dragging editable fields", () => {
    expect(isFieldEditable("reminder")).toBe(true);
    expect(isFieldEditable("createdAt")).toBe(false);
    expect(isFieldEditable("createdAt", ["createdAt"])).toBe(true);
    expect(isFieldEditable("updatedAt", ["updatedAt"])).toBe(false);
  });

  it("moves a date to another day keeping time and format", () => {
    expect(moveDateToDay("2026-03-10", "2026-03-12")).toBe("2026-03-12");
    expect(moveDateToDay("2026-03-10T09:30", "2026-03-12")).toBe("2026-03-12T09:30");
    const iso = moveDateToDay("2026-03-10T09:30:00.000Z", "2026-03-12");
    const src = new Date("2026-03-10T09:30:00.000Z");
    const out = new Date(iso);
    expect(dayKey(out)).toBe("2026-03-12");
    expect([out.getHours(), out.getMinutes()]).toEqual([src.getHours(), src.getMinutes()]);
  });

  it("builds month and week grids", () => {
    const m = monthGrid(new Date(2026, 2, 15), 1);
    expect(m).toHaveLength(42);
    expect(m[0].getDay()).toBe(1);
    expect(m.some((d) => dayKey(d) === "2026-03-01")).toBe(true);
    const w = weekDays(new Date(2026, 2, 11), 0);
    expect(w[0].getDay()).toBe(0);
    expect(dayKey(shiftAnchor(new Date(2026, 0, 31), "month", 1))).toBe("2026-02-01");
  });

  it("builds an agenda from today forward", () => {
    const items = calendarItems(notes, reminders, "reminder");
    expect(agenda(items, new Date(2026, 2, 10)).map((g) => [g.day, g.items.length])).toEqual([["2026-03-10", 2]]);
    expect(agenda(items, new Date(2026, 2, 11))).toEqual([]);
  });
});

describe("view preference", () => {
  it("persists per user and workspace", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    writeViewPref("Ann@X.io", "ws1", "table", store);
    expect(readViewPref("ann@x.io", "ws1", "board", store)).toBe("table");
    expect(readViewPref("ann@x.io", "ws2", "board", store)).toBe("board");
    m.set(viewPrefKey("ann@x.io", "ws3"), "bogus");
    expect(readViewPref("ann@x.io", "ws3", "list", store)).toBe("list");
  });
});
