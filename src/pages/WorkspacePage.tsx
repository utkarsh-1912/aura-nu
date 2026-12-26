import { apiFetch } from "../lib/apiClient";
import { useNoteSync } from "../hooks/useNoteSync";
import { useFlowTriggers } from "../features/flows/useFlowTriggers";
import React, { useState, useEffect, useRef, useMemo, Suspense, useDeferredValue } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { PageEmbedContext } from "../components/org/PageBar";
import Sidebar from "../components/Sidebar";
import NotesList from "../components/NotesList";
import EditorArea from "../components/EditorArea";
import TrashView from "../components/views/TrashView";
import ArchiveView from "../components/views/ArchiveView";
import { Avatar, Badge, Button, Dialog, EmptyState, IconButton, Sheet, Skeleton, ToastViewport } from "../ui";
import { Drawer, MobileTabBar, SwitchingOverlay, TopBar } from "../components/shell/Shell";
import {
  LazyAiPanel as AiPanel,
  LazyDashboard as Dashboard,
  LazySettingsModal as SettingsModal,
  LazyCommandPalette as CommandPalette,
  LazyImportPanel as ImportPanel,
  LazySketchDialog as SketchDialog,
  LazyBoardView as BoardView,
  LazyTableView as TableView,
  LazyCalendarView as CalendarView,
  OverlayFallback,
  PaneSkeleton,
  SidePanelSkeleton,
  prefetch,
  prefetchWhenIdle,
  type PanelId,
} from "../components/shell/lazyPanels";
import ShortcutSheet from "../components/shell/ShortcutSheet";
import FirstRunPanel from "../components/shell/FirstRunPanel";
import { describeSync, type SyncState } from "../components/shell/SyncStatus";
import { useStableHandlers } from "../components/shell/useStableHandlers";
import {
  PRIMARY_WORKSPACE_ID,
  createInitialWorkspace,
  createDefaultFolder,
  withoutSeedNotes,
  cleanSeedFolders,
  normalizeLegacyFolder,
} from "../components/shell/workspaceBootstrap";

import { useNoteIndexes } from "../features/indexes/useNoteIndexes";
import { useTitleRename } from "../features/indexes/useTitleRename";
import { loadSmartFolders, subscribeSmartFolders, saveSmartFolders, upsertSmartFolder, removeSmartFolder, SMART_PREFIX, type SmartFolder } from "../features/smartFolders/store";
import { useLaunchIntents } from "../features/pwa/useLaunchIntents";
import { applyShare, quickNoteTitle, type SharePayload } from "../features/pwa/shareTarget";
import { useDesktopBridge } from "../features/desktop/useDesktopBridge";
import { makeNote, DEFAULT_FOLDER_ID } from "../features/noteUtils";
import { dueReminders, firstName, isBoardScope, pushRecent, resolveRecent, RECENT_STORE_LIMIT } from "../features/board/boardModel";
import { VIEW_KINDS, ViewSwitcher, type ViewKind } from "../features/views";
import NotificationsSheet from "../features/board/NotificationsSheet";
// App pages shown inside the workspace shell (/w/:wsId/inbox etc.), so the sidebar stays.
const InboxPage = React.lazy(() => import("./InboxPage"));
const MeetingsPage = React.lazy(() => import("./MeetingsPage"));
const GraphPage = React.lazy(() => import("./GraphPage"));
const IntegrationsPage = React.lazy(() => import("./IntegrationsPage"));
const APP_PAGES = ["inbox", "meetings", "graph", "integrations"] as const;
type AppPage = (typeof APP_PAGES)[number];

const MeetingRecorder = React.lazy(() => import("../features/meetings/MeetingRecorder").then((m) => ({ default: m.MeetingRecorder })));
const MeetingNoteView = React.lazy(() => import("../features/meetings/MeetingNoteView").then((m) => ({ default: m.MeetingNoteView })));
import { createIntegrationsApi } from "../features/integrations/api";
import { useCalendarFeedSync } from "../features/integrations/calendarFeed";
import { auth } from "../firebase";
import type { MenuEntry } from "../ui";
import type { ImportPlan } from "../features/import/plan";
import type { EditorExtras } from "../components/EditorArea";
import { Note, Settings, Reminder, Activity, Workspace, WorkspaceType, Folder } from "../types";
import { DEFAULT_SETTINGS } from "../data";
import {
  Plus,
  ArrowLeft,
  Mic,
  PenTool,
  Keyboard,
  Upload,
  Star,
  Share2,
  Globe,
  FileEdit,
  FileText,
  Settings as SettingsIcon,
  Home,
  Menu,
  Search,
  ChevronLeft,
  LayoutDashboard,
} from "lucide-react";

/** Floating panel chrome on the canvas (desktop + tablet). */
const PANEL = "min-h-0 overflow-hidden rounded-2xl border border-line bg-panel shadow-panel";

interface WorkspacePageProps {
  userEmail: string;
  theme: "light" | "dark" | "system";
  setTheme: (theme: "light" | "dark" | "system") => void;
  activeTheme: "light" | "dark";
  onSignOut: () => void;
}

