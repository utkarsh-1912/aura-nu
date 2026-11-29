/**
 * Editor preferences and constraints (pure, storage injected for tests).
 *
 * - View mode (Edit / Split / Preview) persists per device under `aura-editor-view-mode`.
 * - The rich-text (TipTap) editor is ON by default: when the flag key has never been written we seed
 *   "true" once, so the Settings switch (which reads the same key through useFlag) shows the real state.
 *   A user who turned it off has "false" stored and is never overridden.
 * - Images are stored inline as data URLs (there is no blob store yet), so they are size-capped.
 */
import { FLAG_TIPTAP_EDITOR } from "../flags";

export type ViewMode = "edit" | "split" | "preview";
export const VIEW_MODES: readonly ViewMode[] = ["edit", "split", "preview"];
export const VIEW_MODE_KEY = "aura-editor-view-mode";
export const DEFAULT_VIEW_MODE: ViewMode = "edit";

export interface PrefStorage { getItem(k: string): string | null; setItem(k: string, v: string): void }

function defaultStorage(): PrefStorage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function parseViewMode(raw: string | null | undefined): ViewMode {
  return VIEW_MODES.includes(raw as ViewMode) ? (raw as ViewMode) : DEFAULT_VIEW_MODE;
}

export function readViewMode(storage: PrefStorage | null = defaultStorage()): ViewMode {
  try { return parseViewMode(storage?.getItem(VIEW_MODE_KEY)); } catch { return DEFAULT_VIEW_MODE; }
}

export function writeViewMode(mode: ViewMode, storage: PrefStorage | null = defaultStorage()): void {
  try { storage?.setItem(VIEW_MODE_KEY, parseViewMode(mode)); } catch { /* storage unavailable: mode is per session */ }
}

/** Flags that default ON. Only seeded when the key is absent (never overrides an explicit choice). */
export const DEFAULT_ON_FLAGS: readonly string[] = [FLAG_TIPTAP_EDITOR];

export function seedDefaultFlags(storage: PrefStorage | null = defaultStorage(), keys: readonly string[] = DEFAULT_ON_FLAGS): void {
  for (const k of keys) {
    try { if (storage && storage.getItem(k) === null) storage.setItem(k, "true"); } catch { /* ignore */ }
  }
}

// ------------------------------------------------------------------ images

/**
 * 1 MiB per image. A data URL is ~4/3 the file size and the note sync endpoint accepts 2 MB per note
 * (/api/v2/notes body limit), so larger images would make the note impossible to sync.
 */
export const MAX_IMAGE_BYTES = 1024 * 1024;
/** Raster types the Markdown sanitiser accepts as data: URIs (SVG is rejected there on purpose). */
export const ACCEPTED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"] as const;

/** Result of checkImageFile. A single shape (not a union) so it narrows the same with or without strict mode. */
export interface ImageCheck { ok: boolean; reason?: "type" | "size"; message?: string }

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function checkImageFile(file: { type: string; size: number }): ImageCheck {
  if (!(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return { ok: false, reason: "type", message: "Only PNG, JPEG, GIF, WebP and AVIF images can be embedded." };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      reason: "size",
      message: `This image is ${formatBytes(file.size)}. Images are stored inside the note, so the limit is ${formatBytes(MAX_IMAGE_BYTES)}. Resize or compress it, or insert it from a link instead.`,
    };
  }
  return { ok: true };
}

/** Alt text from a file name: strips the extension and Markdown-breaking brackets. */
export function altFromFileName(name: string): string {
  return name.replace(/\.[a-z0-9]+$/i, "").replace(/[[\]()]/g, "").trim() || "Image";
}

/** Markdown for an image. Escapes characters that would break the `![alt](src)` syntax. */
export function imageMarkdown(src: string, alt: string): string {
  const a = alt.replace(/[[\]]/g, "").trim() || "Image";
  const s = src.trim().replace(/\s/g, "%20").replace(/\)/g, "%29");
  return `![${a}](${s})`;
}

/** Accepts only http(s) URLs for "insert from link". */
export function isInsertableImageUrl(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("read_failed")));
    r.onerror = () => reject(r.error ?? new Error("read_failed"));
    r.readAsDataURL(file);
  });
}
