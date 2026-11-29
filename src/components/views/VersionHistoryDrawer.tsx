import React, { useMemo, useState } from "react";
import { ArrowLeft, Clock, History, RotateCcw, X } from "lucide-react";
import { Button, EmptyState, IconButton, Input, Select } from "../../ui";

export interface VersionEntry {
  timestamp: string;
  content: string;
}

export interface VersionHistoryDrawerProps {
  versions: VersionEntry[];
  /** The note's current Markdown, used to describe how a snapshot differs. Optional. */
  currentContent?: string;
  onRestore: (content: string) => void;
  onClose: () => void;
}

/** Characters added / removed between two texts, from a line-level comparison (cheap, no diff library). */
export function describeChange(snapshot: string, current: string): string {
  const a = snapshot.split("\n");
  const b = new Set(current.split("\n"));
  const aSet = new Set(a);
  const removed = a.filter((l) => l.trim() && !b.has(l)).length;
  const added = current.split("\n").filter((l) => l.trim() && !aSet.has(l)).length;
  if (!removed && !added) return "Same text as the current note.";
  const parts: string[] = [];
  if (added) parts.push(`${added} ${added === 1 ? "line" : "lines"} added since`);
  if (removed) parts.push(`${removed} ${removed === 1 ? "line" : "lines"} no longer in the note`);
  return `${parts.join(", ")}.`;
}

/**
 * Version history side drawer (lazy-loaded by EditorArea). Selecting a snapshot shows its text; restoring
 * is an explicit second step. The restore goes through the normal edit path, so the current text is kept
 * as a snapshot too and the restore can itself be undone from here.
 */
export default function VersionHistoryDrawer({ versions, currentContent, onRestore, onClose }: VersionHistoryDrawerProps) {
  const [query, setQuery] = useState("");
  const [size, setSize] = useState<"all" | "large" | "small">("all");
  const [selected, setSelected] = useState<VersionEntry | null>(null);

  const filtered = useMemo(() => {
    let list = versions || [];
    const q = query.trim().toLowerCase();
    if (q) list = list.filter((v) => v?.content?.toLowerCase().includes(q));
    if (size === "large") list = list.filter((v) => (v?.content?.length || 0) > 500);
    else if (size === "small") list = list.filter((v) => (v?.content?.length || 0) <= 500);
    return list;
  }, [versions, query, size]);

  const when = (ts: string) =>
    `${new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" })}, ${new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}`;

  return (
    <div
      id="version-history-drawer"
      role="complementary"
      aria-label="Version history"
      className="absolute right-0 top-0 z-30 flex h-full w-80 max-w-full flex-col border-l border-line bg-panel text-fg shadow-pop"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); if (selected) setSelected(null); else onClose(); } }}
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
        <h4 className="flex min-w-0 items-center gap-2 text-[14px] font-semibold">
          {selected ? (
            <IconButton size="sm" label="Back to all snapshots" onClick={() => setSelected(null)}>
              <ArrowLeft size={14} />
            </IconButton>
          ) : (
            <History size={15} aria-hidden />
          )}
          <span className="truncate">{selected ? when(selected.timestamp) : "Version history"}</span>
        </h4>
        <IconButton size="sm" label="Close version history" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      {selected ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-col gap-1 border-b border-line p-4 text-[12px] text-fg-muted">
            <span className="tabular-nums">{selected.content.length.toLocaleString()} characters</span>
            {currentContent != null && <span>{describeChange(selected.content, currentContent)}</span>}
          </div>
          <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[12px] leading-relaxed text-fg">
            {selected.content || "(empty note)"}
          </pre>
          <div className="flex shrink-0 items-center justify-end gap-2 border-t border-line p-3">
            <Button variant="ghost" size="sm" onClick={() => setSelected(null)}>Cancel</Button>
            <Button
              variant="primary"
              size="sm"
              leadingIcon={<RotateCcw size={13} />}
              disabled={currentContent != null && currentContent === selected.content}
              onClick={() => onRestore(selected.content)}
            >
              Restore this version
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-2 border-b border-line p-4">
            <p className="text-[12px] leading-relaxed text-fg-muted">
              Snapshots are captured automatically while you write. Select one to review it before restoring.
            </p>
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search snapshots" aria-label="Search snapshots" />
            <Select value={size} onChange={(e) => setSize(e.target.value as typeof size)} aria-label="Filter snapshots by size">
              <option value="all">All snapshots</option>
              <option value="large">Large (over 500 characters)</option>
              <option value="small">Small (500 characters or fewer)</option>
            </Select>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto p-3">
            {filtered.length > 0 ? (
              filtered.map((version, index) => (
                <button
                  key={`${version.timestamp}-${index}`}
                  type="button"
                  onClick={() => setSelected(version)}
                  className="rounded-md border border-line bg-panel p-3 text-left text-[13px] transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="flex items-center gap-1.5 font-medium text-fg">
                    <Clock size={12} aria-hidden />
                    {new Date(version.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                  </span>
                  <span className="mt-1 block text-[12px] text-fg-muted">
                    {new Date(version.timestamp).toLocaleDateString([], { month: "short", day: "numeric" })} · {version.content.length.toLocaleString()} characters
                  </span>
                  <span className="mt-1 line-clamp-2 block text-[12px] text-fg-subtle">
                    {version.content.replace(/[#*_`>\-[\]]/g, "").trim().slice(0, 140) || "(empty note)"}
                  </span>
                </button>
              ))
            ) : (
              <EmptyState
                icon={<History size={18} />}
                title={versions?.length ? "No matching snapshots" : "No snapshots yet"}
                description={versions?.length ? "Try a different search or size filter." : "Snapshots appear after larger edits to this note."}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
}
