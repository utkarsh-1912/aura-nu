import type { SourceLink } from "../switch/SwitchFromPage";
import { SRC as SWITCH_SRC } from "../switch/sources";

/**
 * Every external page the comparison pages cite, with the date it was read.
 * Entries read on 2026-12-14 come from docs/research/market-research-2026-12.md (section 10 and appendix A);
 * entries read on 2026-12-22 were re-read for these pages or are shared with the switch guides. Re-read a page and update `read` when the copy
 * that depends on it changes. Anything that no source here supports is marked "unverified" on the page.
 */
export const CMP_SRC = {
  notionPricing: { label: "Notion pricing", href: "https://www.notion.com/pricing", publisher: "Notion", read: "2026-12-22" },
  notionReleases: { label: "Notion releases", href: "https://www.notion.com/releases", publisher: "Notion", read: "2026-12-14" },
  notionSecurity: { label: "Notion security", href: "https://www.notion.com/security", publisher: "Notion", read: "2026-12-22" },
  notionOffline: { label: "Notion 2.53 release notes (offline mode, MCP server)", href: "https://www.notion.com/releases/2025-08-19", publisher: "Notion", read: "2026-12-14" },
  notionConnectors: {
    label: "Use AI connectors to access more of your team's knowledge",
    href: "https://www.notion.com/help/guides/use-ai-connectors-to-access-more-of-your-teams-knowledge",
    publisher: "Notion",
    read: "2026-12-14",
  },
  notionDevelopers: { label: "Notion developers", href: "https://developers.notion.com/", publisher: "Notion", read: "2026-12-22" },
  notionExport: SWITCH_SRC.notionExport,
  obsidianPricing: { label: "Obsidian pricing", href: "https://obsidian.md/pricing", publisher: "Obsidian", read: "2026-12-22" },
  obsidianStorage: SWITCH_SRC.obsidianStorage,
  obsidianCollab: SWITCH_SRC.obsidianCollab,
  obsidianBases: { label: "Obsidian 1.9.0 changelog (Bases)", href: "https://obsidian.md/changelog/2025-05-21-desktop-v1.9.0", publisher: "Obsidian", read: "2026-12-14" },
  obsidianBasesApi: { label: "Obsidian 1.10.0 changelog (Bases API)", href: "https://obsidian.md/changelog/2025-10-01-desktop-v1.10.0/", publisher: "Obsidian", read: "2026-12-14" },
  evernotePlans: { label: "Evernote compare plans", href: "https://evernote.com/compare-plans", publisher: "Evernote", read: "2026-12-22" },
  evernotePlanChanges: SWITCH_SRC.evernotePlans,
  evernoteExport: SWITCH_SRC.evernoteExport,
  appleNotesExport: SWITCH_SRC.appleNotesExport,
  appleNotesShare: { label: "Share and collaborate on notes on iPhone", href: "https://support.apple.com/guide/iphone/share-and-collaborate-iphe4d04f674/ios", publisher: "Apple", read: "2026-12-22" },
  appleNotesLock: { label: "Lock notes on iPhone", href: "https://support.apple.com/guide/iphone/lock-notes-iphf177bb154/ios", publisher: "Apple", read: "2026-12-22" },
  appleNotes9to5: {
    label: "Here's everything new for Apple Notes in iOS 26",
    href: "https://9to5mac.com/2025/06/12/heres-everything-new-for-apple-notes-in-ios-26/",
    publisher: "9to5Mac, third party",
    read: "2026-12-14",
  },
  appleNotesInsider: {
    label: "Markdown and menu bars: how Apple Notes on iPadOS 26 has matured",
    href: "https://appleinsider.com/articles/25/06/11/markdown-and-menu-bars-how-apple-notes-on-ipados-26-has-matured",
    publisher: "AppleInsider, third party",
    read: "2026-12-14",
  },
} satisfies Record<string, SourceLink>;
