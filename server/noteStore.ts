import crypto from "crypto";
import fs from "fs";
import path from "path";
import { NoteInput, SyncedNote } from "../src/core/sync";
import type { SqlClient } from "./pg";

export type PutResult =
  | { status: "ok"; note: SyncedNote }
  | { status: "conflict"; current: SyncedNote | null };

export interface ChangesPage {
  notes: SyncedNote[];
  /** Pass back as `since` on the next call. */
  cursor: number;
  hasMore: boolean;
}

export interface NoteStore {
  changes(email: string, since: number, limit: number): Promise<ChangesPage>;
  /** baseRev === null means "create"; otherwise it must equal the stored rev (optimistic concurrency). */
  put(email: string, input: NoteInput, baseRev: number | null): Promise<PutResult>;
  /** Writes a tombstone. Same baseRev rules as put. */
  remove(email: string, id: string, baseRev: number | null): Promise<PutResult>;
}

type Row = { rev: number; seq: number; deleted: boolean; data: Partial<NoteInput> };
type UserDb = { seq: number; notes: Record<string, Row> };

const toNote = (id: string, r: Row): SyncedNote => ({ ...r.data, id, rev: r.rev, seq: r.seq, deleted: r.deleted });

/** Shared write logic; subclasses only provide load/save of a whole user database. */
abstract class SerializedStore implements NoteStore {
  private queues = new Map<string, Promise<unknown>>();

  protected abstract load(email: string): Promise<UserDb>;
  protected abstract save(email: string, db: UserDb): Promise<void>;

  /** Runs fn exclusively per user so read-modify-write cycles never interleave. */
  private exclusive<T>(email: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(email) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(email, next.catch(() => undefined));
    return next;
  }

  async changes(email: string, since: number, limit: number): Promise<ChangesPage> {
    const db = await this.exclusive(email, () => this.load(email));
    const rows = Object.entries(db.notes)
      .filter(([, r]) => r.seq > since)
      .sort((a, b) => a[1].seq - b[1].seq);
    const page = rows.slice(0, limit);
    return {
      notes: page.map(([id, r]) => toNote(id, r)),
      cursor: page.length ? page[page.length - 1][1].seq : since,
      hasMore: rows.length > page.length,
    };
  }

  private write(email: string, id: string, baseRev: number | null, data: Partial<NoteInput>, deleted: boolean): Promise<PutResult> {
    return this.exclusive(email, async () => {
      const db = await this.load(email);
      const cur = db.notes[id];
      const curRev = cur ? cur.rev : null;
      if (baseRev !== curRev) {
        return { status: "conflict", current: cur ? toNote(id, cur) : null } as PutResult;
      }
      db.seq += 1;
      const row: Row = { rev: (cur?.rev ?? 0) + 1, seq: db.seq, deleted, data };
      db.notes[id] = row;
      await this.save(email, db);
      return { status: "ok", note: toNote(id, row) } as PutResult;
    });
  }

  put(email: string, input: NoteInput, baseRev: number | null) {
    return this.write(email, input.id, baseRev, input, false);
  }

  remove(email: string, id: string, baseRev: number | null) {
    // Tombstone keeps only what is needed to propagate the delete; content is dropped.
    return this.write(email, id, baseRev, {}, true);
  }
}

export class MemoryNoteStore extends SerializedStore {
  private dbs = new Map<string, UserDb>();
  protected async load(email: string) {
    if (!this.dbs.has(email)) this.dbs.set(email, { seq: 0, notes: {} });
    return structuredClone(this.dbs.get(email)!);
  }
  protected async save(email: string, db: UserDb) {
    this.dbs.set(email, structuredClone(db));
  }
}

