import type { Folder, Note, Workspace, WorkspaceType } from "../../types";
import { DEFAULT_SETTINGS } from "../../data";
import { DEFAULT_FOLDER_ID } from "../../features/noteUtils";

/**
 * Id of the first workspace a user gets. Kept equal to the id other routes still hard-code
 * (App redirects, AgentStudio, uiBridge) so a new account lands in a workspace that exists.
 */
export const PRIMARY_WORKSPACE_ID = "ws-aura-core";

/** Shape written by onboarding (`aura-onboarding-<email>`). All fields optional when read back. */
export interface OnboardingRecord {
  workspaceName?: string;
  role?: string;
  teamSize?: string | number;
  useCase?: string;
  completedAt?: string;
}

export function readOnboarding(userEmail: string): OnboardingRecord | null {
  try {
    const raw = localStorage.getItem(`aura-onboarding-${userEmail}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as OnboardingRecord) : null;
  } catch {
    return null;
  }
}

/** "jane.doe@acme.com" -> "Jane". */
export function firstNameFromEmail(userEmail: string): string {
  const local = (userEmail || "").split("@")[0] || "";
  const first = local.split(/[._\-+]/)[0] || local;
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "My";
}

export function displayNameFromEmail(userEmail: string): string {
  const local = (userEmail || "").split("@")[0] || "";
  return local
    .split(/[._\-+]/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ") || userEmail;
}

function workspaceTypeFor(teamSize: OnboardingRecord["teamSize"]): WorkspaceType {
  if (teamSize === undefined || teamSize === null || teamSize === "") return "Personal";
  const s = String(teamSize).toLowerCase();
  if (s === "1" || s === "just me" || s === "solo" || s === "me") return "Personal";
  return "Team";
}

/** Exactly one workspace, built from the onboarding answers. No sample members, departments or links. */
export function createInitialWorkspace(userEmail: string, onboarding = readOnboarding(userEmail)): Workspace {
  const name = onboarding?.workspaceName?.trim() || `${firstNameFromEmail(userEmail)}'s workspace`;
  const now = new Date().toISOString();
  return {
    id: PRIMARY_WORKSPACE_ID,
    name,
    type: workspaceTypeFor(onboarding?.teamSize),
    icon: "",
    role: "Owner",
    isPinned: true,
    isFavorite: false,
    storageUsage: 0,
    storageQuota: 0,
    settings: { ...DEFAULT_SETTINGS },
    members: [
      { id: `m-${Date.now().toString(36)}`, name: displayNameFromEmail(userEmail), email: userEmail, role: "Owner", joinedAt: now.split("T")[0] },
    ],
    templates: [],
    integrations: [],
    sharedLinks: [],
    invitations: [],
    auditLogs: [],
    departments: [],
    aiHistory: [],
  };
}

/** The single default folder notes fall back to (DEFAULT_FOLDER_ID). */
export function createDefaultFolder(workspaceId: string): Folder {
  return { id: DEFAULT_FOLDER_ID, workspaceId, name: "General", isExpanded: true };
}

// ---- Clean-up of the sample content earlier builds seeded into every account ----

const SEED_NOTE_IDS = new Set([
  "welcome-note",
  "project-launch",
  "meeting-minutes",
  "journal-note",
  "shopping-list",
  "refactor-plan",
  "acme-specs",
]);
const SEED_FOLDERS: Record<string, string> = { "f-projects": "Projects", "f-strategy": "Strategy" };
const SEED_FOLDER_ICONS = new Set(["📁", "🚀", "💡"]);
const SEED_FOLDER_COLORS = new Set(["#3b82f6", "#10b981", "#f59e0b"]);

/** True for a sample note the user never edited (its timestamps are still the seeded pair). */
export function isUntouchedSeedNote(n: Pick<Note, "id" | "createdAt" | "updatedAt">): boolean {
  return SEED_NOTE_IDS.has(n.id) && n.createdAt === n.updatedAt;
}

export function withoutSeedNotes<T extends Pick<Note, "id" | "createdAt" | "updatedAt">>(notes: T[]): T[] {
  return notes.some(isUntouchedSeedNote) ? notes.filter((n) => !isUntouchedSeedNote(n)) : notes;
}

/** Drops the seeded "Projects"/"Strategy" folders when empty and unrenamed; strips seeded emoji/colors. */
export function cleanSeedFolders(folders: Folder[], notes: Pick<Note, "folder">[]): Folder[] {
  const used = new Set(notes.map((n) => n.folder));
  return folders
    .filter((f) => !(SEED_FOLDERS[f.id] && SEED_FOLDERS[f.id] === f.name && !used.has(f.id) && !folders.some((c) => c.parentId === f.id)))
    .map((f) => {
      if (f.id !== DEFAULT_FOLDER_ID && !SEED_FOLDERS[f.id]) return f;
      const icon = f.icon && SEED_FOLDER_ICONS.has(f.icon) ? undefined : f.icon;
      const color = f.color && SEED_FOLDER_COLORS.has(f.color) ? undefined : f.color;
      return icon === f.icon && color === f.color ? f : { ...f, icon, color };
    });
}

/** Legacy folder names stored on notes before folders had ids. */
export function normalizeLegacyFolder(folder: string | undefined): string {
  if (folder === "General") return "f-general";
  if (folder === "Projects") return "f-projects";
  if (folder === "Strategy") return "f-strategy";
  return folder || DEFAULT_FOLDER_ID;
}
