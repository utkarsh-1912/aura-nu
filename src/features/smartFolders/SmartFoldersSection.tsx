/** Sidebar section listing smart folders with live counts, plus New / Edit actions. */
import React, { useMemo, useState } from "react";
import { Pencil, Plus, Sparkles } from "lucide-react";
import { IconButton, cn } from "../../ui";
import { evaluateSmartFolder } from "../../core/smartFolders";
import type { Note, Folder } from "../../types";
import { NAV_ROW, SectionLabel } from "../sidebar/parts";
import SmartFolderDialog from "./SmartFolderDialog";
import { SMART_PREFIX, type SmartFolder } from "./store";

interface Props {
  smartFolders: SmartFolder[];
  notes: Note[];
  folders: Folder[];
  activeFolder: string;
  onSelect: (folderId: string) => void;
  onSave: (sf: SmartFolder) => void;
  onDelete: (id: string) => void;
}

export default function SmartFoldersSection({ smartFolders, notes, folders, activeFolder, onSelect, onSave, onDelete }: Props) {
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState<SmartFolder | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const live = useMemo(() => notes.filter((n) => !n.isTrashed && !n.isArchived), [notes]);
  const counts = useMemo(() => new Map(smartFolders.map((f) => [f.id, evaluateSmartFolder(f.rule, live).length])), [smartFolders, live]);

  return (
    <div id="smart-folders-section" className="mt-2.5">
      <SectionLabel
        label="Smart folders"
        open={open}
        onToggle={() => setOpen(!open)}
        action={
          <IconButton label="New smart folder" size="sm" className="!text-nav-muted hover:!bg-nav-hover hover:!text-nav-fg" onClick={() => { setEditing(null); setDialogOpen(true); }}>
            <Plus size={16} />
          </IconButton>
        }
      />
      {open && (
        smartFolders.length === 0 ? (
          <p className="px-2.5 py-1 text-[13px] text-nav-muted">Save a rule (tags, dates, tasks...) as a live folder.</p>
        ) : (
          <div className="flex flex-col gap-px">
            {smartFolders.map((f) => {
              const id = SMART_PREFIX + f.id;
              const on = activeFolder === id;
              return (
                <div key={f.id} className={cn("group flex h-[30px] items-center rounded-md pr-0.5 transition-colors duration-150 max-md:h-10", on ? "bg-nav-selected" : "hover:bg-nav-hover")}>
                  <button
                    type="button"
                    aria-current={on ? "page" : undefined}
                    onClick={() => onSelect(id)}
                    className={cn(NAV_ROW, "flex-1 cursor-pointer hover:bg-transparent", on ? "text-nav-selected-fg" : "text-nav-fg")}
                  >
                    <Sparkles size={16} aria-hidden className={cn("shrink-0", on ? "" : "text-nav-muted")} />
                    <span className="min-w-0 flex-1 truncate">{f.name}</span>
                    <span className="shrink-0 text-[13px] tabular-nums text-nav-muted">{counts.get(f.id) ?? 0}</span>
                  </button>
                  <IconButton label={`Edit ${f.name}`} size="sm" className="!text-nav-muted hover:!bg-nav-active hover:!text-nav-fg opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100" onClick={() => { setEditing(f); setDialogOpen(true); }}>
                    <Pencil size={14} />
                  </IconButton>
                </div>
              );
            })}
          </div>
        )
      )}
      <SmartFolderDialog
        open={dialogOpen}
        initial={editing}
        folders={folders}
        onClose={() => setDialogOpen(false)}
        onSave={onSave}
        onDelete={onDelete}
      />
    </div>
  );
}
