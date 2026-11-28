import React, { useMemo, useState } from "react";
import { Clock, History, X } from "lucide-react";
import { EmptyState, IconButton, Input, Select } from "../../ui";

export interface VersionEntry {
  timestamp: string;
  content: string;
}

/** Version history side drawer (lazy-loaded by EditorArea). Restores a snapshot on click. */
export default function VersionHistoryDrawer({
  versions,
  onRestore,
  onClose,
}: {
  versions: VersionEntry[];
  onRestore: (content: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [size, setSize] = useState<"all" | "large" | "small">("all");

  const filtered = useMemo(() => {
    let list = versions || [];
    const q = query.trim().toLowerCase();
    if (q) list = list.filter((v) => v?.content?.toLowerCase().includes(q));
    if (size === "large") list = list.filter((v) => (v?.content?.length || 0) > 500);
    else if (size === "small") list = list.filter((v) => (v?.content?.length || 0) <= 500);
    return list;
  }, [versions, query, size]);

  return (
    <div
      id="version-history-drawer"
      className="absolute right-0 top-0 z-30 flex h-full w-80 max-w-full flex-col border-l border-line bg-panel text-fg shadow-pop"
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
        <h4 className="flex items-center gap-2 text-[14px] font-semibold">
          <History size={15} aria-hidden />
          Version history
        </h4>
        <IconButton size="sm" label="Close version history" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>

      <div className="flex flex-col gap-2 border-b border-line p-4">
        <p className="text-[12px] leading-relaxed text-fg-muted">
          Snapshots are captured automatically while you write. Select one to restore it.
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
              onClick={() => onRestore(version.content)}
              className="rounded-md border border-line bg-panel p-3 text-left text-[13px] transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex items-center gap-1.5 font-medium text-fg">
                <Clock size={12} aria-hidden />
                {new Date(version.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
              </span>
              <span className="mt-1 block text-[12px] text-fg-muted">
                {new Date(version.timestamp).toLocaleDateString([], { month: "short", day: "numeric" })} · {version.content.length.toLocaleString()} characters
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
    </div>
  );
}
