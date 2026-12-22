import React from "react";
import SwitchFromPage, { type SwitchGuide } from "./SwitchFromPage";
import { SRC } from "./sources";

export const APPLE_NOTES_GUIDE: SwitchGuide = {
  slug: "apple-notes",
  name: "Apple Notes",
  metaTitle: "Switch from Apple Notes",
  metaDescription: "Export notes from Apple Notes on a Mac as Markdown and import them into Aura. What moves, what does not, and how to do it.",
  heroTitle: "Take your Apple Notes to Aura",
  heroDescription:
    "Notes on a Mac can export a note as Markdown. Put the exported files in a folder and import the folder into Aura. Your #tags come with them.",
  rows: [
    { item: "Note text", outcome: "yes", detail: "Markdown, HTML and plain-text exports are imported, one note per file." },
    { item: "Titles", outcome: "yes", detail: "From the first heading, otherwise the first line or the file name." },
    { item: "Dates", outcome: "partial", detail: "Taken from the file or, for HTML, from date tags written by the exporter. A fresh export usually carries the export date, not the date you wrote the note." },
    { item: "Folders", outcome: "partial", detail: "Kept if you arrange the exported files in folders before importing. Otherwise everything lands in one folder." },
    { item: "#tags", outcome: "yes", detail: "Hashtags in the text become Aura tags." },
    { item: "Checklists and formatting", outcome: "partial", detail: "Kept as far as the exported Markdown or HTML carries them." },
    { item: "Attachments, drawings and scans", outcome: "no", detail: "Not imported." },
    { item: "Locked notes", outcome: "no", detail: "Unlock them in Notes before exporting." },
    { item: "The Notes library itself", outcome: "no", detail: "Aura does not read Apple's Notes database. Only exported files can be imported." },
  ],
  exportIntro: "Apple's guide describes exporting from Notes on a Mac, one note at a time.",
  exportSteps: [
    "In Notes on your Mac, click the note you want to export.",
    "Choose File > Export To, then choose Markdown.",
    "Optionally rename the file, then click Save. Save every note into the same folder, using subfolders if you want folders in Aura.",
    "Repeat for each note you want to bring over.",
  ],
  exportNotes: [
    "To move part of a note, select the text and choose Edit > Copy as Markdown, then paste it into an Aura note.",
    "Files from other exporter tools also work if they write one HTML, Markdown or text file per note.",
  ],
  exportSources: [SRC.appleNotesExport],
  importChoice: "Apple Notes export",
  importPick: "Choose folder and select the folder you saved the notes in",
  featureIds: ["markdown", "offline", "collab", "encryption"],
};

export default function SwitchAppleNotesPage() {
  return <SwitchFromPage guide={APPLE_NOTES_GUIDE} />;
}