export default function WorkspacePage({
  userEmail,
  theme,
  setTheme,
  activeTheme,
  onSignOut,
}: WorkspacePageProps) {
  const { wsId } = useParams<{ wsId: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const activeWorkspaceId = wsId || PRIMARY_WORKSPACE_ID;

  // Responsive breakpoints detection
  const [isMobile, setIsMobile] = useState(false);
  const [isTablet, setIsTablet] = useState(false);

  // Multi-Workspace State Engine
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [lastOpenedNotes, setLastOpenedNotes] = useState<Record<string, string | null>>({});
  const [lastOpenedFolders, setLastOpenedFolders] = useState<Record<string, string>>({});
  const [isTransitioning, setIsTransitioning] = useState<boolean>(false);

  const [notes, setNotes] = useState<Note[]>([]);
  const [notesHydratedFor, setNotesHydratedFor] = useState<string | null>(null);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);

  // Home view: board (cards), table, calendar, or list (notes list + editor), remembered per user.
  const boardViewKey = `aura-board-view-${userEmail}`;
  const readBoardView = (): ViewKind => {
    try {
      const v = localStorage.getItem(boardViewKey);
      return (VIEW_KINDS as readonly string[]).includes(v ?? "") ? (v as ViewKind) : "board";
    } catch { return "board"; }
  };
  const [viewMode, setViewModeState] = useState<ViewKind>(readBoardView);
  useEffect(() => { setViewModeState(readBoardView()); }, [userEmail]); // eslint-disable-line react-hooks/exhaustive-deps
  const setViewMode = (v: ViewKind) => {
    setViewModeState(v);
    try { localStorage.setItem(boardViewKey, v); } catch { /* storage unavailable */ }
  };
  // Table and calendar replace the board as the landing pane; only "list" uses the classic list + editor.
  const boardActive = viewMode !== "list";

  // Derived state from URL path
  const { activeFolder, activeNoteId } = useMemo(() => {
    const path = location.pathname;
    const parts = path.split("/").filter(Boolean); // e.g. ["w", "wsId", "note", "noteId"]
    
    let folder = "Dashboard";
    let noteId: string | null = null;
    
    // Parse query parameter to preserve sidebar folder context
    const searchParams = new URLSearchParams(location.search);
    const fId = searchParams.get("f_id") || searchParams.get("folder");
    
    if (parts.length >= 3) {
      const type = parts[2]; // e.g. "dashboard", "trash", "archive", "folder", "note", "all", "pin"
      const val = parts[3];  // e.g. folderId or noteId
      
      if (type === "dashboard") {
        folder = "Dashboard";
      } else if (type === "trash") {
        folder = "Trash";
      } else if (type === "archive") {
        folder = "Archive";
      } else if (type === "all") {
        folder = "All Notes";
      } else if (type === "pin" || type === "pinned") {
        folder = "Pinned";
      } else if (type === "draft" || type === "drafts") {
        folder = "Drafts";
      } else if (type === "published") {
        folder = "Published";
      } else if (type === "favorites" || type === "favorite") {
        folder = "Favorites";
      } else if (type === "shared") {
        folder = "Shared";
      } else if (type === "folder" && val) {
        folder = val;
      } else if (type === "note" && val) {
        noteId = val;
        
        if (fId) {
          if (fId === "all") folder = "All Notes";
          else if (fId === "pin" || fId === "pinned") folder = "Pinned";
          else if (fId === "draft" || fId === "drafts") folder = "Drafts";
          else if (fId === "published") folder = "Published";
          else if (fId === "favorites") folder = "Favorites";
          else if (fId === "shared") folder = "Shared";
          else if (fId === "trash") folder = "Trash";
          else if (fId === "archive") folder = "Archive";
          else folder = fId;
        } else {
          // Derive folder from the active note
          const note = notes.find(n => n.id === val);
          if (note) {
            folder = note.folder;
          }
        }
      }
    }
    return { activeFolder: folder, activeNoteId: noteId };
  }, [location.pathname, location.search, notes]);

  const setActiveFolder = (folderId: string) => {
    // Centralized first note lookup inside the selected folder
    const filteredNotes = notes.filter((note) => {
      if (note.workspaceId !== activeWorkspaceId) return false;
      if (folderId === "All Notes") return !note.isTrashed && !note.isArchived;
      if (folderId === "Pinned") return note.isPinned && !note.isTrashed && !note.isArchived;
      if (folderId === "Drafts") return (note.status === "Draft" || note.tags.includes("Draft")) && !note.isTrashed && !note.isArchived;
      if (folderId === "Published") return (note.status === "Published" || note.tags.includes("Published")) && !note.isTrashed && !note.isArchived;
      if (folderId === "Favorites") return note.isFavorite && !note.isTrashed && !note.isArchived;
      if (folderId === "Shared") return note.isShared && !note.isTrashed && !note.isArchived;
      if (folderId === "Archive") return note.isArchived;
      if (folderId === "Trash") return note.isTrashed;
      return note.folder === folderId && !note.isTrashed && !note.isArchived;
    });

    // In board view a folder opens as a board of cards instead of jumping into its first note.
    const firstNoteId = (isMobile || filteredNotes.length === 0 || (boardActive && isBoardScope(folderId))) ? null : filteredNotes[0].id;
    const folderParam = folderId === "All Notes" ? "all" :
                        folderId === "Pinned" ? "pin" :
                        folderId === "Drafts" ? "draft" :
                        folderId === "Published" ? "published" :
                        folderId === "Favorites" ? "favorites" :
                        folderId === "Shared" ? "shared" :
                        folderId === "Trash" ? "trash" :
                        folderId === "Archive" ? "archive" : folderId;

    if (folderId === "Dashboard") {
      navigate(`/w/${activeWorkspaceId}/dashboard`);
    } else if (folderId === "Trash") {
      if (firstNoteId) {
        navigate(`/w/${activeWorkspaceId}/note/${firstNoteId}?f_id=trash`);
      } else {
        navigate(`/w/${activeWorkspaceId}/trash`);
      }
    } else if (folderId === "Archive") {
      if (firstNoteId) {
        navigate(`/w/${activeWorkspaceId}/note/${firstNoteId}?f_id=archive`);
      } else {
        navigate(`/w/${activeWorkspaceId}/archive`);
      }
    } else {
      if (firstNoteId) {
        navigate(`/w/${activeWorkspaceId}/note/${firstNoteId}?f_id=${folderParam}`);
      } else {
        if (folderParam === "all") navigate(`/w/${activeWorkspaceId}/all`);
        else if (folderParam === "pin") navigate(`/w/${activeWorkspaceId}/pin`);
        else if (folderParam === "draft") navigate(`/w/${activeWorkspaceId}/draft`);
        else if (folderParam === "published") navigate(`/w/${activeWorkspaceId}/published`);
        else if (folderParam === "favorites") navigate(`/w/${activeWorkspaceId}/favorites`);
        else if (folderParam === "shared") navigate(`/w/${activeWorkspaceId}/shared`);
        else navigate(`/w/${activeWorkspaceId}/folder/${folderId}`);
      }
    }
  };

  const setActiveNoteId = (noteId: string | null) => {
    if (noteId === null) {
      if (activeFolder && activeFolder !== "Dashboard") {
        if (["Trash", "Archive"].includes(activeFolder)) {
          navigate(`/w/${activeWorkspaceId}/${activeFolder.toLowerCase()}`);
        } else if (activeFolder === "All Notes") {
          navigate(`/w/${activeWorkspaceId}/all`);
        } else if (activeFolder === "Pinned") {
          navigate(`/w/${activeWorkspaceId}/pin`);
        } else if (activeFolder === "Drafts") {
          navigate(`/w/${activeWorkspaceId}/draft`);
        } else if (activeFolder === "Published") {
          navigate(`/w/${activeWorkspaceId}/published`);
        } else if (activeFolder === "Favorites") {
          navigate(`/w/${activeWorkspaceId}/favorites`);
        } else if (activeFolder === "Shared") {
          navigate(`/w/${activeWorkspaceId}/shared`);
        } else {
          navigate(`/w/${activeWorkspaceId}/folder/${activeFolder}`);
        }
      } else {
        navigate(`/w/${activeWorkspaceId}/dashboard`);
      }
    } else {
      const folderParam = activeFolder === "All Notes" ? "all" :
                          activeFolder === "Pinned" ? "pin" :
                          activeFolder === "Drafts" ? "draft" :
                          activeFolder === "Published" ? "published" :
                          activeFolder === "Favorites" ? "favorites" :
                          activeFolder === "Shared" ? "shared" :
                          activeFolder === "Trash" ? "trash" :
                          activeFolder === "Archive" ? "archive" : activeFolder;
      navigate(`/w/${activeWorkspaceId}/note/${noteId}?f_id=${folderParam}`);
    }
  };

  // Save active workspace ID on change
  useEffect(() => {
    localStorage.setItem(`aura-active-workspace-id-${userEmail}`, activeWorkspaceId);
  }, [activeWorkspaceId, userEmail]);

  // Reminders and Activities
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [activities, setActivities] = useState<Activity[]>([]);

  // Settings
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);

  // Layout states
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [isAiPanelOpen, setIsAiPanelOpen] = useState(false);
  const [notesListWidth, setNotesListWidth] = useState(360);
  const isDraggingNotesList = useRef(false);
  const mainPanelRef = useRef<HTMLDivElement>(null);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);

  // Mobile Bottom Navigation tab selector: "home" | "notes" | "ai" | "settings"
  const [mobileTab, setMobileTab] = useState<"home" | "notes" | "ai" | "settings">("home");

  // Mobile FAB state
  const [isFabOpen, setIsFabOpen] = useState(false);

  // Voice recording browser speech states
  const [showVoiceRecorder, setShowVoiceRecorder] = useState(false);
  const [voiceTimer, setVoiceTimer] = useState(0); // Not using timer for active speech, but can keep for tracking active seconds
  const [voiceStatus, setVoiceStatus] = useState<"recording" | "transcribing" | "success" | "idle">("idle");
  const [transcribedText, setTranscribedText] = useState("");
  // Voice memo is offered only where the browser has real speech recognition (no simulated fallback).
  const isSpeechSupported = useMemo(
    () => typeof window !== "undefined" && !!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition),
    [],
  );
  const recognitionRef = useRef<any>(null);

  // Sketch capture (InkCanvas), import dialog, shortcut sheet; lazy panels mount on first open.
  const [showDrawingPad, setShowDrawingPad] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isShortcutsOpen, setIsShortcutsOpen] = useState(false);
  const [mounted, setMounted] = useState<Partial<Record<PanelId, boolean>>>({});
  useEffect(() => {
    const open: Partial<Record<PanelId, boolean>> = { settings: isSettingsOpen, palette: isCommandPaletteOpen, ink: showDrawingPad };
    setMounted((m) => {
      const next = { ...m };
      let changed = false;
      for (const [k, v] of Object.entries(open)) if (v && !m[k as PanelId]) { next[k as PanelId] = true; changed = true; }
      return changed ? next : m;
    });
  }, [isSettingsOpen, isCommandPaletteOpen, showDrawingPad]);

  // Toast System
  const [toasts, setToasts] = useState<{ id: string; text: string; type: "success" | "info" | "error" }[]>([]);
  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    return () => {
      toastTimersRef.current.forEach((timer) => clearTimeout(timer));
      toastTimersRef.current.clear();
    };
  }, []);

  const addToast = (text: string, type: "success" | "info" | "error" = "info") => {
    const id = crypto.randomUUID();
    setToasts((prev) => [...prev, { id, text, type }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
    toastTimersRef.current.add(timer);
  };

  // Helper to log user timeline activity
  const addActivity = (text: string, type: Activity["type"]) => {
    const newAct: Activity = {
      id: crypto.randomUUID(),
      workspaceId: activeWorkspaceId,
      text,
      timestamp: new Date().toISOString(),
      type,
    };
    setActivities((prev) => [newAct, ...prev].slice(0, 15));
  };

  const resizeRafId = useRef<number | null>(null);
  const latestMouseXRef = useRef<number>(0);

  const handleNotesListResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingNotesList.current = true;
    document.body.style.cursor = "col-resize";
    document.body.classList.add("select-none");
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingNotesList.current) return;
      latestMouseXRef.current = e.clientX;

      if (resizeRafId.current === null) {
        resizeRafId.current = requestAnimationFrame(() => {
          resizeRafId.current = null;
          // The notes list starts at the main panel's left edge (panels float with gaps on the canvas).
          const panelLeft = mainPanelRef.current?.getBoundingClientRect().left ?? (isSidebarCollapsed ? 56 : 260);
          let width = latestMouseXRef.current - panelLeft;
          
          if (width < 240) width = 240;
          if (width > 480) width = 480;
          
          setNotesListWidth(width);
        });
      }
    };

    const handleMouseUp = () => {
      if (isDraggingNotesList.current) {
        isDraggingNotesList.current = false;
        document.body.style.cursor = "";
        document.body.classList.remove("select-none");
      }
      if (resizeRafId.current !== null) {
        cancelAnimationFrame(resizeRafId.current);
        resizeRafId.current = null;
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
      if (resizeRafId.current !== null) {
        cancelAnimationFrame(resizeRafId.current);
        resizeRafId.current = null;
      }
    };
  }, [isSidebarCollapsed]);

  // Breakpoint tracking
  useEffect(() => {
    const updateBreakpoints = () => {
      setIsMobile(window.innerWidth < 768);
      setIsTablet(window.innerWidth >= 768 && window.innerWidth < 1024);
    };

    updateBreakpoints();

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const handleResize = () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        updateBreakpoints();
      }, 150);
    };

    window.addEventListener("resize", handleResize);
    return () => {
      if (resizeTimer) clearTimeout(resizeTimer);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  // Keyboard Shortcuts Listener (attached once; always runs the latest closure via a ref)
  const shortcutHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const listener = (e: KeyboardEvent) => shortcutHandlerRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  {
    shortcutHandlerRef.current = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      const isPaletteKey = (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k";
      const isShortcutSheetKey = (e.metaKey || e.ctrlKey) && e.key === "/";
      if (isPaletteKey) prefetch.palette();
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable
      ) {
        if (isPaletteKey) {
          e.preventDefault();
          setIsCommandPaletteOpen(prev => !prev);
        }
        if (isShortcutSheetKey) {
          e.preventDefault();
          setIsShortcutsOpen(prev => !prev);
        }
        return;
      }

      if (isPaletteKey) {
        e.preventDefault();
        setIsCommandPaletteOpen(prev => !prev);
      }

      if (isShortcutSheetKey || (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey)) {
        e.preventDefault();
        setIsShortcutsOpen(prev => !prev);
      }

      if (e.altKey && e.key.toLowerCase() === "n") {
        e.preventDefault();
        handleNewNote();
      }

      if (e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        prefetch.settings();
        setIsSettingsOpen(prev => !prev);
      }

      if (e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setIsFocusMode(prev => !prev);
        addToast("Toggled Focus Mode", "info");
      }

      if (activeNoteId) {
        const currentActiveNote = notes.find(n => n.id === activeNoteId);
        if (currentActiveNote) {
          if (e.altKey && e.key.toLowerCase() === "d") {
            e.preventDefault();
            handleDuplicateNote(activeNoteId);
          }

          if (e.altKey && e.key.toLowerCase() === "a") {
            e.preventDefault();
            handleToggleArchiveNote(activeNoteId);
          }

          if (e.altKey && e.key.toLowerCase() === "t") {
            e.preventDefault();
            handleDeleteNote(activeNoteId);
          }

          if (e.altKey && e.key.toLowerCase() === "l") {
            e.preventDefault();
            handleToggleLockNote(activeNoteId);
          }

          if (e.altKey && e.key.toLowerCase() === "p") {
            e.preventDefault();
            const nextStatus: Note["status"] = currentActiveNote.status === "Published" ? "Draft" : "Published";
            const updated = notes.map(n => n.id === activeNoteId ? { ...n, status: nextStatus, updatedAt: new Date().toISOString() } : n);
            handleUpdateNotesAndSync(updated);
            addToast(`Note status set to ${nextStatus}`, "success");
          }
        }
      }
    };
  }

  // Initial State Loading & Resilient Dual Sync Client-Server Sync
  useEffect(() => {
    // Reset tags on load
    setActiveTag(null);

    // Workspaces: stored list, or exactly one workspace built from the onboarding answers.
    let localWorkspaces: Workspace[] = [];
    const wsStr = localStorage.getItem(`aura-workspaces-${userEmail}`);
    if (wsStr) {
      try {
        const parsed = JSON.parse(wsStr);
        if (Array.isArray(parsed)) localWorkspaces = parsed;
      } catch (e) {
        console.error(e);
      }
    }
    if (localWorkspaces.length === 0) {
      localWorkspaces = [createInitialWorkspace(userEmail)];
      localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(localWorkspaces));
    }
    setWorkspaces(localWorkspaces);

    const savedActiveWs = localStorage.getItem(`aura-active-workspace-id-${userEmail}`);
    const knownIds = new Set(localWorkspaces.map((w) => w.id));
    if (!wsId || !knownIds.has(wsId)) {
      const target = savedActiveWs && knownIds.has(savedActiveWs) ? savedActiveWs : localWorkspaces[0].id;
      if (target !== wsId) navigate(`/w/${target}/dashboard`, { replace: true });
    }

    // Load local backup state
    const localNotes = localStorage.getItem(`aura-notes-backup-${userEmail}`);
    const localReminders = localStorage.getItem(`aura-reminders-${userEmail}`);
    const localActivities = localStorage.getItem(`aura-activities-${userEmail}`);
    const localSettings = localStorage.getItem(`aura-settings-${userEmail}`);
    const localFolders = localStorage.getItem(`aura-folders-backup-${userEmail}`);

    let loadedNotes: Note[] = [];
    if (localNotes) {
      try {
        const parsed = JSON.parse(localNotes) as Note[];
        // Untouched sample notes from earlier builds are dropped; edited ones are the user's and stay.
        loadedNotes = withoutSeedNotes(parsed).map(n => ({
          ...n,
          workspaceId: n.workspaceId || localWorkspaces[0].id,
          folder: normalizeLegacyFolder(n.folder),
        }));
      } catch (e) {
        console.error("Local notes corrupted:", e);
      }
    }

    let loadedFolders: Folder[] = [];
    if (localFolders) {
      try {
        loadedFolders = JSON.parse(localFolders) as Folder[];
      } catch (e) {
        console.error("Local folders corrupted:", e);
      }
    }
    loadedFolders = cleanSeedFolders(loadedFolders, loadedNotes);
    if (loadedFolders.length === 0) {
      loadedFolders = [createDefaultFolder(localWorkspaces[0].id)];
    }
    setFolders(loadedFolders);
    localStorage.setItem(`aura-folders-backup-${userEmail}`, JSON.stringify(loadedFolders));
    fetchFoldersFromServer();

    setNotes(loadedNotes);
    setNotesHydratedFor(userEmail); // same batch as setNotes: sync may start once this render commits
    localStorage.setItem(`aura-notes-backup-${userEmail}`, JSON.stringify(loadedNotes));

    if (localReminders) {
      try {
        setReminders(JSON.parse(localReminders));
      } catch {
        setReminders([]);
      }
    } else {
      setReminders([]);
    }

    if (localActivities) {
      try {
        setActivities(JSON.parse(localActivities));
      } catch {
        setActivities([]);
      }
    } else {
      setActivities([]);
    }

    if (localSettings) {
      try {
        const parsed = JSON.parse(localSettings);
        setSettings(parsed);
        setTheme(parsed.theme || "light");
      } catch (e) {
        console.error(e);
      }
    }

    fetchNotesFromServer();
  }, [userEmail]);

  // Online / Offline synchronization mechanism
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      addToast("Back online. Syncing changes.", "success");
      fetchNotesFromServer();
      fetchFoldersFromServer();
    };
    const handleOffline = () => {
      setIsOnline(false);
      addToast("You are offline. Changes are saved on this device.", "info");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [userEmail]);

  // Welcome Note Auto-Select Effect
  useEffect(() => {
    // Only auto-select when we have notes, we are not on mobile, and we are not in Dashboard or other non-note views
    if (isMobile || notes.length === 0 || activeNoteId !== null || activeFolder === "Dashboard") return;
    if (boardActive && isBoardScope(activeFolder)) return; // the board is the landing view

    // Filter notes matching the current folder context and current workspace
    const filteredNotes = notes.filter((note) => {
      if (note.workspaceId !== activeWorkspaceId) return false;
      if (activeFolder === "All Notes") return !note.isTrashed && !note.isArchived;
      if (activeFolder === "Pinned") return note.isPinned && !note.isTrashed && !note.isArchived;
      if (activeFolder === "Drafts") return (note.status === "Draft" || note.tags.includes("Draft")) && !note.isTrashed && !note.isArchived;
      if (activeFolder === "Published") return (note.status === "Published" || note.tags.includes("Published")) && !note.isTrashed && !note.isArchived;
      if (activeFolder === "Favorites") return note.isFavorite && !note.isTrashed && !note.isArchived;
      if (activeFolder === "Shared") return note.isShared && !note.isTrashed && !note.isArchived;
      if (activeFolder === "Archive") return note.isArchived;
      if (activeFolder === "Trash") return note.isTrashed;
      return note.folder === activeFolder && !note.isTrashed && !note.isArchived;
    });

    if (filteredNotes.length > 0) {
      const folderParam = activeFolder === "All Notes" ? "all" :
                          activeFolder === "Pinned" ? "pin" :
                          activeFolder === "Drafts" ? "draft" :
                          activeFolder === "Published" ? "published" :
                          activeFolder === "Favorites" ? "favorites" :
                          activeFolder === "Shared" ? "shared" :
                          activeFolder === "Trash" ? "trash" :
                          activeFolder === "Archive" ? "archive" : activeFolder;
      navigate(`/w/${activeWorkspaceId}/note/${filteredNotes[0].id}?f_id=${folderParam}`, { replace: true });
    }
  }, [notes, activeFolder, activeNoteId, activeWorkspaceId, navigate, boardActive]);

  // Notes sync: per-note v2 API with conflict-safe merging (see src/core/syncEngine.ts).
  // Changes to `notes` are detected by diffing, so every mutation site is covered.
  const noteSync = useNoteSync<Note>({
    userEmail,
    enabled: notesHydratedFor === userEmail,
    notes,
    setNotes,
    onToast: addToast,
  });

  // Warm the chunks users open next once the workspace is interactive.
  useEffect(() => {
    if (notesHydratedFor !== userEmail) return;
    prefetchWhenIdle(["board", "palette", "dashboard", "settings"]);
  }, [notesHydratedFor, userEmail]);

  // Keep the offline cache equal to the in-memory list, including notes merged in by sync.
  useEffect(() => {
    if (notesHydratedFor !== userEmail) return;
    const t = setTimeout(() => {
      try {
        localStorage.setItem(`aura-notes-backup-${userEmail}`, JSON.stringify(notes));
      } catch (err) {
        console.warn("Could not update offline notes cache:", err);
      }
    }, 400);
    return () => clearTimeout(t);
  }, [notes, notesHydratedFor, userEmail]);

  const fetchNotesFromServer = async () => {
    await noteSync.syncNow();
  };

  // Kept so existing call sites compile; the sync hook now pushes changes itself.
  const syncNotesToServer = (_notesToSync: Note[]) => {
    void noteSync.syncNow();
  };

  // The sync hook diffs `notes` and schedules its own upload, and the offline cache is written by the
  // debounced effect above, so a mutation is just a state update (no per-keystroke JSON.stringify).
  const handleUpdateNotesAndSync = (newNotes: Note[]) => {
    setNotes(newNotes);
  };

  // Flush the offline cache synchronously when the page is hidden or closed (debounce may be pending).
  const notesForFlushRef = useRef(notes);
  notesForFlushRef.current = notes;
  useEffect(() => {
    const flush = () => {
      if (notesHydratedFor !== userEmail) return;
      try {
        localStorage.setItem(`aura-notes-backup-${userEmail}`, JSON.stringify(notesForFlushRef.current));
      } catch { /* quota: IndexedDB sync storage still has the changes */ }
    };
    const onVis = () => { if (document.visibilityState === "hidden") flush(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [notesHydratedFor, userEmail]);

  // Sample notes that come back from the server (accounts created by older builds) are removed once,
  // after the first completed sync; the removal is pushed like any other delete.
  const seedPurgeDoneRef = useRef<string | null>(null);
  useEffect(() => {
    if (notesHydratedFor !== userEmail || noteSync.status !== "idle" || seedPurgeDoneRef.current === userEmail) return;
    seedPurgeDoneRef.current = userEmail;
    setNotes((cur) => withoutSeedNotes(cur));
  }, [noteSync.status, notesHydratedFor, userEmail]);

  // Workflow triggers (note.created/updated/tagged, schedules): enabled flows run while the app is open.
  const flowTriggers = useFlowTriggers({
    userEmail,
    notes,
    updateNotes: handleUpdateNotesAndSync,
    enabled: notesHydratedFor === userEmail,
  });
  // Publishes reminders to the private ICS feed, only once the user has connected a calendar feed.
  const integrationsApi = useMemo(() => createIntegrationsApi(apiFetch), []);
  useCalendarFeedSync({ api: integrationsApi, userEmail, reminders, enabled: !!userEmail && notesHydratedFor === userEmail });

  const [foldersFetchedFor, setFoldersFetchedFor] = useState<string | null>(null);
  const fetchFoldersFromServer = async () => {
    try {
      const response = await apiFetch("/api/folders", {
        headers: {
          "X-User-Email": userEmail
        }
      });
      const data = await response.json();
      if (response.ok && data.folders) {
        const serverFolders = data.folders;
        const lastSync = Number(localStorage.getItem(`aura-last-sync-folders-${userEmail}`) || "0");
        const now = Date.now();

        setFolders((currentLocalFolders) => {
          if (currentLocalFolders.length === 0) {
            localStorage.setItem(`aura-folders-backup-${userEmail}`, JSON.stringify(serverFolders));
            localStorage.setItem(`aura-last-sync-folders-${userEmail}`, String(now));
            return serverFolders;
          }

          // A folder missing on the server is kept when it was never synced, when it is the default folder, or when a
          // note still points at it. Without this, a reply that races an earlier save (two loads in a row) drops
          // folders the user just made and leaves notes pointing at nothing.
          const usedFolderIds = new Set(notesForFlushRef.current.map((n) => n.folder));
          const localOnlyOrNewer: Folder[] = [];
          currentLocalFolders.forEach((lFolder) => {
            const sFolder = serverFolders.find((f: Folder) => f.id === lFolder.id);
            if (!sFolder && (lastSync === 0 || lFolder.id === DEFAULT_FOLDER_ID || usedFolderIds.has(lFolder.id))) {
              localOnlyOrNewer.push(lFolder);
            }
          });

          const finalMap = new Map<string, Folder>();
          serverFolders.forEach((sFolder: Folder) => finalMap.set(sFolder.id, sFolder));
          localOnlyOrNewer.forEach((lFolder) => finalMap.set(lFolder.id, lFolder));

          const finalList = Array.from(finalMap.values());
          localStorage.setItem(`aura-folders-backup-${userEmail}`, JSON.stringify(finalList));
          localStorage.setItem(`aura-last-sync-folders-${userEmail}`, String(now));

          if (localOnlyOrNewer.length > 0) {
            syncFoldersToServer(finalList);
          }

          return finalList;
        });
      }
    } catch (err) {
      console.warn("Express server folders fallback:", err);
    } finally {
      setFoldersFetchedFor(userEmail);
    }
  };

  const syncFoldersToServer = async (foldersToSync: Folder[]) => {
    try {
      await apiFetch("/api/folders", {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          "X-User-Email": userEmail
        },
        body: JSON.stringify({ folders: foldersToSync }),
      });
    } catch (err) {
      console.warn("Unable to sync folders to server:", err);
    }
  };

  const handleUpdateFoldersAndSync = (newFolders: Folder[]) => {
    setFolders(newFolders);
    localStorage.setItem(`aura-folders-backup-${userEmail}`, JSON.stringify(newFolders));
    syncFoldersToServer(newFolders);
  };

  // Notes default to the General folder; if it is missing (e.g. lost by an older client), recreate it once folders have
  // loaded from the server, so notes never show a raw folder id.
  useEffect(() => {
    if (foldersFetchedFor !== userEmail || notesHydratedFor !== userEmail) return;
    if (folders.some((f) => f.id === DEFAULT_FOLDER_ID)) return;
    if (!notes.some((n) => n.folder === DEFAULT_FOLDER_ID && !n.isTrashed)) return;
    const owner = notes.find((n) => n.folder === DEFAULT_FOLDER_ID)?.workspaceId || activeWorkspaceId;
    handleUpdateFoldersAndSync([...folders, createDefaultFolder(owner)]);
  }, [foldersFetchedFor, notesHydratedFor, folders, notes, userEmail, activeWorkspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleNewFolder = (name: string, parentId?: string, color?: string, icon?: string): string => {
    const newId = `folder-${Date.now()}`;
    const newFolder: Folder = {
      id: newId,
      workspaceId: activeWorkspaceId,
      name: name || "Untitled Folder",
      parentId,
      color: color || "#3b82f6",
      icon: icon || "📁",
      isExpanded: true
    };
    const updated = [...folders, newFolder];
    handleUpdateFoldersAndSync(updated);
    addToast(`Folder "${newFolder.name}" created`, "success");
    return newId;
  };

  const handleRenameFolder = (id: string, newName: string) => {
    const updated = folders.map(f => f.id === id ? { ...f, name: newName } : f);
    handleUpdateFoldersAndSync(updated);
    addToast("Folder renamed", "success");
  };

  const handleDeleteFolder = (id: string, mode: "uncategorize" | "move" | "trash", targetFolderId?: string) => {
    const getDescendants = (folderId: string): string[] => {
      const direct = folders.filter(f => f.parentId === folderId).map(f => f.id);
      return [...direct, ...direct.flatMap(getDescendants)];
    };
    const targetIds = [id, ...getDescendants(id)];

    const updatedFolders = folders.filter(f => !targetIds.includes(f.id));
    handleUpdateFoldersAndSync(updatedFolders);

    const updatedNotes = notes.map(note => {
      if (note.workspaceId === activeWorkspaceId && targetIds.includes(note.folder)) {
        if (mode === "trash") {
          return { ...note, isTrashed: true, updatedAt: new Date().toISOString() };
        } else if (mode === "move" && targetFolderId) {
          return { ...note, folder: targetFolderId, updatedAt: new Date().toISOString() };
        } else {
          return { ...note, folder: "f-general", updatedAt: new Date().toISOString() };
        }
      }
      return note;
    });
    handleUpdateNotesAndSync(updatedNotes);
    addToast("Folder deleted successfully", "error");
  };

  const handleMoveFolder = (folderId: string, parentId: string | undefined) => {
    const getDescendants = (fid: string): string[] => {
      const direct = folders.filter(f => f.parentId === fid).map(f => f.id);
      return [...direct, ...direct.flatMap(getDescendants)];
    };
    if (folderId === parentId || (parentId && getDescendants(folderId).includes(parentId))) {
      addToast("Invalid move: Cannot move a folder inside itself or its descendants", "error");
      return;
    }

    const updated = folders.map(f => f.id === folderId ? { ...f, parentId } : f);
    handleUpdateFoldersAndSync(updated);
    addToast("Folder structure updated", "success");
  };

  const handleUpdateFolderExpanded = (id: string, isExpanded: boolean) => {
    const updated = folders.map(f => f.id === id ? { ...f, isExpanded } : f);
    handleUpdateFoldersAndSync(updated);
  };

  const handleMoveNotesToFolder = (noteIds: string[], folderId: string) => {
    const updated = notes.map(n => noteIds.includes(n.id) ? { ...n, folder: folderId, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(`Moved ${noteIds.length} ${noteIds.length === 1 ? "note" : "notes"} successfully`, "success");
  };

  const handleBulkDeleteNotes = (noteIds: string[]) => {
    const updated = notes.map(n => noteIds.includes(n.id) ? { ...n, isTrashed: true, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    if (noteIds.includes(activeNoteId || "")) {
      setActiveNoteId(null);
    }
    addToast(`Moved ${noteIds.length} notes to trash`, "error");
  };

  const handleBulkArchiveNotes = (noteIds: string[], archive: boolean) => {
    const updated = notes.map(n => noteIds.includes(n.id) ? { ...n, isArchived: archive, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    if (archive && noteIds.includes(activeNoteId || "")) {
      setActiveNoteId(null);
    }
    addToast(`${archive ? "Archived" : "Restored"} ${noteIds.length} notes`, "success");
  };

  const handleBulkFavoriteNotes = (noteIds: string[], favorite: boolean) => {
    const updated = notes.map(n => noteIds.includes(n.id) ? { ...n, isFavorite: favorite, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(`${favorite ? "Favorited" : "Unfavorited"} ${noteIds.length} notes`, "success");
  };

  const handleSelectWorkspace = (id: string) => {
    if (id === activeWorkspaceId) return;

    setLastOpenedNotes(prev => ({ ...prev, [activeWorkspaceId]: activeNoteId }));
    setLastOpenedFolders(prev => ({ ...prev, [activeWorkspaceId]: activeFolder }));

    // Switching is a local route change; no artificial delay or overlay.
    {
      localStorage.setItem(`aura-active-workspace-id-${userEmail}`, id);

      const nextNoteId = isMobile ? null : (lastOpenedNotes[id] || null);
      const nextFolder = lastOpenedFolders[id] || "Dashboard";

      // Verify custom folder exists in the target workspace, else default to Dashboard
      let resolvedFolder = nextFolder;
      const standardFolders = ["Dashboard", "All Notes", "Pinned", "Drafts", "Published", "Favorites", "Shared", "Archive", "Trash"];
      if (!standardFolders.includes(resolvedFolder)) {
        const folderExists = folders.some(f => f.id === resolvedFolder && f.workspaceId === id);
        if (!folderExists) {
          resolvedFolder = "Dashboard";
        }
      }

      const existsInNext = notes.some(n => n.id === nextNoteId && n.workspaceId === id);
      const targetNoteId = existsInNext ? nextNoteId : null;

      // Navigate to target path
      if (targetNoteId) {
        const folderParam = resolvedFolder === "All Notes" ? "all" :
                            resolvedFolder === "Pinned" ? "pin" :
                            resolvedFolder === "Drafts" ? "draft" :
                            resolvedFolder === "Published" ? "published" :
                            resolvedFolder === "Favorites" ? "favorites" :
                            resolvedFolder === "Shared" ? "shared" :
                            resolvedFolder === "Trash" ? "trash" :
                            resolvedFolder === "Archive" ? "archive" : resolvedFolder;
        navigate(`/w/${id}/note/${targetNoteId}?f_id=${folderParam}`);
      } else {
        if (["Dashboard", "Trash", "Archive"].includes(resolvedFolder)) {
          navigate(`/w/${id}/${resolvedFolder.toLowerCase()}`);
        } else if (resolvedFolder === "All Notes") {
          navigate(`/w/${id}/all`);
        } else if (resolvedFolder === "Pinned") {
          navigate(`/w/${id}/pin`);
        } else if (resolvedFolder === "Drafts") {
          navigate(`/w/${id}/draft`);
        } else if (resolvedFolder === "Published") {
          navigate(`/w/${id}/published`);
        } else if (resolvedFolder === "Favorites") {
          navigate(`/w/${id}/favorites`);
        } else if (resolvedFolder === "Shared") {
          navigate(`/w/${id}/shared`);
        } else {
          navigate(`/w/${id}/folder/${resolvedFolder}`);
        }
      }

      setActiveTag(null);

      const targetWorkspace = workspaces.find(w => w.id === id);

      addToast(`Switched to ${targetWorkspace?.name || "workspace"}`, "info");
    }
  };

  const handleCreateWorkspace = (name: string, type: WorkspaceType, icon: string) => {
    const newId = `ws-${Date.now()}`;
    const newWorkspace: Workspace = {
      id: newId,
      name,
      type,
      icon,
      role: "Owner",
      isPinned: false,
      isFavorite: false,
      storageUsage: 0,
      storageQuota: 5 * 1024 * 1024,
      settings: { ...DEFAULT_SETTINGS, theme: "light" },
      members: [
        { id: `m-${Date.now()}`, name: (userEmail && typeof userEmail === "string" && userEmail.includes("@")) ? userEmail.split("@")[0] : "user", email: userEmail, role: "Owner", joinedAt: new Date().toISOString().split("T")[0], avatarUrl: `https://api.dicebear.com/7.x/avataaars/svg?seed=${name}` }
      ],
      templates: [],
      integrations: [],
      sharedLinks: [],
      invitations: [],
      auditLogs: [
        { id: `aud-${Date.now()}`, userId: "current-user", userEmail, action: "Created Workspace Node", timestamp: new Date().toISOString(), ipAddress: "127.0.0.1" }
      ],
      departments: [],
      aiHistory: []
    };

    const updated = [...workspaces, newWorkspace];
    setWorkspaces(updated);
    localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(updated));
    addToast(`Workspace "${name}" provisioned`, "success");
    handleSelectWorkspace(newId);
  };

  const handleDeleteWorkspace = (id: string) => {
    if (workspaces.length <= 1) {
      addToast("Cannot delete the last workspace", "error");
      return;
    }
    const targetWorkspace = workspaces.find((w) => w.id === id);
    if (!targetWorkspace) return;

    const updated = workspaces.filter((w) => w.id !== id);
    setWorkspaces(updated);
    localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(updated));

    // Also delete notes and folders belonging to this workspace
    const updatedNotes = notes.filter((n) => n.workspaceId !== id);
    setNotes(updatedNotes);

    const updatedFolders = folders.filter((f) => f.workspaceId !== id);
    setFolders(updatedFolders);

    addToast(`Workspace "${targetWorkspace.name}" deleted`, "success");

    // Select the first remaining workspace
    handleSelectWorkspace(updated[0].id);
  };

  const handleUpdateWorkspace = (updatedWorkspace: Workspace) => {
    const updated = workspaces.map(w => w.id === updatedWorkspace.id ? updatedWorkspace : w);
    setWorkspaces(updated);
    localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(updated));
  };

  const handleTogglePinWorkspace = (id: string) => {
    const updated = workspaces.map(w => w.id === id ? { ...w, isPinned: !w.isPinned } : w);
    setWorkspaces(updated);
    localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(updated));
  };

  const handleToggleFavoriteWorkspace = (id: string) => {
    const updated = workspaces.map(w => w.id === id ? { ...w, isFavorite: !w.isFavorite } : w);
    setWorkspaces(updated);
    localStorage.setItem(`aura-workspaces-${userEmail}`, JSON.stringify(updated));
  };

  const handleCopyNote = (noteId: string, targetWsId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;

    const copiedNote: Note = {
      ...note,
      id: `note-copy-${Date.now()}`,
      workspaceId: targetWsId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isPinned: false,
      isFavorite: false,
      title: `${note.title} (Copy)`
    };

    const updated = [copiedNote, ...notes];
    handleUpdateNotesAndSync(updated);
    const targetName = workspaces.find(w => w.id === targetWsId)?.name || targetWsId;
    addToast(`Copied Note to ${targetName}`, "success");
  };

  const handleMoveNote = (noteId: string, targetWsId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;

    const updated = notes.map(n => n.id === noteId ? { ...n, workspaceId: targetWsId, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    const targetName = workspaces.find(w => w.id === targetWsId)?.name || targetWsId;
    addToast(`Moved Note to ${targetName}`, "success");
    if (activeNoteId === noteId) {
      setActiveNoteId(null);
    }
  };

  const handleDuplicateNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;

    const duplicated: Note = {
      ...note,
      id: `note-dup-${Date.now()}`,
      title: `${note.title} (Copy)`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      isPinned: false,
      isFavorite: false
    };

    const updated = [duplicated, ...notes];
    handleUpdateNotesAndSync(updated);
    addToast(`Duplicated note "${note.title}"`, "success");
  };

  const handleDeleteNote = (noteId: string) => {
    const noteToDelete = notes.find(n => n.id === noteId);
    if (noteToDelete?.isTrashed) {
      addToast(`"${noteToDelete.title || "Untitled Note"}" is already in Trash. Use Delete permanently to remove it.`, "info");
      return;
    }
    const updated = notes.map(n => n.id === noteId ? { ...n, isTrashed: true, status: "Archived" as any, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(noteToDelete ? `"${noteToDelete.title}" moved to trash` : "Note trashed", "error");
    if (activeNoteId === noteId) {
      setActiveNoteId(null);
    }
  };

  const handleRestoreNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const updated = notes.map(n => n.id === noteId ? { ...n, isTrashed: false, isArchived: false, status: n.status || "Draft", updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(`"${note.title}" restored successfully`, "success");
  };

  const handleDeletePermanently = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const updated = notes.filter(n => n.id !== noteId);
    handleUpdateNotesAndSync(updated);
    addToast(`"${note.title}" deleted permanently`, "error");
    if (activeNoteId === noteId) {
      setActiveNoteId(null);
    }
  };

  const handleEmptyTrash = () => {
    const updated = notes.filter(n => !(n.workspaceId === activeWorkspaceId && n.isTrashed));
    handleUpdateNotesAndSync(updated);
    addToast("Trash emptied completely", "success");
    setActiveNoteId(null);
  };

  const handleBulkDeletePermanently = (noteIds: string[]) => {
    const updated = notes.filter(n => !noteIds.includes(n.id));
    handleUpdateNotesAndSync(updated);
    addToast(`${noteIds.length} notes permanently deleted`, "error");
    if (noteIds.includes(activeNoteId || "")) {
      setActiveNoteId(null);
    }
  };

  const handleBulkRestoreNotes = (noteIds: string[]) => {
    const updated = notes.map(n =>
      noteIds.includes(n.id)
        ? {
            ...n,
            isTrashed: false,
            isArchived: false,
            status: n.status === "Archived" ? ("Draft" as any) : n.status || "Draft",
            updatedAt: new Date().toISOString(),
          }
        : n
    );
    handleUpdateNotesAndSync(updated);
    addToast(`${noteIds.length} notes restored successfully`, "success");
  };

  const handleToggleArchiveNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const nextArchived = !note.isArchived;
    const updated = notes.map(n => n.id === noteId ? { ...n, isArchived: nextArchived, status: (nextArchived ? "Archived" : (n.status === "Archived" ? "Draft" : n.status || "Draft")) as Note["status"], updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(nextArchived ? `"${note.title}" archived` : `"${note.title}" restored from archive`, "success");
    if (nextArchived && activeNoteId === noteId) {
      setActiveNoteId(null);
    }
  };

  const handleToggleLockNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const nextLocked = !note.isLocked;
    const updated = notes.map(n => n.id === noteId ? { ...n, isLocked: nextLocked, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(nextLocked ? `"${note.title}" locked. Read-only enabled.` : `"${note.title}" unlocked for editing`, "info");
  };

  const handleToggleShareNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const nextShared = !note.isShared;
    const updated = notes.map(n => n.id === noteId ? { ...n, isShared: nextShared, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(nextShared ? `"${note.title}" shared. Public link active.` : `"${note.title}" sharing disabled`, "success");
  };

  const handleToggleFavoriteNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const nextFavorite = !note.isFavorite;
    const updated = notes.map(n => n.id === noteId ? { ...n, isFavorite: nextFavorite, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(nextFavorite ? `"${note.title}" added to favorites` : `"${note.title}" removed from favorites`, "success");
  };

  const handleTogglePinNote = (noteId: string) => {
    const note = notes.find(n => n.id === noteId);
    if (!note) return;
    const nextPinned = !note.isPinned;
    const updated = notes.map(n => n.id === noteId ? { ...n, isPinned: nextPinned, updatedAt: new Date().toISOString() } : n);
    handleUpdateNotesAndSync(updated);
    addToast(nextPinned ? `"${note.title}" pinned` : `"${note.title}" unpinned`, "success");
  };

  // ---- Board helpers ----
  const folderParamOf = (f: string) =>
    f === "All Notes" ? "all" : f === "Pinned" ? "pin" : f === "Drafts" ? "draft" : f === "Published" ? "published" :
    f === "Favorites" ? "favorites" : f === "Shared" ? "shared" : f === "Trash" ? "trash" : f === "Archive" ? "archive" : f;
  /** Opens a note while keeping `scope` as the place "Back" returns to. */
  const openNoteInScope = (noteId: string, scope: string, wsId: string = activeWorkspaceId) => {
    navigate(`/w/${wsId}/note/${noteId}?f_id=${encodeURIComponent(folderParamOf(scope))}`);
    if (isMobile) setMobileTab("notes");
  };
  /** Blank note in a folder, opened in the editor; the board scope stays the "Back" target. */
  const createNoteInFolder = (folderId: string, scope: string = activeFolder) => {
    const id = `note-${Date.now()}`;
    const now = new Date().toISOString();
    const newNote: Note = {
      id, workspaceId: activeWorkspaceId, title: "", content: "", tags: ["Draft"], isPinned: false, isShared: false,
      isFavorite: false, folder: folderId, createdAt: now, updatedAt: now, wordCount: 0, readingTime: 0, versionHistory: [],
    };
    handleUpdateNotesAndSync([newNote, ...notes]);
    setActiveTag(null);
    setIsFabOpen(false);
    openNoteInScope(id, isBoardScope(scope) ? scope : folderId);
    addToast("Note created", "success");
    addActivity("Created a new note", "create");
    return id;
  };

  const handleNewNote = () => {
    if (boardActive && !isMobile) {
      const folderId = activeFolder && workspaceFolderIds.has(activeFolder) ? activeFolder : DEFAULT_FOLDER_ID;
      createNoteInFolder(folderId, activeFolder);
      return;
    }
    const newNoteId = `note-${Date.now()}`;
    const defaultFolder = activeFolder && 
      !["Dashboard", "All Notes", "Pinned", "Drafts", "Published", "Favorites", "Shared", "Archive", "Trash"].includes(activeFolder)
        ? activeFolder
        : "f-general";

    const newNote: Note = {
      id: newNoteId,
      workspaceId: activeWorkspaceId,
      title: "",
      content: "",
      tags: ["Draft"],
      isPinned: false,
      isShared: false,
      isFavorite: false,
      folder: defaultFolder,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      wordCount: 0,
      readingTime: 0,
      versionHistory: []
    };

    const updatedNotes = [newNote, ...notes];
    handleUpdateNotesAndSync(updatedNotes);
    setActiveNoteId(newNoteId);
    setActiveFolder(defaultFolder);
    setActiveTag(null);
    setIsFabOpen(false);
    addToast("Note created", "success");
    addActivity("Created a new note", "create");
    
    if (isMobile) {
      setMobileTab("notes");
    }
  };

  useEffect(() => {
    const handlePreselectFolder = (e: Event) => {
      const folderId = (e as CustomEvent).detail;
      if (folderId) {
        setNotes((currentNotes) => {
          if (currentNotes.length === 0) return currentNotes;
          const updated = currentNotes.map((n, idx) => idx === 0 ? { ...n, folder: folderId } : n);
          return updated;
        });
      }
    };
    const handleSaveFoldersDirect = (e: Event) => {
      const updated = (e as CustomEvent).detail;
      if (updated) {
        handleUpdateFoldersAndSync(updated);
      }
    };
    window.addEventListener("aura-preselect-note-folder", handlePreselectFolder);
    window.addEventListener("aura-save-folders-direct", handleSaveFoldersDirect);
    return () => {
      window.removeEventListener("aura-preselect-note-folder", handlePreselectFolder);
      window.removeEventListener("aura-save-folders-direct", handleSaveFoldersDirect);
    };
  }, [notes, folders]);

  const handleNewNoteWithContent = (title: string, content: string, folder: string, tags: string[]) => {
    const newNoteId = `note-${Date.now()}`;
    const newNote: Note = {
      id: newNoteId,
      workspaceId: activeWorkspaceId,
      title,
      content,
      tags,
      isPinned: false,
      isShared: false,
      isFavorite: false,
      folder,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      wordCount: content.trim().split(/\s+/).filter(Boolean).length,
      readingTime: Math.max(1, Math.ceil(content.trim().split(/\s+/).filter(Boolean).length / 200)),
      versionHistory: []
    };

    const updatedNotes = [newNote, ...notes];
    handleUpdateNotesAndSync(updatedNotes);
    if (boardActive && !isMobile) {
      setActiveTag(null);
      openNoteInScope(newNoteId, "All Notes");
      addToast(`Created "${title}"`, "success");
      addActivity(`Created note: ${title}`, "create");
      return newNoteId;
    }
    setActiveNoteId(newNoteId);
    setActiveFolder("All Notes");
    setActiveTag(null);
    addToast(`Created "${title}"`, "success");
    addActivity(`Created note: ${title}`, "create");

    if (isMobile) {
      setMobileTab("notes");
    }
    return newNoteId;
  };

  // Meeting capture: record (consent first), then review the transcript and generated note.
  const [meetingPanel, setMeetingPanel] = useState<null | { mode: "record" } | { mode: "view"; id: string }>(null);

  const handleUpdateActiveNote = (updatedNote: Note) => {
    const updated = notes.map((n) => (n.id === updatedNote.id ? updatedNote : n));
    handleUpdateNotesAndSync(updated);
  };

  const handleDeleteActiveNote = () => {
    if (!activeNoteId) return;
    const noteToDelete = notes.find((n) => n.id === activeNoteId);
    const updated = notes.filter((n) => n.id !== activeNoteId);
    
    handleUpdateNotesAndSync(updated);
    setActiveNoteId(null);
    addToast(noteToDelete ? `"${noteToDelete.title}" moved to trash` : "Note deleted", "error");
    addActivity(noteToDelete ? `Trashed note: ${noteToDelete.title}` : "Deleted a note", "trash");
  };

  const deferredRecentSource = useDeferredValue(notes);
  const allWorkspaceNotes = useMemo(() => {
    return notes.filter((n) => n.workspaceId === activeWorkspaceId);
  }, [notes, activeWorkspaceId]);

  const workspaceNotes = useMemo(() => {
    return allWorkspaceNotes.filter((n) => !n.isTrashed && !n.isArchived);
  }, [allWorkspaceNotes]);

  const activeNote = useMemo(() => {
    const found = notes.find((n) => n.id === activeNoteId);
    return (found && found.workspaceId === activeWorkspaceId) ? found : null;
  }, [notes, activeNoteId, activeWorkspaceId]);

  // ---- Indexes (backlinks, search), smart folders, link rename, launch intents, desktop bridge ----
  const indexes = useNoteIndexes(notes, activeWorkspaceId, notesHydratedFor === userEmail);
  const [smartFolders, setSmartFolders] = useState<SmartFolder[]>([]);
  useEffect(() => {
    setSmartFolders(loadSmartFolders(userEmail));
    // Smart folders synced from the account (or edited in another tab) appear without a reload.
    return subscribeSmartFolders(userEmail, setSmartFolders);
  }, [userEmail]);
  const handleSaveSmartFolder = (sf: SmartFolder) => {
    setSmartFolders((cur) => { const next = upsertSmartFolder(cur, sf); saveSmartFolders(userEmail, next); return next; });
  };
  const handleDeleteSmartFolder = (id: string) => {
    setSmartFolders((cur) => { const next = removeSmartFolder(cur, id); saveSmartFolders(userEmail, next); return next; });
    if (activeFolder === SMART_PREFIX + id) setActiveFolder("All Notes");
  };

  useTitleRename({
    activeNote,
    notes,
    indexes,
    applyNotes: handleUpdateNotesAndSync,
    onRewritten: (n, t) => addToast(`Updated ${n} note${n === 1 ? "" : "s"} linking to "${t}"`, "info"),
  });

  const openNoteById = (id: string) => {
    setActiveNoteId(id);
    if (isMobile) setMobileTab("notes");
  };
  /** Create-on-click for unresolved [[links]]. */
  const createNoteWithTitle = (title: string): string | undefined => {
    const t = title.trim();
    if (!t) return undefined;
    const id = `note-${Date.now()}`;
    const folder = activeNote?.folder || DEFAULT_FOLDER_ID;
    handleUpdateNotesAndSync([makeNote({ id, workspaceId: activeWorkspaceId, title: t, content: "", folder, tags: [] }), ...notes]);
    addToast(`Created "${t}"`, "success");
    return id;
  };
  const handleImportPlan = (plan: ImportPlan) => {
    if (plan.newFolders.length) handleUpdateFoldersAndSync([...folders, ...plan.newFolders]);
    handleUpdateNotesAndSync([...plan.notes, ...notes]);
    addToast(`Imported ${plan.notes.length} note${plan.notes.length === 1 ? "" : "s"}`, "success");
  };
  const newLocalId = () => `note-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  useLaunchIntents({
    ready: notesHydratedFor === userEmail,
    onNewNote: () => handleNewNote(),
    onQuickNote: () => {
      const id = newLocalId();
      handleUpdateNotesAndSync([makeNote({ id, workspaceId: activeWorkspaceId, title: quickNoteTitle(), content: "", folder: DEFAULT_FOLDER_ID, tags: ["Quick"] }), ...notes]);
      openNoteById(id);
    },
    onShare: (p: SharePayload) => {
      const r = applyShare(notes, p, { workspaceId: activeWorkspaceId, folder: DEFAULT_FOLDER_ID, newId: newLocalId });
      handleUpdateNotesAndSync(r.notes);
      openNoteById(r.noteId);
      addToast(r.skipped.length ? `Shared content saved. ${r.skipped[0]}` : "Shared content saved as a new note", r.skipped.length ? "info" : "success");
    },
  });
  useDesktopBridge({
    ready: notesHydratedFor === userEmail,
    workspaceId: activeWorkspaceId,
    notes,
    folders,
    applyNotes: handleUpdateNotesAndSync,
    applyFolders: handleUpdateFoldersAndSync,
    onQuickNote: (q) => {
      const id = newLocalId();
      handleUpdateNotesAndSync([makeNote({ id, workspaceId: activeWorkspaceId, title: q.title, content: q.content, folder: DEFAULT_FOLDER_ID, tags: ["Quick"], createdAt: q.createdAt, updatedAt: q.createdAt }), ...notes]);
      addToast("Quick note saved", "success");
    },
    onError: (m) => addToast(m, "error"),
  });
  const workspaceNotesForEditor = useMemo(() => notes.filter((n) => n.workspaceId === activeWorkspaceId), [notes, activeWorkspaceId]);
  const deferredEditorNotes = useDeferredValue(workspaceNotesForEditor);

  const prevActiveNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prevId = prevActiveNoteIdRef.current;
    if (prevId && prevId !== activeNoteId) {
      const prevNote = notes.find(n => n.id === prevId);
      if (prevNote && !prevNote.title.trim()) {
        const updated = notes.map(n => n.id === prevId ? { ...n, title: "Untitled Note", updatedAt: new Date().toISOString() } : n);
        handleUpdateNotesAndSync(updated);
      }
    }
    prevActiveNoteIdRef.current = activeNoteId;
  }, [activeNoteId, notes]);

  useEffect(() => {
    const handleBeforeUnload = () => {
      if (activeNoteId) {
        setNotes(prevNotes => {
          const activeNote = prevNotes.find(n => n.id === activeNoteId);
          if (activeNote && !activeNote.title.trim()) {
            const updated = prevNotes.map(n => n.id === activeNoteId ? { ...n, title: "Untitled Note", updatedAt: new Date().toISOString() } : n);
            localStorage.setItem(`aura-notes-backup-${userEmail}`, JSON.stringify(updated));
            return updated;
          }
          return prevNotes;
        });
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [activeNoteId]);

  const workspaceFolders = useMemo(() => {
    return folders.filter(f => f.workspaceId === activeWorkspaceId);
  }, [folders, activeWorkspaceId]);
  const workspaceFolderIds = useMemo(() => new Set(workspaceFolders.map((f) => f.id)), [workspaceFolders]);

  // ---- Recent notes (aura-recent-notes-<email>), most recent first ----
  const recentKey = `aura-recent-notes-${userEmail}`;
  const [recentIds, setRecentIds] = useState<string[]>([]);
  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(recentKey) || "[]");
      setRecentIds(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : []);
    } catch { setRecentIds([]); }
  }, [recentKey]);
  useEffect(() => {
    if (!activeNoteId || !notes.some((n) => n.id === activeNoteId)) return;
    setRecentIds((cur) => {
      const next = pushRecent(cur, activeNoteId, RECENT_STORE_LIMIT);
      if (next !== cur) { try { localStorage.setItem(recentKey, JSON.stringify(next)); } catch { /* storage full */ } }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeNoteId, recentKey, notes.length]);
  const recentNotes = useMemo(() => resolveRecent(recentIds, deferredRecentSource, activeWorkspaceId, 8), [recentIds, deferredRecentSource, activeWorkspaceId]);

  // ---- Notifications: real due / overdue reminders ----
  const [minuteTick, setMinuteTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setMinuteTick(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const dueReminderList = useMemo(() => dueReminders(reminders, minuteTick), [reminders, minuteTick]);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const workspaceNameById = useMemo(() => Object.fromEntries(workspaces.map((w) => [w.id, w.name])), [workspaces]);

  // ---- AI hand-off from the board omnibox ----
  const [aiPrompt, setAiPrompt] = useState<{ text: string; nonce: number } | undefined>(undefined);
  const askAi = (text: string) => {
    const t = text.trim();
    if (t) setAiPrompt({ text: t, nonce: Date.now() });
    if (isMobile) setMobileTab("ai");
    else setIsAiPanelOpen(true);
  };

  // ---- Legacy overview dashboard, reachable from the board's more menu ----
  const [homeOverview, setHomeOverview] = useState(false);
  useEffect(() => { setHomeOverview(false); }, [location.pathname]);
  const greetingName = useMemo(() => firstName(auth?.currentUser?.displayName, userEmail), [userEmail]);

  // Keyed on the joined tag set so the array keeps its identity while only note bodies change.
  const tagsKey = useMemo(
    () => Array.from(new Set(workspaceNotes.flatMap((n) => n.tags || []).filter(Boolean))).join("\u0000"),
    [workspaceNotes],
  );
  const tagsList = useMemo(() => (tagsKey ? tagsKey.split("\u0000") : []), [tagsKey]);

  const workspaceReminders = useMemo(() => {
    return reminders.filter((r) => r.workspaceId === activeWorkspaceId);
  }, [reminders, activeWorkspaceId]);

  const workspaceActivities = useMemo(() => {
    return activities.filter((a) => a.workspaceId === activeWorkspaceId);
  }, [activities, activeWorkspaceId]);

  const handleAddReminder = (text: string, date: string) => {
    const newRem: Reminder = {
      id: `rem-${Date.now()}`,
      workspaceId: activeWorkspaceId,
      text,
      date,
      completed: false,
    };
    const updated = [...reminders, newRem];
    setReminders(updated);
    localStorage.setItem(`aura-reminders-${userEmail}`, JSON.stringify(updated));
    addToast("Reminder added", "success");
  };

  const handleToggleReminder = (id: string) => {
    const updated = reminders.map((r) => (r.id === id ? { ...r, completed: !r.completed } : r));
    setReminders(updated);
    localStorage.setItem(`aura-reminders-${userEmail}`, JSON.stringify(updated));
    const isCompleted = updated.find((r) => r.id === id)?.completed;
    addToast(isCompleted ? "Task completed!" : "Task uncompleted", "info");
  };

  const handleDeleteReminder = (id: string) => {
    const updated = reminders.filter((r) => r.id !== id);
    setReminders(updated);
    localStorage.setItem(`aura-reminders-${userEmail}`, JSON.stringify(updated));
    addToast("Reminder cleared", "error");
  };

  useEffect(() => {
    let timerInterval: NodeJS.Timeout;
    if (!showVoiceRecorder) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (e) {}
      }
      setVoiceStatus("idle");
      return;
    }

    setTranscribedText("Requesting microphone permission...");
    setVoiceTimer(0);
    setVoiceStatus("recording");

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setTranscribedText("Speech recognition is not available in this browser.");
      return;
    }

    let rec: any;
    try {
      rec = new SpeechRecognition();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = "en-US";

      rec.onstart = () => {
        setTranscribedText("Listening... speak clearly into your mic.");
        timerInterval = setInterval(() => {
          setVoiceTimer((t) => t + 1);
        }, 1000);
      };

      rec.onresult = (event: any) => {
        let finalTranscript = "";
        let interimTranscript = "";
        for (let i = event.resultIndex; i < event.results.length; ++i) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscript += transcript;
          } else {
            interimTranscript += transcript;
          }
        }
        const combined = finalTranscript || interimTranscript;
        if (combined.trim()) {
          setTranscribedText(combined);
        }
      };

      rec.onerror = (err: any) => {
        console.error("Speech Recognition Error:", err);
        if (err.error === "not-allowed") {
          setTranscribedText("Microphone access denied. Please allow microphone permissions in your browser settings.");
        } else {
          setTranscribedText(`Error: ${err.error}. Check browser microphone setup.`);
        }
      };

      rec.onend = () => {
        // If ended but still showing voice recorder, restart or stay idle
      };

      rec.start();
      recognitionRef.current = rec;
    } catch (e) {
      console.error("Speech init failure:", e);
      setTranscribedText("Speech Recognition could not be initialized.");
    }

    return () => {
      clearInterval(timerInterval);
      if (rec) {
        try {
          rec.stop();
        } catch (e) {}
      }
    };
  }, [showVoiceRecorder]);

  const handleSaveSketch = (dataUrl: string) => {
    const block = `\n\n![Sketch](${dataUrl})\n`;
    if (activeNoteId && activeNote && !activeNote.isLocked) {
      handleUpdateActiveNote({ ...activeNote, content: `${activeNote.content || ""}${block}`, updatedAt: new Date().toISOString() });
      addToast("Sketch added to the note", "success");
    } else {
      handleNewNoteWithContent("Sketch", block.trimStart(), DEFAULT_FOLDER_ID, []);
    }
    setShowDrawingPad(false);
  };

  const handleSaveVoiceNote = () => {
    const text = transcribedText.trim();
    if (!text || text === "Requesting microphone permission..." || text.startsWith("Listening...") || text.startsWith("Speech recognition is not") || text.startsWith("Microphone access") || text.startsWith("Error:")) {
      addToast("Nothing has been transcribed yet", "error");
      return;
    }

    if (activeNoteId && activeNote) {
      const updatedContent = `${activeNote.content || ""}\n\n**Voice note** (${voiceTimer}s)\n> ${text}\n`;
      handleUpdateActiveNote({
        ...activeNote,
        content: updatedContent,
        updatedAt: new Date().toISOString()
      });
      addToast("Transcript added to the note", "success");
    } else {
      handleNewNoteWithContent(
        `Voice note ${new Date().toLocaleDateString()}`,
        `${text}\n`,
        DEFAULT_FOLDER_ID,
        []
      );
    }
    
    setShowVoiceRecorder(false);
    setVoiceTimer(0);
    setTranscribedText("");
  };

  // ---- Render isolation ----
  // Typing in the editor replaces `notes` on every keystroke. Navigation panes get stable handler
  // identities (useStableHandlers) and a deferred copy of the notes, so React renders the editor
  // first and refreshes the sidebar/list in an interruptible background pass. Both are React.memo.
  const h = useStableHandlers({
    setActiveFolder,
    setActiveTag: (t: string | null) => setActiveTag(t),
    onNewNote: () => handleNewNote(),
    setActiveNoteId,
    onOpenSettings: () => { prefetch.settings(); setIsSettingsOpen(true); },
    onOpenCommandPalette: () => { prefetch.palette(); setIsCommandPaletteOpen(true); },
    onOpenShortcuts: () => setIsShortcutsOpen(true),
    onPrefetch: (id: PanelId) => prefetch[id](),
    setActiveWorkspaceId: handleSelectWorkspace,
    onCreateWorkspace: handleCreateWorkspace,
    onDeleteWorkspace: handleDeleteWorkspace,
    onTogglePinWorkspace: handleTogglePinWorkspace,
    onToggleFavoriteWorkspace: handleToggleFavoriteWorkspace,
    onNewFolder: handleNewFolder,
    onRenameFolder: handleRenameFolder,
    onDeleteFolder: handleDeleteFolder,
    onMoveFolder: handleMoveFolder,
    onUpdateFolderExpanded: handleUpdateFolderExpanded,
    onMoveNotesToFolder: handleMoveNotesToFolder,
    onToggleFavoriteNote: handleToggleFavoriteNote,
    onToggleArchiveNote: handleToggleArchiveNote,
    onDeleteNote: handleDeleteNote,
    onRestoreNote: handleRestoreNote,
    onDeletePermanently: handleDeletePermanently,
    onSignOut: () => onSignOut(),
    onSaveSmartFolder: handleSaveSmartFolder,
    onDeleteSmartFolder: handleDeleteSmartFolder,
    onBulkDeleteNotes: handleBulkDeleteNotes,
    onBulkArchiveNotes: handleBulkArchiveNotes,
    onBulkFavoriteNotes: handleBulkFavoriteNotes,
    onBulkDeletePermanently: handleBulkDeletePermanently,
    onBulkRestoreNotes: handleBulkRestoreNotes,
    onEmptyTrash: handleEmptyTrash,
    onTogglePinNote: handleTogglePinNote,
    onRetrySync: () => { void fetchNotesFromServer(); void fetchFoldersFromServer(); },
    noop: () => {},
    onOpenNotifications: () => setIsNotificationsOpen(true),
    onBrowseAll: () => {
      setViewMode("board");
      navigate(`/w/${activeWorkspaceId}/all`);
      if (isMobile) setMobileTab("home");
    },
    onOpenNote: (id: string) => {
      const n = notes.find((x) => x.id === id);
      if (!n) return;
      openNoteInScope(id, n.folder || "All Notes", n.workspaceId || activeWorkspaceId);
    },
    onCreateDoc: (title: string, markdown: string) => {
      const id = newLocalId();
      const folder = workspaceFolderIds.has(activeFolder) ? activeFolder : activeNote?.folder && workspaceFolderIds.has(activeNote.folder) ? activeNote.folder : DEFAULT_FOLDER_ID;
      const t = title.trim() || "Untitled note";
      handleUpdateNotesAndSync([makeNote({ id, workspaceId: activeWorkspaceId, title: t, content: markdown, folder, tags: [] }), ...notes]);
      openNoteInScope(id, folder);
      addActivity(`Created note: ${t}`, "create"); // AiPanel shows its own toast
    },
    onAskAi: (text: string) => askAi(text),
  });
  const deferredWorkspaceNotes = useDeferredValue(allWorkspaceNotes);

  const syncState = useMemo<SyncState>(
    () => ({ status: noteSync.status, pending: noteSync.pending, online: isOnline, onRetry: h.onRetrySync, error: noteSync.error }),
    [noteSync.status, noteSync.pending, noteSync.error, isOnline, h],
  );

  const sidebarProps = {
    notes: deferredWorkspaceNotes,
    folders: workspaceFolders,
    tags: tagsList,
    activeFolder,
    setActiveFolder: h.setActiveFolder,
    activeTag,
    setActiveTag: h.setActiveTag,
    onNewNote: h.onNewNote,
    activeNoteId,
    setActiveNoteId: h.setActiveNoteId,
    onOpenSettings: h.onOpenSettings,
    onOpenCommandPalette: h.onOpenCommandPalette,
    onOpenShortcuts: h.onOpenShortcuts,
    onPrefetch: h.onPrefetch,
    theme: activeTheme,
    currentUserEmail: userEmail,
    workspaces,
    activeWorkspaceId,
    setActiveWorkspaceId: h.setActiveWorkspaceId,
    onCreateWorkspace: h.onCreateWorkspace,
    onDeleteWorkspace: h.onDeleteWorkspace,
    onTogglePinWorkspace: h.onTogglePinWorkspace,
    onToggleFavoriteWorkspace: h.onToggleFavoriteWorkspace,
    onNewFolder: h.onNewFolder,
    onRenameFolder: h.onRenameFolder,
    onDeleteFolder: h.onDeleteFolder,
    onMoveFolder: h.onMoveFolder,
    onUpdateFolderExpanded: h.onUpdateFolderExpanded,
    onMoveNotesToFolder: h.onMoveNotesToFolder,
    onToggleFavoriteNote: h.onToggleFavoriteNote,
    onToggleArchiveNote: h.onToggleArchiveNote,
    onDeleteNote: h.onDeleteNote,
    onSignOut: h.onSignOut,
    isOnline,
    syncState,
    smartFolders,
    onSaveSmartFolder: h.onSaveSmartFolder,
    onDeleteSmartFolder: h.onDeleteSmartFolder,
    recentNotes,
    notificationCount: dueReminderList.length,
    onOpenNotifications: h.onOpenNotifications,
    onBrowseAll: h.onBrowseAll,
    onOpenNote: h.onOpenNote,
  };

  const cancelVoiceNote = () => {
    setShowVoiceRecorder(false);
    setVoiceTimer(0);
    setTranscribedText("");
  };

  const hasAnyNotes = allWorkspaceNotes.length > 0;
  const showFirstRun = notesHydratedFor === userEmail && !hasAnyNotes;
  const activeWorkspaceName = workspaces.find((w) => w.id === activeWorkspaceId)?.name || "Workspace";
  const activeWorkspaceObj = workspaces.find((w) => w.id === activeWorkspaceId);
  const activeWorkspaceMeta = activeWorkspaceObj ? { id: activeWorkspaceObj.id, name: activeWorkspaceObj.name, role: activeWorkspaceObj.role } : undefined;
  const openImport = () => { prefetch.importer(); setIsImportOpen(true); };
  const firstRunEl = (
    <FirstRunPanel
      workspaceName={activeWorkspaceName}
      onCreateNote={handleNewNote}
      onImport={openImport}
      onInvite={() => navigate("/org/org-aura-main/admin?section=members&invite=1")}
      onPrefetchImport={prefetch.importer}
    />
  );

  const dashboardEl = (onPick: (id: string) => void) => showFirstRun ? firstRunEl : (
    <Suspense fallback={<PaneSkeleton label="Loading dashboard" />}>
    <Dashboard
      notes={workspaceNotes}
      setActiveNoteId={(id) => {
        const targetNote = workspaceNotes.find((n) => n.id === id);
        if (targetNote) {
          setActiveFolder(targetNote.folder || "All Notes");
        }
        onPick(id);
      }}
      onNewNoteWithContent={handleNewNoteWithContent}
      reminders={workspaceReminders}
      onAddReminder={handleAddReminder}
      onToggleReminder={handleToggleReminder}
      onDeleteReminder={handleDeleteReminder}
      activities={workspaceActivities}
      theme={activeTheme}
      workspaces={workspaces}
      activeWorkspaceId={activeWorkspaceId}
      onSelectWorkspace={handleSelectWorkspace}
      onUpdateWorkspace={handleUpdateWorkspace}
      onCopyNote={handleCopyNote}
      onMoveNote={handleMoveNote}
      onDuplicateNote={handleDuplicateNote}
      onDeleteNote={handleDeleteNote}
      currentUserEmail={userEmail}
      syncStatus={noteSync.status}
      pendingChanges={noteSync.pending}
      onOpenImport={openImport}
      onStartWorkflow={() => navigate("/org/org-aura-main/workflows")}
    />
    </Suspense>
  );

  const notesListEl = (width?: number) => (
    <NotesList
      indexes={indexes}
      smartFolders={smartFolders}
      activeWorkspaceId={activeWorkspaceId}
      notes={deferredWorkspaceNotes}
      folders={workspaceFolders}
      activeNoteId={activeNoteId}
      setActiveNoteId={h.setActiveNoteId}
      activeFolder={activeFolder}
      activeTag={activeTag}
      setActiveTag={h.setActiveTag}
      onNewNote={h.onNewNote}
      theme={activeTheme}
      onBulkMoveNotes={h.onMoveNotesToFolder}
      onBulkDeleteNotes={h.onBulkDeleteNotes}
      onBulkArchiveNotes={h.onBulkArchiveNotes}
      onBulkFavoriteNotes={h.onBulkFavoriteNotes}
      onBulkDeletePermanently={h.onBulkDeletePermanently}
      onBulkRestoreNotes={h.onBulkRestoreNotes}
      onEmptyTrash={h.onEmptyTrash}
      width={width}
      onTogglePinNote={h.onTogglePinNote}
      onToggleFavoriteNote={h.onToggleFavoriteNote}
      onDeleteNote={h.onDeleteNote}
      onRestoreNote={h.onRestoreNote}
      onDeletePermanently={h.onDeletePermanently}
      loading={notesHydratedFor !== userEmail}
    />
  );

  const editorEl = (onOpenAi: () => void) => (
    <EditorArea
      currentUserEmail={userEmail}
      note={activeNote}
      onUpdateNote={handleUpdateActiveNote}
      onOpenAiAssistant={onOpenAi}
      theme={activeTheme}
      isAiPanelOpen={isAiPanelOpen}
      onDeleteNote={handleDeleteNote}
      onDuplicateNote={handleDuplicateNote}
      onRestoreNote={handleRestoreNote}
      onDeletePermanently={handleDeletePermanently}
      onArchiveNote={handleToggleArchiveNote}
      workspaces={workspaces}
      activeWorkspaceId={activeWorkspaceId}
      onMoveNote={handleMoveNote}
      onCopyNote={handleCopyNote}
      folders={workspaceFolders}
      isFocusMode={isFocusMode}
      setIsFocusMode={setIsFocusMode}
      settings={settings}
      extras={{
        indexes,
        workspaceNotes: deferredEditorNotes,
        openNote: openNoteById,
        createNoteWithTitle,
        // Board home: one back button in the editor header (no separate bar). Phones always get one.
        onBack: isMobile || (boardActive && isBoardScope(activeFolder)) ? () => setActiveNoteId(null) : undefined,
        backLabel: boardActive && isBoardScope(activeFolder) ? (activeFolder === "Dashboard" ? "Board" : scopeTitleOf(activeFolder)) : undefined,
        syncState,
        onOpenSketch: () => { prefetch.ink(); setShowDrawingPad(true); },
      } satisfies EditorExtras}
    />
  );

  const aiPanelEl = (onClose: () => void, onSelectNote: (id: string) => void) => (
    <Suspense fallback={<SidePanelSkeleton />}>
    <AiPanel
      note={activeNote}
      onUpdateNote={handleUpdateActiveNote}
      onClose={onClose}
      theme={activeTheme}
      onAddToast={addToast}
      currentUserEmail={userEmail}
      notes={notes}
      folders={folders}
      reminders={reminders}
      activeWorkspaceId={activeWorkspaceId}
      onUpdateNotes={handleUpdateNotesAndSync}
      onUpdateFolders={handleUpdateFoldersAndSync}
      onUpdateReminders={(updated) => {
        setReminders(updated);
        localStorage.setItem(`aura-reminders-${userEmail}`, JSON.stringify(updated));
      }}
      onSelectNote={onSelectNote}
      onNavigateToAgentStudio={() => navigate("/org/org-aura-main/agents")}
      initialPrompt={aiPrompt}
      onCreateDoc={h.onCreateDoc}
    />
    </Suspense>
  );

  const scopeTitleOf = (scope: string) =>
    scope === "Dashboard" ? activeWorkspaceName : workspaceFolders.find((f) => f.id === scope)?.name || scope;
  const boardMoreItems = (scope: string): MenuEntry[] => [
    { id: "new", label: "New note", icon: <Plus size={14} />, onSelect: () => handleNewNote() },
    ...(scope === "Dashboard"
      ? [{ id: "overview", label: "Overview (reminders and activity)", icon: <LayoutDashboard size={14} />, onSelect: () => { prefetch.dashboard(); setHomeOverview(true); } }]
      : []),
    { id: "import", label: "Import notes", icon: <Upload size={14} />, onSelect: openImport },
    { id: "meeting", label: "Record meeting", icon: <Mic size={14} />, onSelect: () => setMeetingPanel({ mode: "record" }) },
    "separator",
    { id: "shortcuts", label: "Keyboard shortcuts", icon: <Keyboard size={14} />, onSelect: () => setIsShortcutsOpen(true) },
    { id: "settings", label: "Settings", icon: <SettingsIcon size={14} />, onSelect: () => { prefetch.settings(); setIsSettingsOpen(true); } },
  ];
  const viewSwitcher = <ViewSwitcher value={viewMode} onChange={setViewMode} compact={isMobile} />;
  const patchNote = (id: string, patch: Partial<Note>) =>
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: new Date().toISOString() } : n)));
  const moveCalendarItem = (item: { kind: "reminder" | "note"; id: string }, newDate: string) => {
    if (item.kind !== "reminder") return;
    const updated = reminders.map((r) => (r.id === item.id ? { ...r, date: newDate } : r));
    setReminders(updated);
    try { localStorage.setItem(`aura-reminders-${userEmail}`, JSON.stringify(updated)); } catch { /* storage unavailable */ }
  };
  const altViewEl = (scope: string) => (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-panel">
      <header className="flex h-12 shrink-0 items-center gap-2 px-5">
        <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold text-fg">{scopeTitleOf(scope) || activeWorkspaceName}</h1>
        {viewSwitcher}
      </header>
      <div className="min-h-0 flex-1 overflow-hidden px-3 pb-3">
        <Suspense fallback={<PaneSkeleton label="Loading view" />}>
          {viewMode === "table" ? (
            <TableView
              notes={deferredWorkspaceNotes.filter((n) => !n.isTrashed)}
              folders={workspaceFolders}
              loading={notesHydratedFor !== userEmail}
              onOpenNote={(id) => openNoteInScope(id, scope)}
              onUpdateNote={(id, p) => patchNote(id, p)}
            />
          ) : (
            <CalendarView
              notes={deferredWorkspaceNotes.filter((n) => !n.isTrashed)}
              reminders={reminders.filter((r) => r.workspaceId === activeWorkspaceId)}
              loading={notesHydratedFor !== userEmail}
              onOpenNote={(id) => openNoteInScope(id, scope)}
              onMoveItem={moveCalendarItem}
            />
          )}
        </Suspense>
      </div>
    </div>
  );
  const boardEl = (scope: string) => viewMode === "table" || viewMode === "calendar" ? altViewEl(scope) : (
    <Suspense fallback={<PaneSkeleton label="Loading board" />}>
      <BoardView
        workspaceId={activeWorkspaceId}
        workspaceName={activeWorkspaceName}
        scope={scope}
        scopeTitle={scopeTitleOf(scope)}
        notes={deferredWorkspaceNotes}
        folders={workspaceFolders}
        indexes={indexes}
        greetingName={greetingName}
        loading={notesHydratedFor !== userEmail}
        view={viewMode === "list" ? "list" : "board"}
        onChangeView={setViewMode}
        viewToggle={viewSwitcher}
        // Board level: invite teammates (notes are shared one by one from the note's Share button).
        onShare={() => navigate("/org/org-aura-main/admin?section=members&invite=1")}
        shareLabel="Invite"
        moreItems={boardMoreItems(scope)}
        onNewNote={(folderId) => createNoteInFolder(folderId, scope)}
        onAskAi={askAi}
        onOpenNote={(id) => openNoteInScope(id, scope)}
        onTogglePin={handleTogglePinNote}
        onToggleFavorite={handleToggleFavoriteNote}
        onDuplicate={handleDuplicateNote}
        onArchive={handleToggleArchiveNote}
        onTrash={handleDeleteNote}
        onMoveToFolder={(id, folderId) => handleMoveNotesToFolder([id], folderId)}
        defaultFolderId={workspaceFolderIds.has(DEFAULT_FOLDER_ID) ? DEFAULT_FOLDER_ID : workspaceFolders[0]?.id || DEFAULT_FOLDER_ID}
      />
    </Suspense>
  );
  /** Thin bar above a pane that leads back to the board. */
  const backBar = (label: string, onBack: () => void) => (
    <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
      <Button variant="ghost" size="sm" leadingIcon={<ChevronLeft size={14} />} onClick={onBack}>
        {label}
      </Button>
    </div>
  );

  const emptyPaneMeta: Record<string, { icon: React.ReactNode; title: string; description: string }> = {
    Favorites: { icon: <Star size={18} />, title: "Favorite notes", description: "Select one of your favorite notes to start editing." },
    Shared: { icon: <Share2 size={18} />, title: "Shared notes", description: "Select a shared note to view or copy the link." },
    Drafts: { icon: <FileEdit size={18} />, title: "Draft notes", description: "Select a draft note to continue writing." },
    Published: { icon: <Globe size={18} />, title: "Published notes", description: "Select a published note to manage publication or edit content." },
  };
  const emptyMeta = emptyPaneMeta[activeFolder] ?? {
    icon: <FileText size={18} />,
    title: folders.find((f) => f.id === activeFolder)?.name || activeFolder,
    description: "Select a note from the list to view and edit its contents, or create a new note.",
  };

  // ---- Layout flags (desktop/tablet) ----
  const scopeIsBoard = boardActive && isBoardScope(activeFolder);
  const showDashboard = activeFolder === "Dashboard" && (boardActive ? homeOverview && activeNoteId === null : true);
  const showBoard = !showDashboard && scopeIsBoard && activeNoteId === null;
  const appPage: AppPage | null = (() => {
    const seg = location.pathname.split("/").filter(Boolean)[2];
    return (APP_PAGES as readonly string[]).includes(seg ?? "") ? (seg as AppPage) : null;
  })();
  const showNotesList = !isFocusMode && !showDashboard && !scopeIsBoard && !appPage;
  const appPageEl = appPage && (
    <PageEmbedContext.Provider value>
      <div className="h-full min-h-0 overflow-y-auto bg-surface [&>div]:!h-full [&>div]:!min-h-full">
        <Suspense fallback={<PaneSkeleton label={`Loading ${appPage}`} />}>
          {appPage === "inbox" ? <InboxPage userEmail={userEmail} />
            : appPage === "meetings" ? <MeetingsPage userEmail={userEmail} />
            : appPage === "graph" ? <GraphPage />
            : <IntegrationsPage />}
        </Suspense>
      </div>
    </PageEmbedContext.Provider>
  );
  const showAiPanel = isAiPanelOpen && !isFocusMode && !showDashboard;

  const mobileTitle =
    mobileTab === "home" ? "Home" : mobileTab === "notes" ? (activeNoteId ? "Note" : "Notes") : mobileTab === "ai" ? "AI co-pilot" : "More";

  return (
    <div
      id="aura-app-wrapper"
      className="flex h-dvh w-full overflow-hidden bg-surface font-sans text-fg"
    >
      <ToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />

      {isMobile ? (
        /* PHONE: single pane + bottom tab bar */
        <div id="mobile-viewport" className="flex h-full w-full min-w-0 flex-col overflow-hidden">
          <TopBar
            title={mobileTitle}
            leading={
              mobileTab === "notes" && activeNoteId ? (
                <IconButton label="Back to notes" size="lg" onClick={() => setActiveNoteId(null)}>
                  <ArrowLeft size={18} />
                </IconButton>
              ) : (
                <IconButton label="Open sidebar" size="lg" onClick={() => setIsMobileSidebarOpen(true)}>
                  <Menu size={18} />
                </IconButton>
              )
            }
            trailing={
              !activeNoteId && (
                <IconButton label="Search workspace" size="lg" onClick={() => setIsCommandPaletteOpen(true)}>
                  <Search size={18} />
                </IconButton>
              )
            }
          />

          <div className="relative min-h-0 w-full flex-1 overflow-hidden">
            <Drawer open={isMobileSidebarOpen} onClose={() => setIsMobileSidebarOpen(false)} label="Sidebar">
              <Sidebar
                {...sidebarProps}
                onMobileClose={() => setIsMobileSidebarOpen(false)}
                isSidebarCollapsed={false}
                setIsSidebarCollapsed={() => {}}
              />
            </Drawer>

            {isTransitioning && <SwitchingOverlay label="Switching workspace..." />}

            {appPageEl && <div className="min-h-0 flex-1">{appPageEl}</div>}

            {!appPageEl && mobileTab === "home" &&
              (boardActive
                ? boardEl(isBoardScope(activeFolder) && activeNoteId === null ? activeFolder : "Dashboard")
                : dashboardEl((id) => {
                    setActiveNoteId(id);
                    setMobileTab("notes");
                  }))}

            {!appPageEl && mobileTab === "notes" &&
              (activeNoteId === null ? notesListEl() : editorEl(() => setMobileTab("ai")))}

            {!appPageEl && mobileTab === "ai" &&
              aiPanelEl(
                () => setMobileTab("notes"),
                (noteId) => {
                  setActiveNoteId(noteId);
                  setMobileTab("notes");
                },
              )}

            {mobileTab === "settings" && (
              <div className="h-full overflow-y-auto p-4">
                <div className="mx-auto flex max-w-md flex-col gap-4">
                  <div className="flex items-center gap-3 rounded-lg border border-line bg-panel p-3">
                    <Avatar name={userEmail.split("@")[0] || "User"} size={40} />
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-[14px] font-medium text-fg">{userEmail.split("@")[0]}</span>
                      <span className="truncate text-[12px] text-fg-muted">{userEmail}</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <Button
                      variant="secondary"
                      size="lg"
                      className="!justify-start"
                      leadingIcon={<Home size={16} />}
                      onClick={() => {
                        setActiveFolder("Dashboard");
                        setMobileTab("home");
                      }}
                    >
                      Home dashboard
                    </Button>
                    <Button
                      variant="secondary"
                      size="lg"
                      className="!justify-start"
                      leadingIcon={<SettingsIcon size={16} />}
                      onClick={() => setIsSettingsOpen(true)}
                    >
                      Settings
                    </Button>
                    <Button
                      variant="secondary"
                      size="lg"
                      className="!justify-start"
                      leadingIcon={<Upload size={16} />}
                      onClick={openImport}
                    >
                      Import notes
                    </Button>
                    <Button
                      variant="secondary"
                      size="lg"
                      className="!justify-start"
                      leadingIcon={<Keyboard size={16} />}
                      onClick={() => setIsShortcutsOpen(true)}
                    >
                      Keyboard shortcuts
                    </Button>
                    <div className="rounded-lg border border-line bg-panel px-3 py-2 text-[13px] text-fg-muted" role="status">
                      {describeSync(syncState).label}
                      <span className="block text-[12px] text-fg-subtle">{describeSync(syncState).detail}</span>
                    </div>
                    <Button variant="danger" size="lg" onClick={onSignOut}>
                      Sign out
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {(!activeNoteId || mobileTab !== "notes") && (
            <MobileTabBar
              active={mobileTab}
              onNotes={() => {
                setActiveNoteId(null);
                setMobileTab("notes");
              }}
              onSearch={() => setIsCommandPaletteOpen(true)}
              onNew={() => setIsFabOpen(true)}
              onAi={() => {
                setActiveNoteId(null);
                setMobileTab("ai");
              }}
              onMore={() => {
                setActiveNoteId(null);
                setMobileTab("settings");
              }}
            />
          )}
        </div>
      ) : (
        /* TABLET + DESKTOP: floating panels on the canvas */
        <div className="flex h-full min-w-0 flex-1 gap-2.5 bg-canvas p-2.5">
          {!isTablet && !isFocusMode && (
            <div className={`${PANEL} flex shrink-0`}>
              <Sidebar {...sidebarProps} isSidebarCollapsed={isSidebarCollapsed} setIsSidebarCollapsed={setIsSidebarCollapsed} />
            </div>
          )}

          <div ref={mainPanelRef} className={`${PANEL} flex min-w-0 flex-1 flex-col`}>
            {isTablet && !isFocusMode && (
              <TopBar
                title={scopeTitleOf(activeFolder)}
                leading={
                  <IconButton label="Open sidebar" size="lg" onClick={() => setIsMobileSidebarOpen(true)}>
                    <Menu size={18} />
                  </IconButton>
                }
                trailing={
                  <>
                    <IconButton label="Search and commands" size="lg" onClick={() => setIsCommandPaletteOpen(true)}>
                      <Search size={18} />
                    </IconButton>
                    <Button variant="primary" onClick={handleNewNote} leadingIcon={<Plus size={14} />}>
                      New note
                    </Button>
                  </>
                }
              />
            )}

            <div className="flex min-h-0 flex-1">
              {isTablet && (
                <Drawer open={isMobileSidebarOpen} onClose={() => setIsMobileSidebarOpen(false)} label="Sidebar">
                  <Sidebar
                    {...sidebarProps}
                    onMobileClose={() => setIsMobileSidebarOpen(false)}
                    isSidebarCollapsed={false}
                    setIsSidebarCollapsed={() => {}}
                  />
                </Drawer>
              )}

              {showNotesList && notesListEl(isTablet ? Math.min(notesListWidth, 320) : notesListWidth)}

              {showNotesList && !isTablet && (
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize notes list"
                  aria-valuenow={notesListWidth}
                  aria-valuemin={240}
                  aria-valuemax={480}
                  tabIndex={0}
                  onMouseDown={handleNotesListResizeMouseDown}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowLeft") setNotesListWidth((w) => Math.max(240, w - 16));
                    if (e.key === "ArrowRight") setNotesListWidth((w) => Math.min(480, w + 16));
                  }}
                  className="group relative z-40 -ml-px h-full w-1 shrink-0 cursor-col-resize select-none outline-none"
                >
                  <div className="mx-auto h-full w-px bg-transparent transition-colors group-hover:bg-accent group-focus-visible:bg-accent group-active:bg-accent" />
                </div>
              )}

              <div id="main-content-pane" className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-panel">
                {isTransitioning && <SwitchingOverlay label="Syncing workspace..." />}

                {appPageEl ? (
                  appPageEl
                ) : showDashboard ? (
                  boardActive ? (
                    <>
                      {backBar("Back to board", () => setHomeOverview(false))}
                      <div className="min-h-0 flex-1">{dashboardEl((id) => openNoteInScope(id, "Dashboard"))}</div>
                    </>
                  ) : (
                    dashboardEl((id) => setActiveNoteId(id))
                  )
                ) : showBoard ? (
                  boardEl(activeFolder)
                ) : activeNoteId === null ? (
                  activeFolder === "Trash" ? (
                    <TrashView hasNotes={allWorkspaceNotes.some((n) => n.isTrashed)} onEmptyTrash={handleEmptyTrash} />
                  ) : activeFolder === "Archive" ? (
                    <ArchiveView />
                  ) : showFirstRun ? (
                    firstRunEl
                  ) : (
                    <div className="flex h-full flex-1 select-none items-center justify-center bg-panel">
                      <EmptyState
                        icon={emptyMeta.icon}
                        title={emptyMeta.title}
                        description={emptyMeta.description}
                        action={
                          <Button variant="primary" onClick={handleNewNote} leadingIcon={<Plus size={14} />}>
                            New note
                          </Button>
                        }
                      />
                    </div>
                  )
                ) : scopeIsBoard && !isFocusMode ? (
                  <div className="flex min-h-0 flex-1">{editorEl(() => setIsAiPanelOpen(true))}</div>
                ) : (
                  editorEl(() => setIsAiPanelOpen(true))
                )}
              </div>
            </div>
          </div>

          {showAiPanel && (
            // AiPanel draws its own rounded-2xl border + shadow-panel from md up; only the gap comes from here.
            <div className="flex min-h-0 max-w-[45vw] shrink-0">
              {aiPanelEl(
                () => setIsAiPanelOpen(false),
                (noteId) => setActiveNoteId(noteId),
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick create sheet (phone) */}
      <Dialog open={isFabOpen} onClose={() => setIsFabOpen(false)} title="Create" size="sm">
        <div className="flex flex-col gap-2 pb-1">
          <Button
            variant="secondary"
            size="lg"
            className="!justify-start"
            leadingIcon={<Plus size={16} />}
            onClick={() => {
              handleNewNote();
              setIsFabOpen(false);
            }}
          >
            New note
          </Button>
          {isSpeechSupported && (
            <Button
              variant="secondary"
              size="lg"
              className="!justify-start"
              leadingIcon={<Mic size={16} />}
              onClick={() => {
                setShowVoiceRecorder(true);
                setIsFabOpen(false);
              }}
            >
              Voice note (speech to text)
            </Button>
          )}
          <Button
            variant="secondary"
            size="lg"
            className="!justify-start"
            leadingIcon={<PenTool size={16} />}
            onMouseEnter={prefetch.ink}
            onClick={() => {
              prefetch.ink();
              setShowDrawingPad(true);
              setIsFabOpen(false);
            }}
          >
            Sketch
          </Button>
          <Button
            variant="secondary"
            size="lg"
            className="!justify-start"
            leadingIcon={<Upload size={16} />}
            onClick={() => {
              openImport();
              setIsFabOpen(false);
            }}
          >
            Import notes
          </Button>
        </div>
      </Dialog>

      {/* Voice note / speech-to-text (only offered when the browser supports it) */}
      <Dialog
        open={showVoiceRecorder}
        onClose={cancelVoiceNote}
        title="Voice note"
        description="Speech is transcribed by your browser. The transcript appears below."
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={cancelVoiceNote}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleSaveVoiceNote}>
              {activeNote ? "Add to note" : "Save as note"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col items-center gap-3">
          <div className="relative flex h-12 w-12 items-center justify-center rounded-full bg-danger-soft text-danger">
            <span className="absolute inset-0 rounded-full border border-danger/40 motion-safe:animate-ping" aria-hidden />
            <Mic size={20} />
          </div>
          <Badge tone="danger">Recording {voiceTimer}s</Badge>
          <div
            aria-live="polite"
            className="h-32 w-full select-text overflow-y-auto rounded-lg border border-line bg-panel p-3 text-left text-[13px] leading-relaxed text-fg"
          >
            {transcribedText || <span className="text-fg-subtle">Listening...</span>}
          </div>
        </div>
      </Dialog>

      {/* Sketch (InkCanvas), loaded on first use */}
      {(showDrawingPad || mounted.ink) && (
        <Suspense fallback={<OverlayFallback />}>
          <SketchDialog open={showDrawingPad} onClose={() => setShowDrawingPad(false)} onSave={handleSaveSketch} />
        </Suspense>
      )}

      {/* Import (lazy) */}
      <Dialog
        open={isImportOpen}
        onClose={() => setIsImportOpen(false)}
        title="Import notes"
        description="Imported notes are added to this workspace."
        size="lg"
      >
        {isImportOpen && (
          <Suspense
            fallback={
              <div className="flex flex-col gap-2" role="status" aria-busy="true" aria-label="Loading importer">
                <Skeleton className="h-9" />
                <Skeleton className="h-24" />
              </div>
            }
          >
            <ImportPanel
              workspaceId={activeWorkspaceId}
              folders={workspaceFolders}
              onImport={(plan) => {
                handleImportPlan(plan);
                setIsImportOpen(false);
              }}
            />
          </Suspense>
        )}
      </Dialog>

      <ShortcutSheet open={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />

      <Sheet
        open={meetingPanel !== null}
        onClose={() => setMeetingPanel(null)}
        title={meetingPanel?.mode === "view" ? "Meeting" : "Record meeting"}
        width={480}
      >
        <Suspense fallback={<PaneSkeleton label="Loading meeting" />}>
          {meetingPanel?.mode === "record" && (
            <MeetingRecorder
              userEmail={userEmail}
              onCancel={() => setMeetingPanel(null)}
              onFinished={(id) => setMeetingPanel({ mode: "view", id })}
            />
          )}
          {meetingPanel?.mode === "view" && (
            <MeetingNoteView
              meetingId={meetingPanel.id}
              onClose={() => setMeetingPanel(null)}
              onDeleted={() => setMeetingPanel(null)}
              onSaveNote={(n) => handleNewNoteWithContent(n.title, n.markdown, n.folder, n.tags)}
              onRunTasksWorkflow={(input, tpl) =>
                flowTriggers.runtime.start(tpl.flow, input, { startedBy: userEmail, trigger: { kind: "manual" } }).then(() => undefined)}
            />
          )}
        </Suspense>
      </Sheet>

      <NotificationsSheet
        open={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        reminders={dueReminderList}
        workspaceNames={workspaceNameById}
        onComplete={handleToggleReminder}
        onOpenNote={(r) => {
          const n = r.noteId ? notes.find((x) => x.id === r.noteId) : undefined;
          if (!n) { addToast("That note is no longer available", "info"); return; }
          setIsNotificationsOpen(false);
          openNoteInScope(n.id, n.folder || "All Notes", n.workspaceId);
        }}
      />

      {/* Settings dialog (lazy; stays mounted after first open so reopening is instant) */}
      {(isSettingsOpen || mounted.settings) && (
        <Suspense fallback={isSettingsOpen ? <OverlayFallback /> : null}>
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            settings={settings}
            onUpdateSettings={(updated) => {
              setSettings(updated);
              localStorage.setItem(`aura-settings-${userEmail}`, JSON.stringify(updated));
            }}
            theme={theme}
            setTheme={setTheme}
            currentUserEmail={userEmail}
            notes={notes}
            importContext={{ workspaceId: activeWorkspaceId, folders: workspaceFolders, onImport: handleImportPlan }}
            onSignOut={onSignOut}
            syncStatus={noteSync.status}
            pendingChanges={noteSync.pending}
            workspace={activeWorkspaceMeta}
            onForceSync={async () => {
              await fetchNotesFromServer();
              await fetchFoldersFromServer();
            }}
            onClearCache={async () => {
              // Push any pending edits first; abort (keeping local data) if that is not possible.
              const ok = await noteSync.resetAndPull();
              if (!ok) {
                addToast("Could not upload pending changes, so the local cache was kept.", "error");
                return;
              }
              localStorage.removeItem(`aura-folders-backup-${userEmail}`);
              localStorage.setItem(`aura-last-sync-folders-${userEmail}`, "0");

              const responseFolders = await apiFetch("/api/folders", {
                headers: { "X-User-Email": userEmail }
              });
              const dataFolders = await responseFolders.json();
              if (responseFolders.ok && dataFolders.folders) {
                setFolders(dataFolders.folders);
                localStorage.setItem(`aura-folders-backup-${userEmail}`, JSON.stringify(dataFolders.folders));
              }
            }}
          />
        </Suspense>
      )}

      {/* Command palette (lazy; stays mounted after first open) */}
      {(isCommandPaletteOpen || mounted.palette) && (
        <Suspense fallback={isCommandPaletteOpen ? <OverlayFallback /> : null}>
          <CommandPalette
            isOpen={isCommandPaletteOpen}
            onClose={() => setIsCommandPaletteOpen(false)}
            onNewNote={handleNewNote}
            onDeleteNote={handleDeleteActiveNote}
            onOpenSettings={() => setIsSettingsOpen(true)}
            onOpenAi={() => {
              setIsAiPanelOpen(true);
              if (isMobile) {
                setMobileTab("ai");
              }
            }}
            theme={activeTheme}
            setTheme={setTheme}
            folders={workspaceFolders.map(f => ({ id: f.id, name: f.name }))}
            setActiveFolder={setActiveFolder}
            setActiveNoteId={(id) => {
              setActiveNoteId(id);
              if (isMobile) {
                setMobileTab("notes");
              }
            }}
            notes={notes}
            activeWorkspaceId={activeWorkspaceId}
            workspaces={workspaces}
            onSelectWorkspace={handleSelectWorkspace}
            indexes={indexes}
            onOpenShortcuts={() => setIsShortcutsOpen(true)}
            onImportNotes={openImport}
          />
        </Suspense>
      )}
    </div>
  );
}
