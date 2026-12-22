/**
 * Mem importer tests. Fixtures under tests/import/fixtures/ are SYNTHETIC: written for these tests to follow the
 * layout Mem documents (notes/, collections/, attachments/, export-report.md) plus the undocumented parts the
 * importer handles defensively (front matter, manifest.json, legacy JSON). No real user data.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { zipSync } from "fflate";
import {
  detectZipKind, importMemFiles, importMemJson, importMemZip, isMemExportPaths, looksLikeMemJson, normalizeChecklists,
} from "../../src/features/import/mem";
import { classifyFiles, planImport } from "../../src/features/import/plan";
import { ImportError } from "../../src/import";

const FIX = path.join(__dirname, "fixtures");
const EXPORT = path.join(FIX, "mem-export");

function walk(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    return d.isDirectory() ? walk(full, base) : [path.relative(base, full).replace(/\\/g, "/")];
  });
}
const exportFiles = () => walk(EXPORT);
/** Zip the fixture folder the way Mem's download is shaped, under a top-level folder. */
const exportZip = (prefix = "Mem export 2026-12-20/") =>
  zipSync(Object.fromEntries(exportFiles().map((p) => [prefix + p, new Uint8Array(fs.readFileSync(path.join(EXPORT, p)))])));

const byTitle = <T extends { title: string }>(notes: T[], t: string) => {
  const n = notes.find((x) => x.title === t);
  if (!n) throw new Error(`no note titled ${t}; have ${notes.map((x) => x.title).join(", ")}`);
  return n;
};

