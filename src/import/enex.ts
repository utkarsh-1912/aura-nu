/**
 * Evernote .enex importer. Input: the .enex file text.
 * - XML parsed with fast-xml-parser (no DTD/external entity resolution; entity expansion capped).
 * - ENML -> HTML-ish -> sanitised -> Markdown. <en-todo> becomes a checklist item.
 * - Attachments (<resource>): by default metadata only (name, mime, approx. size) and <en-media> becomes a
 *   "[attachment: mime]" marker. With `{ attachments: true }` the base64 payload is decoded, matched to its <en-media>
 *   by MD5 (./md5, WebCrypto has none), and the body gets an upload placeholder in place (image embed or file link).
 *   Resources no <en-media> points at are appended at the end of the note. Files over the per-file limit stay markers.
 * - <en-crypt> (Evernote encrypted text) is replaced by "[encrypted text omitted]" - not decrypted.
 * - Notebook name is not present in .enex; folderPath is empty (caller may set it from the file name).
 */
import { XMLParser } from "fast-xml-parser";
import { htmlToMarkdown } from "../core/markdown";
import {
  ImportedNote, ImportLimits, DEFAULT_LIMITS, ImportError, clampTitle, toIso, DEFAULT_MAX_ATTACHMENT_BYTES, importRef, pendingAttachmentMarkdown,
  type AttachmentImportOptions, type ImportedAttachment,
} from "./common";
import { base64ToBytes, md5Hex } from "./md5";

const asArray = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const text = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : v && typeof v === "object" && "#text" in (v as object) ? String((v as Record<string, unknown>)["#text"]) : "");

/** Token left in the HTML for an <en-media> that resolves to an uploadable resource; swapped after conversion. */
const mediaToken = (i: number) => `auraimport${i}token`;

/** `media(hash, type)` returns a resource index to embed, or null for the "[attachment: type]" marker. */
export function enmlToMarkdown(enml: string, media?: (hash: string, type: string) => number | null, embed?: (i: number) => string): string {
  let h = enml
    .replace(/<\?xml[\s\S]*?\?>/g, "").replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<en-todo\b([^>]*?)\/?>/gi, (_m, a: string) => `<input type="checkbox"${/checked\s*=\s*["']?true/i.test(a) ? " checked" : ""}>`)
    .replace(/<en-media\b([^>]*?)\/?>(?:\s*<\/en-media>)?/gi, (_m, a: string) => {
      const type = /type\s*=\s*"([^"]*)"/i.exec(a)?.[1]?.replace(/[<>&"]/g, "") ?? "file";
      const i = media?.(/hash\s*=\s*"([0-9a-fA-F]{32})"/.exec(a)?.[1]?.toLowerCase() ?? "", type) ?? null;
      return i === null ? `<span>[attachment: ${type}]</span>` : `<p>${mediaToken(i)}</p>`;
    })
    .replace(/<en-crypt\b[\s\S]*?(<\/en-crypt>|\/>)/gi, "<span>[encrypted text omitted]</span>")
    .replace(/<\/?en-note\b[^>]*>/gi, "");
  // Evernote checklists are inline <input> inside <div>s, not <li>s. Put each on its own list line.
  h = h.replace(/<div>\s*(<input type="checkbox"[^>]*>)([\s\S]*?)<\/div>/gi, (_m, box: string, rest: string) => `<ul><li>${box}${rest}</li></ul>`);
  return htmlToMarkdown(h)
    .replace(/(- \[[ x]\] [^\n]*)\n\n(?=- \[[ x]\] )/g, "$1\n")
    .replace(/\\\[(attachment: [^\]\n]*|encrypted text omitted)\\\]/g, "[$1]")
    .replace(/auraimport(\d+)token/g, (m, i: string) => embed?.(Number(i)) ?? m);
}

export function importEnex(xml: string, limits: ImportLimits = DEFAULT_LIMITS, opts: AttachmentImportOptions = {}): ImportedNote[] {
  if (xml.length > limits.maxInputBytes) throw new ImportError("TOO_LARGE", "file too large");
  if (!/<en-export\b/.test(xml.slice(0, 5000))) throw new ImportError("BAD_INPUT", "not an Evernote export (.enex)");
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false, parseAttributeValue: false, trimValues: false,
    processEntities: { enabled: true, maxTotalExpansions: 1000, maxEntitySize: 1000 },
    isArray: (name) => ["note", "tag", "resource"].includes(name),
  });
  let doc: { "en-export"?: { note?: Record<string, unknown>[] } };
  try { doc = parser.parse(xml); } catch (e) { throw new ImportError("BAD_INPUT", "invalid XML: " + (e as Error).message); }
  const raw = asArray(doc["en-export"]?.note);
  const out: ImportedNote[] = [];
  for (const n of raw.slice(0, limits.maxNotes)) {
    const warnings: string[] = [];
    const content = text(n.content);
    if (/<en-crypt\b/i.test(content)) warnings.push("contains encrypted text that was omitted");
    const resources = asArray(n.resource as Record<string, unknown>[] | undefined).slice(0, 200);
    const max = opts.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    const byHash = new Map<string, number>();
    const attachments: ImportedAttachment[] = resources.map((r, i) => {
      const attrs = (r["resource-attributes"] ?? {}) as Record<string, unknown>;
      const b64 = text((r.data as Record<string, unknown> | undefined) ?? "").replace(/\s+/g, "");
      const a: ImportedAttachment = { name: clampTitle(text(attrs["file-name"]) || `attachment-${i + 1}`), mimeType: text(r.mime) || undefined, size: Math.floor((b64.length * 3) / 4) };
      if (opts.attachments && a.size > 0 && a.size <= max) {
        const bytes = base64ToBytes(b64);
        if (bytes) {
          a.bytes = bytes;
          a.size = bytes.length;
          a.ref = importRef(i);
          byHash.set(md5Hex(bytes), i);
        }
      }
      return a;
    });
    const embedded = new Set<number>();
    let markdown = enmlToMarkdown(
      content,
      opts.attachments ? (hash) => (byHash.has(hash) ? byHash.get(hash)! : null) : undefined,
      (i) => {
        embedded.add(i);
        const a = attachments[i];
        return pendingAttachmentMarkdown(a.name, a.ref!, a.mimeType);
      },
    );
    if (opts.attachments) {
      const rest = attachments.map((a, i) => (a.ref && !embedded.has(i) ? pendingAttachmentMarkdown(a.name, a.ref, a.mimeType) : "")).filter(Boolean);
      if (rest.length) markdown = `${markdown}\n\n${rest.join("\n\n")}`.trim();
      const metaOnly = attachments.filter((a) => !a.ref).length;
      if (metaOnly) warnings.push(`${metaOnly} attachment(s) are larger than ${Math.round(max / 1048576)} MB or unreadable and were not imported`);
    } else if (attachments.length) warnings.push(`${attachments.length} attachment(s) listed as metadata only (file data not imported)`);
    out.push({
      title: clampTitle(text(n.title)),
      markdown,
      tags: asArray(n.tag as unknown[]).map((t) => text(t).trim().toLowerCase()).filter(Boolean).slice(0, 50),
      createdAt: toIso(text(n.created)), updatedAt: toIso(text(n.updated)),
      folderPath: [], attachments, source: "evernote", ...(warnings.length ? { warnings } : {}),
    });
  }
  return out;
}
