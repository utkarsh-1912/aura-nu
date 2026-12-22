import React from "react";
import SwitchFromPage, { type SwitchGuide } from "./SwitchFromPage";
import { SRC } from "./sources";

export const NOTION_GUIDE: SwitchGuide = {
  slug: "notion",
  name: "Notion",
  metaTitle: "Switch from Notion",
  metaDescription: "Export your Notion workspace or pages as a .zip and import them into Aura, keeping the page hierarchy and links between pages.",
  heroTitle: "Move your Notion pages into Markdown notes",
  heroDescription:
    "Export from Notion and upload the .zip. Pages become Markdown notes, the page hierarchy becomes folders, and links between pages become [[wikilinks]].",
  rows: [
    { item: "Pages", outcome: "yes", detail: "Markdown and HTML pages from the export become notes. Notion's id suffixes are removed from names." },
    { item: "Page hierarchy", outcome: "yes", detail: "Parent pages and teamspaces become nested folders." },
    { item: "Links between pages", outcome: "yes", detail: "Become [[wikilinks]], so backlinks work in Aura." },
    { item: "Created, edited and Tags properties", outcome: "partial", detail: "Read from the property lines Notion writes at the top of database pages. Other properties stay in the note as text." },
    { item: "Databases", outcome: "no", detail: "Notion exports databases as CSV files. Each row's page is imported as a note, but the CSV table itself is not." },
    { item: "Callouts", outcome: "yes", detail: "Notion exports callouts as HTML. Aura converts them to quotes." },
    { item: "Checklists", outcome: "yes", detail: "Kept as Markdown checklists." },
    { item: "Images and uploaded files", outcome: "no", detail: "Listed in the preview. The files are not imported." },
    { item: "Large exports split into parts", outcome: "yes", detail: "Zips inside the export are opened, one level deep." },
    { item: "Comments, permissions and sharing", outcome: "no", detail: "Not in the export. Set up sharing again in Aura." },
  ],
  exportIntro: "You can export a whole workspace from Settings, or a single page with its subpages.",
  exportSteps: [
    "Whole workspace (desktop or web): open Settings, then General under Workspace, and choose Export all workspace content.",
    "Notion emails you a download link. Notion says the link expires after 7 days and large exports can take up to 30 hours.",
    "A single page: open the ••• menu at the top right, choose Export, pick Markdown & CSV, turn on Include subpages, and export.",
    "Download the .zip. You do not need to unzip it.",
  ],
  exportNotes: [
    "On Enterprise plans an owner can turn exports off. Guests need Full access to a page to export it.",
    "Your private pages are left out of a workspace export unless you turn on Include private pages.",
  ],
  exportSources: [SRC.notionExport],
  importChoice: "Notion .zip",
  importPick: "Choose files and select the .zip",
  featureIds: ["offline", "markdown", "ai", "encryption"],
};

export default function SwitchNotionPage() {
  return <SwitchFromPage guide={NOTION_GUIDE} />;
}
