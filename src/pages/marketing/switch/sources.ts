import type { SourceLink } from "./SwitchFromPage";

/**
 * Every external page the switch pages cite, with the date it was read for this content.
 * Re-read and update `read` when the copy that depends on a source changes.
 */
export const SRC = {
  memPricing: { label: "Mem pricing: \"Mem is winding down\"", href: "https://get.mem.ai/pricing", publisher: "Mem", read: "2026-12-22" },
  memMigration: { label: "Move your notes from Mem", href: "https://help.mem.ai/migration", publisher: "Mem", read: "2026-12-22" },
  memSaveCopy: { label: "Save a copy of your notes", href: "https://help.mem.ai/migration/save-a-copy", publisher: "Mem", read: "2026-12-22" },
  memCheckMove: { label: "Check your move", href: "https://help.mem.ai/migration/check-your-move", publisher: "Mem", read: "2026-12-22" },
  memBearEvernote: { label: "Move to Bear or Evernote (ENEX)", href: "https://help.mem.ai/migration/bear-evernote", publisher: "Mem", read: "2026-12-22" },
  capacitiesMem: { label: "Import from Mem", href: "https://docs.capacities.io/migration/import-from-mem", publisher: "Capacities, third party", read: "2026-12-22" },
  logseqMemJson: { label: "Unable to import .json file from Mem (forum thread with a sample)", href: "https://discuss.logseq.com/t/unable-to-import-json-file-from-mem/26679", publisher: "Logseq forum, third party", read: "2026-12-22" },
  evernoteExport: { label: "Export notes and notebooks as ENEX or HTML", href: "https://help.evernote.com/hc/articles/209005557", publisher: "Evernote", read: "2026-12-22" },
  evernotePlans: { label: "Evernote plan changes (Personal and Professional retired)", href: "https://help.evernote.com/hc/en-us/articles/46317642175763", publisher: "Evernote", read: "2026-12-14" },
  notionExport: { label: "Export your content", href: "https://www.notion.com/help/export-your-content", publisher: "Notion", read: "2026-12-22" },
  appleNotesExport: { label: "Import, export, and print notes on Mac", href: "https://support.apple.com/guide/notes/not201900c07/mac", publisher: "Apple", read: "2026-12-22" },
  obsidianStorage: { label: "How Obsidian stores data", href: "https://obsidian.md/help/data-storage", publisher: "Obsidian", read: "2026-12-22" },
  obsidianCollab: { label: "Collaborate on a shared vault", href: "https://obsidian.md/help/sync/collaborate", publisher: "Obsidian", read: "2026-12-22" },
} satisfies Record<string, SourceLink>;
