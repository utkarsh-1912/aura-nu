/**
 * Loads the caller's notes from the v2 note store and keeps only what Ask may read.
 *
 * Excluded, always: tombstones, trashed notes, locked notes (`isLocked`) and encrypted notes (content is a vault
 * envelope or any JSON object carrying ciphertext). Excluded notes never reach retrieval, embeddings or a provider.
 */
import type { NoteStore } from "../noteStore";
import type { SyncedNote } from "../../src/core/sync";

export interface AskNote {
  id: string;
  rev: number;
  title: string;
  text: string;
  workspaceId: string;
  folder: string;
  updatedAt: string;
}

export interface AskScope {
  workspaceIds?: string[];
  folderIds?: string[];
}

export interface ExclusionCounts {
  trashed: number;
  locked: number;
  encrypted: number;
}

/** Vault envelopes ({"v":1,"kdf":"PBKDF2-SHA256","ct":...}) and anything else that looks like ciphertext JSON. */
export function isEncryptedText(content: unknown): boolean {
  if (typeof content !== "string") return false;
  const s = content.trimStart();
  if (!s.startsWith("{")) return false;
  try {
    const o = JSON.parse(s);
    return !!o && typeof o === "object" && (typeof o.ct === "string" || typeof o.ciphertext === "string" || (o.v === 1 && typeof o.kdf === "string"));
  } catch {
    return false;
  }
}

/** Pages through the whole change feed (since 0). Stops at maxNotes live notes. */
export async function loadAllNotes(store: Pick<NoteStore, "changes">, email: string, maxNotes: number, pageSize = 1000): Promise<SyncedNote[]> {
  const out: SyncedNote[] = [];
  let cursor = 0;
  for (let guard = 0; guard < 10_000; guard++) {
    const page = await store.changes(email, cursor, pageSize);
    for (const n of page.notes) if (!n.deleted) out.push(n);
    if (!page.hasMore || page.cursor === cursor || out.length >= maxNotes) break;
    cursor = page.cursor;
  }
  return out.slice(0, maxNotes);
}

export function eligibleNotes(notes: SyncedNote[], scope: AskScope = {}): { notes: AskNote[]; excluded: ExclusionCounts } {
  const excluded: ExclusionCounts = { trashed: 0, locked: 0, encrypted: 0 };
  const ws = scope.workspaceIds?.length ? new Set(scope.workspaceIds) : null;
  const folders = scope.folderIds?.length ? new Set(scope.folderIds) : null;
  const out: AskNote[] = [];
  for (const n of notes) {
    if (n.deleted) continue;
    if (n.isTrashed) { excluded.trashed++; continue; }
    if (n.isLocked) { excluded.locked++; continue; }
    if (isEncryptedText(n.content)) { excluded.encrypted++; continue; }
    if (ws && !ws.has(String(n.workspaceId ?? ""))) continue;
    if (folders && !folders.has(String(n.folder ?? ""))) continue;
    const text = typeof n.content === "string" ? n.content : "";
    const title = typeof n.title === "string" && n.title.trim() ? n.title.trim() : "Untitled";
    if (!text.trim() && title === "Untitled") continue;
    out.push({ id: n.id, rev: n.rev, title, text, workspaceId: String(n.workspaceId ?? ""), folder: String(n.folder ?? ""), updatedAt: String(n.updatedAt ?? "") });
  }
  return { notes: out, excluded };
}
