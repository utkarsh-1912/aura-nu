import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import type { SqlClient } from "../pg";

/**
 * Persistence for Yjs documents as an append-only update log plus compaction.
 * Implementations MUST serialise operations per room themselves or be called serially (the
 * collab server serialises per room).
 */
export interface DocStore {
  /** All stored updates for the room, oldest first (a compacted room is a single snapshot update). */
  load(room: string): Promise<Uint8Array[]>;
  append(room: string, update: Uint8Array): Promise<void>;
  /** Atomically replaces the whole log with one merged snapshot update. */
  compact(room: string, snapshot: Uint8Array): Promise<void>;
  close?(): Promise<void>;
}

export class MemoryDocStore implements DocStore {
  readonly rooms = new Map<string, Uint8Array[]>();
  async load(room: string) {
    return [...(this.rooms.get(room) ?? [])];
  }
  async append(room: string, update: Uint8Array) {
    const l = this.rooms.get(room) ?? [];
    l.push(update.slice());
    this.rooms.set(room, l);
  }
  async compact(room: string, snapshot: Uint8Array) {
    this.rooms.set(room, [snapshot.slice()]);
  }
}

/**
 * File-backed log: <dir>/<sha256(room)>.log, records are [uint32 BE length][bytes].
 * A torn trailing record (crash mid-append) is ignored on load. Compaction writes a temp file and renames.
 * Room names are hashed so they can never escape the directory.
 */
export class FileDocStore implements DocStore {
  private ready: Promise<unknown>;
  constructor(private dir: string) {
    this.ready = fs.mkdir(dir, { recursive: true });
  }
  private file(room: string) {
    return path.join(this.dir, createHash("sha256").update(room).digest("hex") + ".log");
  }
  private static frame(u: Uint8Array): Buffer {
    const b = Buffer.alloc(4 + u.length);
    b.writeUInt32BE(u.length, 0);
    Buffer.from(u).copy(b, 4);
    return b;
  }
  async load(room: string) {
    await this.ready;
    let buf: Buffer;
    try {
      buf = await fs.readFile(this.file(room));
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    const out: Uint8Array[] = [];
    let off = 0;
    while (off + 4 <= buf.length) {
      const len = buf.readUInt32BE(off);
      if (off + 4 + len > buf.length) break; // torn tail
      out.push(new Uint8Array(buf.subarray(off + 4, off + 4 + len)));
      off += 4 + len;
    }
    return out;
  }
  async append(room: string, update: Uint8Array) {
    await this.ready;
    await fs.appendFile(this.file(room), FileDocStore.frame(update));
  }
  async compact(room: string, snapshot: Uint8Array) {
    await this.ready;
    const f = this.file(room);
    const tmp = `${f}.${process.pid}.tmp`;
    await fs.writeFile(tmp, FileDocStore.frame(snapshot));
    await fs.rename(tmp, f);
  }
}

/**
 * Postgres adapter on `aura_collab_updates` (room, seq, data bytea), primary key (room, seq).
 * append takes the next seq for the room inside a transaction (a per-room advisory lock serialises
 * concurrent appenders, the primary key is the backstop). compact inserts the snapshot at max+1 and deletes
 * every older row in the same transaction, so readers see either the old log or the snapshot, never neither.
 */
export class PgDocStore implements DocStore {
  constructor(private sql: SqlClient) {}
  async load(room: string) {
    const r = await this.sql.query<{ data: Uint8Array }>("SELECT data FROM aura_collab_updates WHERE room = $1 ORDER BY seq", [room]);
    return r.rows.map((row) => new Uint8Array(row.data));
  }
  private async insertNext(t: SqlClient, room: string, data: Uint8Array): Promise<number> {
    await t.query("SELECT pg_advisory_xact_lock(hashtext('aura_collab:' || $1))", [room]);
    const r = await t.query<{ seq: string | number }>(
      `INSERT INTO aura_collab_updates (room, seq, data)
       SELECT $1, COALESCE(MAX(seq), 0) + 1, $2 FROM aura_collab_updates WHERE room = $1
       RETURNING seq`,
      [room, Buffer.from(data)],
    );
    return Number(r.rows[0].seq);
  }
  async append(room: string, update: Uint8Array) {
    await this.sql.tx((t) => this.insertNext(t, room, update));
  }
  async compact(room: string, snapshot: Uint8Array) {
    await this.sql.tx(async (t) => {
      const seq = await this.insertNext(t, room, snapshot);
      await t.query("DELETE FROM aura_collab_updates WHERE room = $1 AND seq < $2", [room, seq]);
    });
  }
}
