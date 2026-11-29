import React from "react";
import { Archive, Copy, ExternalLink, FolderInput, Lock, MoreVertical, Pin, Plus, Star, Trash2 } from "lucide-react";
import { IconButton, Menu, cn } from "../../ui";
import type { MenuEntry } from "../../ui";
import type { Note } from "../../types";
import { formatRelativeTime, previewBlocks, type PreviewBlock } from "./boardModel";
import { isEncryptedContent } from "../indexes/noteIndexer";

/** Card height (px) and grid gap; the virtual grid relies on both being fixed. */
export const CARD_HEIGHT = 290;
export const CARD_GAP = 12;

// Previews are cached per note object: notes are replaced immutably on edit, so an unchanged note
// never re-parses its Markdown when the board re-renders (typing elsewhere, the minute tick, search).
const previewCache = new WeakMap<Note, PreviewBlock[]>();
function cachedPreview(note: Note): PreviewBlock[] {
  let v = previewCache.get(note);
  if (!v) {
    v = previewBlocks(note.content);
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

const FADE: React.CSSProperties = {
  WebkitMaskImage: "linear-gradient(to bottom, #000 62%, transparent 100%)",
  maskImage: "linear-gradient(to bottom, #000 62%, transparent 100%)",
};

function NoteCardImpl({ note, tint, now, actions }: { note: Note; tint: string; now: number; actions: NoteCardActions }) {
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
      className="group relative flex flex-col rounded-xl border border-line bg-panel shadow-soft transition-colors focus-within:z-20 hover:border-line-strong"
      style={{ height: CARD_HEIGHT }}
      aria-label={title}
    >
      <div className="h-[3px] shrink-0 rounded-t-xl" style={{ background: tint }} aria-hidden />
      <div className="flex min-h-0 flex-1 flex-col px-4 pt-3">
        <h3 className="flex items-start gap-1.5 text-[15px] font-semibold leading-snug text-fg">
          <button
            type="button"
            onClick={() => actions.onOpen(note.id)}
            className="line-clamp-2 min-w-0 flex-1 text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-accent"
          >
            {title}
          </button>
        </h3>
        <div className="mt-2 min-h-0 flex-1 overflow-hidden text-[12.5px] leading-[1.45] text-fg-muted" style={FADE}>
          {locked ? (
            <p className="flex items-center gap-1.5 text-fg-subtle">
              <Lock size={12} aria-hidden /> Locked note
            </p>
          ) : blocks.length === 0 ? (
            <p className="text-fg-subtle">No content yet</p>
          ) : (
            blocks.map((b, i) =>
              b.type === "p" ? (
                <p key={i} className="mb-2 break-words">{b.text}</p>
              ) : (
                <ul key={i} className="mb-2 list-disc space-y-0.5 pl-4 marker:text-fg-subtle">
                  {b.items.map((it, j) => (
                    <li key={j} className="break-words">{it}</li>
                  ))}
                </ul>
              ),
            )
          )}
        </div>
      </div>
      <footer className="relative z-10 flex h-11 shrink-0 items-center justify-between gap-2 pl-4 pr-2 text-[12px] text-fg-subtle">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          <time dateTime={note.updatedAt} title={new Date(note.updatedAt).toLocaleString()}>
            {formatRelativeTime(note.updatedAt, now)}
          </time>
          {note.isPinned && <Pin size={12} className="shrink-0" aria-label="Pinned" />}
          {note.isFavorite && <Star size={12} className="shrink-0 fill-current text-warning" aria-label="Favorite" />}
        </span>
        <Menu
          align="end"
          items={items}
          trigger={({ toggle, props }) => (
            <IconButton {...props} label={`Actions for ${title}`} size="sm" onClick={toggle} className="opacity-70 group-hover:opacity-100">
              <MoreVertical size={14} />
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
      style={{ height: CARD_HEIGHT }}
      className={cn(
        "flex items-center justify-center gap-2 rounded-xl border border-dashed border-line-strong text-[13px] text-fg-muted transition-colors",
        "hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent",
      )}
    >
      <Plus size={15} /> New note
    </button>
  );
}