/** One JSON file per user, named by a hash of the email (no sanitising collisions), written atomically. */
export class FileNoteStore extends SerializedStore {
  constructor(private dir: string) {
    super();
    fs.mkdirSync(dir, { recursive: true });
  }
  private file(email: string) {
    const h = crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
    return path.join(this.dir, `notes-v2-${h}.json`);
  }
  protected async load(email: string): Promise<UserDb> {
    try {
      return JSON.parse(await fs.promises.readFile(this.file(email), "utf-8"));
    } catch (err: any) {
      if (err?.code === "ENOENT") return { seq: 0, notes: {} };
      throw err; // corrupt file: fail loudly rather than silently starting empty
    }
  }
  protected async save(email: string, db: UserDb) {
    const f = this.file(email);
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify(db), "utf-8");
    await fs.promises.rename(tmp, f);
  }
}

/** Thrown inside the write transaction to roll back the seq allocation on a rev conflict. */
class RevConflict {
  constructor(readonly current: SyncedNote | null) {}
}

type PgRow = { id: string; rev: number; seq: string | number; deleted: boolean; data: Partial<NoteInput> | null };
const row2note = (r: PgRow): SyncedNote => ({ ...(r.data || {}), id: r.id, rev: Number(r.rev), seq: Number(r.seq), deleted: !!r.deleted });

/**
 * Postgres-backed store (Neon in production) on `aura_notes` + `aura_note_counters`.
 * Each write is one transaction that first bumps the per-user counter (`INSERT ... ON CONFLICT DO UPDATE
 * ... RETURNING seq`). That row lock is held until commit, so writes of one user are serialised and commit in
 * seq order: a reader can never see seq N+1 before seq N. The rev check runs after the lock, so concurrent
 * creates of the same id resolve to exactly one winner; a conflict rolls back (no seq is consumed).
 */
export function createPgNoteStore(sql: SqlClient): NoteStore {
  const write = async (email: string, id: string, baseRev: number | null, data: Partial<NoteInput>, deleted: boolean): Promise<PutResult> => {
    try {
      const note = await sql.tx(async (t) => {
        const c = await t.query<{ seq: string | number }>(
          `INSERT INTO aura_note_counters (user_email, seq) VALUES ($1, 1)
           ON CONFLICT (user_email) DO UPDATE SET seq = aura_note_counters.seq + 1
           RETURNING seq`,
          [email],
        );
        const seq = Number(c.rows[0].seq);
        const cur = await t.query<PgRow>(
          "SELECT id, rev, seq, deleted, data FROM aura_notes WHERE user_email = $1 AND id = $2 FOR UPDATE",
          [email, id],
        );
        const existing = cur.rows[0] ?? null;
        const curRev = existing ? Number(existing.rev) : null;
        if (baseRev !== curRev) throw new RevConflict(existing ? row2note(existing) : null);
        const r = await t.query<PgRow>(
          `INSERT INTO aura_notes (user_email, id, rev, seq, deleted, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
           ON CONFLICT (user_email, id) DO UPDATE SET rev = EXCLUDED.rev, seq = EXCLUDED.seq, deleted = EXCLUDED.deleted,
             data = EXCLUDED.data, updated_at = now()
           RETURNING id, rev, seq, deleted, data`,
          [email, id, (curRev ?? 0) + 1, seq, deleted, JSON.stringify(data)],
        );
        return row2note(r.rows[0]);
      });
      return { status: "ok", note };
    } catch (e) {
      if (e instanceof RevConflict) return { status: "conflict", current: e.current };
      throw e;
    }
  };

  return {
    async changes(email, since, limit) {
      const r = await sql.query<PgRow>(
        "SELECT id, rev, seq, deleted, data FROM aura_notes WHERE user_email = $1 AND seq > $2 ORDER BY seq LIMIT $3",
        [email, since, limit + 1],
      );
      const page = r.rows.slice(0, limit).map(row2note);
      return {
        notes: page,
        cursor: page.length ? page[page.length - 1].seq : since,
        hasMore: r.rows.length > limit,
      };
    },
    put: (email, input, baseRev) => write(email, input.id, baseRev, input, false),
    // Tombstone keeps only what is needed to propagate the delete; content is dropped.
    remove: (email, id, baseRev) => write(email, id, baseRev, {}, true),
  };
}
