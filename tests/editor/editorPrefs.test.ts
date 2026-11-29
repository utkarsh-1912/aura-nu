import { describe, it, expect } from "vitest";
import {
  readViewMode, writeViewMode, parseViewMode, VIEW_MODE_KEY, DEFAULT_VIEW_MODE, seedDefaultFlags,
  checkImageFile, MAX_IMAGE_BYTES, imageMarkdown, altFromFileName, isInsertableImageUrl, type PrefStorage,
} from "../../src/features/editor/editorPrefs";
import { FLAG_TIPTAP_EDITOR, readFlag } from "../../src/features/flags";

function mem(init: Record<string, string> = {}): PrefStorage & { data: Record<string, string> } {
  const data: Record<string, string> = { ...init };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = v; } };
}
const throwing: PrefStorage = {
  getItem: () => { throw new Error("blocked"); },
  setItem: () => { throw new Error("blocked"); },
};

describe("view mode persistence", () => {
  it("round-trips each mode", () => {
    const s = mem();
    for (const m of ["edit", "split", "preview"] as const) {
      writeViewMode(m, s);
      expect(s.data[VIEW_MODE_KEY]).toBe(m);
      expect(readViewMode(s)).toBe(m);
    }
  });
  it("falls back to the default for missing, unknown or unreadable values", () => {
    expect(readViewMode(mem())).toBe(DEFAULT_VIEW_MODE);
    expect(readViewMode(mem({ [VIEW_MODE_KEY]: "wysiwyg" }))).toBe(DEFAULT_VIEW_MODE);
    expect(readViewMode(throwing)).toBe(DEFAULT_VIEW_MODE);
    expect(readViewMode(null)).toBe(DEFAULT_VIEW_MODE);
    expect(parseViewMode(undefined)).toBe(DEFAULT_VIEW_MODE);
    expect(() => writeViewMode("split", throwing)).not.toThrow();
  });
});

describe("rich-text editor default", () => {
  it("seeds the TipTap flag ON when it was never set", () => {
    const s = mem();
    seedDefaultFlags(s);
    expect(readFlag(FLAG_TIPTAP_EDITOR, s)).toBe(true);
  });
  it("never overrides an explicit opt-out", () => {
    const s = mem({ [FLAG_TIPTAP_EDITOR]: "false" });
    seedDefaultFlags(s);
    expect(readFlag(FLAG_TIPTAP_EDITOR, s)).toBe(false);
  });
  it("tolerates blocked storage", () => {
    expect(() => seedDefaultFlags(throwing)).not.toThrow();
  });
});

describe("image insertion rules", () => {
  it("accepts raster images up to the cap", () => {
    expect(checkImageFile({ type: "image/png", size: MAX_IMAGE_BYTES })).toEqual({ ok: true });
  });
  it("rejects oversized images with a message that names the limit", () => {
    const r = checkImageFile({ type: "image/jpeg", size: MAX_IMAGE_BYTES + 1 });
    expect(r.ok).toBe(false);
    if (!r.ok) { expect(r.reason).toBe("size"); expect(r.message).toMatch(/1\.0 MB/); }
  });
  it("rejects SVG and non-images (the sanitiser would strip them)", () => {
    expect(checkImageFile({ type: "image/svg+xml", size: 10 }).ok).toBe(false);
    expect(checkImageFile({ type: "application/pdf", size: 10 }).ok).toBe(false);
  });
  it("builds safe Markdown", () => {
    expect(imageMarkdown("https://x.test/a b).png", "my [pic]")).toBe("![my pic](https://x.test/a%20b%29.png)");
    expect(altFromFileName("Screen Shot (2).PNG")).toBe("Screen Shot 2");
    expect(altFromFileName(".png")).toBe("Image");
  });
  it("only inserts http(s) links", () => {
    expect(isInsertableImageUrl("https://example.com/a.png")).toBe(true);
    expect(isInsertableImageUrl("javascript:alert(1)")).toBe(false);
    expect(isInsertableImageUrl("not a url")).toBe(false);
  });
});
