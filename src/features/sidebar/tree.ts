/**
 * Pure model for the sidebar "Workspace" tree (workspace -> folders -> notes) and its quick-view counts.
 * The tree is flattened into visible rows only: children of collapsed nodes are never materialised, and
 * notes per folder are capped (with a "Show all" row) so trees with hundreds of notes stay cheap to render.
 */
import type { Folder, Note, Workspace } from "../../types";

export const NOTES_PER_FOLDER_CAP = 50;
/** Pseudo folder id for notes whose folder is not in the folder list (e.g. "Uncategorized"). */
export const LOOSE_KEY = "__loose";

export interface QuickCounts {
  starred: number;
  archived: number;
  trashed: number;
}

/** Real counts for the quick views. Starred excludes archived/trashed notes (matches the Favorites view). */
export function computeQuickCounts(notes: readonly Note[]): QuickCounts {
  let starred = 0;
  let archived = 0;
  let trashed = 0;
  for (const n of notes) {
    if (n.isTrashed) trashed++;
    else if (n.isArchived) archived++;
    else if (n.isFavorite) starred++;
  }
  return { starred, archived, trashed };
}

export interface TreeIndex {
  /** Child folders by parent id ("" = root), sorted by name. */
  childFolders: Map<string, Folder[]>;
  /** Live (not archived/trashed) notes by folder id, sorted by title. */
  notesByFolder: Map<string, Note[]>;
  /** Live notes whose folder is unknown. */
  looseNotes: Note[];
}

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
const byTitle = (a: Note, b: Note) => (a.title || "").localeCompare(b.title || "", undefined, { sensitivity: "base" });

export function buildTreeIndex(folders: readonly Folder[], notes: readonly Note[]): TreeIndex {
  const ids = new Set(folders.map((f) => f.id));
  const childFolders = new Map<string, Folder[]>();
  for (const f of folders) {
    // A folder pointing at a missing parent is shown at the root rather than disappearing.
    const parent = f.parentId && ids.has(f.parentId) && f.parentId !== f.id ? f.parentId : "";
    const list = childFolders.get(parent);
    if (list) list.push(f);
    else childFolders.set(parent, [f]);
  }
  for (const list of childFolders.values()) list.sort(byName);

  const notesByFolder = new Map<string, Note[]>();
  const looseNotes: Note[] = [];
  for (const n of notes) {
    if (n.isTrashed || n.isArchived) continue;
    if (!ids.has(n.folder)) {
      looseNotes.push(n);
      continue;
    }
    const list = notesByFolder.get(n.folder);
    if (list) list.push(n);
    else notesByFolder.set(n.folder, [n]);
  }
  for (const list of notesByFolder.values()) list.sort(byTitle);
  looseNotes.sort(byTitle);
  return { childFolders, notesByFolder, looseNotes };
}

interface RowBase {
  key: string;
  level: number;
  parentKey: string | null;
}
export type TreeRow =
  | (RowBase & { kind: "workspace"; workspace: Workspace; isActive: boolean; expanded: boolean })
  | (RowBase & { kind: "folder"; folder: Folder; expandable: boolean; expanded: boolean })
  | (RowBase & { kind: "note"; note: Note })
  | (RowBase & { kind: "more"; folderId: string; hidden: number })
  | (RowBase & { kind: "empty" })
  | (RowBase & { kind: "draft"; parentFolderId: string | undefined });

export const wsKey = (id: string) => `ws:${id}`;
export const folderKey = (id: string) => `f:${id}`;
export const noteKey = (id: string) => `n:${id}`;

export interface FlattenOptions {
  workspaces: readonly Workspace[];
  activeWorkspaceId: string;
  index: TreeIndex;
  /** Expansion lookup; `fallback` is used when the user never toggled the node. */
  isExpanded: (key: string, fallback: boolean) => boolean;
  /** Folder ids (or LOOSE_KEY) whose note list is uncapped. */
  showAll?: ReadonlySet<string>;
  /** Inline "new folder" input: a parent folder id, or "root". */
  creatingIn?: string | null;
  cap?: number;
}

/**
 * Visible rows in display order. Only the active workspace has folders/notes loaded, so other workspaces
 * are always collapsed (expanding one switches to it).
 */
