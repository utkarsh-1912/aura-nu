import crypto from "node:crypto";
import type { DocCollection } from "../persist";
import type { NoteStore, PutResult } from "../noteStore";
import type { SyncedNote } from "../../src/core/sync";

/**
 * Legal holds (aura_docs "legal_holds", id = hold id).
 *
 * A hold covers one user of an org (`scope: "user"`) or every member of the org (`scope: "org"`). Released holds are
 * kept (releasedAt set) so the record of who held what, and when, survives.
 *
 * While a user is on hold (a user hold on them, or an org hold on any org they belong to):
 *  - every retention purge skips their data (server/governance/retention.ts), and
 *  - hard deletes refuse with LegalHoldError, which routes answer as 409 { error: "LEGAL_HOLD" }.
 *
 * Other modules (attachments, meetings, ...) call `isOnHold(email)` before any permanent delete:
 *
 *   if (await governance.holds.isOnHold(email)) return res.status(409).json(legalHoldBody());
 */
export interface LegalHold {
  id: string;
  orgId: string;
  scope: "user" | "org";
  /** Lowercased; set for scope "user". */
  email: string | null;
  reason: string;
  /** Optional matter / case reference. */
  matter: string | null;
  createdBy: string;
  createdAt: string;
  releasedAt: string | null;
  releasedBy: string | null;
}

export const LEGAL_HOLD = "LEGAL_HOLD";
export const LEGAL_HOLD_DETAIL = "This data is under a legal hold and cannot be permanently deleted. Contact your organisation admin.";

export const legalHoldBody = (current?: SyncedNote | null) => ({
  error: LEGAL_HOLD,
  detail: LEGAL_HOLD_DETAIL,
  ...(current !== undefined ? { current } : {}),
});

/** Thrown by guarded stores when a hard delete hits a hold. `current` is the untouched note, when known. */
export class LegalHoldError extends Error {
  readonly code = LEGAL_HOLD;
  constructor(readonly email: string, readonly current: SyncedNote | null = null) {
    super(LEGAL_HOLD_DETAIL);
  }
}

export interface LegalHoldDeps {
  collection: DocCollection<LegalHold>;
  /** Org ids the user is a member of. */
  orgsOf: (email: string) => Promise<string[]>;
  now?: () => number;
}

export interface LegalHolds {
  list(orgId: string, opts?: { includeReleased?: boolean }): Promise<LegalHold[]>;
  place(orgId: string, input: { scope: "user" | "org"; email?: string; reason: string; matter?: string }, by: string): Promise<LegalHold>;
  /** Null when there is no active hold with that id in the org. */
  release(orgId: string, holdId: string, by: string): Promise<LegalHold | null>;
  /** True when an org-wide hold is active on the org. */
  orgOnHold(orgId: string): Promise<boolean>;
  /** Lowercased emails with an active user hold in the org. */
  heldEmails(orgId: string): Promise<string[]>;
  /** True when the user has an active user hold anywhere, or belongs to an org with an active org-wide hold. */
  isOnHold(email: string): Promise<boolean>;
}

export class HoldInputError extends Error {}

export function createLegalHolds(deps: LegalHoldDeps): LegalHolds {
  const col = deps.collection;
  const now = () => new Date((deps.now ?? Date.now)()).toISOString();
  const active = (h: LegalHold) => !h.releasedAt;
  const activeIn = async (orgId: string) => (await col.all({ orgId })).map((r) => r.value).filter(active);

  return {
    async list(orgId, opts = {}) {
      const all = (await col.all({ orgId })).map((r) => r.value);
      return (opts.includeReleased ? all : all.filter(active)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },

    async place(orgId, input, by) {
      const scope = input.scope;
      if (scope !== "user" && scope !== "org") throw new HoldInputError("scope must be \"user\" or \"org\"");
      const email = scope === "user" ? String(input.email ?? "").trim().toLowerCase() : null;
      if (scope === "user" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email!)) throw new HoldInputError("a valid email is required for a user hold");
      const reason = String(input.reason ?? "").trim();
      if (!reason || reason.length > 500) throw new HoldInputError("reason is required (up to 500 characters)");
      const matter = input.matter ? String(input.matter).trim().slice(0, 120) || null : null;
      const hold: LegalHold = {
        id: `hold-${crypto.randomUUID()}`, orgId, scope, email, reason, matter,
        createdBy: by.toLowerCase(), createdAt: now(), releasedAt: null, releasedBy: null,
      };
      await col.set(hold.id, hold);
      return hold;
    },

    async release(orgId, holdId, by) {
      let out: LegalHold | null = null;
      await col.update(holdId, (cur) => {
        if (!cur || cur.orgId !== orgId || cur.releasedAt) {
          out = null;
          return cur;
        }
        out = { ...cur, releasedAt: now(), releasedBy: by.toLowerCase() };
        return out;
      });
      return out;
    },

    async orgOnHold(orgId) {
      return (await activeIn(orgId)).some((h) => h.scope === "org");
    },

    async heldEmails(orgId) {
      return [...new Set((await activeIn(orgId)).filter((h) => h.scope === "user" && h.email).map((h) => h.email!))];
    },

    async isOnHold(email) {
      const e = email.trim().toLowerCase();
      if (!e) return false;
      if ((await col.all({ scope: "user", email: e })).some((r) => active(r.value))) return true;
      const orgIds = await deps.orgsOf(e);
      if (!orgIds.length) return false;
      return (await col.all({ scope: "org", orgId: { $in: orgIds } })).some((r) => active(r.value));
    },
  };
}

/** Finds a note by id through the change feed (only used on the rare refused delete). */
async function findNote(store: NoteStore, email: string, id: string): Promise<SyncedNote | null> {
  let since = 0;
  for (;;) {
    const page = await store.changes(email, since, 500);
    const hit = page.notes.find((n) => n.id === id);
    if (hit) return hit;
    if (!page.hasMore) return null;
    since = page.cursor;
  }
}

/**
 * Wraps a NoteStore so `remove` (the hard delete behind trash emptying and permanent delete) throws LegalHoldError for
 * users on hold. Moving a note to the trash is a `put` and stays allowed.
 */
export function guardNoteStore(store: NoteStore, isOnHold: (email: string) => Promise<boolean>): NoteStore {
  return {
    changes: (...a) => store.changes(...a),
    put: (...a) => store.put(...a),
    async remove(email, id, baseRev): Promise<PutResult> {
      if (await isOnHold(email)) throw new LegalHoldError(email, await findNote(store, email, id).catch(() => null));
      return store.remove(email, id, baseRev);
    },
  };
}
