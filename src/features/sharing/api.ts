/**
 * Client for /api/v2/shares (see docs/handoff/wiring-server.md). Every call goes through apiFetch, which
 * attaches the signed-in user's Firebase ID token. Functions take an optional `fetcher` so the request
 * shaping and error mapping are unit-testable without Firebase.
 */
export type ShareRole = "Viewer" | "Commenter" | "Editor" | "Owner";
export type GrantableRole = Exclude<ShareRole, "Owner">;
export const GRANTABLE_ROLES: GrantableRole[] = ["Viewer", "Commenter", "Editor"];

export interface ShareGrant {
  id: string;
  resourceType: "note" | "folder";
  principal: { type: "user"; email: string } | { type: "link"; linkId: string } | { type: "group"; groupId: string };
  role: ShareRole;
  expiresAt: number | null;
  createdAt: number;
  createdBy: string;
  via: string | null;
}

export interface GrantsResponse {
  resourceType: "note" | "folder";
  key: string;
  roomId: string | null;
  owner: string;
  grants: ShareGrant[];
}

export interface SharedItem {
  type: "note";
  key: string;
  roomId: string;
  ownerEmail: string;
  role: ShareRole;
  expiresAt: number | null;
  title: string | null;
  sharedVia?: { type: "note" | "folder"; key: string; name?: string };
}

export interface SharedNoteContent {
  key: string;
  roomId: string;
  role: ShareRole;
  ownerEmail: string;
  source: "note" | "live";
  note: { title: string; content: string; tags: string[]; updatedAt: string | null; wordCount: number | null };
}

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** Error with the HTTP status, so callers can show the right state (401 sign-in, 403 not owner, 503 links off). */
export class ShareApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "ShareApiError";
  }
}

const defaultFetcher: Fetcher = async (input, init) => {
  const { apiFetch } = await import("../../lib/apiClient");
  return apiFetch(input, init);
};

const BASE = "/api/v2/shares";

/** Friendly message for a failed share call. Pure. */
export function shareErrorMessage(status: number, serverMsg?: string): string {
  switch (status) {
    case 0: return "Could not reach the server. Check your connection and try again.";
    case 401: return "Your session has expired. Sign in again.";
    case 403: return serverMsg || "Only the owner can manage sharing for this note.";
    case 404: return "This note is not available. It may not be synced yet, or access was removed.";
    case 409: return serverMsg || "This note has reached its share limit.";
    case 410: return "This share link has expired or was revoked.";
    case 503: return "Share links are not configured on this server.";
    default: return serverMsg && status < 500 ? serverMsg : "Something went wrong. Try again.";
  }
}