describe("Mem ZIP export", () => {
  const notes = importMemZip(exportZip());

  it("imports every note in notes/ and nothing else", () => {
    expect(notes.map((n) => n.title).sort()).toEqual(["Hiring loop", "Q1 planning", "Weekly review"]);
    expect(notes.every((n) => n.source === "mem")).toBe(true);
  });

  it("keeps titles and removes the duplicated leading heading", () => {
    const q1 = byTitle(notes, "Q1 planning");
    expect(q1.markdown.startsWith("Synthetic fixture note")).toBe(true);
    expect(q1.markdown).not.toMatch(/^# Q1 planning/m);
  });

  it("reads dates from front matter, then manifest.json, and never invents them", () => {
    expect(byTitle(notes, "Q1 planning").createdAt).toBe("2026-01-05T09:30:00.000Z");
    expect(byTitle(notes, "Q1 planning").updatedAt).toBe("2026-02-11T16:02:10.000Z");
    expect(byTitle(notes, "Hiring loop").createdAt).toBe("2025-11-20T08:00:00.000Z");
    expect(byTitle(notes, "Hiring loop").updatedAt).toBe("2026-01-15T10:00:00.000Z");
    expect(byTitle(notes, "Weekly review").createdAt).toBeUndefined();
  });

  it("maps collections to a folder under Mem plus a tag for each collection", () => {
    const hiring = byTitle(notes, "Hiring loop");
    expect(hiring.folderPath).toEqual(["Mem", "People"]); // alphabetical first of People, Projects
    expect(hiring.tags).toEqual(expect.arrayContaining(["people", "projects", "hiring"]));
    expect(hiring.warnings?.some((w) => /2 collections/.test(w))).toBe(true);
    expect(byTitle(notes, "Q1 planning").folderPath).toEqual(["Mem", "Projects"]);
    expect(byTitle(notes, "Weekly review").folderPath).toEqual(["Mem"]);
  });

  it("merges front-matter tags, collections and #hashtags without duplicates", () => {
    const q1 = byTitle(notes, "Q1 planning");
    expect(q1.tags.sort()).toEqual(["planning", "projects", "q1"]);
  });

  it("turns links between mems into [[wikilinks]] and flags links to notes outside the export", () => {
    const q1 = byTitle(notes, "Q1 planning");
    expect(q1.markdown).toContain("see [[Hiring loop]] and [[Weekly review]]");
    const hiring = byTitle(notes, "Hiring loop");
    expect(hiring.markdown).toContain("Back to [[Q1 planning]]");
    expect(hiring.markdown).toContain("[[Deleted note|Old doc]]");
    expect(hiring.warnings?.some((w) => /1 link\(s\) point to notes that are not in this export/.test(w))).toBe(true);
    expect(byTitle(notes, "Weekly review").markdown).toContain("Update [[Q1 planning]]");
  });

  it("keeps external links untouched", () => {
    expect(byTitle(notes, "Q1 planning").markdown).toContain("[Example site](https://example.com/plan)");
  });

  it("normalises checklists, leaving code blocks alone", () => {
    const q1 = byTitle(notes, "Q1 planning").markdown;
    expect(q1).toContain("- [x] Draft the roadmap\n- [x] Share with the team\n- [ ] Book the offsite\n- [ ] Review budget");
    const weekly = byTitle(notes, "Weekly review").markdown;
    expect(weekly).toContain("- [ ] Inbox zero\n- [x] Update");
    expect(weekly).toContain("- [X] this checkbox is inside a code block");
  });

  it("replaces attachment embeds with a marker and reports them as metadata with their size", () => {
    const q1 = byTitle(notes, "Q1 planning");
    expect(q1.markdown).toContain("[attachment: whiteboard.png]");
    expect(q1.markdown).not.toContain("../attachments/");
    expect(q1.attachments).toEqual([{ name: "whiteboard.png", size: "synthetic-binary-placeholder".length, path: "../attachments/whiteboard.png" }]);
  });

  it("surfaces export-report.md items as notices", () => {
    const all = notes.flatMap((n) => n.warnings ?? []);
    expect(all.filter((w) => w.startsWith("Mem export report:"))).toHaveLength(2);
    expect(all.some((w) => /scan\.pdf/.test(w))).toBe(true);
  });

  it("plans into folders and notes through the shared planner", () => {
    let i = 0;
    const plan = planImport(notes, [], "w", () => `id${++i}`);
    expect(plan.notes).toHaveLength(3);
    expect(plan.folderSummary.map((f) => f.path)).toEqual(["Mem", "Mem / People", "Mem / Projects"]);
    expect(plan.warnings[0]).toMatch(/1 attachment/);
  });

  it("supports a custom or empty root folder", () => {
    expect(importMemZip(exportZip(""), { rootFolder: "" }).find((n) => n.title === "Weekly review")!.folderPath).toEqual([]);
  });
});

describe("Mem export as an extracted folder", () => {
  const picked = exportFiles().map((p) => `Mem export/${p}`);

  it("is recognised by path layout and routed to the Mem importer in auto-detect", () => {
    expect(isMemExportPaths(picked)).toBe(true);
    const { groups, skipped } = classifyFiles(picked.map((p) => ({ path: p, size: 10 })), "auto");
    expect(groups.map((g) => g.kind)).toEqual(["mem"]);
    expect(skipped.map((s) => s.reason)).toEqual(["Mem attachment (only note text is imported)"]);
  });

  it("gives the same notes as the ZIP", () => {
    const files = exportFiles()
      .filter((p) => /\.(md|json)$/.test(p))
      .map((p) => ({ path: `Mem export/${p}`, content: fs.readFileSync(path.join(EXPORT, p), "utf-8"), modifiedAt: "2026-12-20T00:00:00Z" }));
    const notes = importMemFiles(files);
    expect(notes.map((n) => n.title).sort()).toEqual(["Hiring loop", "Q1 planning", "Weekly review"]);
    // File modification time is the export time, so it is not used as a note date.
    expect(notes.find((n) => n.title === "Weekly review")!.updatedAt).toBeUndefined();
  });

  it("does not mistake an ordinary Markdown folder or a Notion export for Mem", () => {
    expect(isMemExportPaths(["vault/notes/a.md", "vault/b.md"])).toBe(false);
    expect(isMemExportPaths(["Space 0123456789abcdef0123456789abcdef/notes/x.md", "collections/y.md"])).toBe(false);
    expect(classifyFiles([{ path: "a.md", size: 1 }], "auto").groups[0].kind).toBe("markdown");
  });
});

describe("ZIP sniffing", () => {
  it("routes a Mem ZIP to Mem and anything else to Notion", () => {
    expect(detectZipKind(exportZip())).toBe("mem");
    const notion = zipSync({ "Space 0123456789abcdef0123456789abcdef/Page 0123456789abcdef0123456789abcdef.md": new TextEncoder().encode("# Page") });
    expect(detectZipKind(notion)).toBe("notion");
    expect(detectZipKind(new Uint8Array([1, 2, 3]))).toBe("notion");
  });
  it("explicit Mem source accepts zip, md and json", () => {
    const { groups } = classifyFiles(["a.zip", "b.md", "c.json", "d.enex"].map((p) => ({ path: p, size: 1 })), "mem");
    expect(groups).toEqual([{ kind: "mem", paths: ["a.zip", "b.md", "c.json"] }]);
  });
});

describe("legacy Mem JSON export", () => {
  const text = fs.readFileSync(path.join(FIX, "mem-legacy.json"), "utf-8");
  const notes = importMemJson(text);

  it("reads title, markdown, tags and dates (ISO and epoch)", () => {
    const r = byTitle(notes, "Reading list");
    expect(r.createdAt).toBe("2023-07-17T17:56:24.278Z");
    expect(r.updatedAt).toBe("2024-04-25T03:38:50.386Z");
    expect(r.tags.sort()).toEqual(["personal", "reading"]);
    expect(r.markdown).toContain("- [ ] Book one\n- [x] Book two");
    const ideas = byTitle(notes, "Ideas");
    expect(ideas.createdAt).toBe("2023-11-14T22:13:20.000Z");
    expect(ideas.updatedAt).toBe("2023-11-14T22:13:20.000Z");
  });

  it("resolves mem.ai note URLs to [[wikilinks]] by id", () => {
    expect(byTitle(notes, "Reading list").markdown).toContain("Related: [[Ideas]]");
  });

  it("accepts wrapped arrays and alias fields, and rejects other JSON", () => {
    const wrapped = JSON.stringify({ mems: [{ id: "x", title: "T", content: "body #tag" }] });
    expect(looksLikeMemJson(wrapped)).toBe(true);
    const [n] = importMemJson(wrapped);
    expect(n.markdown).toBe("body #tag");
    expect(n.tags).toEqual(["tag"]);
    expect(looksLikeMemJson('{"name":"package"}')).toBe(false);
    expect(() => importMemJson("[]")).toThrow(ImportError);
    expect(() => importMemJson("not json")).toThrow(/not a Mem JSON export/);
  });

  it("routes .json to Mem in auto-detect", () => {
    expect(classifyFiles([{ path: "mem.json", size: 5 }], "auto").groups).toEqual([{ kind: "mem", paths: ["mem.json"] }]);
  });
});

describe("defensive handling", () => {
  it("uses the file name when there is no title or heading", () => {
    const [n] = importMemFiles([{ path: "notes/plain note.md", content: "just text" }]);
    expect(n.title).toBe("plain note");
    expect(n.folderPath).toEqual(["Mem"]);
  });
  it("tolerates a malformed manifest", () => {
    const notes = importMemFiles([{ path: "manifest.json", content: "{oops" }, { path: "notes/a.md", content: "# A\n\nx" }]);
    expect(notes.map((n) => n.title)).toEqual(["A"]);
  });
  it("throws a clear error when the selection has no Mem notes", () => {
    expect(() => importMemFiles([{ path: "collections/X.md", content: "# X" }])).toThrow(/no Mem notes found/);
  });
  it("caps the number of notes", () => {
    const files = Array.from({ length: 5 }, (_, i) => ({ path: `notes/n${i}.md`, content: `# N${i}` }));
    expect(importMemFiles(files, { maxNotes: 2 })).toHaveLength(2);
  });
  it("blocks path traversal in zip entries", () => {
    const zip = zipSync({ "../../notes/evil.md": new TextEncoder().encode("# Evil"), "collections/C.md": new TextEncoder().encode("# C") });
    const [n] = importMemZip(zip);
    expect(n.title).toBe("Evil");
    expect(n.folderPath).toEqual(["Mem"]);
  });
  it("normalizeChecklists handles unicode boxes", () => {
    expect(normalizeChecklists("☐ open\n☑ done")).toBe("- [ ] open\n- [x] done");
  });
});
