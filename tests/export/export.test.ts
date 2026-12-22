import { describe, it, expect } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import type { Folder, Note } from "../../src/types";
import {
  baseName, exportNotesAsMarkdown, folderSegments, noteToMarkdown, notesInFolder, uniqueName, type FetchAttachment,
} from "../../src/features/export/markdownExport";
import { buildPrintHtml, printAttachments, PRINT_CSS } from "../../src/features/export/printExport";
import { parseFrontmatter } from "../../src/core/markdown";

const A = "att_aaaaaaaaaaaaaaaaaaaaaaaa";
const B = "att_bbbbbbbbbbbbbbbbbbbbbbbb";
const GONE = "att_gggggggggggggggggggggggg";
const note = (id: string, title: string, content: string, folder = "f1", extra: Partial<Note> = {}): Note => ({
  id, workspaceId: "w", title, content, tags: ["work"], isPinned: false, isShared: false, isFavorite: false, folder,
  createdAt: "2026-01-02T03:04:05.000Z", updatedAt: "2026-02-03T04:05:06.000Z", wordCount: 1, readingTime: 1, ...extra,
});
const folders: Folder[] = [
  { id: "f1", workspaceId: "w", name: "Work" },
  { id: "f2", workspaceId: "w", name: "Plans/2027", parentId: "f1" },
  { id: "f3", workspaceId: "w", name: "Elsewhere" },
];
const files: Record<string, { name: string; contentType: string; bytes: Uint8Array }> = {
  [A]: { name: "photo.png", contentType: "image/png", bytes: new Uint8Array([1, 2, 3]) },
  [B]: { name: "photo.png", contentType: "image/png", bytes: new Uint8Array([4, 5]) },
};
const fetchAttachment: FetchAttachment = async (id) => files[id] ?? null;

describe("Markdown export", () => {
  it("writes front matter that a re-import reads back", () => {
    const md = noteToMarkdown(note("n", "Q1: plan", "Body"));
    const { data, body } = parseFrontmatter(md);
    expect(data).toEqual({ title: "Q1: plan", tags: ["work"], created: "2026-01-02T03:04:05.000Z", updated: "2026-02-03T04:05:06.000Z" });
    expect(body.trim()).toBe("Body");
  });

  it("exports one note without attachments as a bare .md file", async () => {
    const r = await exportNotesAsMarkdown({ notes: [note("n", "Hello / World", "Hi")] }, fetchAttachment);
    expect(r.fileName).toBe("Hello - World.md");
    expect(r.mimeType).toBe("text/markdown");
    expect(strFromU8(r.bytes)).toContain("Hi\n");
  });

  it("zips one note with its attachments and relative links", async () => {
    const r = await exportNotesAsMarkdown({ notes: [note("n", "Trip", `![photo.png](/api/attachments/${A})\n[x](/api/attachments/${GONE})`)] }, fetchAttachment);
    expect(r.fileName).toBe("Trip.zip");
    expect(r.missing).toEqual([GONE]);
    const z = unzipSync(r.bytes);
    expect(Object.keys(z).sort()).toEqual(["Trip.md", "attachments/photo.png"]);
    const md = strFromU8(z["Trip.md"]);
    expect(md).toContain("![photo.png](attachments/photo.png)");
    expect(md).toContain(`[x](/api/attachments/${GONE})`); // kept, and reported as missing
    expect(z["attachments/photo.png"]).toEqual(files[A].bytes);
  });

  it("exports a folder tree with unique names and depth-correct attachment paths", async () => {
    const notes = [
      note("n1", "Plan", `![a](/api/attachments/${A})`),
      note("n2", "plan", "dupe title"),
      note("n3", "Deep", `![b](/api/attachments/${B}) ![a](/api/attachments/${A})`, "f2"),
      note("n4", "Trashed", "x", "f1", { isTrashed: true }),
      note("n5", "Outside", "x", "f3"),
    ];
    const inFolder = notesInFolder("f1", notes, folders);
    expect(inFolder.map((n) => n.id)).toEqual(["n1", "n2", "n3"]);
    const r = await exportNotesAsMarkdown({ notes: inFolder, folders, rootFolderId: "f1", name: "Work" }, fetchAttachment);
    expect(r).toMatchObject({ fileName: "Work.zip", notes: 3, attachments: 2, missing: [] });
    const z = unzipSync(r.bytes);
    expect(Object.keys(z).sort()).toEqual(["Plan.md", "Plans-2027/Deep.md", "attachments/photo (2).png", "attachments/photo.png", "plan (2).md"]);
    expect(strFromU8(z["Plan.md"])).toContain("![a](attachments/photo.png)");
    expect(strFromU8(z["Plans-2027/Deep.md"])).toContain("![b](../attachments/photo%20(2).png)".replace("(2)", "%282%29"));
    expect(strFromU8(z["Plans-2027/Deep.md"])).toContain("![a](../attachments/photo.png)");
  });

  it("names files safely", () => {
    expect(baseName("  ")).toBe("Untitled");
    expect(baseName("CON")).toBe("CON_");
    expect(baseName("a:b*c?")).toBe("abc");
    const used = new Set<string>();
    expect([uniqueName("A", used, ".md"), uniqueName("a", used, ".md"), uniqueName("A", used, ".md")]).toEqual(["A.md", "a (2).md", "A (3).md"]);
    expect(folderSegments("f2", folders)).toEqual(["Work", "Plans-2027"]);
    expect(folderSegments("f2", folders, "f1")).toEqual(["Plans-2027"]);
    expect(folderSegments("f3", folders, "f1")).toEqual([]);
  });
});

describe("print (PDF) export", () => {
  it("builds a print document with one page per note and resolved images", () => {
    const html = buildPrintHtml([
      note("n1", "First <b>", `# H\n\n![photo](/api/attachments/${A})\n\n[spec.pdf](/api/attachments/${B})\n\n<script>alert(1)</script>`),
      note("n2", "Second", "Text"),
    ], { imageUrl: (id) => (id === A ? "blob:http://localhost/123" : null), title: "Export" });
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(html).toContain("<title>Export</title>");
    expect(html).toContain(PRINT_CSS.trim().slice(0, 40));
    expect(html.match(/<article class="note">/g)).toHaveLength(2);
    expect(html).toContain("First &lt;b&gt;");
    expect(html).toContain('src="blob:http://localhost/123"');
    expect(html).toContain('<span class="attachment-file">spec.pdf (attached file)</span>');
    expect(html).not.toContain("<script>");
    expect(html).toContain("#work");
  });

  it("marks images that could not be loaded", () => {
    expect(printAttachments(`<p><img src="/api/attachments/${A}" alt="cat"></p>`, () => null)).toBe('<p><span class="attachment-missing">[Image not available: cat]</span></p>');
    expect(printAttachments('<img src="https://x.io/a.png">', () => null)).toBe('<img src="https://x.io/a.png">');
  });

  it("has a print stylesheet with page breaks between notes", () => {
    expect(PRINT_CSS).toContain("@page");
    expect(PRINT_CSS).toMatch(/\.note \{ break-after: page/);
  });
});
