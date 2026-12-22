import { describe, it, expect, afterEach } from "vitest";
import { getSchema } from "@tiptap/core";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import {
  AttachmentError, prepareUpload, setAttachmentFetch, setUploadTransport, uploadAttachment, type TransportRequest, type UploadedAttachment,
} from "../../src/features/attachments/client";
import { createTextareaAttachmentHandlers, filesFromDataTransfer, insertAt } from "../../src/features/attachments/paste";
import { Attachment, AttachmentFile, AttachmentImage } from "../../src/editor/extensions/attachment";

const ID = "att_abcdefghijklmnopqrstuvwx";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const att = (over: Partial<UploadedAttachment> = {}): UploadedAttachment => ({
  id: ID, name: "photo.png", contentType: "image/png", kind: "image", size: PNG.length, sha256: "x", noteIds: ["n1"],
  createdAt: "2026-12-22T00:00:00.000Z", url: `/api/attachments/${ID}`, ...over,
});

afterEach(() => { setUploadTransport(null); setAttachmentFetch(null); });

describe("uploadAttachment", () => {
  it("posts the raw file with name, note id and type, reporting progress", async () => {
    const seen: TransportRequest[] = [];
    const progress: number[] = [];
    setUploadTransport(async (req) => {
      seen.push(req);
      req.onProgress?.(5, 11);
      return { status: 201, body: { attachment: att() } };
    });
    const out = await uploadAttachment(new File([PNG], "photo.png", { type: "image/png" }), { noteId: "n1", onProgress: (f) => progress.push(f) });
    expect(out.id).toBe(ID);
    expect(seen[0].url).toBe("/api/attachments?name=photo.png&noteId=n1");
    expect(seen[0].contentType).toBe("image/png");
    expect(progress[0]).toBe(0);
    expect(progress).toContain(5 / 11);
    expect(progress.at(-1)).toBe(1);
  });

  it("retries transient failures with backoff, then succeeds", async () => {
    let n = 0;
    setUploadTransport(async () => (++n < 3 ? { status: 503, body: { error: "internal_error" } } : { status: 201, body: { attachment: att() } }));
    await expect(uploadAttachment(new Blob([PNG], { type: "image/png" }), { name: "a.png", backoffMs: 1 })).resolves.toMatchObject({ id: ID });
    expect(n).toBe(3);
  });

  it("retries network errors but not permanent ones", async () => {
    let n = 0;
    setUploadTransport(async () => { n++; throw new AttachmentError("offline", "network", 0, true); });
    await expect(uploadAttachment(new Blob([PNG]), { name: "a.png", backoffMs: 1, attempts: 3 })).rejects.toMatchObject({ code: "network" });
    expect(n).toBe(3);
    n = 0;
    setUploadTransport(async () => { n++; return { status: 507, body: { error: "quota_exceeded" } }; });
    await expect(uploadAttachment(new Blob([PNG]), { name: "a.png", backoffMs: 1 })).rejects.toMatchObject({ code: "quota_exceeded", status: 507 });
    expect(n).toBe(1);
  });

  it("checks size and type locally before any request", async () => {
    let n = 0;
    setUploadTransport(async () => { n++; return { status: 201, body: { attachment: att() } }; });
    await expect(uploadAttachment(new Blob([new Uint8Array(4 * 1024 * 1024 + 1)]), { name: "big.pdf" })).rejects.toMatchObject({ code: "payload_too_large" });
    await expect(uploadAttachment(new Blob(["MZ"]), { name: "run.exe" })).rejects.toMatchObject({ code: "type_not_allowed" });
    await expect(uploadAttachment(new Blob([]), { name: "x.png" })).rejects.toMatchObject({ code: "empty_file" });
    expect(n).toBe(0);
  });

  it("sniffs the real type when the name or browser type is wrong", async () => {
    expect(await prepareUpload(new Blob([PNG]), "photo.jpg", "image/jpeg")).toBe("image/png");
    expect(await prepareUpload(new Blob(["hello"]), "notes.txt", "")).toBe("text/plain");
  });
});

