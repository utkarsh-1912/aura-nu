import * as Y from "yjs";
import { htmlToMarkdown } from "../core/markdown";
import { FRAGMENT_KEY, META_KEY, fragmentToHtml, getFragment, getMeta } from "./fragment";

/**
 * Markdown <-> Y.Doc helpers. The note body lives in the Y.XmlFragment "prosemirror" (see ./fragment.ts,
 * the layout @tiptap/extension-collaboration uses); `meta` holds flags such as `seeded`.
 */
export { FRAGMENT_KEY, META_KEY };
export const MAX_SEED_CHARS = 5_000_000;

/** FNV-1a 32-bit, used to derive a deterministic Yjs clientID from the seed content. */
export function fnv1a(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Shared document -> Markdown (the note storage format). Works in Node and browsers. */
export function exportMarkdown(doc: Y.Doc): string {
  return htmlToMarkdown(fragmentToHtml(getFragment(doc)));
}

/**
 * Seeds the shared fragment AT MOST ONCE across all clients.
 *
 * `build` writes the initial content into a scratch fragment (for TipTap: prosemirrorJSONToYXmlFragment,
 * see src/features/sharing/collab.ts#seedFromMarkdown). The scratch doc's clientID is derived from the
 * hash of `seedKey` (the source Markdown), then its update is applied to the real doc. Two clients
 * seeding the SAME Markdown concurrently produce identical (clientID, clock) operations, which Yjs
 * de-duplicates, so the content appears once, not twice. Different Markdown uses different clientIDs, so
 * nothing is corrupted; the `meta.seeded` check (run after the provider has synced) prevents that case
 * in the normal flow.
 *
 * Call only AFTER the first sync with the server. Returns true if this call seeded.
 */
export function seedOnce(doc: Y.Doc, seedKey: string, build: (fragment: Y.XmlFragment) => void): boolean {
  if (typeof seedKey !== "string" || seedKey.length === 0) return false;
  if (seedKey.length > MAX_SEED_CHARS) throw new Error("markdown too large to seed");
  if (getMeta(doc).get("seeded") !== undefined || getFragment(doc).length > 0) return false;

  const hash = fnv1a(seedKey);
  const scratch = new Y.Doc();
  scratch.clientID = hash === 0 ? 1 : hash;
  try {
    scratch.transact(() => {
      build(getFragment(scratch));
      getMeta(scratch).set("seeded", hash.toString(16));
    });
    if (getFragment(scratch).length === 0) return false;
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(scratch), "seed");
    return true;
  } finally {
    scratch.destroy();
  }
}

/**
 * Applies `next` to a Y.Text with a minimal common-prefix/suffix diff, so editors that give you whole
 * strings (textarea, hand-rolled editor) don't replace the entire document and clobber remote edits.
 * (Generic helper; the note body itself is an XmlFragment.)
 */
export function applyTextDiff(ytext: Y.Text, next: string): void {
  const prev = ytext.toString();
  if (prev === next) return;
  let start = 0;
  const max = Math.min(prev.length, next.length);
  while (start < max && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  // Don't split a surrogate pair.
  const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
  if (start > 0 && isHigh(prev.charCodeAt(start - 1))) start--;
  const run = () => {
    if (endPrev > start) ytext.delete(start, endPrev - start);
    if (endNext > start) ytext.insert(start, next.slice(start, endNext));
  };
  if (ytext.doc) ytext.doc.transact(run, "local-diff");
  else run();
}