async function call<T>(fetcher: Fetcher, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetcher(BASE + path, {
      ...init,
      headers: { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new ShareApiError(0, shareErrorMessage(0));
  }
  if (res.status === 204) return undefined as T;
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string" ? (body as { error: string }).error : undefined;
    throw new ShareApiError(res.status, shareErrorMessage(res.status, msg));
  }
  return body as T;
}

const enc = encodeURIComponent;

export const sharesApi = {
  listGrants: (noteId: string, f: Fetcher = defaultFetcher) => call<GrantsResponse>(f, `/note/${enc(noteId)}/grants`),

  inviteUser: (noteId: string, email: string, role: GrantableRole, expiresAt: number | null, f: Fetcher = defaultFetcher) =>
    call<{ grant: ShareGrant; roomId: string | null }>(f, `/note/${enc(noteId)}/grants`, {
      method: "POST",
      body: JSON.stringify({ principal: { type: "user", email }, role, ...(expiresAt ? { expiresAt } : {}) }),
    }),

  createLink: (noteId: string, role: GrantableRole, expiresAt: number | null, f: Fetcher = defaultFetcher) =>
    call<{ grant: ShareGrant; token: string; tokenShownOnce: boolean }>(f, `/note/${enc(noteId)}/grants`, {
      method: "POST",
      body: JSON.stringify({ principal: { type: "link" }, role, ...(expiresAt ? { expiresAt } : {}) }),
    }),

  revoke: (noteId: string, grantId: string, f: Fetcher = defaultFetcher) =>
    call<void>(f, `/note/${enc(noteId)}/grants/${enc(grantId)}`, { method: "DELETE" }),

  sharedWithMe: (f: Fetcher = defaultFetcher) => call<{ items: SharedItem[] }>(f, "/with-me"),

  leave: (via: { type: "note" | "folder"; key: string }, f: Fetcher = defaultFetcher) =>
    call<void>(f, "/with-me/leave", { method: "POST", body: JSON.stringify({ type: via.type, key: via.key }) }),

  sharedContent: (key: string, f: Fetcher = defaultFetcher) => call<SharedNoteContent>(f, `/note/${enc(key)}/content`),

  roomFor: (noteId: string, f: Fetcher = defaultFetcher) => call<{ roomId: string; key: string }>(f, `/room/${enc(noteId)}`),

  redeemLink: (token: string, f: Fetcher = defaultFetcher) =>
    call<{ redeemed: true; role: ShareRole; roomId: string | null; ownerEmail: string }>(f, "/links/redeem", { method: "POST", body: JSON.stringify({ token }) }),
};

/**
 * A role change is "revoke + re-invite" on the server (POST replaces an existing direct user grant for
 * the same email), so changing a role is just another invite with the grant's email and expiry.
 */
export function changeRole(noteId: string, grant: ShareGrant, role: GrantableRole, f?: Fetcher) {
  if (grant.principal.type !== "user") throw new Error("Only people can have their role changed");
  return sharesApi.inviteUser(noteId, grant.principal.email, role, grant.expiresAt, f);
}

// ------------------------------------------------------------------- pure helpers (tested)

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{1,63}$/;

/** Validates an invite email; returns an error message or null. */
export function validateInviteEmail(raw: string, ownerEmail?: string | null): string | null {
  const e = raw.trim().toLowerCase();
  if (!e) return "Enter an email address.";
  if (e.length > 254 || !EMAIL_RE.test(e)) return "Enter a valid email address.";
  if (ownerEmail && e === ownerEmail.trim().toLowerCase()) return "You already own this note.";
  return null;
}

export type ExpiryChoice = "never" | "1d" | "7d" | "30d" | "90d";
export const EXPIRY_CHOICES: Array<{ id: ExpiryChoice; label: string }> = [
  { id: "never", label: "No expiry" },
  { id: "1d", label: "1 day" },
  { id: "7d", label: "7 days" },
  { id: "30d", label: "30 days" },
  { id: "90d", label: "90 days" },
];
const DAY = 24 * 3600 * 1000;
const DAYS: Record<ExpiryChoice, number> = { never: 0, "1d": 1, "7d": 7, "30d": 30, "90d": 90 };

/** Epoch-ms expiry for a choice (null = none). Links always expire server-side (default 7 days, max 90). */
export function expiryFrom(choice: ExpiryChoice, now: number = Date.now()): number | null {
  const d = DAYS[choice] ?? 0;
  return d ? now + d * DAY : null;
}

/** "Expires in 3 days" / "Expired" / "" for display. */
export function formatExpiry(expiresAt: number | null | undefined, now: number = Date.now()): string {
  if (!expiresAt) return "";
  const ms = expiresAt - now;
  if (ms <= 0) return "Expired";
  const h = Math.round(ms / 3600_000);
  if (h < 1) return "Expires in under an hour";
  if (h < 48) return `Expires in ${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.round(ms / DAY);
  return `Expires in ${d} days`;
}

/** Splits grants into people and links, people sorted by email, hiding grants redeemed through a link. */
export function partitionGrants(grants: ShareGrant[]) {
  const people = grants
    .filter((g) => g.principal.type === "user")
    .sort((a, b) => ((a.principal as { email: string }).email < (b.principal as { email: string }).email ? -1 : 1));
  const links = grants.filter((g) => g.principal.type === "link").sort((a, b) => b.createdAt - a.createdAt);
  return { people, links };
}

/** Builds the share URL the recipient opens (the app redeems `#share=<token>` after sign-in). */
export function shareLinkUrl(token: string, origin: string): string {
  return `${origin.replace(/\/$/, "")}/#share=${encodeURIComponent(token)}`;
}

/** Whether a role may edit the shared document. */
export const roleCanEdit = (role: ShareRole | null | undefined) => role === "Editor" || role === "Owner";
