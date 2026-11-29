import * as Y from "yjs";
import { exportMarkdown } from "../../src/collab/markdown";
import { hasCollabContent } from "../../src/collab/fragment";
import { stripMarkdown } from "../../src/core/markdown";
import { KEY_RE, readOwnerNote, type GrantStore } from "../grantStore";
import type { NoteStore } from "../noteStore";
import type { NoteInput } from "../../src/core/sync";

/** Markdown of a stored room log, or null when the room never held content (never overwrite a note with that). */
export async function markdownFromUpdates(updates: Uint8Array[]): Promise<string | null> {
  const doc = new Y.Doc();
  try {
    doc.transact(() => {
      for (const u of updates) Y.applyUpdate(doc, u);
    });
    return hasCollabContent(doc) ? exportMarkdown(doc) : null;
  } finally {
    doc.destroy();
  }
}

export interface WritebackDeps {
  grants: GrantStore;
  /** The RAW v2 note store (not the owner-registration wrapper; ownership is already recorded). */
  notes: NoteStore;
  now?: () => number;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
}

const countWords = (md: string) => {
  const t = stripMarkdown(md).trim();
  return t ? t.split(/\s+/).length : 0;
};

/**
 * Persists a live collaborative document back to its owner's note (the note stays the source of truth
 * for search, sync and offline). Pass as `persist.onPersist` to attachCollabServer.
 *
 * - Rooms are `note:<key>`; the owner + note id come from the grant store (never from the client).
 * - Never writes an empty, never-seeded room; skips when the Markdown is unchanged.
 * - Optimistic concurrency: writes with the note's current rev and retries once on conflict, so a
 *   concurrent owner sync is never silently lost (the owner's client receives the result via /changes).
 */
export function createNoteWriteback(deps: WritebackDeps) {
  const now = () => (deps.now ?? Date.now)();
  const log = deps.log ?? (() => undefined);
  return async function onPersist(room: string, doc: Y.Doc): Promise<void> {
    if (!room.startsWith("note:")) return;
    const key = room.slice(5);
    if (!KEY_RE.test(key)) return;
    if (!hasCollabContent(doc)) return;
    const markdown = exportMarkdown(doc);
    const res = await deps.grants.getDoc("note", key);
    if (!res || res.deleted || !res.noteId) return;
    for (let attempt = 0; attempt < 2; attempt++) {
      const cur = await readOwnerNote(deps.notes, res.ownerEmail, res.noteId);
      if (!cur || typeof cur.rev !== "number") return;
      if ((cur.content ?? "") === markdown) return;
      if (cur.isLocked) return log("collab_writeback_skipped_locked", { room });
      const words = countWords(markdown);
      const { rev: _rev, seq: _seq, deleted: _d, ...data } = cur;
      const input = {
        ...data,
        id: res.noteId,
        content: markdown,
        updatedAt: new Date(now()).toISOString(),
        wordCount: words,
        readingTime: Math.max(1, Math.ceil(words / 200)),
      } as NoteInput;
      const r = await deps.notes.put(res.ownerEmail, input, cur.rev);
      if (r.status === "ok") return;
    }
    log("collab_writeback_conflict", { room });
  };
}