describe("paste / drop helpers", () => {
  const dt = (files: File[]) => ({ types: ["Files"], files: files as unknown as FileList });

  it("extracts files and names pasted screenshots", () => {
    const shot = new File([PNG], "image.png", { type: "image/png" });
    const [f] = filesFromDataTransfer(dt([shot]));
    expect(f.name).toMatch(/^Pasted image \d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.png$/);
    expect(filesFromDataTransfer({ types: ["text/plain"], files: [] as unknown as FileList })).toEqual([]);
  });

  it("inserts on its own lines", () => {
    expect(insertAt("ab", 1, 1, "X")).toEqual({ value: "a\nX\nb", caret: 4 });
    expect(insertAt("", 0, 0, "X")).toEqual({ value: "X", caret: 1 });
  });

  it("textarea handlers show a placeholder, then the reference or an error marker", async () => {
    let value = "Intro";
    let resolveUpload!: (a: UploadedAttachment) => void;
    const errors: string[] = [];
    const h = createTextareaAttachmentHandlers({
      getValue: () => value, setValue: (v) => { value = v; }, getSelection: () => ({ start: 5, end: 5 }), getNoteId: () => "n1",
      onError: (m) => errors.push(m),
      upload: (f) => ((f as File).name === "bad.png" ? Promise.reject(new Error("Too big")) : new Promise((r) => { resolveUpload = r; })),
    });
    let prevented = false;
    expect(h.onPaste({ clipboardData: dt([new File([PNG], "photo.png", { type: "image/png" })]), preventDefault: () => { prevented = true; } })).toBe(true);
    expect(prevented).toBe(true);
    expect(value).toMatch(/^Intro\n\[Uploading photo\.png \(\d+\)…\]$/);
    resolveUpload(att());
    await new Promise((r) => setTimeout(r, 0));
    expect(value).toBe(`Intro\n![photo.png](/api/attachments/${ID})`);
    await h.insertFiles([new File([PNG], "bad.png", { type: "image/png" })]);
    expect(value).toContain("[Upload failed: bad.png – Too big]");
    expect(errors).toEqual(["bad.png: Too big"]);
    expect(h.onDrop({ dataTransfer: { types: [], files: [] as unknown as FileList }, preventDefault: () => undefined })).toBe(false);
  });
});

describe("TipTap attachment extension", () => {
  const schema = getSchema([Document, Paragraph, Text, Attachment]);

  it("registers image and file nodes", () => {
    expect(schema.nodes.attachmentImage).toBeDefined();
    expect(schema.nodes.attachmentFile).toBeDefined();
    expect(schema.nodes.attachmentFile.isInline).toBe(true);
    expect(schema.nodes.attachmentImage.isBlock).toBe(true);
  });

  it("renders the canonical relative URL so Markdown round-trips", () => {
    const img = schema.nodes.attachmentImage.create({ id: ID, alt: "photo" });
    expect(schema.nodes.attachmentImage.spec.toDOM!(img)).toEqual(["img", { src: `/api/attachments/${ID}`, alt: "photo" }]);
    const file = schema.nodes.attachmentFile.create({ id: ID, name: "spec.pdf" });
    expect(schema.nodes.attachmentFile.spec.toDOM!(file)).toEqual(["a", { href: `/api/attachments/${ID}`, "data-attachment": "file" }, "spec.pdf"]);
  });

  it("only claims attachment URLs when parsing", () => {
    const rule = (AttachmentImage.config.parseHTML as unknown as () => Array<{ getAttrs: (el: unknown) => unknown; priority: number }>)()[0];
    const el = (src: string) => ({ getAttribute: (n: string) => (n === "src" ? src : n === "alt" ? "a" : null) });
    expect(rule.priority).toBeGreaterThan(50);
    expect(rule.getAttrs(el(`/api/attachments/${ID}`))).toEqual({ id: ID, alt: "a", title: null });
    expect(rule.getAttrs(el("https://x.io/a.png"))).toBe(false);
    const linkRule = (AttachmentFile.config.parseHTML as unknown as () => Array<{ getAttrs: (el: unknown) => unknown }>)()[0];
    expect(linkRule.getAttrs({ getAttribute: () => "https://x.io", textContent: "x" })).toBe(false);
    expect(linkRule.getAttrs({ getAttribute: () => `aura-attachment://${ID}`, textContent: " spec.pdf " })).toEqual({ id: ID, name: "spec.pdf" });
  });
});
