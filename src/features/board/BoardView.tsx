/**
 * Board home: header (workspace name, Share, board/list toggle, more menu), greeting, omnibox
 * ("Search notes or ask AI") and one section per real folder with a card grid.
 * Lazy-loaded from WorkspacePage via components/shell/lazyPanels.
 */
import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FolderPlus, LayoutGrid, Columns2, MoreHorizontal, Plus, Search, Sparkles, X } from "lucide-react";
import { Button, Dialog, EmptyState, IconButton, Menu, Segmented, Select, Skeleton } from "../../ui";
import type { MenuEntry } from "../../ui";
import type { Folder, Note } from "../../types";
import type { NoteIndexes } from "../indexes/useNoteIndexes";
import { searchNotes } from "../search/searchNotes";
import {
  VIRTUALIZE_AFTER,
  columnsForWidth,
  folderTint,
  groupIntoSections,
  notesForScope,
  omniboxSubmit,
  orderFolders,
  parseOmnibox,
  substringMatches,
  windowRows,
  type BoardSection,
} from "./boardModel";
import { CARD_GAP, CARD_HEIGHT, NewNoteCard, NoteCard, type NoteCardActions } from "./NoteCard";

export type BoardViewMode = "board" | "list";

export interface BoardViewProps {
  workspaceId: string;
  workspaceName: string;
  /** Route folder context: "Dashboard", "All Notes", a filter view, or a folder id. */
  scope: string;
  scopeTitle?: string;
  /** All notes of the active workspace (filtering happens here). */
  notes: Note[];
  folders: Folder[];
  indexes?: NoteIndexes;
  greetingName: string;
  loading?: boolean;
  view: BoardViewMode;
  onChangeView: (v: BoardViewMode) => void;
  /** Hide the board/list toggle (phones always use the board on Home). */
  hideViewToggle?: boolean;
  /** Replaces the built-in board/list toggle (e.g. a Board/Table/Calendar/List switcher). */
  viewToggle?: React.ReactNode;
  onShare: () => void;
  shareLabel?: string;
  moreItems: MenuEntry[];
  onNewNote: (folderId: string) => void;
  onAskAi: (prompt: string) => void;
  onOpenNote: (id: string) => void;
  onTogglePin: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onDuplicate: (id: string) => void;
  onArchive: (id: string) => void;
  onTrash: (id: string) => void;
  onMoveToFolder: (id: string, folderId: string) => void;
  defaultFolderId: string;
}

const FILTER_EMPTY: Record<string, { title: string; description: string }> = {
  Pinned: { title: "No pinned notes", description: "Pin a note from its menu to keep it at the top." },
  Drafts: { title: "No drafts", description: "Notes tagged Draft or with Draft status appear here." },
  Published: { title: "No published notes", description: "Notes with Published status appear here." },
  Favorites: { title: "No favorite notes", description: "Star a note from its menu to find it here." },
  Shared: { title: "No shared notes", description: "Notes you share appear here." },
};

function greeting(name: string): string {
  const h = new Date().getHours();
  const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
  return name ? `${part}, ${name}` : part;
}

/** Re-render once a minute so relative times stay honest. */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** Ring icon in the folder colour: dashed when the section is empty. */
function StatusRing({ tint, empty }: { tint: string; empty: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke={tint} strokeWidth="1.5" strokeDasharray={empty ? "2.2 2.2" : undefined} />
    </svg>
  );
}

