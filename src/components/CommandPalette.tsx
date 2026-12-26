import React, { useState, useEffect, useRef, useMemo } from "react";
import { Search, FileText, Trash2, Settings as SettingsIcon, Sparkles, Sun, Moon, CornerDownLeft, Layers, Keyboard, Upload } from "lucide-react";
import { Kbd, Segmented, cn } from "../ui";
import { Note, Workspace } from "../types";
import type { NoteIndexes } from "../features/indexes/useNoteIndexes";
import { searchNotes } from "../features/search/searchNotes";
import SnippetText from "../features/search/SnippetText";
import type { Snippet } from "../core/search";

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNewNote: () => void;
  onDeleteNote: () => void;
  onOpenSettings: () => void;
  onOpenAi: () => void;
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  folders: Array<string | { id: string; name: string }>;
  setActiveFolder: (folder: string) => void;
  setActiveNoteId: (id: string | null) => void;
  notes: Note[];
  activeWorkspaceId: string;
  workspaces: Workspace[];
  onSelectWorkspace: (id: string) => void;
  /** When ready, note results come from the SearchIndex (ranked, with highlighted snippets). */
  indexes?: NoteIndexes;
  onOpenShortcuts?: () => void;
  onImportNotes?: () => void;
}

function CommandPalette({
  isOpen,
  onClose,
  onNewNote,
  onDeleteNote,
  onOpenSettings,
  onOpenAi,
  theme,
  setTheme,
  folders,
  setActiveFolder,
  setActiveNoteId,
  notes,
  activeWorkspaceId,
  workspaces,
  onSelectWorkspace,
  indexes,
  onOpenShortcuts,
  onImportNotes,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [searchScope, setSearchScope] = useState<"current" | "all">("current");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setQuery("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [isOpen]);

  // Handle outside click close
  const overlayRef = useRef<HTMLDivElement>(null);
  const handleOverlayClick = (e: React.MouseEvent) => {
    if (e.target === overlayRef.current) {
      onClose();
    }
  };

  const run = (fn?: () => void) => () => { fn?.(); onClose(); };
  const systemCommands = [
    { id: "new-note", title: "New note", subtitle: "Create a blank note in this workspace", icon: FileText, action: run(onNewNote), keys: ["Alt", "N"] },
    ...(onImportNotes ? [{ id: "import-notes", title: "Import notes", subtitle: "Markdown, Evernote, Notion or Apple Notes exports", icon: Upload, action: run(onImportNotes) }] : []),
    { id: "open-ai", title: "Open AI assistant", subtitle: "Summarize, rewrite or ask about your notes", icon: Sparkles, action: run(onOpenAi) },
    {
      id: "toggle-theme",
      title: `Switch to ${theme === "light" ? "dark" : "light"} theme`,
      subtitle: "Change the color scheme",
      icon: theme === "light" ? Moon : Sun,
      action: run(() => setTheme(theme === "light" ? "dark" : "light")),
    },
    { id: "open-settings", title: "Settings", subtitle: "Preferences, appearance, account and data", icon: SettingsIcon, action: run(onOpenSettings), keys: ["Alt", "S"] },
    ...(onOpenShortcuts ? [{ id: "shortcuts", title: "Keyboard shortcuts", subtitle: "Show every shortcut", icon: Keyboard, action: run(onOpenShortcuts) }] : []),
    { id: "delete-note", title: "Move current note to trash", subtitle: "You can restore it from Trash", icon: Trash2, action: run(onDeleteNote), keys: ["Alt", "T"] },
  ];

  // Folders (current workspace). Accepts ids with names, or plain names for older callers.
  const folderCommands = folders.map((folder) => {
    const id = typeof folder === "string" ? folder : folder.id;
    const name = typeof folder === "string" ? folder : folder.name;
    return {
      id: `folder-${id}`,
      title: `Go to ${name}`,
      subtitle: "Folder",
      icon: Layers,
      action: run(() => setActiveFolder(id)),
    };
  });

  // Map notes depending on Search Scope (Current Workspace vs All Workspaces)
  const filteredNotesByScope = notes.filter((note) => {
    if (searchScope === "current") {
      return note.workspaceId === activeWorkspaceId && !note.isArchived && !note.isTrashed;
    }
    // Search all accessible workspaces (exclude archived & trashed to keep it clean)
    return !note.isArchived && !note.isTrashed;
  });

  // Index-backed search covers the active workspace only; "all workspaces" keeps the plain filter.
  const hitResult = useMemo(() => {
    if (!isOpen || !indexes || indexes.status === "building" || searchScope !== "current" || !query.trim()) return null;
    void indexes.version;
    try { return searchNotes(indexes.search, query, { workspaceId: activeWorkspaceId, limit: 30 }); } catch { return null; }
  }, [isOpen, indexes, indexes?.version, indexes?.status, searchScope, query, activeWorkspaceId]);

  const noteCommands = filteredNotesByScope.map((note) => {
    const originWorkspace = workspaces.find((w) => w.id === note.workspaceId);
    const workspaceLabel = originWorkspace ? originWorkspace.name : "Core Workspace";
    return {
      id: `note-${note.id}`,
      noteId: note.id,
      snippet: undefined as Snippet | undefined,
      title: note.title || "Untitled",
      subtitle: `${workspaceLabel} · ${note.folder || "Uncategorized"}`,
      keys: undefined as string[] | undefined,
      icon: FileText,
      action: () => {
        if (note.workspaceId !== activeWorkspaceId) {
          // Cross-workspace navigation: Switch active workspace first, then open note!
          onSelectWorkspace(note.workspaceId);
          setTimeout(() => {
            setActiveNoteId(note.id);
          }, 300); // Wait for workspace transition to execute nicely
        } else {
          setActiveNoteId(note.id);
        }
        onClose();
      }
    };
  });

  const otherCommands = [...systemCommands, ...folderCommands].map((c) => ({ ...c, noteId: undefined as string | undefined, snippet: undefined as Snippet | undefined, keys: ("keys" in c ? c.keys : undefined) as string[] | undefined }));
  const textFilter = (cmd: { title: string; subtitle: string }) => {
    if (!query) return true;
    const sQuery = query.toLowerCase();
    return cmd.title.toLowerCase().includes(sQuery) || cmd.subtitle.toLowerCase().includes(sQuery);
  };

  let filteredCommands: typeof otherCommands;
  if (hitResult) {
    const byId = new Map(noteCommands.map((c) => [c.noteId, c]));
    const ranked = hitResult.order.flatMap((id) => {
      const c = byId.get(id);
      return c ? [{ ...c, snippet: hitResult.hits.get(id)?.snippet }] : [];
    });
    filteredCommands = [...otherCommands.filter(textFilter), ...ranked];
  } else {
    filteredCommands = [...otherCommands, ...noteCommands].filter(textFilter);
  }

  // Handle keyboard events
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;

      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredCommands.length));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % Math.max(1, filteredCommands.length));
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (filteredCommands[selectedIndex]) {
          filteredCommands[selectedIndex].action();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, selectedIndex, filteredCommands]);

  if (!isOpen) return null;

  const groupOf = (id: string) => (id.startsWith("note-") ? "Notes" : id.startsWith("folder-") ? "Folders" : "Commands");

  return (
    <div
      ref={overlayRef}
      onClick={handleOverlayClick}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-start sm:p-4 sm:pt-[12vh]"
    >
      <div
        id="command-palette-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="flex h-[min(70dvh,480px)] w-full max-w-xl flex-col overflow-hidden rounded-t-xl border border-line bg-raised pb-[env(safe-area-inset-bottom)] text-fg shadow-pop sm:rounded-xl"
      >
        {/* Search and scope share one row. */}
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line pl-3.5 pr-2">
          <Search size={16} className="shrink-0 text-fg-subtle" aria-hidden />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-label="Search notes, folders and commands"
            placeholder="Search or run a command..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-subtle"
          />
          <Segmented
            size="sm"
            value={searchScope}
            onChange={(v) => {
              setSearchScope(v);
              setSelectedIndex(0);
            }}
            className="shrink-0"
            items={[
              { id: "current", label: "This workspace" },
              { id: "all", label: "All" },
            ]}
          />
        </div>

        <div id="command-palette-list" role="listbox" aria-label="Results" className="min-h-0 flex-1 overflow-y-auto p-1">
          {filteredCommands.length > 0 ? (
            filteredCommands.map((cmd, index) => {
              const isSelected = index === selectedIndex;
              const Icon = cmd.icon;
              const group = groupOf(cmd.id);
              const showHeader = index === 0 || groupOf(filteredCommands[index - 1].id) !== group;
              return (
                <React.Fragment key={cmd.id}>
                  {showHeader && (
                    <div role="presentation" className="px-2 pb-0.5 pt-2 text-[11px] font-medium text-fg-subtle first:pt-1">{group}</div>
                  )}
                  <button
                    role="option"
                    aria-selected={isSelected}
                    ref={(el) => { if (isSelected && el) el.scrollIntoView({ block: "nearest" }); }}
                    onClick={cmd.action}
                    onMouseEnter={() => setSelectedIndex(index)}
                    className={cn(
                      "flex h-9 w-full items-center gap-2.5 rounded-md px-2 text-left outline-none transition-colors max-md:h-11",
                      isSelected ? "bg-hover" : "hover:bg-hover",
                    )}
                  >
                    <Icon size={15} className={isSelected ? "shrink-0 text-accent" : "shrink-0 text-fg-subtle"} aria-hidden />
                    <span className="min-w-0 flex flex-1 items-baseline gap-2">
                      <span className="shrink-0 truncate text-[13px] text-fg max-w-[65%]">{cmd.title}</span>
                      <span className="min-w-0 truncate text-[12px] text-fg-subtle">{cmd.snippet ? <SnippetText snippet={cmd.snippet} /> : cmd.subtitle}</span>
                    </span>
                    {cmd.keys ? (
                      <span className="flex shrink-0 items-center gap-0.5 max-sm:hidden" aria-label={`Shortcut ${cmd.keys.join("+")}`}>
                        {cmd.keys.map((k) => <Kbd key={k}>{k}</Kbd>)}
                      </span>
                    ) : isSelected ? (
                      <CornerDownLeft size={13} className="shrink-0 text-fg-subtle" aria-hidden />
                    ) : null}
                  </button>
                </React.Fragment>
              );
            })
          ) : (
            <p className="px-3 py-6 text-center text-[13px] text-fg-muted">
              {query ? <>No results for "{query}".{searchScope === "current" && " Try All workspaces."}</> : "No actions or documents found."}
            </p>
          )}
        </div>

        <div className="hidden h-8 shrink-0 items-center justify-between border-t border-line px-3 text-[11px] text-fg-subtle sm:flex">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> Navigate</span>
            <span className="flex items-center gap-1"><Kbd>↵</Kbd> Select</span>
          </div>
          <span className="flex items-center gap-1"><Kbd>Esc</Kbd> Close</span>
        </div>
      </div>
    </div>
  );
}

/** While closed the palette renders nothing, so skip re-rendering it when the parent updates (every keystroke). */
export default React.memo(CommandPalette, (prev, next) => !prev.isOpen && !next.isOpen);
