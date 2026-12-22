import React from "react";
import SwitchFromPage, { type SwitchGuide } from "./SwitchFromPage";
import { SRC } from "./sources";

export const EVERNOTE_GUIDE: SwitchGuide = {
  slug: "evernote",
  name: "Evernote",
  metaTitle: "Switch from Evernote",
  metaDescription: "Export notebooks from Evernote as .enex and import them into Aura with titles, dates, tags, checklists and links between notes.",
  heroTitle: "Bring your Evernote notebooks to Aura",
  heroDescription:
    "Export each notebook as an .enex file and import them together. Notes arrive as Markdown with their tags, dates and checklists, each notebook in its own folder.",
  rows: [
    { item: "Note text and formatting", outcome: "yes", detail: "Converted to Markdown: headings, lists, links, bold and italic." },
    { item: "Titles", outcome: "yes", detail: "Kept as they are." },
    { item: "Created and updated dates", outcome: "yes", detail: "Read from the .enex file." },
    { item: "Tags", outcome: "yes", detail: "Kept, in lower case." },
    { item: "Notebooks", outcome: "partial", detail: "An .enex file does not record its notebook, so Aura names the folder after the file. Keep the notebook name as the file name when you export. Stacks are not kept." },
    { item: "Checklists", outcome: "yes", detail: "Both older checkboxes and current Evernote checklists become Markdown checklists, checked state included." },
    { item: "Links between notes", outcome: "yes", detail: "Evernote note links become [[wikilinks]] to the linked note's title, so they resolve when that note is imported too." },
    { item: "Images, PDFs and other attachments", outcome: "no", detail: "Each one is replaced by an \"[attachment: type]\" marker and listed in the preview. The file data is not imported." },
    { item: "Encrypted text", outcome: "no", detail: "Replaced by \"[encrypted text omitted]\". Decrypt it in Evernote first if you need it." },
    { item: "Reminders and tasks", outcome: "no", detail: "Not imported." },
  ],
  exportIntro: "Exports run in the Evernote desktop app, one notebook (or a selection of notes) at a time.",
  exportSteps: [
    "Open the Evernote desktop app. Evernote says exporting is not available on Evernote Web.",
    "Select the notebook, or the notes, you want to export.",
    "Right-click (or open the notebook's More actions menu) and choose Export.",
    "Choose ENEX as the format and save the file. Keep the notebook's name as the file name.",
    "Repeat for each notebook, then import all the .enex files into Aura at once.",
  ],
  exportSources: [SRC.evernoteExport],
  importChoice: "Evernote .enex",
  importPick: "Choose files and select every .enex file",
  context: [{ text: "Evernote has retired its Personal and Professional plans and replaced them with new ones.", source: SRC.evernotePlans }],
  featureIds: ["markdown", "offline", "workflows", "encryption"],
};

export default function SwitchEvernotePage() {
  return <SwitchFromPage guide={EVERNOTE_GUIDE} />;
}
