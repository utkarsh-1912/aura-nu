/**
 * Importers carrying attachments: placeholders in the Markdown, bytes on the attachment, then upload + rewrite.
 * All inputs are synthetic.
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";
import { importEnex, importMarkdownFiles, importNotionZip } from "../../src/import";
import { importEnexFile } from "../../src/features/import/fixups";
import { importMemZip } from "../../src/features/import/mem";
import { planImport } from "../../src/features/import/plan";
import { rewriteImportRefs, uploadImportAttachments } from "../../src/features/attachments/importUpload";
import { AttachmentError, type UploadedAttachment } from "../../src/features/attachments/client";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const PDF = strToU8("%PDF-1.4 synthetic");
const md5 = (b: Uint8Array) => createHash("md5").update(b).digest("hex");
const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64").replace(/(.{20})/g, "$1\n");

function enex(resources: Array<{ bytes: Uint8Array; mime: string; name: string }>, body: string) {
  const res = resources.map((r) => `<resource><data encoding="base64">${b64(r.bytes)}</data><mime>${r.mime}</mime><resource-attributes><file-name>${r.name}</file-name></resource-attributes></resource>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?><en-export><note><title>Trip</title><content><![CDATA[<?xml version="1.0"?><en-note>${body}</en-note>]]></content>${res}</note></en-export>`;
}

describe("Evernote resources", () => {
  const xml = enex(
    [{ bytes: PNG, mime: "image/png", name: "map.png" }, { bytes: PDF, mime: "application/pdf", name: "ticket.pdf" }],
    `<div>Before</div><en-media hash="${md5(PNG)}" type="image/png"/><div>After</div>`,
  );

  it("keeps the old marker behaviour by default", () => {
    const [n] = importEnex(xml);
    expect(n.markdown).toContain("[attachment: image/png]");
    expect(n.attachments.every((a) => !a.bytes && !a.ref)).toBe(true);
  });

  it("embeds resources by MD5 in place and appends unreferenced ones", () => {
    const [n] = importEnexFile(xml, "Travel.enex", undefined, { attachments: true });
    expect(n.folderPath).toEqual(["Travel"]);
    expect(n.markdown).toBe("Before\n\n![map.png](aura-import:0)\n\nAfter\n\n[ticket.pdf](aura-import:1)");
    expect(n.attachments.map((a) => [a.name, a.ref, a.bytes?.length])).toEqual([["map.png", "aura-import:0", PNG.length], ["ticket.pdf", "aura-import:1", PDF.length]]);
  });

  it("leaves files over the per-file limit as markers", () => {
    const [n] = importEnex(xml, undefined, { attachments: true, maxAttachmentBytes: 10 });
    expect(n.markdown).toContain("[attachment: image/png]");
    expect(n.attachments[0].ref).toBeUndefined();
    expect(n.warnings?.some((w) => /not imported/.test(w))).toBe(true);
  });
});

describe("Notion assets", () => {
  const zip = zipSync({
    "Export/Trip abcdef0123456789abcdef0123456789.md": strToU8("# Trip\n\n![](Trip%20abcdef0123456789abcdef0123456789/map.png)\n\n[Ticket](Trip%20abcdef0123456789abcdef0123456789/ticket.pdf)\n\n[Other](Other%20page%200123456789abcdef0123456789abcdef.md)"),
    "Export/Trip abcdef0123456789abcdef0123456789/map.png": PNG,
    "Export/Trip abcdef0123456789abcdef0123456789/ticket.pdf": PDF,
    "Export/Trip abcdef0123456789abcdef0123456789/huge.pdf": new Uint8Array(64),
  });

  it("inflates referenced assets and links them per page", () => {
    const [n] = importNotionZip(zip, undefined, 0, { attachments: true });
    expect(n.title).toBe("Trip");
    expect(n.markdown).toContain("![map.png](aura-import:0)");
    expect(n.markdown).toContain("[ticket.pdf](aura-import:1)");
    expect(n.markdown).toContain("[[Other page|Other]]");
    expect(n.attachments.map((a) => a.name)).toEqual(["map.png", "ticket.pdf"]);
    expect(n.attachments[0].bytes).toEqual(PNG);
  });

  it("does not inflate oversize files and still reads the pages", () => {
    const [n] = importNotionZip(zip, undefined, 0, { attachments: true, maxAttachmentBytes: 16 });
    expect(n.markdown).toContain("![map.png](aura-import:0)");
    expect(n.markdown).toContain("[attachment: ticket.pdf]");
  });
});

describe("Markdown folder assets", () => {
  const files = [
    { path: "Vault/Daily/2026-12-01.md", content: "Look: ![](../img/cat.png)\n\n![[diagram.png]]\n\n![[Other note]]\n\n[spec](../docs/spec.pdf)\n\n[web](https://example.com/a.png)" },
  ];
  const assets = [
    { path: "Vault/img/cat.png", size: 11 }, { path: "Vault/attachments/diagram.png", size: 11 }, { path: "Vault/docs/spec.pdf", size: 18 },
  ];

  it("resolves relative links and Obsidian embeds by file name", () => {
    const [n] = importMarkdownFiles(files, { attachments: true, assets });
    // Obsidian embeds are resolved first, so they get the lower indexes; order is irrelevant to the upload.
    expect(n.markdown).toBe("Look: ![cat.png](aura-import:1)\n\n![diagram.png](aura-import:0)\n\n![[Other note]]\n\n[spec.pdf](aura-import:2)\n\n[web](https://example.com/a.png)");
    expect(n.attachments.map((a) => a.path)).toEqual(["Vault/attachments/diagram.png", "Vault/img/cat.png", "Vault/docs/spec.pdf"]);
    expect(n.attachments.every((a) => !a.bytes)).toBe(true); // read later from the picked files
  });

  it("is unchanged without the option", () => {
    expect(importMarkdownFiles(files)[0].markdown).toContain("![](../img/cat.png)");
  });
});

describe("Mem attachments", () => {
  const EXPORT = path.join(__dirname, "..", "import", "fixtures", "mem-export");
  const walk = (dir: string, base = dir): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    return d.isDirectory() ? walk(full, base) : [path.relative(base, full).replace(/\\/g, "/")];
  });
  const tree = Object.fromEntries(walk(EXPORT).map((p) => [`Mem/${p}`, new Uint8Array(fs.readFileSync(path.join(EXPORT, p)))]));
  tree["Mem/attachments/whiteboard.png"] = PNG; // the fixture's placeholder bytes are not an image

  it("inflates referenced attachments from the ZIP", () => {
    const notes = importMemZip(zipSync(tree), { attachments: true });
    const q1 = notes.find((n) => n.title === "Q1 planning")!;
    expect(q1.markdown).toContain("![whiteboard.png](aura-import:0)");
    expect(q1.attachments[0]).toMatchObject({ name: "whiteboard.png", ref: "aura-import:0", path: "Mem/attachments/whiteboard.png" });
    expect(q1.attachments[0].bytes).toEqual(PNG);
  });
});

describe("planning and uploading", () => {
  const att = (id: string, contentType: string): UploadedAttachment => ({
    id, name: "x", contentType, kind: contentType.startsWith("image/") ? "image" : "file", size: 1, sha256: "", noteIds: [], createdAt: "", url: "",
  });
  const ID1 = "att_aaaaaaaaaaaaaaaaaaaaaaaa";

  it("plans pending uploads per note, uploads them with the note id and rewrites references", async () => {
    const xml = enex([{ bytes: PNG, mime: "image/png", name: "map.png" }, { bytes: PDF, mime: "application/pdf", name: "ticket.pdf" }], `<en-media hash="${md5(PNG)}" type="image/png"/>`);
    const imported = importEnexFile(xml, "Travel.enex", undefined, { attachments: true });
    let i = 0;
    const plan = planImport(imported, [], "w", () => `note${++i}`);
    expect(plan.pendingAttachments).toEqual([{ noteId: "note2", items: imported[0].attachments }]);
    expect(plan.warnings[0]).toBe("2 attachments will be uploaded with the notes.");
    const calls: Array<{ name?: string; noteId?: string; type: string; contentType?: string }> = [];
    const progress: string[] = [];
    const report = await uploadImportAttachments(plan, {
      upload: async (blob, o) => {
        calls.push({ name: o.name, noteId: o.noteId, type: blob.type, contentType: o.contentType });
        if (o.name === "ticket.pdf") throw new AttachmentError("This file type is not supported.", "type_not_allowed", 415);
        return att(ID1, "image/png");
      },
      onProgress: (d, t) => progress.push(`${d}/${t}`),
    });
    expect(calls.map((c) => [c.name, c.noteId, c.contentType])).toEqual([["map.png", "note2", "image/png"], ["ticket.pdf", "note2", "application/pdf"]]);
    expect(report.uploaded).toBe(1);
    expect(report.failed).toEqual([{ noteTitle: "Trip", name: "ticket.pdf", reason: "This file type is not supported." }]);
    expect(report.notes[0].content).toBe(`![map.png](/api/attachments/${ID1})\n\n[attachment: ticket.pdf]`);
    expect(report.notes[0].content).not.toContain("aura-import:");
    expect(progress.at(-1)).toBe("2/2");
  });

  it("reads folder assets lazily, sniffs wrong names and stops after a sign-in failure", async () => {
    const [n] = importMarkdownFiles([{ path: "V/a.md", content: "![](cat.jpg)\n\n![](dog.png)" }], { attachments: true, assets: [{ path: "V/cat.jpg", size: 11 }, { path: "V/dog.png", size: 11 }] });
    const plan = planImport([n], [], "w", () => "n1");
    let uploads = 0;
    const report = await uploadImportAttachments(plan, {
      concurrency: 1,
      loadBytes: async () => PNG,
      upload: async (_b, o) => {
        uploads++;
        expect(o.contentType).toBe("image/png"); // cat.jpg is really a PNG
        throw new AttachmentError("Sign in", "http_401", 401);
      },
    });
    expect(uploads).toBe(1);
    expect(report.failed.map((f) => f.reason)).toEqual(["Sign in", "not uploaded"]);
    expect(report.notes[0].content).toBe("[attachment: cat.jpg]\n\n[attachment: dog.png]");
  });

  it("rewrites file placeholders as links when the upload turned out not to be an image", () => {
    const md = rewriteImportRefs("![scan](aura-import:0) ![x](aura-import:1)", [{ name: "scan", size: 1, ref: "aura-import:0" }, { name: "x", size: 1, ref: "aura-import:1" }],
      (ref) => (ref === "aura-import:0" ? att(ID1, "application/pdf") : null));
    expect(md).toBe(`[scan](/api/attachments/${ID1}) [attachment: x]`);
  });
});
