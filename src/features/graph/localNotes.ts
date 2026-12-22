/** Reads the device's local note copy for the graph page (no network, no React). */
import type { LinkNote } from "../../core/links";

interface StoredNote { id?: unknown; title?: unknown; content?: unknown; workspaceId?: unknown; isTrashed?: unknown; isArchived?: unknown }

/** Reads and sanitises the device's note copy for one user.  */
export function readLocalNotes(email: string, storage: Pick<Storage, "getItem"> | null): { notes: (LinkNote & { workspaceId: string })[]; activeWorkspaceId: string | null } {
  if (!email || !storage) return { notes: [], activeWorkspaceId: null };
  let raw: unknown = [];
  try { raw = JSON.parse(storage.getItem(`aura-notes-backup-${email}`) ?? "[]"); } catch { raw = []; }
  const notes = (Array.isArray(raw) ? raw : [])
    .filter((n: StoredNote) => n && typeof n.id === "string")
    .map((n: StoredNote) => ({
      id: n.id as string,
      title: typeof n.title === "string" ? n.title : "",
      content: typeof n.content === "string" ? n.content : "",
      workspaceId: typeof n.workspaceId === "string" ? n.workspaceId : "",
      isTrashed: n.isTrashed === true,
    }));
  let activeWorkspaceId: string | null = null;
  try { activeWorkspaceId = storage.getItem(`aura-active-workspace-id-${email}`); } catch { activeWorkspaceId = null; }
  return { notes, activeWorkspaceId };
}
