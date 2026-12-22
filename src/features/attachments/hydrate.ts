/**
 * DOM helpers that turn attachment references in rendered HTML into working previews:
 *   <img src="/api/attachments/<id>">  -> the image, fetched with auth (object URL); a "not available" chip on error
 *   <a href="/api/attachments/<id>">   -> a file chip that downloads with auth when clicked
 * Used by the TipTap node views (src/editor/extensions/attachment.ts) and by Markdown preview (hydrateAttachments).
 */
import { downloadAttachment, resolveAttachmentUrl } from "./client";
import { extensionOf } from "./mime";
import { parseAttachmentRef } from "./refs";

export const CHIP_CLASS =
  "aura-attachment-chip inline-flex max-w-full items-center gap-1.5 rounded-md border border-line bg-panel px-2 py-0.5 align-baseline text-[13px] text-fg no-underline hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent";

const LABELS: Record<string, string> = { pdf: "PDF", doc: "DOC", docx: "DOC", xls: "XLS", xlsx: "XLS", csv: "CSV", ppt: "PPT", pptx: "PPT", zip: "ZIP", mp3: "AUD", m4a: "AUD", wav: "AUD", mp4: "VID", mov: "VID", webm: "VID", txt: "TXT", md: "TXT" };

/** A file chip element: type badge + name. Click/Enter downloads (unless `interactive` is false, e.g. while editing). */
export function createFileChipElement(id: string, name: string, opts: { interactive?: boolean; doc?: Document } = {}): HTMLElement {
  const doc = opts.doc ?? document;
  const el = doc.createElement("a");
  el.className = CHIP_CLASS;
  el.setAttribute("href", `/api/attachments/${id}`);
  el.setAttribute("data-attachment-id", id);
  el.setAttribute("title", `Download ${name}`);
  const badge = doc.createElement("span");
  badge.className = "rounded bg-accent-soft px-1 text-[10px] font-semibold text-accent";
  badge.textContent = LABELS[extensionOf(name)] ?? "FILE";
  badge.setAttribute("aria-hidden", "true");
  const label = doc.createElement("span");
  label.className = "truncate";
  label.textContent = name;
  el.append(badge, label);
  if (opts.interactive !== false) {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      el.setAttribute("aria-busy", "true");
      void downloadAttachment(id, name).catch(() => el.setAttribute("data-error", "true")).finally(() => el.removeAttribute("aria-busy"));
    });
  }
  return el;
}

/** Points an <img> at the authed object URL; marks it on failure. Returns a cancel function. */
export function loadAttachmentImage(img: HTMLImageElement, id: string, onError?: () => void): () => void {
  let live = true;
  img.setAttribute("data-attachment-id", id);
  img.setAttribute("aria-busy", "true");
  img.removeAttribute("src");
  resolveAttachmentUrl(id).then(
    (url) => { if (live) { img.src = url; img.removeAttribute("aria-busy"); } },
    () => { if (live) { img.removeAttribute("aria-busy"); img.setAttribute("data-error", "true"); onError?.(); } },
  );
  return () => { live = false; };
}

const unavailable = (doc: Document, alt: string) => {
  const s = doc.createElement("span");
  s.className = "inline-flex items-center rounded-md border border-line bg-panel px-2 py-1 text-[12px] text-fg-muted";
  s.textContent = `Image not available${alt ? `: ${alt}` : ""}`;
  s.setAttribute("role", "img");
  s.setAttribute("aria-label", s.textContent);
  return s;
};

/**
 * Hydrates every attachment reference under `root` (rendered Markdown). Idempotent per element.
 * Returns a cleanup that cancels pending loads.
 */
export function hydrateAttachments(root: ParentNode & { ownerDocument?: Document | null }): () => void {
  const doc = (root as Node).ownerDocument ?? document;
  const cancels: Array<() => void> = [];
  root.querySelectorAll<HTMLImageElement>("img[src]").forEach((img) => {
    if (img.dataset.attachmentId) return;
    const id = parseAttachmentRef(img.getAttribute("src"));
    if (!id) return;
    img.loading = "lazy";
    cancels.push(loadAttachmentImage(img, id, () => img.replaceWith(unavailable(doc, img.alt))));
  });
  root.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
    if (a.dataset.attachmentId) return;
    const id = parseAttachmentRef(a.getAttribute("href"));
    if (!id) return;
    a.replaceWith(createFileChipElement(id, a.textContent?.trim() || "attachment", { doc }));
  });
  return () => cancels.forEach((c) => c());
}
