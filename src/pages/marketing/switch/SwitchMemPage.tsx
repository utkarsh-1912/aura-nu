import React from "react";
import SwitchFromPage, { type SwitchGuide } from "./SwitchFromPage";
import { SRC } from "./sources";

export const MEM_GUIDE: SwitchGuide = {
  slug: "mem",
  name: "Mem",
  metaTitle: "Switch from Mem",
  metaDescription: "Mem shuts down on 15 January 2027. Export your notes from Mem and import them into Aura with collections, tags, dates and links between notes.",
  heroTitle: "Move your notes out of Mem before it shuts down",
  heroDescription:
    "Export from Mem, then import the ZIP into Aura. Collections become folders and tags, links between notes become [[wikilinks]], and checklists stay checklists.",
  notice: {
    heading: "Mem shuts down on 15 January 2027",
    body: "Mem says notes became read-only on 18 December 2026. You can still sign in, read and export until 15 January 2027. If you edit a note after exporting, export again.",
    updated: "2026-12-22",
    source: SRC.memPricing,
  },
  rows: [
    { item: "Note text", outcome: "yes", detail: "Imported as Markdown, one Aura note per file in the export's notes/ folder." },
    { item: "Titles", outcome: "yes", detail: "From the note's front matter or first heading, otherwise the file name." },
    { item: "Created and updated dates", outcome: "partial", detail: "Kept when the export records them (front matter or manifest.json). Mem's help does not document date fields, so notes without them are dated at import." },
    { item: "Collections", outcome: "yes", detail: "Each note goes in a folder under Mem named after its collection. A note in several collections is filed under the first alphabetically, and every collection is also added as a tag." },
    { item: "Tags and #hashtags", outcome: "yes", detail: "Front-matter tags and #hashtags in the text become Aura tags." },
    { item: "Links between notes", outcome: "yes", detail: "Links to other notes in the export become [[wikilinks]], so backlinks work. Links to notes missing from the export are flagged in the preview." },
    { item: "Checklists", outcome: "yes", detail: "Kept as Markdown checklists, checked state included." },
    { item: "Images and files", outcome: "no", detail: "Each one is replaced by an \"[attachment: name]\" marker and listed in the preview. Keep the attachments folder from your export." },
    { item: "Meeting transcripts", outcome: "partial", detail: "Mem says transcripts are included where available. Aura imports them as note text if they are in the note files. Not yet checked against a real Mem export." },
    { item: "Audio recordings", outcome: "no", detail: "Aura does not import audio. Mem only includes recordings if you select that option, so keep your ZIP." },
    { item: "Mem's export report", outcome: "yes", detail: "Items listed in export-report.md appear as notices in the import preview." },
    { item: "Legacy JSON export", outcome: "partial", detail: "Older Mem JSON exports (title, text, tags, dates) are accepted. This format comes from a public forum sample, not from Mem's documentation." },
    { item: "ENEX export (Mem's Bear or Evernote option)", outcome: "partial", detail: "Imports through Aura's Evernote importer, with collections as tags. Mem recommends the Markdown download if links and collection indexes matter. Use the ZIP if you can." },
  ],
  rowsFootnote:
    "Mem documents the ZIP's folders (notes, collections, attachments, export report) but not the contents of each file. Aura reads front matter, manifest.json and several link styles where present. Check a few notes after importing.",
  exportIntro: "Use Mem on your computer. Mem's own guide covers every option.",
  exportSteps: [
    "In Mem, open Settings > Exports.",
    "Click Start new export, choose My Computer, then Next.",
    "Review the options. Select audio recordings if you want a copy (Aura does not import audio). Click Start export.",
    "When the export is ready, click Download. Keep the original ZIP.",
    "If the export shows Needs attention, use Download original ZIP where it is offered, and read export-report.md.",
  ],
  exportNotes: [
    "Large libraries take a while to prepare, and only one export can be prepared at a time.",
    "You can upload the ZIP as it is, or extract it and choose the extracted folder in Aura.",
  ],
  exportSources: [SRC.memSaveCopy, SRC.memCheckMove, SRC.memMigration],
  importChoice: "Mem export",
  importPick: "Choose files for the .zip, or Choose folder for the extracted export",
  featureIds: ["markdown", "offline", "ai", "encryption"],
  otherSources: [SRC.memBearEvernote, SRC.capacitiesMem, SRC.logseqMemJson],
};

export default function SwitchMemPage() {
  return <SwitchFromPage guide={MEM_GUIDE} />;
}
