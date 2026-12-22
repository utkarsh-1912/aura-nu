/**
 * Attachment content types: the allow-list, extension mapping and magic-byte sniffing.
 * Pure (no DOM, no Node APIs), shared by the server (server/attachments) and the client, so both apply the same rules.
 *
 * A file is accepted only when its declared type is on the allow-list AND its leading bytes match that type
 * (text types must be valid UTF-8 without NUL bytes). SVG and HTML are deliberately not allowed: both can carry script.
 */

export type AttachmentKind = "image" | "pdf" | "audio" | "video" | "text" | "file";

interface TypeRule {
  kind: AttachmentKind;
  /** Signature family the leading bytes must match. */
  sig: Sig;
  exts: string[];
}
type Sig = "png" | "jpeg" | "gif" | "webp" | "heif" | "avif" | "pdf" | "mp3" | "ftyp" | "wav" | "ebml" | "ogg" | "zip" | "ole" | "text";

export const ALLOWED_TYPES: Record<string, TypeRule> = {
  "image/png": { kind: "image", sig: "png", exts: ["png"] },
  "image/jpeg": { kind: "image", sig: "jpeg", exts: ["jpg", "jpeg"] },
  "image/gif": { kind: "image", sig: "gif", exts: ["gif"] },
  "image/webp": { kind: "image", sig: "webp", exts: ["webp"] },
  "image/heic": { kind: "image", sig: "heif", exts: ["heic"] },
  "image/heif": { kind: "image", sig: "heif", exts: ["heif"] },
  "image/avif": { kind: "image", sig: "avif", exts: ["avif"] },
  "application/pdf": { kind: "pdf", sig: "pdf", exts: ["pdf"] },
  "audio/mpeg": { kind: "audio", sig: "mp3", exts: ["mp3"] },
  "audio/mp4": { kind: "audio", sig: "ftyp", exts: ["m4a"] },
  "audio/wav": { kind: "audio", sig: "wav", exts: ["wav"] },
  "audio/webm": { kind: "audio", sig: "ebml", exts: ["weba"] },
  "audio/ogg": { kind: "audio", sig: "ogg", exts: ["ogg", "oga", "opus"] },
  "video/mp4": { kind: "video", sig: "ftyp", exts: ["mp4", "m4v"] },
  "video/quicktime": { kind: "video", sig: "ftyp", exts: ["mov"] },
  "video/webm": { kind: "video", sig: "ebml", exts: ["webm"] },
  "application/zip": { kind: "file", sig: "zip", exts: ["zip"] },
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": { kind: "file", sig: "zip", exts: ["docx"] },
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { kind: "file", sig: "zip", exts: ["xlsx"] },
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": { kind: "file", sig: "zip", exts: ["pptx"] },
  "application/vnd.apple.pages": { kind: "file", sig: "zip", exts: ["pages"] },
  "application/vnd.apple.numbers": { kind: "file", sig: "zip", exts: ["numbers"] },
  "application/vnd.apple.keynote": { kind: "file", sig: "zip", exts: ["key"] },
  "application/msword": { kind: "file", sig: "ole", exts: ["doc"] },
  "application/vnd.ms-excel": { kind: "file", sig: "ole", exts: ["xls"] },
  "application/vnd.ms-powerpoint": { kind: "file", sig: "ole", exts: ["ppt"] },
  "text/plain": { kind: "text", sig: "text", exts: ["txt", "log"] },
  "text/markdown": { kind: "text", sig: "text", exts: ["md", "markdown"] },
  "text/csv": { kind: "text", sig: "text", exts: ["csv"] },
  "application/json": { kind: "text", sig: "text", exts: ["json"] },
};

/** Common aliases browsers and exporters send, mapped to the canonical type. */
const ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "image/x-png": "image/png",
  "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/mp3": "audio/mpeg", "audio/x-wav": "audio/wav",
  "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav", "audio/x-mpeg": "audio/mpeg",
  "application/x-zip-compressed": "application/zip", "application/x-pdf": "application/pdf",
  "text/x-markdown": "text/markdown", "application/csv": "text/csv", "text/comma-separated-values": "text/csv",
};

const EXT_TO_TYPE: Record<string, string> = Object.fromEntries(
  Object.entries(ALLOWED_TYPES).flatMap(([t, r]) => r.exts.map((e) => [e, t])),
);

export const extensionOf = (name: string) => (/\.([A-Za-z0-9]{1,10})$/.exec(name)?.[1] ?? "").toLowerCase();

/** Canonical allowed type for a declared Content-Type (parameters dropped), or null when not allowed. */
export function canonicalType(declared: string | null | undefined): string | null {
  const base = String(declared ?? "").split(";")[0].trim().toLowerCase();
  const t = ALIASES[base] ?? base;
  return ALLOWED_TYPES[t] ? t : null;
}

/** Best type for a file: a recognised declared type, else the file name's extension. */
export function typeForFile(name: string, declared?: string | null): string | null {
  return canonicalType(declared) ?? EXT_TO_TYPE[extensionOf(name)] ?? null;
}