function CardGrid({
  section,
  cols,
  now,
  tint,
  actions,
  scrollRef,
  onNew,
}: {
  section: BoardSection;
  cols: number;
  now: number;
  tint: string;
  actions: NoteCardActions;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onNew?: () => void;
}) {
  const gridStyle: React.CSSProperties = { display: "grid", gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: CARD_GAP };
  const virtual = section.notes.length > VIRTUALIZE_AFTER;
  const hostRef = useRef<HTMLDivElement>(null);
  const rowH = CARD_HEIGHT + CARD_GAP;
  const rows = Math.ceil(section.notes.length / cols);
  const [range, setRange] = useState({ start: 0, end: Math.min(rows, 6) });

  useEffect(() => {
    if (!virtual) return;
    const scroller = scrollRef.current;
    const host = hostRef.current;
    if (!scroller || !host) return;
    let raf = 0;
    const measure = () => {
      raf = 0;
      const top = host.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      const next = windowRows({ rows, rowHeight: rowH, top, viewport: scroller.clientHeight, overscan: 2 });
      setRange((r) => (r.start === next.start && r.end === next.end ? r : next));
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(measure); };
    measure();
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      scroller.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [virtual, rows, rowH, scrollRef]);

  if (section.notes.length === 0) {
    return onNew ? (
      <div style={gridStyle}>
        <NewNoteCard onClick={onNew} label={`New note in ${section.title}`} />
      </div>
    ) : null;
  }

  if (!virtual) {
    return (
      <div style={gridStyle}>
        {section.notes.map((n) => (
          <NoteCard key={n.id} note={n} tint={tint} now={now} actions={actions} />
        ))}
      </div>
    );
  }

  const slice = section.notes.slice(range.start * cols, range.end * cols);
  return (
    <div ref={hostRef} style={{ position: "relative", height: Math.max(0, rows * rowH - CARD_GAP) }}>
      <div style={{ ...gridStyle, position: "absolute", left: 0, right: 0, top: range.start * rowH }}>
        {slice.map((n) => (
          <NoteCard key={n.id} note={n} tint={tint} now={now} actions={actions} />
        ))}
      </div>
    </div>
  );
}

export default function BoardView(props: BoardViewProps) {
  const {
    workspaceId, workspaceName, scope, scopeTitle, notes, folders, indexes, greetingName, loading, view, onChangeView,
    hideViewToggle, viewToggle, onShare, shareLabel = "Share", moreItems, onNewNote, onAskAi, onOpenNote, defaultFolderId,
  } = props;
  const now = useMinute();
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [cols, setCols] = useState(3);
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [moveNote, setMoveNote] = useState<Note | null>(null);
  const [moveTarget, setMoveTarget] = useState("");

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const apply = () => setCols(columnsForWidth(el.clientWidth));
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Changing scope clears the omnibox.
  useEffect(() => { setQuery(""); }, [scope, workspaceId]);

  // Latest handlers behind a stable object so memoised cards do not re-render on parent renders.
  const latest = useRef(props);
  latest.current = props;
  const actions = useMemo<NoteCardActions>(() => ({
    onOpen: (id) => latest.current.onOpenNote(id),
    onTogglePin: (id) => latest.current.onTogglePin(id),
    onToggleFavorite: (id) => latest.current.onToggleFavorite(id),
    onMove: (n) => { setMoveNote(n); setMoveTarget(n.folder); },
    onDuplicate: (id) => latest.current.onDuplicate(id),
    onArchive: (id) => latest.current.onArchive(id),
    onTrash: (id) => latest.current.onTrash(id),
  }), []);

  const folderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const isFolderScope = folderIds.has(scope);
  const isHomeScope = scope === "Dashboard" || scope === "All Notes";
  const scopeNotes = useMemo(() => notesForScope(notes, scope), [notes, scope]);

  const intent = parseOmnibox(deferredQuery);
  const searchQuery = intent.kind === "search" ? intent.query : "";
  const indexVersion = indexes?.version ?? 0;
  const resultIds = useMemo<string[] | null>(() => {
    if (!searchQuery) return null;
    const inScope = new Set(scopeNotes.map((n) => n.id));
    const res = indexes && indexVersion > 0 ? searchNotes(indexes.search, searchQuery, { workspaceId }) : null;
    const ids = res ? res.order : substringMatches(scopeNotes, searchQuery);
    return ids.filter((id) => inScope.has(id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, scopeNotes, indexes, indexVersion, workspaceId]);

  const sections = useMemo(() => {
    const hit = resultIds ? new Set(resultIds) : null;
    const visible = hit ? scopeNotes.filter((n) => hit.has(n.id)) : scopeNotes;
    return groupIntoSections(visible, folders, {
      scopeFolderId: isFolderScope ? scope : undefined,
      includeEmpty: !resultIds && (isHomeScope || isFolderScope),
    });
  }, [scopeNotes, resultIds, folders, isFolderScope, isHomeScope, scope]);

  const submit = () => {
    const action = omniboxSubmit(query, resultIds ?? []);
    if (action.kind === "ask") { onAskAi(action.prompt); setQuery(""); }
    else if (action.kind === "open") onOpenNote(action.noteId);
  };

  const liveIntent = parseOmnibox(query);
  const hint =
    liveIntent.kind === "ask"
      ? "Press Enter to ask AI"
      : liveIntent.kind === "search" && resultIds
        ? resultIds.length
          ? `${resultIds.length} matching ${resultIds.length === 1 ? "note" : "notes"}. Enter opens the first.`
          : "No matching notes. Press Enter to ask AI."
        : "";

  const orderedFolders = useMemo(() => orderFolders(folders), [folders]);
  const title = scope === "Dashboard" ? workspaceName : scopeTitle || workspaceName;

  let body: React.ReactNode;
  if (loading) {
    body = (
      <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} role="status" aria-busy="true" aria-label="Loading notes">
        {Array.from({ length: cols * 2 }, (_, i) => <Skeleton key={i} className="h-[290px] rounded-xl" />)}
      </div>
    );
  } else if (folders.length === 0 && scopeNotes.length === 0) {
    body = (
      <EmptyState
        icon={<FolderPlus size={18} />}
        title="No folders yet"
        description="Create a note to start; it goes into a General folder."
        action={<Button variant="primary" leadingIcon={<Plus size={14} />} onClick={() => onNewNote(defaultFolderId)}>New note</Button>}
      />
    );
  } else if (resultIds && resultIds.length === 0) {
    body = (
      <EmptyState
        icon={<Search size={18} />}
        title={`No notes match "${searchQuery}"`}
        description="Ask the AI assistant instead, or try different words."
        action={<Button variant="secondary" leadingIcon={<Sparkles size={14} />} onClick={() => { onAskAi(searchQuery); setQuery(""); }}>Ask AI</Button>}
      />
    );
  } else if (sections.length === 0) {
    const meta = FILTER_EMPTY[scope] ?? { title: "No notes yet", description: "Create your first note to see it here." };
    body = (
      <EmptyState
        icon={<LayoutGrid size={18} />}
        title={meta.title}
        description={meta.description}
        action={<Button variant="primary" leadingIcon={<Plus size={14} />} onClick={() => onNewNote(isFolderScope ? scope : defaultFolderId)}>New note</Button>}
      />
    );
  } else {
    body = sections.map((s) => {
      const tint = folderTint(s.color);
      const folderId = s.folderId;
      return (
        <section key={folderId ?? "__other"} aria-label={s.title} className="mb-7">
          <header className="mb-3 flex h-9 items-center gap-2.5 border-b border-line">
            <StatusRing tint={tint} empty={s.notes.length === 0} />
            <h2 className="min-w-0 truncate text-[15px] font-medium text-fg">{s.title}</h2>
            <span className="text-[12px] text-fg-subtle">{s.notes.length}</span>
            <span className="flex-1" />
            {folderId && (
              <IconButton label={`New note in ${s.title}`} size="sm" onClick={() => onNewNote(folderId)}>
                <Plus size={15} />
              </IconButton>
            )}
          </header>
          <CardGrid
            section={s}
            cols={cols}
            now={now}
            tint={tint}
            actions={actions}
            scrollRef={scrollRef}
            onNew={folderId ? () => onNewNote(folderId) : undefined}
          />
        </section>
      );
    });
  }

  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-panel">
      <header className="flex h-14 shrink-0 items-center gap-2 px-5">
        <h1 className="min-w-0 flex-1 truncate text-[18px] font-semibold text-fg">{title}</h1>
        <Button variant="ghost" size="sm" onClick={onShare}>{shareLabel}</Button>
        {!hideViewToggle && viewToggle}
        {!hideViewToggle && !viewToggle && (
          <Segmented<BoardViewMode>
            value={view}
            onChange={onChangeView}
            items={[
              { id: "board", label: "Board", icon: <LayoutGrid size={14} aria-hidden /> },
              { id: "list", label: "List", icon: <Columns2 size={14} aria-hidden /> },
            ]}
          />
        )}
        {moreItems.length > 0 && (
          <Menu
            align="end"
            items={moreItems}
            trigger={({ toggle, props: p }) => (
              <IconButton {...p} label="More options" onClick={toggle}>
                <MoreHorizontal size={16} />
              </IconButton>
            )}
          />
        )}
      </header>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <div ref={contentRef} className="mx-auto w-full max-w-[1280px]">
          <p className="mt-1 text-[13.5px] text-fg-muted">{greeting(greetingName)}</p>
          <div className="mb-6 mt-3">
            <div className="flex h-12 items-center gap-2 rounded-xl border border-line bg-surface pl-4 pr-1.5 shadow-soft transition-colors focus-within:border-line-strong">
              <Search size={16} className="shrink-0 text-fg-subtle" aria-hidden />
              <input
                ref={inputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
                  if (e.key === "Escape" && query) { e.preventDefault(); setQuery(""); }
                }}
                placeholder="Search notes or ask AI"
                aria-label="Search notes or ask AI"
                aria-describedby={hint ? "board-omnibox-hint" : undefined}
                className="h-full min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-subtle [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <IconButton label="Clear search" size="sm" onClick={() => { setQuery(""); inputRef.current?.focus(); }}>
                  <X size={14} />
                </IconButton>
              )}
              <IconButton
                label={query.trim() ? "Ask AI about this" : "Open AI assistant"}
                onClick={() => {
                  const t = query.trim().replace(/^\?+/, "").trim();
                  onAskAi(t);
                  setQuery("");
                }}
              >
                <Sparkles size={16} />
              </IconButton>
            </div>
            <p id="board-omnibox-hint" aria-live="polite" className="mt-1.5 min-h-[16px] px-1 text-[12px] text-fg-subtle">
              {hint || "Type to filter notes. Start with ? to ask AI."}
            </p>
          </div>
          {body}
        </div>
      </div>

      <Dialog
        open={!!moveNote}
        onClose={() => setMoveNote(null)}
        title="Move note"
        description={moveNote ? `Choose a folder for "${moveNote.title || "Untitled note"}".` : undefined}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setMoveNote(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!moveNote || !moveTarget || moveTarget === moveNote.folder}
              onClick={() => {
                if (moveNote && moveTarget) props.onMoveToFolder(moveNote.id, moveTarget);
                setMoveNote(null);
              }}
            >
              Move
            </Button>
          </>
        }
      >
        <Select aria-label="Folder" value={moveTarget} onChange={(e) => setMoveTarget(e.target.value)} className="w-full">
          {orderedFolders.map((f) => (
            <option key={f.id} value={f.id}>{f.name || "Untitled folder"}</option>
          ))}
        </Select>
      </Dialog>
    </div>
  );
}
