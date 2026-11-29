import { describe, expect, it } from "vitest";
import {
  LOOSE_KEY,
  buildTreeIndex,
  computeQuickCounts,
  flattenTree,
  treeKeyAction,
  workspaceColor,
  workspaceInitial,
  type TreeRow,
} from "../../src/features/sidebar/tree";
import { expansionStorageKey, parseExpansion } from "../../src/features/sidebar/expansion";
import type { Folder, Note, Workspace } from "../../src/types";

const note = (id: string, folder: string, extra: Partial<Note> = {}): Note =>
  ({ id, workspaceId: "w1", title: id, content: "", tags: [], isPinned: false, isShared: false, isFavorite: false, folder, createdAt: "", updatedAt: "", wordCount: 0, readingTime: 0, ...extra }) as Note;
const folder = (id: string, name: string, parentId?: string, extra: Partial<Folder> = {}): Folder => ({ id, workspaceId: "w1", name, parentId, ...extra });
const ws = (id: string, name: string) => ({ id, name }) as Workspace;

const never = (_k: string, fb: boolean) => fb;
const keys = (rows: TreeRow[]) => rows.map((r) => r.key);

describe("computeQuickCounts", () => {
  it("counts starred (live only), archived and trashed", () => {
    const c = computeQuickCounts([
      note("a", "f", { isFavorite: true }),
      note("b", "f", { isFavorite: true, isArchived: true }),
      note("c", "f", { isFavorite: true, isTrashed: true }),
      note("d", "f", { isTrashed: true, isArchived: true }),
      note("e", "f"),
    ]);
    expect(c).toEqual({ starred: 1, archived: 1, trashed: 2 });
  });
  it("is zero for no notes", () => {
    expect(computeQuickCounts([])).toEqual({ starred: 0, archived: 0, trashed: 0 });
  });
});

describe("buildTreeIndex", () => {
  it("groups and sorts folders and live notes, collecting loose notes", () => {
    const idx = buildTreeIndex(
      [folder("f2", "beta"), folder("f1", "Alpha"), folder("f3", "child", "f1"), folder("f4", "orphan", "missing")],
      [note("Zed", "f1"), note("apple", "f1"), note("gone", "f1", { isTrashed: true }), note("loose", "nowhere")],
    );
    expect(idx.childFolders.get("")!.map((f) => f.id)).toEqual(["f1", "f2", "f4"]);
    expect(idx.childFolders.get("f1")!.map((f) => f.id)).toEqual(["f3"]);
    expect(idx.notesByFolder.get("f1")!.map((n) => n.id)).toEqual(["apple", "Zed"]);
    expect(idx.looseNotes.map((n) => n.id)).toEqual(["loose"]);
  });
});

describe("flattenTree", () => {
  const folders = [folder("f1", "A"), folder("f2", "B"), folder("f3", "A1", "f1")];
  const notes = [note("n1", "f1"), note("n2", "f3"), note("n3", "f2")];
  const index = buildTreeIndex(folders, notes);
  const base = { workspaces: [ws("w1", "One"), ws("w2", "Two")], activeWorkspaceId: "w1", index };

  it("expands the active workspace by default and only renders children of expanded nodes", () => {
    const rows = flattenTree({ ...base, isExpanded: never });
    expect(keys(rows)).toEqual(["ws:w1", "f:f1", "f:f2", "ws:w2"]);
    const f1 = rows.find((r) => r.key === "f:f1")!;
    expect(f1.kind === "folder" && f1.expandable && !f1.expanded).toBe(true);
  });

  it("walks expanded folders: subfolders first, then notes, with levels and parents", () => {
    const open = new Set(["f:f1", "f:f3"]);
    const rows = flattenTree({ ...base, isExpanded: (k, fb) => (open.has(k) ? true : fb) });
    expect(keys(rows)).toEqual(["ws:w1", "f:f1", "f:f3", "n:n2", "n:n1", "f:f2", "ws:w2"]);
    const n2 = rows.find((r) => r.key === "n:n2")!;
    expect(n2.level).toBe(4);
    expect(n2.parentKey).toBe("f:f3");
  });

  it("uses folder.isExpanded as the fallback and the stored map as the override", () => {
    const idx = buildTreeIndex([folder("f1", "A", undefined, { isExpanded: true })], [note("n1", "f1")]);
    expect(keys(flattenTree({ ...base, index: idx, isExpanded: never }))).toContain("n:n1");
    expect(keys(flattenTree({ ...base, index: idx, isExpanded: (k, fb) => (k === "f:f1" ? false : fb) }))).not.toContain("n:n1");
  });

  it("never expands inactive workspaces and hides everything when the active one is collapsed", () => {
    const rows = flattenTree({ ...base, isExpanded: (k, fb) => (k.startsWith("ws:") ? k === "ws:w2" : fb) });
    expect(keys(rows)).toEqual(["ws:w1", "ws:w2"]);
  });

  it("caps notes per folder with a Show all row, and uncaps on request", () => {
    const many = Array.from({ length: 120 }, (_, i) => note(`n${String(i).padStart(3, "0")}`, "f1"));
    const idx = buildTreeIndex([folder("f1", "A", undefined, { isExpanded: true })], many);
    const rows = flattenTree({ ...base, index: idx, isExpanded: never });
    expect(rows.filter((r) => r.kind === "note")).toHaveLength(50);
    const more = rows.find((r) => r.kind === "more");
    expect(more && more.kind === "more" && more.hidden).toBe(70);
    const all = flattenTree({ ...base, index: idx, isExpanded: never, showAll: new Set(["f1"]) });
    expect(all.filter((r) => r.kind === "note")).toHaveLength(120);
    expect(all.some((r) => r.kind === "more")).toBe(false);
  });

  it("shows loose notes under the workspace and an empty hint for empty workspaces", () => {
    const idx = buildTreeIndex([], [note("x", "nope")]);
    expect(keys(flattenTree({ ...base, index: idx, isExpanded: never }))).toEqual(["ws:w1", "n:x", "ws:w2"]);
    const empty = flattenTree({ ...base, index: buildTreeIndex([], []), isExpanded: never });
    expect(empty.map((r) => r.kind)).toEqual(["workspace", "empty", "workspace"]);
    expect(LOOSE_KEY).toBe("__loose");
  });

  it("places the new-folder draft row after the parent's children", () => {
    const rows = flattenTree({ ...base, isExpanded: never, creatingIn: "f1" });
    expect(keys(rows)).toEqual(["ws:w1", "f:f1", "draft:f1", "f:f2", "ws:w2"]);
    const root = flattenTree({ ...base, isExpanded: never, creatingIn: "root" });
    expect(keys(root)).toEqual(["ws:w1", "f:f1", "f:f2", "draft:root", "ws:w2"]);
  });

  it("survives folder cycles", () => {
    const idx = buildTreeIndex([folder("a", "a", "b"), folder("b", "b", "a"), folder("r", "root")], []);
    const rows = flattenTree({ ...base, index: idx, isExpanded: () => true });
    expect(keys(rows)).toEqual(["ws:w1", "f:r", "ws:w2"]);
  });

  it("handles hundreds of notes quickly when collapsed", () => {
    const many = Array.from({ length: 2000 }, (_, i) => note(`n${i}`, `f${i % 40}`));
    const fs = Array.from({ length: 40 }, (_, i) => folder(`f${i}`, `F${i}`));
    const idx = buildTreeIndex(fs, many);
    const rows = flattenTree({ ...base, index: idx, isExpanded: never });
    expect(rows).toHaveLength(42);
  });
});

