/**
 * Per-note-revision chunk embedding cache. Postgres table `aura_ask_embeddings` (see SCHEMA in server/pg.ts);
 * in-memory for dev without a database and for tests. A cached vector is used only when the note revision, the
 * chunk text hash, the provider and the model all match, so an edited note is re-embedded on next use.
 */
import type { SqlClient } from "../pg";

export interface CachedVector {
  noteId: string;
  rev: number;
  chunkIndex: number;
  hash: string;
  vector: number[];
}

export interface EmbeddingCache {
  load(email: string, provider: string, model: string, noteIds: string[]): Promise<CachedVector[]>;
  save(email: string, provider: string, model: string, rows: CachedVector[]): Promise<void>;
}

const key = (email: string, provider: string, model: string) => `${email}\u0000${provider}\u0000${model}`;

export class MemoryEmbeddingCache implements EmbeddingCache {
  private m = new Map<string, Map<string, CachedVector>>();
  async load(email: string, provider: string, model: string, noteIds: string[]) {
    const bucket = this.m.get(key(email, provider, model));
    if (!bucket) return [];
    const ids = new Set(noteIds);
    return [...bucket.values()].filter((r) => ids.has(r.noteId)).map((r) => ({ ...r, vector: [...r.vector] }));
  }
  async save(email: string, provider: string, model: string, rows: CachedVector[]) {
    const k = key(email, provider, model);
    const bucket = this.m.get(k) ?? new Map<string, CachedVector>();
    for (const r of rows) {
      for (const [id, old] of bucket) if (old.noteId === r.noteId && old.rev !== r.rev) bucket.delete(id);
      bucket.set(`${r.noteId}#${r.chunkIndex}`, { ...r, vector: [...r.vector] });
    }
    this.m.set(k, bucket);
  }
}

export class PgEmbeddingCache implements EmbeddingCache {
  constructor(private sql: SqlClient) {}

  async load(email: string, provider: string, model: string, noteIds: string[]): Promise<CachedVector[]> {
    if (!noteIds.length) return [];
    const r = await this.sql.query<{ note_id: string; rev: number; chunk_index: number; content_hash: string; vector: number[] | string }>(
      `SELECT note_id, rev, chunk_index, content_hash, vector FROM aura_ask_embeddings
       WHERE user_email = $1 AND provider = $2 AND model = $3 AND note_id = ANY($4::text[])`,
      [email, provider, model, noteIds],
    );
    return r.rows.map((x) => ({
      noteId: x.note_id, rev: Number(x.rev), chunkIndex: Number(x.chunk_index), hash: x.content_hash,
      vector: typeof x.vector === "string" ? JSON.parse(x.vector) : x.vector,
    }));
  }

  async save(email: string, provider: string, model: string, rows: CachedVector[]): Promise<void> {
    if (!rows.length) return;
    await this.sql.tx(async (t) => {
      const revs = new Map<string, number>();
      for (const r of rows) revs.set(r.noteId, r.rev);
      for (const [noteId, rev] of revs) {
        await t.query(
          "DELETE FROM aura_ask_embeddings WHERE user_email = $1 AND provider = $2 AND model = $3 AND note_id = $4 AND rev <> $5",
          [email, provider, model, noteId, rev],
        );
      }
      for (const r of rows) {
        await t.query(
          `INSERT INTO aura_ask_embeddings (user_email, note_id, provider, model, chunk_index, rev, content_hash, vector)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
           ON CONFLICT (user_email, note_id, provider, model, chunk_index)
           DO UPDATE SET rev = EXCLUDED.rev, content_hash = EXCLUDED.content_hash, vector = EXCLUDED.vector, created_at = now()`,
          [email, r.noteId, provider, model, r.chunkIndex, r.rev, r.hash, JSON.stringify(r.vector)],
        );
      }
    });
  }
}
