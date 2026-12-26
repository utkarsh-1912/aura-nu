import React from "react";
import { Archive, Copy, ExternalLink, FolderInput, Lock, MoreHorizontal, Pin, Plus, Star, Trash2 } from "lucide-react";
import { IconButton, Menu, cn } from "../../ui";
import type { MenuEntry } from "../../ui";
import type { Note } from "../../types";
import { formatRelativeTime, previewBlocks, type PreviewBlock } from "./boardModel";
import { isEncryptedContent } from "../indexes/noteIndexer";

/**
 * Card geometry. Cards size to their content between CARD_MIN_HEIGHT and CARD_HEIGHT; the virtual
 * grid (very large sections) pins every card to CARD_HEIGHT so rows have a fixed height.
 */
export const CARD_HEIGHT = 200;
export const CARD_MIN_HEIGHT = 112;
export const CARD_GAP = 12;
/** Preview budget (characters) that fills a card at CARD_HEIGHT without much hidden text. */
const PREVIEW_CHARS = 280;

// Previews are cached per note object: notes are replaced immutably on edit, so an unchanged note
// never re-parses its Markdown when the board re-renders (typing elsewhere, the minute tick, search).
const previewCache = new WeakMap<Note, PreviewBlock[]>();
function cachedPreview(note: Note): PreviewBlock[] {
  let v = previewCache.get(note);
  if (!v) {
    v = previewBlocks(note.content, PREVIEW_CHARS);
    previewCache.set(note, v);
  }
  return v;
}

export interface NoteCardActions {
  onOpen: (id: string) => void;
  onTogglePin: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onMove: (note: Note) => void;
  onDuplicate: (id: string) => void;
  onArchive: (id: string) => void;
  onTrash: (id: string) => void;
}

// Only the last few pixels fade, so a short preview is never dimmed; the padding under the text
// absorbs most of the fade when nothing overflows.
const FADE: React.CSSProperties = {
  WebkitMaskImage: "linear-gradient(to bottom, #000 calc(100% - 18px), transparent 100%)",
  maskImage: "linear-gradient(to bottom, #000 calc(100% - 18px), transparent 100%)",
};

function NoteCardImpl({
  note,
  tint,
  now,
  actions,
  fixed,
}: {
  note: Note;
  tint: string;
  now: number;
  actions: NoteCardActions;
  /** Pin the card to CARD_HEIGHT (virtualised grids). */
  fixed?: boolean;
}) {
  const locked = !!note.isLocked && isEncryptedContent(note.content);
  const blocks = locked ? [] : cachedPreview(note);
  const title = note.title?.trim() || "Untitled note";
  const items: MenuEntry[] = [
    { id: "open", label: "Open", icon: <ExternalLink size={14} />, onSelect: () => actions.onOpen(note.id) },
    { id: "pin", label: note.isPinned ? "Unpin" : "Pin", icon: <Pin size={14} />, onSelect: () => actions.onTogglePin(note.id) },
    { id: "fav", label: note.isFavorite ? "Remove from favorites" : "Add to favorites", icon: <Star size={14} />, onSelect: () => actions.onToggleFavorite(note.id) },
    { id: "move", label: "Move to folder...", icon: <FolderInput size={14} />, onSelect: () => actions.onMove(note) },
    { id: "dup", label: "Duplicate", icon: <Copy size={14} />, onSelect: () => actions.onDuplicate(note.id) },
    { id: "archive", label: "Archive", icon: <Archive size={14} />, onSelect: () => actions.onArchive(note.id) },
    "separator",
    { id: "trash", label: "Move to trash", icon: <Trash2 size={14} />, danger: true, onSelect: () => actions.onTrash(note.id) },
  ];

  return (
    <article
      className="group relative flex flex-col overflow-hidden rounded-lg border border-line bg-panel shadow-soft transition-colors focus-within:z-20 hover:border-line-strong"
      style={fixed ? { height: CARD_HEIGHT } : { minHeight: CARD_MIN_HEIGHT, maxHeight: CARD_HEIGHT }}
      aria-label={title}
    >
      <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: tint }} aria-hidden />
      <div className="flex min-h-0 flex-1 flex-col pl-3.5 pr-3 pt-2.5">
        <h3 className="text-[14px] font-semibold leading-snug text-fg">
          <button
            type="button"
            onClick={() => actions.onOpen(note.id)}
            className="line-clamp-2 w-full text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-[-2px] focus-visible:after:outline-accent"
          >
            {title}
          </button>
        </h3>
        <div className="mt-1 min-h-0 flex-1 overflow-hidden pb-2 text-[12.5px] leading-[1.45] text-fg-muted" style={FADE}>
          {locked ? (
            <p className="flex items-center gap-1.5 text-fg-subtle">
              <Lock size={12} aria-hidden /> Locked note
            </p>
          ) : blocks.length === 0 ? (
            <p className="text-fg-subtle">No content yet</p>
          ) : (
            blocks.map((b, i) =>
              b.type === "p" ? (
                <p key={i} className="mb-1.5 break-words last:mb-0">{b.text}</p>
              ) : (
                <ul key={i} className="mb-1.5 list-disc space-y-0.5 pl-4 marker:text-fg-subtle last:mb-0">
                  {b.items.map((it, j) => (
                    <li key={j} className="break-words">{it}</li>
                  ))}
                </ul>
              ),
            )
          )}
        </div>
      </div>
      <footer className="relative z-10 flex h-8 shrink-0 items-center justify-between gap-2 pl-3.5 pr-1 text-[11.5px] text-fg-subtle max-md:h-10">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <time dateTime={note.updatedAt} title={new Date(note.updatedAt).toLocaleString()}>
            {formatRelativeTime(note.updatedAt, now)}
          </time>
          {note.isPinned && <Pin size={11} className="shrink-0" aria-label="Pinned" />}
          {note.isFavorite && <Star size={11} className="shrink-0 fill-current text-warning" aria-label="Favorite" />}
        </span>
        <Menu
          align="end"
          items={items}
          trigger={({ toggle, props }) => (
            <IconButton
              {...props}
              label={`Actions for ${title}`}
              size="sm"
              onClick={toggle}
              className="!h-6 !w-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100 max-md:!h-10 max-md:!w-10 max-md:opacity-100"
            >
              <MoreHorizontal size={14} />
            </IconButton>
          )}
        />
      </footer>
    </article>
  );
}

export const NoteCard = React.memo(NoteCardImpl);

/** Dashed "+ New note" cell for empty sections. */
export function NewNoteCard({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      style={{ height: CARD_MIN_HEIGHT * 0.75 }}
      className={cn(
        "flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-line-strong text-[12.5px] text-fg-muted transition-colors",
        "hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent",
      )}
    >
      <Plus size={14} /> New note
    </button>
  );
}
