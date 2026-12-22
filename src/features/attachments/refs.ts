/**
 * How notes reference attachments.
 *
 * Canonical form in Markdown is a relative URL: `![photo.png](/api/attachments/att_...)` for images and
 * `[report.pdf](/api/attachments/att_...)` for other files. A relative URL survives the shared sanitiser
 * (src/core/markdown isSafeUrl) and the TipTap <-> Markdown round trip, and it names the real endpoint.
 * `aura-attachment://<id>` is accepted as an alias on input and normalised to the canonical form.
 *
 * Browsers cannot attach the Authorization header to <img src>, so renderers swap these URLs for object URLs
 * fetched with the signed-in user's token (see ./client resolveAttachmentUrl and ./hydrate).
 */

export const ATTACHMENT_PATH = "/api/attachments/";
export const ATTACHMENT_SCHEME = "aura-attachment://";
export const ATTACHMENT_ID_RE = /^att_[a-z0-9]{24}$/;
const ID_SRC = "att_[a-z0-9]{24}";

export const attachmentUrl = (id: string) => `${ATTACHMENT_PATH}${id}`;
export const isAttachmentId = (v: unknown): v is string => typeof v === "string" && ATTACHMENT_ID_RE.test(v);

/** Attachment id in a URL (`/api/attachments/<id>`, `aura-attachment://<id>`, or an absolute URL to the endpoint). */
export function parseAttachmentRef(url: string | null | undefined): string | null {
  const v = String(url ?? "").trim();
  const m = new RegExp(`^(?:aura-attachment://|(?:https?://[^/\\s]+)?/api/attachments/)(${ID_SRC})(?:[?#].*)?$`).exec(v);
  return m ? m[1] : null;
}

const REF_RE = new RegExp(`(?:aura-attachment://|/api/attachments/)(${ID_SRC})`, "g");

/** Ids of every attachment referenced in a Markdown string, in first-seen order. */
export function findAttachmentIds(markdown: string): string[] {
  const out = new Set<string>();
  for (const m of String(markdown ?? "").matchAll(REF_RE)) out.add(m[1]);
  return [...out];
}

/** Rewrites `aura-attachment://<id>` to the canonical `/api/attachments/<id>`. */
export const normalizeAttachmentRefs = (md: string) => String(md ?? "").replace(new RegExp(`aura-attachment://(${ID_SRC})`, "g"), "/api/attachments/$1");

/**
 * Replaces each attachment URL with `replace(id)`; returning null keeps the original. Used by export
 * (relative ZIP paths, object URLs for print).
 */
export function rewriteAttachmentRefs(md: string, replace: (id: string) => string | null): string {
  return String(md ?? "").replace(new RegExp(`(?:aura-attachment://|/api/attachments/)(${ID_SRC})`, "g"), (m, id: string) => replace(id) ?? m);
}

/** Escapes text for use inside Markdown link brackets. */
export const escapeLinkText = (s: string) => s.replace(/([\\[\]])/g, "\\$1").replace(/\s+/g, " ").trim();
/** Escapes a URL path for use inside Markdown link parentheses. */
export const escapeLinkUrl = (s: string) => s.replace(/[ ()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Markdown for an attachment: an image embed for images, a link (file chip) for anything else. */
export function attachmentMarkdown(a: { id: string; name: string; contentType: string }): string {
  const text = escapeLinkText(a.name) || "attachment";
  return a.contentType.startsWith("image/") ? `![${text}](${attachmentUrl(a.id)})` : `[${text}](${attachmentUrl(a.id)})`;
}
