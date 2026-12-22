import React from "react";
import SwitchFromPage, { type SwitchGuide } from "./SwitchFromPage";
import { SRC } from "./sources";

export const OBSIDIAN_GUIDE: SwitchGuide = {
  slug: "obsidian",
  name: "Obsidian",
  metaTitle: "Switch from Obsidian",
  metaDescription: "Import an Obsidian vault into Aura: Markdown notes, folders, [[wikilinks]], front matter and #tags, with sharing and admin controls for teams.",
  heroTitle: "Bring your Obsidian vault to a team workspace",
  heroDescription:
    "There is nothing to export: an Obsidian vault is a folder of Markdown files. Choose the folder in Aura and your notes, folders and [[wikilinks]] come with it.",
  rows: [
    { item: "Markdown notes", outcome: "yes", detail: "Every .md file becomes a note." },
    { item: "Folders", outcome: "yes", detail: "The vault's folder structure is kept." },
    { item: "[[Wikilinks]]", outcome: "yes", detail: "Kept as they are. Backlinks work in Aura." },
    { item: "Front matter", outcome: "partial", detail: "title, tags, created and updated are read. Other properties are not kept." },
    { item: "#tags", outcome: "yes", detail: "Inline hashtags and front-matter tags become Aura tags." },
    { item: "Checklists", outcome: "yes", detail: "Kept as Markdown checklists." },
    { item: "Embedded images and files", outcome: "no", detail: "The embed text stays in the note, but the files are not imported." },
    { item: "Canvas and Bases files", outcome: "no", detail: "Skipped. Only Markdown files are imported." },
    { item: "Settings and plugins", outcome: "no", detail: "The .obsidian folder is skipped. Plugin syntax, such as queries, stays as plain text." },
  ],
  exportIntro: "Obsidian stores your notes as Markdown files in a vault, which is a folder on your computer. You import that folder directly.",
  exportSteps: [
    "Find your vault folder on disk. It is the folder you opened or created as a vault in Obsidian.",
    "If you use Obsidian Sync, let it finish syncing so the folder is up to date.",
    "In Aura's Import panel, choose that folder. Hidden folders such as .obsidian are skipped.",
  ],
  exportSources: [SRC.obsidianStorage],
  importChoice: "Markdown",
  importPick: "Choose folder and select the vault folder",
  context: [
    { text: "Obsidian shared vaults allow up to 20 collaborators. Each one needs their own Sync subscription, all have the same permissions as the owner except inviting, and there is no live co-editing on the same file.", source: SRC.obsidianCollab },
  ],
  featureIds: ["collab", "admin", "ai", "workflows"],
};

export default function SwitchObsidianPage() {
  return <SwitchFromPage guide={OBSIDIAN_GUIDE} />;
}
