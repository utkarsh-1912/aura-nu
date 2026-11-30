import type { SqlClient } from "./pg";
import { PgCollection } from "./persist";
import { isDestructiveSync } from "../src/core/sync";

/**
 * Legacy whole-set REST storage (/api/notes, /api/folders) on Postgres: aura_docs collections "legacy_notes" /
 * "legacy_folders", one row per item keyed `${email}:${id}`, the owner in `userEmail`.
 * A replace runs in one transaction, serialised per user and kind by an advisory lock, and re-checks the
 * destructive-sync guard inside it so two concurrent replaces cannot slip past it.
 */
export type LegacyKind = "notes" | "folders";

export class DestructiveSyncError extends Error {}

type Row = Record<string, unknown> & { id: string };

/** Drops reserved keys (`_id`, `__v`, ...) that old clients may echo back, and the server-owned userEmail. */
function clean(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (!k.startsWith("_") && k !== "userEmail") out[k] = v;
  return out;
}

export class PgLegacyStore {
  constructor(private sql: SqlClient) {}

  private col(kind: LegacyKind, c: SqlClient = this.sql) {
    return new PgCollection<Row & { userEmail: string }>(c, `legacy_${kind}`);
  }

  async list(kind: LegacyKind, email: string): Promise<Row[]> {
    return (await this.col(kind).all({ userEmail: email })).map(({ value }) => {
      const { userEmail: _omit, ...rest } = value;
      return rest as Row;
    });
  }

  /** Replaces the user's whole set. Throws DestructiveSyncError when the payload would delete most of it. */
  async replace(kind: LegacyKind, email: string, rows: Array<Record<string, any>>): Promise<void> {
    const valid = rows.filter((r): r is Row => !!r && typeof r.id === "string" && r.id.length > 0);
    const incoming = new Set(valid.map((r) => r.id));
    await this.sql.tx(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`legacy:${kind}:${email}`]);
      const col = this.col(kind, t);
      const existing = await col.all({ userEmail: email });
      if (isDestructiveSync(existing.map((e) => e.value.id), [...incoming])) throw new DestructiveSyncError();
      for (const e of existing) if (!incoming.has(e.value.id)) await col.remove(e.id);
      for (const r of valid) await col.set(`${email}:${r.id}`, { ...clean(r), id: r.id, userEmail: email });
    });
  }
}