export const kindOf = (type: string): AttachmentKind => ALLOWED_TYPES[type]?.kind ?? "file";
export const isImageType = (type: string) => kindOf(type) === "image";
/** Types a browser can show in place (others are served and offered as a download). */
export const isInlineType = (type: string) => ["image", "pdf", "audio", "video", "text"].includes(kindOf(type));

const ascii = (b: Uint8Array, at: number, s: string) => {
  if (b.length < at + s.length) return false;
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};
const bytesAt = (b: Uint8Array, at: number, sig: number[]) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);

const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);
const AVIF_BRANDS = new Set(["avif", "avis"]);

function ftypBrands(b: Uint8Array): string[] | null {
  if (!ascii(b, 4, "ftyp") || b.length < 12) return null;
  const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const end = Math.min(b.length, size >= 16 && size < 4096 ? size : 32);
  const out: string[] = [];
  for (let i = 8; i + 4 <= end; i += 4) {
    if (i === 12) continue; // minor version
    out.push(String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]).toLowerCase());
  }
  return out;
}

function isUtf8Text(b: Uint8Array): boolean {
  for (let i = 0; i < b.length; i++) if (b[i] === 0) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return true;
  } catch {
    return false;
  }
}

function matchesSig(sig: Sig, b: Uint8Array): boolean {
  switch (sig) {
    case "png": return bytesAt(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "jpeg": return bytesAt(b, 0, [0xff, 0xd8, 0xff]);
    case "gif": return ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a");
    case "webp": return ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP");
    case "wav": return ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE");
    case "pdf": return ascii(b, 0, "%PDF-");
    case "mp3": return ascii(b, 0, "ID3") || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
    case "ftyp": return ftypBrands(b) !== null;
    case "heif": return (ftypBrands(b) ?? []).some((x) => HEIF_BRANDS.has(x));
    case "avif": return (ftypBrands(b) ?? []).some((x) => AVIF_BRANDS.has(x));
    case "ebml": return bytesAt(b, 0, [0x1a, 0x45, 0xdf, 0xa3]);
    case "ogg": return ascii(b, 0, "OggS");
    case "zip": return bytesAt(b, 0, [0x50, 0x4b, 0x03, 0x04]) || bytesAt(b, 0, [0x50, 0x4b, 0x05, 0x06]);
    case "ole": return bytesAt(b, 0, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    case "text": return isUtf8Text(b);
  }
}

export type SniffResult = { ok: true; type: string; kind: AttachmentKind } | { ok: false; reason: "type_not_allowed" | "content_mismatch" | "empty" };

/**
 * Checks a file's bytes against its declared type. Text types are checked over the whole buffer;
 * binary types over their signature only.
 */
export function verifyContent(declared: string | null | undefined, bytes: Uint8Array): SniffResult {
  const type = canonicalType(declared);
  if (!type) return { ok: false, reason: "type_not_allowed" };
  if (!bytes.length) return { ok: false, reason: "empty" };
  const rule = ALLOWED_TYPES[type];
  if (!matchesSig(rule.sig, bytes)) return { ok: false, reason: "content_mismatch" };
  return { ok: true, type, kind: rule.kind };
}

/** Detects a binary type from leading bytes alone (used when an importer gives no reliable type). */
export function sniffType(bytes: Uint8Array): string | null {
  const order: Array<[Sig, string]> = [
    ["png", "image/png"], ["jpeg", "image/jpeg"], ["gif", "image/gif"], ["webp", "image/webp"], ["avif", "image/avif"],
    ["heif", "image/heic"], ["pdf", "application/pdf"], ["wav", "audio/wav"], ["ogg", "audio/ogg"], ["ebml", "video/webm"],
    ["ftyp", "video/mp4"], ["zip", "application/zip"], ["ole", "application/msword"],
  ];
  for (const [sig, t] of order) if (matchesSig(sig, bytes)) return t;
  if (bytes.length && ascii(bytes, 0, "ID3")) return "audio/mpeg";
  return null;
}

/** Type for imported bytes: the name/declared type when the bytes agree, else whatever the bytes are. */
export function resolveImportType(name: string, declared: string | undefined, bytes: Uint8Array): string | null {
  const guess = typeForFile(name, declared);
  if (guess && verifyContent(guess, bytes).ok) return guess;
  const sniffed = sniffType(bytes);
  return sniffed && verifyContent(sniffed, bytes).ok ? sniffed : null;
}

/** File name made safe for storage and Content-Disposition: no paths, no control characters, bounded length. */
export function safeFileName(name: string | null | undefined, fallback = "file"): string {
  const leaf = String(name ?? "").replace(/\\/g, "/").split("/").pop() ?? "";
  // eslint-disable-next-line no-control-regex
  const clean = leaf.replace(/[\u0000-\u001f\u007f"<>|*?:]/g, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  if (!clean) return fallback;
  if (clean.length <= 200) return clean;
  const ext = extensionOf(clean);
  return ext ? `${clean.slice(0, 199 - ext.length)}.${ext}` : clean.slice(0, 200);
}

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