export function flattenTree(o: FlattenOptions): TreeRow[] {
  const cap = o.cap ?? NOTES_PER_FOLDER_CAP;
  const rows: TreeRow[] = [];
  const pushNotes = (list: Note[] | undefined, groupId: string, level: number, parentKey: string) => {
    if (!list?.length) return;
    const all = o.showAll?.has(groupId);
    const shown = all ? list : list.slice(0, cap);
    for (const note of shown) rows.push({ kind: "note", key: noteKey(note.id), level, parentKey, note });
    if (shown.length < list.length) {
      rows.push({ kind: "more", key: `more:${groupId}`, level, parentKey, folderId: groupId, hidden: list.length - shown.length });
    }
  };

  const walkFolders = (parentId: string, level: number, parentKey: string, seen: Set<string>) => {
    for (const folder of o.index.childFolders.get(parentId) ?? []) {
      if (seen.has(folder.id)) continue; // cycle guard
      seen.add(folder.id);
      const key = folderKey(folder.id);
      const hasKids = !!o.index.childFolders.get(folder.id)?.length || !!o.index.notesByFolder.get(folder.id)?.length;
      const expanded = hasKids && o.isExpanded(key, folder.isExpanded ?? false);
      rows.push({ kind: "folder", key, level, parentKey, folder, expandable: hasKids, expanded });
      if (expanded) {
        walkFolders(folder.id, level + 1, key, seen);
        pushNotes(o.index.notesByFolder.get(folder.id), folder.id, level + 1, key);
      }
      if (o.creatingIn === folder.id) {
        rows.push({ kind: "draft", key: `draft:${folder.id}`, level: level + 1, parentKey: key, parentFolderId: folder.id });
      }
    }
  };

  for (const workspace of o.workspaces) {
    const isActive = workspace.id === o.activeWorkspaceId;
    const key = wsKey(workspace.id);
    const expanded = isActive && o.isExpanded(key, true);
    rows.push({ kind: "workspace", key, level: 1, parentKey: null, workspace, isActive, expanded });
    if (!isActive) continue;
    if (expanded) {
      walkFolders("", 2, key, new Set());
      pushNotes(o.index.looseNotes, LOOSE_KEY, 2, key);
      const hasContent = !!o.index.childFolders.get("")?.length || o.index.looseNotes.length > 0;
      if (!hasContent && o.creatingIn !== "root") rows.push({ kind: "empty", key: `empty:${workspace.id}`, level: 2, parentKey: key });
    }
    if (o.creatingIn === "root") rows.push({ kind: "draft", key: "draft:root", level: 2, parentKey: key, parentFolderId: undefined });
  }
  return rows;
}

export const isFocusable = (r: TreeRow) => r.kind === "workspace" || r.kind === "folder" || r.kind === "note" || r.kind === "more";
const isExpandable = (r: TreeRow) => (r.kind === "workspace" ? true : r.kind === "folder" ? r.expandable : false);
const isOpen = (r: TreeRow) => (r.kind === "workspace" || r.kind === "folder" ? r.expanded : false);

export type TreeKeyAction =
  | { type: "focus"; key: string }
  | { type: "toggle"; key: string; expand: boolean }
  | { type: "activate"; key: string };

/** WAI-ARIA tree keyboard model over the flattened rows. Returns null for keys the tree does not handle. */
export function treeKeyAction(rows: readonly TreeRow[], currentKey: string | null, key: string): TreeKeyAction | null {
  const items = rows.filter(isFocusable);
  if (!items.length) return null;
  const i = items.findIndex((r) => r.key === currentKey);
  if (i < 0) return { type: "focus", key: items[0].key };
  const cur = items[i];
  switch (key) {
    case "ArrowDown":
      return i < items.length - 1 ? { type: "focus", key: items[i + 1].key } : null;
    case "ArrowUp":
      return i > 0 ? { type: "focus", key: items[i - 1].key } : null;
    case "Home":
      return { type: "focus", key: items[0].key };
    case "End":
      return { type: "focus", key: items[items.length - 1].key };
    case "ArrowRight":
      if (isExpandable(cur) && !isOpen(cur)) return { type: "toggle", key: cur.key, expand: true };
      if (isOpen(cur) && items[i + 1]?.parentKey === cur.key) return { type: "focus", key: items[i + 1].key };
      return null;
    case "ArrowLeft":
      if (isOpen(cur)) return { type: "toggle", key: cur.key, expand: false };
      return cur.parentKey ? { type: "focus", key: cur.parentKey } : null;
    case "Enter":
    case " ":
      return { type: "activate", key: cur.key };
    default:
      return null;
  }
}

const WS_COLORS = ["#2f7d6d", "#d9534f", "#e0a526", "#7c5cd6", "#2b7bd6", "#d6538f", "#3a9d5d", "#d9713a"];
/** Deterministic workspace color (workspaces have no stored color). */
export function workspaceColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return WS_COLORS[h % WS_COLORS.length];
}
export function workspaceInitial(name: string): string {
  const ch = name.trim().match(/[\p{L}\p{N}]/u)?.[0];
  return ch ? ch.toUpperCase() : "?";
}
