import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  canonicalType, resolveImportType, safeFileName, sniffType, typeForFile, verifyContent,
} from "../../src/features/attachments/mime";
import {
  attachmentMarkdown, findAttachmentIds, normalizeAttachmentRefs, parseAttachmentRef, rewriteAttachmentRefs,
} from "../../src/features/attachments/refs";
import { base64ToBytes, md5Hex } from "../../src/import/md5";
import { markdownToHtml, htmlToMarkdown } from "../../src/core/markdown";

const b = (...xs: Array<number | string>) => new Uint8Array(xs.flatMap((x) => (typeof x === "string" ? [...Buffer.from(x, "latin1")] : [x])));
const PNG = b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, "rest");
const ID = "att_abcdefghijklmnopqrstuvwx";

describe("content sniffing", () => {
  it("accepts matching signatures", () => {
    expect(verifyContent("image/png", PNG)).toMatchObject({ ok: true, kind: "image" });
    expect(verifyContent("image/jpeg", b(0xff, 0xd8, 0xff, 0xe0))).toMatchObject({ ok: true });
    expect(verifyContent("image/jpg", b(0xff, 0xd8, 0xff, 0xe0))).toMatchObject({ ok: true, type: "image/jpeg" });
    expect(verifyContent("image/gif", b("GIF89a..."))).toMatchObject({ ok: true });
    expect(verifyContent("image/webp", b("RIFF", 0, 0, 0, 0, "WEBPVP8 "))).toMatchObject({ ok: true });
    expect(verifyContent("audio/wav", b("RIFF", 0, 0, 0, 0, "WAVEfmt "))).toMatchObject({ ok: true });
    expect(verifyContent("application/pdf; charset=binary", b("%PDF-1.4"))).toMatchObject({ ok: true });
    expect(verifyContent("video/mp4", b(0, 0, 0, 0x18, "ftypisom", 0, 0, 0, 0, "isomiso2"))).toMatchObject({ ok: true });
    expect(verifyContent("image/heic", b(0, 0, 0, 0x18, "ftypheic", 0, 0, 0, 0, "mif1heic"))).toMatchObject({ ok: true });
    expect(verifyContent("audio/x-m4a", b(0, 0, 0, 0x18, "ftypM4A ", 0, 0, 0, 0, "M4A mp42"))).toMatchObject({ ok: true, type: "audio/mp4" });
    expect(verifyContent("audio/mpeg", b("ID3", 3, 0))).toMatchObject({ ok: true });
    expect(verifyContent("application/vnd.openxmlformats-officedocument.wordprocessingml.document", b("PK", 3, 4))).toMatchObject({ ok: true });
    expect(verifyContent("text/markdown", new TextEncoder().encode("# Héllo"))).toMatchObject({ ok: true, kind: "text" });
  });

  it("rejects disallowed types and mismatches", () => {
    expect(verifyContent("image/svg+xml", b("<svg"))).toEqual({ ok: false, reason: "type_not_allowed" });
    expect(verifyContent("text/html", b("<p>"))).toEqual({ ok: false, reason: "type_not_allowed" });
    expect(verifyContent("application/octet-stream", PNG)).toEqual({ ok: false, reason: "type_not_allowed" });
    expect(verifyContent("image/png", b(0xff, 0xd8, 0xff))).toEqual({ ok: false, reason: "content_mismatch" });
    expect(verifyContent("image/heic", b(0, 0, 0, 0x18, "ftypisom", 0, 0, 0, 0, "isomiso2"))).toEqual({ ok: false, reason: "content_mismatch" });
    expect(verifyContent("text/plain", b(0xff, 0xfe, 0x00))).toEqual({ ok: false, reason: "content_mismatch" });
    expect(verifyContent("image/png", new Uint8Array())).toEqual({ ok: false, reason: "empty" });
  });

  it("maps names and sniffs imported bytes when the name lies", () => {
    expect(typeForFile("Scan.PDF")).toBe("application/pdf");
    expect(typeForFile("x.exe")).toBeNull();
    expect(canonicalType("IMAGE/PNG ; q=1")).toBe("image/png");
    expect(sniffType(PNG)).toBe("image/png");
    expect(resolveImportType("photo.jpg", undefined, PNG)).toBe("image/png");
    expect(resolveImportType("evil.png", "image/png", b("MZ\x90\x00"))).toBeNull();
  });

  it("makes file names safe", () => {
    expect(safeFileName("..\\..\\a/b/c?.png")).toBe("c.png");
    expect(safeFileName("  ")).toBe("file");
    expect(safeFileName(".hidden")).toBe("hidden");
    expect(safeFileName("x".repeat(300) + ".pdf")).toMatch(/^x{196}\.pdf$/);
  });
});

describe("attachment references", () => {
  it("parses canonical, alias and absolute forms only", () => {
    expect(parseAttachmentRef(`/api/attachments/${ID}`)).toBe(ID);
    expect(parseAttachmentRef(`aura-attachment://${ID}`)).toBe(ID);
    expect(parseAttachmentRef(`https://app.example.com/api/attachments/${ID}?download=1`)).toBe(ID);
    expect(parseAttachmentRef(`/api/attachments/${ID}/../x`)).toBeNull();
    expect(parseAttachmentRef("/api/attachments/att_short")).toBeNull();
  });

  it("finds, normalises and rewrites references", () => {
    const md = `![a](aura-attachment://${ID}) and [b](/api/attachments/${ID}) [c](https://x.io)`;
    expect(findAttachmentIds(md)).toEqual([ID]);
    expect(normalizeAttachmentRefs(md)).toBe(`![a](/api/attachments/${ID}) and [b](/api/attachments/${ID}) [c](https://x.io)`);
    expect(rewriteAttachmentRefs(md, () => "attachments/a.png")).toBe("![a](attachments/a.png) and [b](attachments/a.png) [c](https://x.io)");
  });

  it("writes image embeds for images and links for files, escaping brackets", () => {
    expect(attachmentMarkdown({ id: ID, name: "a [1].png", contentType: "image/png" })).toBe(`![a \\[1\\].png](/api/attachments/${ID})`);
    expect(attachmentMarkdown({ id: ID, name: "spec.pdf", contentType: "application/pdf" })).toBe(`[spec.pdf](/api/attachments/${ID})`);
  });

  it("survives the sanitiser and the HTML <-> Markdown round trip", () => {
    const md = `![photo](/api/attachments/${ID})\n\n[spec.pdf](/api/attachments/${ID})`;
    const html = markdownToHtml(md);
    expect(html).toContain(`src="/api/attachments/${ID}"`);
    expect(html).toContain(`href="/api/attachments/${ID}"`);
    expect(htmlToMarkdown(html)).toBe(md);
  });
});

describe("md5 and base64 (Evernote resources)", () => {
  it("matches node:crypto", () => {
    for (const s of ["", "a", "abc", "message digest", "x".repeat(55), "y".repeat(56), "z".repeat(1000)]) {
      expect(md5Hex(new TextEncoder().encode(s))).toBe(createHash("md5").update(s).digest("hex"));
    }
  });
  it("decodes base64 with whitespace and rejects garbage", () => {
    const raw = Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255, 7]);
    const enc = raw.toString("base64").replace(/(.{4})/g, "$1\n ");
    expect(Buffer.from(base64ToBytes(enc)!).equals(raw)).toBe(true);
    expect(base64ToBytes("not base64!")).toBeNull();
  });
});
