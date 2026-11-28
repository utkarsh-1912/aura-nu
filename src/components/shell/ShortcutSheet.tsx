import React from "react";
import { Dialog, Kbd } from "../../ui";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || "");
const MOD = isMac ? "Cmd" : "Ctrl";
const ALT = isMac ? "Option" : "Alt";

export const SHORTCUT_GROUPS: { title: string; items: { keys: string[]; label: string }[] }[] = [
  {
    title: "General",
    items: [
      { keys: [MOD, "K"], label: "Search and commands" },
      { keys: ["?"], label: "Keyboard shortcuts" },
      { keys: [ALT, "N"], label: "New note" },
      { keys: [ALT, "S"], label: "Settings" },
      { keys: [ALT, "F"], label: "Focus mode" },
      { keys: ["/"], label: "Search notes in the list" },
    ],
  },
  {
    title: "Open note",
    items: [
      { keys: [ALT, "D"], label: "Duplicate" },
      { keys: [ALT, "A"], label: "Archive or restore" },
      { keys: [ALT, "T"], label: "Move to trash" },
      { keys: [ALT, "L"], label: "Lock or unlock" },
      { keys: [ALT, "P"], label: "Publish or unpublish" },
    ],
  },
  {
    title: "Editor",
    items: [
      { keys: [MOD, "Z"], label: "Undo" },
      { keys: [MOD, "Shift", "Z"], label: "Redo" },
      { keys: [MOD, "S"], label: "Save (when autosave is off)" },
      { keys: ["/"], label: "Insert a block (at line start)" },
      { keys: ["[["], label: "Link to another note" },
    ],
  },
  {
    title: "Notes list",
    items: [
      { keys: [MOD, "A"], label: "Select all notes" },
      { keys: [MOD, "Click"], label: "Add to selection" },
      { keys: ["Shift", "Click"], label: "Select a range" },
    ],
  },
];

export default function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Keyboard shortcuts" size="lg">
      <div className="grid grid-cols-1 gap-x-8 gap-y-5 sm:grid-cols-2">
        {SHORTCUT_GROUPS.map((g) => (
          <section key={g.title} aria-label={g.title}>
            <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">{g.title}</h3>
            <ul className="flex flex-col">
              {g.items.map((it) => (
                <li key={it.label} className="flex min-h-8 items-center justify-between gap-3 border-b border-line text-[13px] last:border-b-0">
                  <span className="text-fg">{it.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {it.keys.map((k) => (
                      <Kbd key={k}>{k}</Kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
