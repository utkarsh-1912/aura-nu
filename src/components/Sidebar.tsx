import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { motion } from "motion/react";
import {
  Tag,
  Settings,
  Trash2,
  Activity,
  Share2,
  Pin,
  Home,
  FileText,
  Plus,
  Search,
  Archive,
  FileEdit,
  Globe,
  Check,
  X,
  Palette,
  Star,
  Edit,
  Trash,
  FolderPlus,
  LogOut,
  Bot,
  Building2,
  Shield,
  ChevronsUpDown,
  Keyboard,
  Workflow,
  Bell,
  LayoutGrid,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Inbox,
  Network,
  Download,
  Printer,
  Mic,
  MoreHorizontal,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { AuraModePicker, Avatar, Button, Dialog, IconButton, Logo, Menu, cn } from "../ui";
import type { MenuEntry } from "../ui";
import { Note, Folder, Workspace, WorkspaceType } from "../types";

import SmartFoldersSection from "../features/smartFolders/SmartFoldersSection";
import SharedWithMeSection from "../features/sharing/SharedWithMeSection";
import SyncStatusIndicator, { type SyncState } from "./shell/SyncStatus";
import type { PanelId } from "./shell/lazyPanels";
import type { SmartFolder } from "../features/smartFolders/store";
import WorkspaceTree from "../features/sidebar/WorkspaceTree";
import { buildTreeIndex, computeQuickCounts, flattenTree, folderKey, wsKey, type TreeRow } from "../features/sidebar/tree";
import { useExpansion } from "../features/sidebar/expansion";
import { NAV_IDLE, NAV_ROW, NAV_SELECTED, RailButton, SectionLabel, WorkspaceGlyph } from "../features/sidebar/parts";

interface SidebarProps {
  notes: Note[];
  folders: Folder[];
  tags: string[];
  activeFolder: string;
  setActiveFolder: (folder: string) => void;
  activeTag: string | null;
  setActiveTag: (tag: string | null) => void;
  onNewNote: () => void;
  activeNoteId: string | null;
  setActiveNoteId: (id: string | null) => void;
  onOpenSettings: () => void;
  onOpenCommandPalette: () => void;
  isSidebarCollapsed: boolean;
  setIsSidebarCollapsed: (collapsed: boolean) => void;
  theme: "light" | "dark";
  currentUserEmail: string;
  workspaces: Workspace[];
  activeWorkspaceId: string;
  setActiveWorkspaceId: (id: string) => void;
  onCreateWorkspace: (name: string, type: WorkspaceType, icon: string) => void;
  onDeleteWorkspace?: (id: string) => void;
  onTogglePinWorkspace: (id: string) => void;
  onToggleFavoriteWorkspace: (id: string) => void;
  // Folder Operations
  onNewFolder: (name: string, parentId?: string, color?: string, icon?: string) => string;
  onRenameFolder: (id: string, newName: string) => void;
  onDeleteFolder: (id: string, mode: "uncategorize" | "move" | "trash", targetFolderId?: string) => void;
  onMoveFolder: (folderId: string, parentId: string | undefined) => void;
  onUpdateFolderExpanded: (id: string, isExpanded: boolean) => void;
  onMoveNotesToFolder: (noteIds: string[], folderId: string) => void;
  onToggleFavoriteNote: (noteId: string) => void;
  onToggleArchiveNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
  onSignOut?: () => void;
  onMobileClose?: () => void;
  isOnline?: boolean;
  /** Live sync state from useNoteSync, shown in the footer. */
  syncState?: SyncState;
  onOpenShortcuts?: () => void;
  /** Warm a lazy panel's chunk on hover/focus (settings, palette). */
  onPrefetch?: (id: PanelId) => void;
  /** Smart folders (features/smartFolders); the section is hidden when not provided. */
  smartFolders?: SmartFolder[];
  onSaveSmartFolder?: (sf: SmartFolder) => void;
  onDeleteSmartFolder?: (id: string) => void;
  /** Last opened notes, most recent first ("Recent notes" section; hidden when absent/empty). */
  recentNotes?: Note[];
  /** Real count of pending notifications (reminders due, share invites). Badge hidden when 0. */
  notificationCount?: number;
  /** Opens the notifications surface; the Notifications row is hidden when absent. */
  onOpenNotifications?: () => void;
  /** "Browse all" target; falls back to the All Notes view. */
  onBrowseAll?: () => void;
  /** Opens a note from the tree / recent list; falls back to setActiveNoteId. */
  onOpenNote?: (id: string) => void;
}

const AVAILABLE_COLORS = ["#3b82f6", "#ef4444", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#64748b"];
const EXPANDED_WIDTH = 260;
const RECENT_LIMIT = 8;

function Sidebar({
  notes,
  folders,
  tags,
  activeFolder,
  setActiveFolder,
  activeTag,
  setActiveTag,
  onNewNote,
  activeNoteId,
  setActiveNoteId,
  onOpenSettings,
  onOpenCommandPalette,
  isSidebarCollapsed,
  setIsSidebarCollapsed,
  currentUserEmail,
  workspaces,
  activeWorkspaceId,
  setActiveWorkspaceId,
  onMobileClose,
  onCreateWorkspace,
  onDeleteWorkspace,
  onTogglePinWorkspace,
  onToggleFavoriteWorkspace,
  onNewFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveFolder,
  onUpdateFolderExpanded,
  onMoveNotesToFolder,
  onToggleFavoriteNote,
  onToggleArchiveNote,
  onDeleteNote,
  onSignOut,
  isOnline,
  syncState,
  onOpenShortcuts,
  onPrefetch,
  smartFolders,
  onSaveSmartFolder,
  onDeleteSmartFolder,
  recentNotes,
  notificationCount = 0,
  onOpenNotifications,
  onBrowseAll,
  onOpenNote,
}: SidebarProps) {
  const navigate = useNavigate();
  const [isAuraModeOpen, setIsAuraModeOpen] = useState(false);
  const expansion = useExpansion(currentUserEmail);
  const sectionOpen = (id: string, fallback: boolean) => expansion.get(`sec:${id}`, fallback);
  const toggleSection = (id: string, fallback: boolean) => expansion.set(`sec:${id}`, !sectionOpen(id, fallback));
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());

  // Folder Local states
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState("");
  const [editingFolderColor, setEditingFolderColor] = useState("#3b82f6");
  const [editingFolderIcon, setEditingFolderIcon] = useState("");

  const [creatingInParentId, setCreatingInParentId] = useState<string | null | undefined>(null);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderColor, setNewFolderColor] = useState("#3b82f6");
  const [newFolderIcon, setNewFolderIcon] = useState("");

  // Context Menu
  const [contextMenuFolderId, setContextMenuFolderId] = useState<string | null>(null);
  const [contextMenuPosition, setContextMenuPosition] = useState<{ x: number; y: number } | null>(null);

  // Drag and drop visual cues
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [dragOverNavId, setDragOverNavId] = useState<string | null>(null);

  // Safe Deletion confirmation
  const [deleteConfirmFolderId, setDeleteConfirmFolderId] = useState<string | null>(null);
  const [deleteMode, setDeleteMode] = useState<"uncategorize" | "move" | "trash">("uncategorize");
  const [deleteTargetFolderId, setDeleteTargetFolderId] = useState<string>("");

  const quick = useMemo(() => computeQuickCounts(notes), [notes]);

  const { activeNotes, totalNotesCount, pinnedCount, sharedCount, draftCount, publishedCount } = useMemo(() => {
    const actNotes = notes.filter((n) => !n.isTrashed && !n.isArchived);
    return {
      activeNotes: actNotes,
      totalNotesCount: actNotes.length,
      pinnedCount: actNotes.filter((n) => n.isPinned).length,
      sharedCount: actNotes.filter((n) => n.isShared).length,
      draftCount: actNotes.filter((n) => n.status === "Draft" || (n.tags && n.tags.includes("Draft"))).length,
      publishedCount: actNotes.filter((n) => n.status === "Published" || (n.tags && n.tags.includes("Published"))).length,
    };
  }, [notes]);

  const topTags = useMemo(() => {
    const counts: Record<string, number> = {};
    activeNotes.forEach((note) => {
      note.tags?.forEach((tag) => {
        counts[tag] = (counts[tag] || 0) + 1;
      });
    });
    const sorted = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([tag]) => tag);
    const sliced = sorted.slice(0, 8);
    if (activeTag && !sliced.includes(activeTag)) {
      sliced.push(activeTag);
    }
    return sliced;
  }, [activeNotes, activeTag]);

  // Quick views (reference: Starred / Archive / Trash with real counts). Also note drop targets.
  // Primary places, one aligned block at the top (reference: Starred / Archive / Trash with real counts).
  // `drop` = note drop target (drag a note onto it to star / archive / trash).
  const quickViews = [
    { id: "Dashboard", label: "Home", icon: Home, count: 0, drop: false },
    { id: "All Notes", label: "All notes", icon: FileText, count: totalNotesCount, drop: false },
    { id: "Favorites", label: "Starred", icon: Star, count: quick.starred, drop: true },
    { id: "Archive", label: "Archive", icon: Archive, count: quick.archived, drop: true },
    { id: "Trash", label: "Trash", icon: Trash2, count: quick.trashed, drop: true },
  ];
  // Status filters sit directly under the primary places (same geometry), not at the bottom.
  const moreViews = [
    { id: "Pinned", label: "Pinned", icon: Pin, count: pinnedCount },
    { id: "Drafts", label: "Drafts", icon: FileEdit, count: draftCount },
    { id: "Published", label: "Published", icon: Globe, count: publishedCount },
    { id: "Shared", label: "Shared", icon: Share2, count: sharedCount },
  ];

  // Tree model: only expanded nodes are materialised; notes per folder are capped.
  const treeIndex = useMemo(() => buildTreeIndex(folders, notes), [folders, notes]);
  const treeRows = useMemo(
    () =>
      flattenTree({
        workspaces,
        activeWorkspaceId,
        index: treeIndex,
        isExpanded: expansion.get,
        showAll,
        creatingIn: creatingInParentId ?? null,
      }),
    [workspaces, activeWorkspaceId, treeIndex, expansion.get, showAll, creatingInParentId],
  );
  const activeNoteFolderId = useMemo(
    () => (activeNoteId ? notes.find((n) => n.id === activeNoteId)?.folder ?? null : null),
    [notes, activeNoteId],
  );
  const recent = useMemo(() => (recentNotes ?? []).filter((n) => !n.isTrashed).slice(0, RECENT_LIMIT), [recentNotes]);

  // Dismiss context menus on outer click
  useEffect(() => {
    const handleGlobalClick = () => {
      setContextMenuFolderId(null);
      setContextMenuPosition(null);
    };
    window.addEventListener("click", handleGlobalClick);
    return () => window.removeEventListener("click", handleGlobalClick);
  }, []);

  // Global Ctrl/Cmd + Shift + N shortcut for root folder creation
  useEffect(() => {
    const handleGlobalShortcut = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === "N") {
        e.preventDefault();
        handleTriggerNewFolder(undefined);
      }
    };
    window.addEventListener("keydown", handleGlobalShortcut);
    return () => window.removeEventListener("keydown", handleGlobalShortcut);
  }, [folders]);

  const handleSelectNav = (id: string) => {
    setActiveTag(null);
    setActiveFolder(id);
    if (onMobileClose) onMobileClose();
  };

  const handleSelectFolder = (folderId: string) => {
    setActiveTag(null);
    setActiveFolder(folderId);
    if (onMobileClose) onMobileClose();
  };

  const handleSelectTag = (tag: string) => {
    if (activeTag === tag) {
      setActiveTag(null);
    } else {
      setActiveTag(tag);
      setActiveFolder("All Notes");
      const filtered = activeNotes.filter((n) => n.tags.includes(tag));
      if (filtered.length > 0) {
        setActiveNoteId(filtered[0].id);
      } else {
        setActiveNoteId(null);
      }
    }
    if (onMobileClose) onMobileClose();
  };

  const openNote = (id: string) => {
    if (onOpenNote) onOpenNote(id);
    else setActiveNoteId(id);
    if (onMobileClose) onMobileClose();
  };

  const browseAll = () => {
    if (onBrowseAll) {
      onBrowseAll();
      if (onMobileClose) onMobileClose();
    } else handleSelectNav("All Notes");
  };

  const createWorkspace = () => {
    const wsName = prompt("Enter new workspace name:");
    if (wsName && wsName.trim()) {
      onCreateWorkspace(wsName.trim(), "Personal", "");
    }
  };

  // Folder creation triggering
  const handleTriggerNewFolder = (parentId: string | undefined) => {
    setCreatingInParentId(parentId || "root");
    setNewFolderName("");
    setNewFolderColor(AVAILABLE_COLORS[Math.floor(Math.random() * AVAILABLE_COLORS.length)]);
    setNewFolderIcon("");
    // Make sure the draft row is visible.
    expansion.set(wsKey(activeWorkspaceId), true);
    if (isSidebarCollapsed) setIsSidebarCollapsed(false);
  };

  const handleSaveNewFolder = (parentId: string | undefined) => {
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setCreatingInParentId(null);
      return;
    }

    // Check duplicate name inside the same parent
    const isDuplicate = folders.some(
      (f) => f.parentId === parentId && f.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (isDuplicate) {
      alert("A folder with this name already exists in this directory.");
      return;
    }

    onNewFolder(trimmed, parentId, newFolderColor, newFolderIcon);
    setCreatingInParentId(null);

    // Automatically expand the parent if nested
    if (parentId) {
      onUpdateFolderExpanded(parentId, true);
      expansion.set(folderKey(parentId), true);
    }
  };

  const handleNewFolderKeyDown = (e: React.KeyboardEvent, parentId: string | undefined) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSaveNewFolder(parentId);
    } else if (e.key === "Escape") {
      setCreatingInParentId(null);
    }
  };

  // Folder Renaming triggering
  const handleTriggerRename = (folder: Folder) => {
    setEditingFolderId(folder.id);
    setEditingFolderName(folder.name);
    setEditingFolderColor(folder.color || "#3b82f6");
    setEditingFolderIcon(folder.icon || "");
  };

  const handleSaveRename = (folderId: string) => {
    const trimmed = editingFolderName.trim();
    if (!trimmed) {
      setEditingFolderId(null);
      return;
    }

    // Check duplicates in the same level
    const currentFolder = folders.find((f) => f.id === folderId);
    const parentId = currentFolder?.parentId;
    const isDuplicate = folders.some(
      (f) => f.id !== folderId && f.parentId === parentId && f.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (isDuplicate) {
      alert("A folder with this name already exists in this directory.");
      return;
    }

    onRenameFolder(folderId, trimmed);

    // Also save color/emoji if updated
    const updatedFolders = folders.map((f) =>
      f.id === folderId ? { ...f, name: trimmed, color: editingFolderColor, icon: editingFolderIcon } : f
    );
    // Persist to server through App state
    const customEvent = new CustomEvent("aura-save-folders-direct", { detail: updatedFolders });
    window.dispatchEvent(customEvent);

    setEditingFolderId(null);
  };

  const handleRenameKeyDown = (e: React.KeyboardEvent, folderId: string) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSaveRename(folderId);
    } else if (e.key === "Escape") {
      setEditingFolderId(null);
    }
  };

  // Safe Deletion confirmation
  const getFolderNotesCount = (folderId: string): number => {
    const getDescendants = (fid: string): string[] => {
      const direct = folders.filter((f) => f.parentId === fid).map((f) => f.id);
      return [...direct, ...direct.flatMap(getDescendants)];
    };
    const allTargets = [folderId, ...getDescendants(folderId)];
    return notes.filter((n) => n.workspaceId === activeWorkspaceId && allTargets.includes(n.folder) && !n.isTrashed).length;
  };

  const handleRequestDeleteFolder = (folderId: string) => {
    const count = getFolderNotesCount(folderId);
    if (count === 0) {
      // Direct deletion since there are zero notes inside
      onDeleteFolder(folderId, "uncategorize");
    } else {
      // Show rich options dialog
      setDeleteConfirmFolderId(folderId);
      setDeleteMode("uncategorize");

      // Select first eligible target folder that isn't the deleted folder or its descendants
      const getDescendants = (fid: string): string[] => {
        const direct = folders.filter((f) => f.parentId === fid).map((f) => f.id);
        return [...direct, ...direct.flatMap(getDescendants)];
      };
      const excludedIds = [folderId, ...getDescendants(folderId)];
      const candidate = folders.find((f) => !excludedIds.includes(f.id));
      setDeleteTargetFolderId(candidate?.id || "f-general");
    }
  };

  const handleConfirmDeleteFolder = () => {
    if (!deleteConfirmFolderId) return;
    onDeleteFolder(deleteConfirmFolderId, deleteMode, deleteMode === "move" ? deleteTargetFolderId : undefined);
    setDeleteConfirmFolderId(null);
  };

  // Drag and drop handlers for Sidebar folders/navigation items
  const handleDragStartFolder = (e: React.DragEvent, folderId: string) => {
    e.stopPropagation();
    e.dataTransfer.setData("text/plain", folderId);
    e.dataTransfer.setData("type", "folder");
    e.dataTransfer.effectAllowed = "move";
  };

  const handleDragOverFolder = (e: React.DragEvent, folderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(folderId);
  };

  const handleDragLeaveFolder = () => {
    setDragOverFolderId(null);
  };

  const handleDropOnFolder = (e: React.DragEvent, targetFolderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(null);

    const type = e.dataTransfer.getData("type");
    const draggedData = e.dataTransfer.getData("text/plain");

    if (type === "folder") {
      if (draggedData === targetFolderId) return;
      onMoveFolder(draggedData, targetFolderId);
    } else if (type === "notes") {
      try {
        const noteIds = JSON.parse(draggedData);
        if (Array.isArray(noteIds)) {
          onMoveNotesToFolder(noteIds, targetFolderId);
        }
      } catch {}
    } else if (type === "note") {
      onMoveNotesToFolder([draggedData], targetFolderId);
    }
  };

  // Drop notes into Sidebar virtual tabs (Favorites, Archive, Trash)
  const handleDragOverNav = (e: React.DragEvent, navId: string) => {
    if (["Favorites", "Archive", "Trash"].includes(navId)) {
      e.preventDefault();
      setDragOverNavId(navId);
    }
  };

  const handleDragLeaveNav = () => {
    setDragOverNavId(null);
  };

  const handleDropOnNav = (e: React.DragEvent, navId: string) => {
    e.preventDefault();
    setDragOverNavId(null);
    const type = e.dataTransfer.getData("type");
    const draggedData = e.dataTransfer.getData("text/plain");

    let noteIds: string[] = [];
    if (type === "notes") {
      try {
        noteIds = JSON.parse(draggedData);
      } catch {}
    } else if (type === "note") {
      noteIds = [draggedData];
    }

    if (noteIds.length > 0) {
      if (navId === "Favorites") {
        noteIds.forEach((id) => onToggleFavoriteNote(id));
      } else if (navId === "Archive") {
        noteIds.forEach((id) => onToggleArchiveNote(id));
      } else if (navId === "Trash") {
        noteIds.forEach((id) => onDeleteNote(id));
      }
    }
  };

  // Drop folder onto the "Workspace" section (outside any folder) to move it back to root level
  const handleDragOverHeader = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDropOnHeader = (e: React.DragEvent) => {
    e.preventDefault();
    const type = e.dataTransfer.getData("type");
    const draggedData = e.dataTransfer.getData("text/plain");
    if (type === "folder") {
      onMoveFolder(draggedData, undefined);
    }
  };

  // Right-click Context Menu rendering
  const handleFolderContextMenu = (e: React.MouseEvent, folderId: string) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenuFolderId(folderId);
    setContextMenuPosition({ x: e.clientX, y: e.clientY });
  };

  // Long-press Touch events simulation for mobile Context Menu
  const touchTimerRef = useRef<any>(null);
  const handleTouchStart = (e: React.TouchEvent, folderId: string) => {
    const touch = e.touches[0];
    const clientX = touch.clientX;
    const clientY = touch.clientY;
    touchTimerRef.current = setTimeout(() => {
      setContextMenuFolderId(folderId);
      setContextMenuPosition({ x: clientX, y: clientY });
    }, 600);
  };

  const handleTouchEnd = () => {
    if (touchTimerRef.current) {
      clearTimeout(touchTimerRef.current);
    }
  };

  // ---- Tree wiring ----
  const onTreeToggle = (row: TreeRow, expand: boolean) => {
    if (row.kind === "workspace") {
      if (!row.isActive) {
        if (expand) setActiveWorkspaceId(row.workspace.id);
        expansion.set(row.key, expand);
        return;
      }
      expansion.set(row.key, expand);
    } else if (row.kind === "folder") {
      expansion.set(row.key, expand);
      onUpdateFolderExpanded(row.folder.id, expand);
    }
  };

  const onTreeActivate = (row: TreeRow) => {
    switch (row.kind) {
      case "workspace":
        if (!row.isActive) {
          setActiveWorkspaceId(row.workspace.id);
          expansion.set(row.key, true);
        } else onTreeToggle(row, !row.expanded);
        break;
      case "folder":
        if (row.expandable && !row.expanded) onTreeToggle(row, true);
        handleSelectFolder(row.folder.id);
        break;
      case "note":
        openNote(row.note.id);
        break;
      case "more":
        setShowAll((s) => new Set(s).add(row.folderId));
        break;
    }
  };

  const folderRowProps = (folder: Folder): React.HTMLAttributes<HTMLDivElement> => ({
    onContextMenu: (e) => handleFolderContextMenu(e, folder.id),
    onTouchStart: (e) => handleTouchStart(e, folder.id),
    onTouchEnd: handleTouchEnd,
    draggable: true,
    onDragStart: (e) => handleDragStartFolder(e, folder.id),
    onDragOver: (e) => handleDragOverFolder(e, folder.id),
    onDragLeave: handleDragLeaveFolder,
    onDrop: (e) => handleDropOnFolder(e, folder.id),
    onDoubleClick: (e) => {
      e.stopPropagation();
      handleTriggerRename(folder);
    },
  });

  const workspaceActions = (w: Workspace): MenuEntry[] => [
    { id: "pin", label: w.isPinned ? "Unpin workspace" : "Pin workspace", icon: <Pin size={14} />, onSelect: () => onTogglePinWorkspace(w.id) },
    {
      id: "fav",
      label: w.isFavorite ? "Remove from favorites" : "Add to favorites",
      icon: <Star size={14} />,
      onSelect: () => onToggleFavoriteWorkspace(w.id),
    },
    ...(w.id === activeWorkspaceId
      ? [{ id: "folder", label: "New folder", icon: <FolderPlus size={14} />, onSelect: () => handleTriggerNewFolder(undefined) }]
      : []),
    ...(workspaces.length > 1 && onDeleteWorkspace
      ? ([
          "separator",
          {
            id: "delete",
            label: "Delete workspace",
            icon: <Trash size={14} />,
            danger: true,
            onSelect: () => {
              if (confirm(`Are you sure you want to delete workspace "${w.name}"? All folders and notes inside it will be permanently deleted.`)) {
                onDeleteWorkspace(w.id);
              }
            },
          },
        ] as MenuEntry[])
      : []),
  ];

  const swatches = (current: string, set: (c: string) => void) => (
    <div className="flex gap-1.5 py-1" role="group" aria-label="Folder color">
      {AVAILABLE_COLORS.map((col) => (
        <button
          key={col}
          type="button"
          aria-label={`Color ${col}`}
          aria-pressed={current === col}
          onClick={() => set(col)}
          className="h-4 w-4 rounded-full outline-offset-2 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-accent"
          style={{ backgroundColor: col, outline: current === col ? `2px solid ${col}` : undefined }}
        />
      ))}
    </div>
  );

  const renderFolderEditor = (folder: Folder) => (
    <div className="z-20 flex min-w-0 flex-1 flex-col gap-1 rounded-md border border-line bg-raised p-1.5 shadow-soft" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label="Folder name"
          value={editingFolderName}
          onChange={(e) => setEditingFolderName(e.target.value)}
          onKeyDown={(e) => handleRenameKeyDown(e, folder.id)}
          autoFocus
          className="h-7 w-full min-w-0 rounded border border-line bg-panel px-1.5 text-[13px] text-fg outline-none focus:border-accent"
        />
        <IconButton label="Save folder" size="sm" variant="primary" onClick={() => handleSaveRename(folder.id)}>
          <Check size={12} />
        </IconButton>
        <IconButton label="Cancel rename" size="sm" onClick={() => setEditingFolderId(null)}>
          <X size={12} />
        </IconButton>
      </div>
      {swatches(editingFolderColor, setEditingFolderColor)}
    </div>
  );

  const renderDraft = (parentId: string | undefined) => (
    <div className="flex flex-col gap-1 rounded-md border border-line bg-raised p-2 shadow-soft">
      <div className="flex items-center gap-1.5">
        <input
          type="text"
          aria-label="New folder name"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => handleNewFolderKeyDown(e, parentId)}
          placeholder="Folder name"
          autoFocus
          className="h-7 w-full min-w-0 rounded border border-line bg-panel px-1.5 text-[13px] text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
        />
        <IconButton label="Create folder" size="sm" variant="primary" onClick={() => handleSaveNewFolder(parentId)}>
          <Check size={12} />
        </IconButton>
        <IconButton label="Cancel new folder" size="sm" onClick={() => setCreatingInParentId(null)}>
          <X size={12} />
        </IconButton>
      </div>
      {swatches(newFolderColor, setNewFolderColor)}
    </div>
  );

  // Focus the first item when the folder actions menu opens (keyboard users open it with Shift+F10).
  const ctxMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (contextMenuFolderId) ctxMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [contextMenuFolderId]);

  const onFolderActions = useCallback((folderId: string, pos: { x: number; y: number }) => {
    setContextMenuFolderId(folderId);
    setContextMenuPosition(pos);
  }, []);

  const collapsed = isSidebarCollapsed;
  const userName = currentUserEmail ? currentUserEmail.split("@")[0] : "Account";

  const profileItems: MenuEntry[] = [
    { id: "settings", label: "Settings", icon: <Settings size={14} />, onSelect: () => onOpenSettings() },
    { id: "aura-mode", label: "Aura mode", icon: <Palette size={14} />, onSelect: () => setIsAuraModeOpen(true) },
    ...(onOpenShortcuts ? [{ id: "shortcuts", label: "Keyboard shortcuts", shortcut: "?", icon: <Keyboard size={14} />, onSelect: () => onOpenShortcuts() }] : []),
    "separator",
    { id: "agents", label: "Agent Studio", icon: <Bot size={14} />, onSelect: () => navigate("/org/org-aura-main/agents") },
    { id: "workflows", label: "Workflow Studio", icon: <Workflow size={14} />, onSelect: () => navigate("/workflows") },
    { id: "inbox", label: "Inbox", icon: <Inbox size={14} />, onSelect: () => navigate(`/w/${activeWorkspaceId}/inbox`) },
    { id: "graph", label: "Graph", icon: <Network size={14} />, onSelect: () => navigate(`/w/${activeWorkspaceId}/graph?ws=${activeWorkspaceId}`) },
    { id: "meetings", label: "Meetings", icon: <Mic size={14} />, onSelect: () => navigate(`/w/${activeWorkspaceId}/meetings`) },
    { id: "integrations", label: "Integrations", icon: <Plug size={14} />, onSelect: () => navigate(`/w/${activeWorkspaceId}/integrations`) },
    { id: "org", label: "Organization Hub", icon: <Building2 size={14} />, onSelect: () => navigate("/org/org-aura-main") },
    { id: "admin", label: "Admin console", icon: <Shield size={14} />, onSelect: () => navigate("/org/org-aura-main/admin") },
    { id: "network", label: "System diagnostics", icon: <Activity size={14} />, onSelect: () => navigate("/status") },
    ...(onSignOut
      ? ([
          "separator",
          { id: "signout", label: "Sign out", icon: <LogOut size={14} />, danger: true, onSelect: () => onSignOut() },
        ] as MenuEntry[])
      : []),
  ];

  // "Workspace" section menu: what used to be the "Browse all" and "New workspace" rows, plus New folder.
  const workspaceSectionItems: MenuEntry[] = [
    { id: "ws-new-folder", label: "New folder", icon: <FolderPlus size={14} />, shortcut: "Ctrl+Shift+N", onSelect: () => handleTriggerNewFolder(undefined) },
    { id: "ws-new", label: "New workspace", icon: <Plus size={14} />, onSelect: createWorkspace },
    "separator",
    { id: "ws-browse", label: "Browse all", icon: <LayoutGrid size={14} />, onSelect: browseAll },
  ];

  const ctxFolder = contextMenuFolderId ? folders.find((f) => f.id === contextMenuFolderId) : null;
  const ctxItem =
    "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-fg outline-none hover:bg-hover focus-visible:bg-hover";
  const deleteFolder = deleteConfirmFolderId ? folders.find((f) => f.id === deleteConfirmFolderId) : null;

  const radio = (mode: "uncategorize" | "move" | "trash", title: string, hint: string, danger?: boolean) => (
    <label
      className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 ${
        deleteMode === mode ? (danger ? "border-danger bg-danger-soft" : "border-accent bg-accent-soft") : "border-line hover:bg-hover"
      }`}
    >
      <input
        type="radio"
        name="deleteMode"
        checked={deleteMode === mode}
        onChange={() => setDeleteMode(mode)}
        className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]"
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={`text-[13px] font-medium ${danger ? "text-danger" : "text-fg"}`}>{title}</span>
        <span className="text-[12px] text-fg-muted">{hint}</span>
        {mode === "move" && deleteMode === "move" && (
          <select
            aria-label="Target folder"
            value={deleteTargetFolderId}
            onChange={(e) => setDeleteTargetFolderId(e.target.value)}
            className="mt-2 h-8 w-full rounded-md border border-line bg-panel px-2 text-[13px] text-fg outline-none focus:border-accent"
          >
            {folders
              .filter((f) => f.id !== deleteConfirmFolderId)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        )}
      </span>
    </label>
  );

  /** Quick view row (Starred / Archive / Trash): selectable, note drop target, right-aligned real count. */
  const viewRow = (item: { id: string; label: string; icon: React.ComponentType<any>; count: number }, dropTarget: boolean) => {
    const isActive = activeFolder === item.id && activeTag === null;
    const isTargetedDrag = dragOverNavId === item.id;
    return (
      <button
        id={`nav-item-${item.id.toLowerCase().replace(" ", "-")}`}
        key={item.id}
        type="button"
        aria-current={isActive ? "page" : undefined}
        onClick={() => handleSelectNav(item.id)}
        {...(dropTarget
          ? { onDragOver: (e: React.DragEvent) => handleDragOverNav(e, item.id), onDragLeave: handleDragLeaveNav, onDrop: (e: React.DragEvent) => handleDropOnNav(e, item.id) }
          : {})}
        className={cn(NAV_ROW, isActive ? NAV_SELECTED : isTargetedDrag ? "bg-nav-active outline-1 outline-dashed outline-accent" : NAV_IDLE)}
      >
        <item.icon size={16} aria-hidden className={cn("shrink-0", isActive ? "" : "text-nav-muted")} />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        {item.count > 0 && <span className="shrink-0 text-[12px] tabular-nums text-nav-muted">{item.count}</span>}
      </button>
    );
  };

  // Filters start collapsed (rarely used); they open by themselves while one of them is the current view.
  const filterActive = activeTag === null && moreViews.some((v) => v.id === activeFolder);
  const viewsOpen = sectionOpen("filters", filterActive);
  const tagsOpen = sectionOpen("tags", false);
  const recentOpen = sectionOpen("recent", true);
  const treeOpen = sectionOpen("workspace", true);

  return (
    <motion.div
      id="sidebar-container"
      animate={{ width: collapsed ? 60 : EXPANDED_WIDTH }}
      transition={{ duration: 0.16, ease: "easeOut" }}
      className="relative flex h-full max-w-full shrink-0 select-none flex-col bg-nav pt-[env(safe-area-inset-top)] text-nav-fg"
    >
      {/* Top row: brand left, search / new note / collapse toggle right */}
      <div className={cn("flex h-11 shrink-0 items-center px-2", collapsed ? "justify-center" : "justify-between")}>
        {collapsed ? (
          <RailButton id="sidebar-collapse-btn" label="Expand sidebar" onClick={() => setIsSidebarCollapsed(false)}>
            <PanelLeftOpen size={16} />
          </RailButton>
        ) : (
          <>
            <span className="pl-1">
              <Logo size={20} />
            </span>
            <span className="flex items-center gap-0.5">
              <IconButton
                id="cmd-palette-sidebar-btn"
                label="Search and commands (Ctrl+K)"
                size="sm"
                onClick={onOpenCommandPalette}
                onMouseEnter={() => onPrefetch?.("palette")}
                onFocus={() => onPrefetch?.("palette")}
                className="!text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg max-md:!h-10 max-md:!w-10"
              >
                <Search size={16} />
              </IconButton>
              {onOpenNotifications && (
                <span className="relative inline-flex">
                  <IconButton
                    id="notifications-sidebar-btn"
                    label={notificationCount > 0 ? `Notifications (${notificationCount} unread)` : "Notifications"}
                    size="sm"
                    onClick={onOpenNotifications}
                    className="!text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg max-md:!h-10 max-md:!w-10"
                  >
                    <Bell size={16} />
                  </IconButton>
                  {notificationCount > 0 && (
                    <span aria-hidden className="pointer-events-none absolute -right-0.5 -top-0.5 inline-flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold tabular-nums leading-none text-danger-fg ring-2 ring-nav">
                      {notificationCount > 99 ? "99+" : notificationCount}
                    </span>
                  )}
                </span>
              )}
              <IconButton id="new-note-sidebar-btn" label="New note" size="sm" onClick={onNewNote} className="!text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg max-md:!h-10 max-md:!w-10">
                <Plus size={16} />
              </IconButton>
              <IconButton
                id="sidebar-collapse-btn"
                label="Collapse sidebar"
                size="sm"
                onClick={() => setIsSidebarCollapsed(true)}
                className="hidden md:inline-flex !text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg"
              >
                <PanelLeftClose size={16} />
              </IconButton>
            </span>
          </>
        )}
      </div>

      {collapsed ? (
        /* Collapsed: icon rail with tooltips */
        <nav id="main-navigation-section" aria-label="Notes navigation" className="no-scrollbar flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-2 pb-2">
          <RailButton id="cmd-palette-sidebar-btn" label="Search and commands" onClick={onOpenCommandPalette} onMouseEnter={() => onPrefetch?.("palette")}>
            <Search size={16} />
          </RailButton>
          <RailButton id="new-note-sidebar-btn" label="New note" onClick={onNewNote}>
            <Plus size={16} />
          </RailButton>
          <div className="my-1 h-px w-6 bg-nav-line" aria-hidden />
          {quickViews.map((v) => (
            <RailButton
              key={v.id}
              label={v.count > 0 ? `${v.label} (${v.count})` : v.label}
              active={activeFolder === v.id && activeTag === null}
              onClick={() => handleSelectNav(v.id)}
              {...(v.drop
                ? { onDragOver: (e: React.DragEvent) => handleDragOverNav(e, v.id), onDragLeave: handleDragLeaveNav, onDrop: (e: React.DragEvent) => handleDropOnNav(e, v.id) }
                : {})}
            >
              <v.icon size={16} />
            </RailButton>
          ))}
          {onOpenNotifications && (
            <RailButton
              label={notificationCount > 0 ? `Notifications (${notificationCount})` : "Notifications"}
              dot={notificationCount > 0}
              onClick={onOpenNotifications}
            >
              <Bell size={16} />
            </RailButton>
          )}
          <RailButton label="Settings" onClick={onOpenSettings} onMouseEnter={() => onPrefetch?.("settings")}>
            <Settings size={16} />
          </RailButton>
          <div className="my-1 h-px w-6 bg-nav-line" aria-hidden />
          {workspaces.map((w) => (
            <RailButton key={w.id} label={w.name} active={w.id === activeWorkspaceId} aria-current={w.id === activeWorkspaceId ? "true" : undefined} onClick={() => setActiveWorkspaceId(w.id)}>
              <WorkspaceGlyph id={w.id} name={w.name} size={20} />
            </RailButton>
          ))}
          <RailButton label="Browse all" active={!onBrowseAll && activeFolder === "All Notes" && activeTag === null} onClick={browseAll}>
            <LayoutGrid size={16} />
          </RailButton>
          <SharedWithMeSection collapsed />
        </nav>
      ) : (
        <nav id="main-navigation-section" aria-label="Notes navigation" className="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-2">
          {/* Primary places */}
          <div className="flex flex-col gap-px">{quickViews.map((v) => viewRow(v, v.drop))}</div>

          {/* Status filters, directly under the places they filter (collapsed by default) */}
          <div className="mt-2.5">
            <SectionLabel
              label="Filters"
              open={viewsOpen}
              onToggle={() => toggleSection("filters", filterActive)}
            />
            {viewsOpen && <div className="flex flex-col gap-px">{moreViews.map((v) => viewRow(v, false))}</div>}
          </div>

          {/* Workspace tree; workspace-level actions sit in the section menu */}
          <div id="folders-section" className="mt-2.5" onDragOver={handleDragOverHeader} onDrop={handleDropOnHeader}>
            <SectionLabel
              label="Workspace"
              open={treeOpen}
              onToggle={() => toggleSection("workspace", true)}
              action={
                <Menu
                  align="end"
                  className="w-56"
                  items={workspaceSectionItems}
                  trigger={({ props }) => (
                    <IconButton
                      {...props}
                      label="Workspace options"
                      size="sm"
                      className="!h-6 !w-6 !text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg max-md:!h-9 max-md:!w-9"
                    >
                      <MoreHorizontal size={15} />
                    </IconButton>
                  )}
                />
              }
            />
            {treeOpen && (
              <WorkspaceTree
                rows={treeRows}
                activeNoteId={activeNoteId}
                activeFolderId={activeTag === null ? activeFolder : null}
                activeNoteFolderId={activeNoteFolderId}
                editingFolderId={editingFolderId}
                dragOverFolderId={dragOverFolderId}
                onToggle={onTreeToggle}
                onActivate={onTreeActivate}
                folderRowProps={folderRowProps}
                onFolderActions={onFolderActions}
                workspaceActions={workspaceActions}
                onNewFolder={() => handleTriggerNewFolder(undefined)}
                renderFolderEditor={renderFolderEditor}
                renderDraft={renderDraft}
              />
            )}
          </div>

          {/* Smart folders */}
          {smartFolders && onSaveSmartFolder && onDeleteSmartFolder && (
            <SmartFoldersSection
              smartFolders={smartFolders}
              notes={notes}
              folders={folders}
              activeFolder={activeFolder}
              onSelect={handleSelectFolder}
              onSave={onSaveSmartFolder}
              onDelete={onDeleteSmartFolder}
            />
          )}

          {/* Shared with me (features/sharing) */}
          <SharedWithMeSection collapsed={false} />

          {/* Tags */}
          {topTags.length > 0 && (
            <div id="tags-section" className="mt-2.5">
              <SectionLabel label="Tags" open={tagsOpen} onToggle={() => toggleSection("tags", false)} />
              {tagsOpen && (
                <div className="flex flex-col gap-px">
                  {topTags.map((tag) => {
                    const isSelected = activeTag === tag;
                    return (
                      <button
                        id={`tag-badge-${tag.toLowerCase()}`}
                        key={tag}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => handleSelectTag(tag)}
                        className={cn(NAV_ROW, isSelected ? NAV_SELECTED : NAV_IDLE)}
                      >
                        <Tag size={16} aria-hidden className={cn("shrink-0", isSelected ? "" : "text-nav-muted")} />
                        <span className="truncate">{tag}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Recent notes */}
          {recent.length > 0 && (
            <div id="recent-notes-section" className="mt-2.5">
              <SectionLabel label="Recent notes" open={recentOpen} onToggle={() => toggleSection("recent", true)} />
              {recentOpen && (
                <ul className="flex flex-col gap-px" aria-label="Recent notes">
                  {recent.map((n) => {
                    const selected = n.id === activeNoteId;
                    return (
                      <li key={n.id}>
                        <button
                          type="button"
                          onClick={() => openNote(n.id)}
                          aria-current={selected ? "true" : undefined}
                          title={n.title || "Untitled note"}
                          className={cn(NAV_ROW, selected ? NAV_SELECTED : NAV_IDLE)}
                        >
                          <span className="min-w-0 flex-1 truncate">{n.title?.trim() || "Untitled note"}</span>
                          {n.isFavorite && <Star size={14} aria-label="Starred" className="shrink-0 fill-current text-warning" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </nav>
      )}

      {/* Footer: account menu and sync state on one row (stacked on the icon rail) */}
      <div
        id="sidebar-footer"
        className={cn(
          "relative mt-auto flex shrink-0 gap-0.5 border-t border-nav-line px-2 pb-[max(0.375rem,env(safe-area-inset-bottom))] pt-1.5",
          collapsed ? "flex-col items-center" : "items-center",
        )}
      >
        <div className={cn("min-w-0 [&>div]:block [&>div]:w-full", !collapsed && "flex-1")}>
          <Menu
            align="start"
            className={`bottom-full mb-1 mt-0 ${collapsed ? "w-56" : "w-[calc(260px-1rem)]"}`}
            items={profileItems}
            trigger={({ props }) => (
              <button
                id="user-profile-section"
                type="button"
                aria-label={`Account menu for ${userName}`}
                {...props}
                className={`flex h-9 items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors hover:bg-nav-hover focus-visible:outline-2 focus-visible:outline-accent max-md:h-11 ${
                  collapsed ? "justify-center" : "w-full"
                }`}
              >
                <span className="relative shrink-0">
                  <Avatar name={userName} size={24} />
                  <span
                    className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-nav ${isOnline !== false ? "bg-success" : "bg-warning"}`}
                    aria-hidden
                  />
                </span>
                {!collapsed && (
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-[13px] font-medium leading-tight text-nav-fg">{userName}</span>
                    <span className="truncate text-[11px] leading-tight text-nav-muted">{currentUserEmail}</span>
                  </span>
                )}
                {!collapsed && <ChevronsUpDown size={14} className="shrink-0 text-nav-muted" aria-hidden />}
              </button>
            )}
          />
        </div>
        {syncState && <SyncStatusIndicator state={syncState} iconOnly />}
      </div>

      {/* Folder context menu */}
      {ctxFolder && contextMenuPosition && (
        <div
          role="menu"
          aria-label={`Actions for ${ctxFolder.name}`}
          className="fixed z-50 flex min-w-48 flex-col gap-px rounded-lg border border-line bg-raised p-1 shadow-pop"
          style={{ top: `${Math.min(contextMenuPosition.y, window.innerHeight - 190)}px`, left: `${Math.min(contextMenuPosition.x, window.innerWidth - 200)}px` }}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setContextMenuFolderId(null);
              return;
            }
            if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
            e.preventDefault();
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
            const i = items.indexOf(document.activeElement as HTMLElement);
            items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
          }}
          ref={ctxMenuRef}
        >
          <button
            role="menuitem"
            onClick={() => {
              onNewNote();
              setTimeout(() => {
                const event = new CustomEvent("aura-preselect-note-folder", { detail: ctxFolder.id });
                window.dispatchEvent(event);
              }, 100);
              setContextMenuFolderId(null);
            }}
            className={ctxItem}
          >
            <Plus size={14} className="text-fg-muted" aria-hidden />
            <span>New note here</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              if (contextMenuFolderId) handleTriggerNewFolder(contextMenuFolderId);
              setContextMenuFolderId(null);
            }}
            className={ctxItem}
          >
            <FolderPlus size={14} className="text-fg-muted" aria-hidden />
            <span>Create sub-folder</span>
          </button>
          <button
            role="menuitem"
            onClick={() => {
              handleTriggerRename(ctxFolder);
              setContextMenuFolderId(null);
            }}
            className={ctxItem}
          >
            <Edit size={14} className="text-fg-muted" aria-hidden />
            <span>Rename / customize</span>
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              const f = folders.find((x) => x.id === contextMenuFolderId);
              setContextMenuFolderId(null);
              if (f) await (await import("../features/export")).exportFolderMarkdown(f, notes, folders);
            }}
            className={ctxItem}
          >
            <Download size={14} className="text-fg-muted" aria-hidden />
            <span>Export as Markdown (.zip)</span>
          </button>
          <button
            role="menuitem"
            onClick={async () => {
              const f = folders.find((x) => x.id === contextMenuFolderId);
              setContextMenuFolderId(null);
              if (f) (await import("../features/export")).exportFolderPdf(f, notes, folders);
            }}
            className={ctxItem}
          >
            <Printer size={14} className="text-fg-muted" aria-hidden />
            <span>Export as PDF</span>
          </button>
          <div role="separator" className="my-1 h-px bg-line" />
          <button
            role="menuitem"
            onClick={() => {
              if (contextMenuFolderId) handleRequestDeleteFolder(contextMenuFolderId);
              setContextMenuFolderId(null);
            }}
            className={`${ctxItem} !text-danger`}
          >
            <Trash size={14} aria-hidden />
            <span>Delete folder</span>
          </button>
        </div>
      )}

      <Dialog open={isAuraModeOpen} onClose={() => setIsAuraModeOpen(false)} title="Aura mode" description="Recolors the sidebar and accent. Light or dark is set separately in Settings." size="md">
        <AuraModePicker />
      </Dialog>

      {/* Safe deletion dialog */}
      <Dialog
        open={!!deleteConfirmFolderId}
        onClose={() => setDeleteConfirmFolderId(null)}
        title="Delete folder"
        description={
          deleteConfirmFolderId
            ? `"${deleteFolder?.name ?? ""}" contains ${getFolderNotesCount(deleteConfirmFolderId)} notes. Choose what happens to them.`
            : undefined
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleteConfirmFolderId(null)}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleConfirmDeleteFolder}>
              Delete folder
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2">
          {radio("uncategorize", "Move to Uncategorized", "Keeps the notes under the default folder.")}
          {radio("move", "Move notes to another folder", "Pick a destination below.")}
          {radio("trash", "Move folder and notes to Trash", "Everything can be recovered from Trash later.", true)}
        </div>
      </Dialog>
    </motion.div>
  );
}

/** Memoised: WorkspacePage passes stable handlers and deferred notes, so typing in the editor does not re-render navigation. */
export default React.memo(Sidebar);