describe("treeKeyAction", () => {
  const index = buildTreeIndex([folder("f1", "A"), folder("f2", "B")], [note("n1", "f1")]);
  const rows = flattenTree({ workspaces: [ws("w1", "One"), ws("w2", "Two")], activeWorkspaceId: "w1", index, isExpanded: (k, fb) => (k === "f:f1" ? true : fb) });
  // ws:w1, f:f1, n:n1, f:f2, ws:w2

  it("moves with arrows and Home/End", () => {
    expect(treeKeyAction(rows, "f:f1", "ArrowDown")).toEqual({ type: "focus", key: "n:n1" });
    expect(treeKeyAction(rows, "f:f1", "ArrowUp")).toEqual({ type: "focus", key: "ws:w1" });
    expect(treeKeyAction(rows, "ws:w1", "ArrowUp")).toBeNull();
    expect(treeKeyAction(rows, "n:n1", "End")).toEqual({ type: "focus", key: "ws:w2" });
    expect(treeKeyAction(rows, "n:n1", "Home")).toEqual({ type: "focus", key: "ws:w1" });
  });
  it("Right expands or enters, Left collapses or goes to parent", () => {
    expect(treeKeyAction(rows, "f:f1", "ArrowRight")).toEqual({ type: "focus", key: "n:n1" });
    expect(treeKeyAction(rows, "f:f1", "ArrowLeft")).toEqual({ type: "toggle", key: "f:f1", expand: false });
    expect(treeKeyAction(rows, "n:n1", "ArrowLeft")).toEqual({ type: "focus", key: "f:f1" });
    expect(treeKeyAction(rows, "ws:w2", "ArrowRight")).toEqual({ type: "toggle", key: "ws:w2", expand: true });
    expect(treeKeyAction(rows, "f:f2", "ArrowRight")).toBeNull(); // empty folder is a leaf
  });
  it("Enter activates; unknown focus goes to the first row", () => {
    expect(treeKeyAction(rows, "n:n1", "Enter")).toEqual({ type: "activate", key: "n:n1" });
    expect(treeKeyAction(rows, "gone", "ArrowDown")).toEqual({ type: "focus", key: "ws:w1" });
    expect(treeKeyAction(rows, "n:n1", "a")).toBeNull();
  });
});

describe("workspace glyph + expansion storage", () => {
  it("derives a stable color and initial", () => {
    expect(workspaceColor("abc")).toBe(workspaceColor("abc"));
    expect(workspaceColor("abc")).toMatch(/^#[0-9a-f]{6}$/);
    expect(workspaceInitial("  marketing")).toBe("M");
    expect(workspaceInitial("")).toBe("?");
  });
  it("parses stored expansion defensively and keys per user", () => {
    expect(parseExpansion(null)).toEqual({});
    expect(parseExpansion("not json")).toEqual({});
    expect(parseExpansion("[1]")).toEqual({});
    expect(parseExpansion('{"ws:a":true,"f:b":false,"x":1}')).toEqual({ "ws:a": true, "f:b": false });
    expect(expansionStorageKey("A@B.com")).toBe(expansionStorageKey("a@b.com"));
    expect(expansionStorageKey("")).toContain("anon");
  });
});
