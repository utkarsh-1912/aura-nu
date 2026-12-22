/** Fixes around the shared Evernote / Notion / Apple Notes / Markdown importers. Fixtures are synthetic. */
import { describe, it, expect } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { importNotionZip, importAppleNotesFiles } from "../../src/import";
import { calloutsToBlockquotes, fixNotionNotes, importEnexFile, notebookFromFileName, preprocessEnex, withHashtagTags } from "../../src/features/import/fixups";

const enex = (content: string, extra = "") => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE en-export SYSTEM "http://xml.evernote.com/pub/evernote-export4.dtd">
<en-export export-date="20261220T100000Z" application="Evernote" version="10.0">
  <note>
    <title>Synthetic checklist note</title>
    <created>20250102T030405Z</created>
    <updated>20250203T040506Z</updated>
    <tag>Errands</tag>
    ${extra}
    <content><![CDATA[<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE en-note SYSTEM "http://xml.evernote.com/pub/enml2.dtd"><en-note>${content}</en-note>]]></content>
  </note>
</en-export>`;

describe("Evernote fixes", () => {
  it("Evernote 10 checklists (--en-todo / --en-checked) keep their checkboxes", () => {
    const [n] = importEnexFile(enex(`<ul style="--en-todo:true;"><li style="--en-checked:true;"><div>Buy milk</div></li><li style="--en-checked:false;"><div>Call bank</div></li></ul>`), "Home.enex");
    expect(n.markdown).toContain("- [x] Buy milk\n- [ ] Call bank");
  });

  it("legacy <en-todo> checklists still work", () => {
    const [n] = importEnexFile(enex(`<div><en-todo checked="true"/>Old done</div><div><en-todo/>Old open</div>`), "Home.enex");
    expect(n.markdown).toContain("- [x] Old done\n- [ ] Old open");
  });

  it("note links become [[wikilinks]]; web links are kept", () => {
    const [n] = importEnexFile(enex(`<div>See <a href="evernote:///view/123/s1/abc-def/abc-def/">Trip plan</a> and <a href="https://www.evernote.com/shard/s1/nl/123/abc-def">Packing list</a> and <a href="https://example.com/x">site</a>.</div>`), "Travel.enex");
    expect(n.markdown).toContain("See [[Trip plan]] and [[Packing list]] and [site](https://example.com/x).");
  });

  it("the .enex file name becomes the notebook folder; generic names do not", () => {
    expect(importEnexFile(enex("<div>x</div>"), "exports/Work Projects.enex")[0].folderPath).toEqual(["Work Projects"]);
    expect(importEnexFile(enex("<div>x</div>"), "Export.enex")[0].folderPath).toEqual([]);
    expect(notebookFromFileName("Evernote (2).enex")).toBeUndefined();
    expect(notebookFromFileName("../Recipes.enex")).toBe("Recipes");
  });

  it("keeps titles, dates and tags from the shared importer", () => {
    const [n] = importEnexFile(enex("<div>x</div>"), "Home.enex");
    expect(n.title).toBe("Synthetic checklist note");
    expect(n.createdAt).toBe("2025-01-02T03:04:05.000Z");
    expect(n.tags).toEqual(["errands"]);
  });

  it("leaves ordinary lists alone", () => {
    expect(preprocessEnex("<ul><li>a</li></ul>")).toBe("<ul><li>a</li></ul>");
  });
});

const ID = "0123456789abcdef0123456789abcdef";
describe("Notion fixes", () => {
  it("callouts exported as <aside> HTML become blockquotes", () => {
    const zip = zipSync({ [`Space ${ID}/Note ${ID}.md`]: strToU8(`# Note\n\nIntro\n\n<aside>\n💡 Remember the <strong>deadline</strong>\n\n</aside>\n\nAfter`) });
    const [n] = fixNotionNotes(importNotionZip(zip));
    expect(n.markdown).toBe("Intro\n\n> 💡 Remember the deadline\n\nAfter");
    expect(n.markdown).not.toContain("<aside");
  });
  it("multi-paragraph callouts keep each line", () => {
    expect(calloutsToBlockquotes("<aside><p>One</p><p>Two</p></aside>").trim()).toBe("> One\n> Two");
  });
});

describe("Apple Notes and Markdown tags", () => {
  it("adds #hashtags from Apple Notes HTML/text exports to tags", () => {
    const notes = withHashtagTags(importAppleNotesFiles([
      { path: "Notes/Groceries.txt", content: "Groceries\nEggs #shopping #weekly" },
      { path: "Notes/Plain.html", content: "<html><body><h1>Plain</h1><p>No tags</p></body></html>" },
    ]));
    expect(notes.find((n) => n.title === "Groceries")!.tags.sort()).toEqual(["shopping", "weekly"]);
    expect(notes.find((n) => n.title === "Plain")!.tags).toEqual([]);
  });
});
