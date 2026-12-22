/**
 * Integration persistence on DocCollections (Postgres `aura_docs` in production, files in dev, memory in tests).
 *
 *   integration_connections  conn_<id>                      ConnectionDoc (secret = AES-256-GCM sealed JSON)
 *   integration_activity     conn_<id>                      last 50 ActivityEntry per connection
 *   integration_oauth_state  sha256(state)                  single-use, 10 min, sealed PKCE verifier
 *   integration_events       <conn>:<ms>:<rand>             incoming webhook events (7 days, 200 per connection)
 *   integration_nonces       <conn>:<signature>             replay protection (10 min)
 *   integration_idem         sha256(email:conn:key)          action idempotency (24 h)
 *   integration_calendar     conn_<id>                      published reminders for the ICS feed
 */
import { createCollectionFactory, type DocCollection } from "../persist";
import type { SqlClient } from "../pg";
import type { ActionResult, ActivityEntry, CalendarItem } from "../../src/features/integrations/types";
import { randomToken } from "./crypto";

export interface ConnectionDoc {
  ownerEmail: string;
  orgId: string | null;
  connectorId: string;
  label: string;
  config: Record<string, string>;
  /** Sealed JSON of the secrets (null when the connector has none). */
  secret: string | null;
  secretFields: string[];
  account: string | null;
  status: "active" | "error" | "needs_reauth";
  createdAt: string;
  updatedAt: string;
  lastTest: { at: string; ok: boolean; message: string } | null;
  /** SHA-256 of the ICS feed token (calendar feed only). */
  feedTokenHash?: string;
}
export interface ActivityDoc { ownerEmail: string; entries: ActivityEntry[] }
export interface OAuthStateDoc {
  email: string;
  connectorId: string;
  label: string;
  orgId: string | null;
  config: Record<string, string>;
  verifier: string | null;
  bindHash: string;
  expiresAt: number;
}
export interface EventDoc { ownerEmail: string; orgId: string | null; connectionId: string; receivedAt: number; event: string; payload: unknown }
export interface NonceDoc { connectionId: string; expiresAt: number }
export interface IdemDoc { ownerEmail: string; state: "pending" | "done"; at: number; response?: ActionResult; status?: number }
export interface CalendarDoc { ownerEmail: string; items: CalendarItem[]; updatedAt: string }

export const MAX_ACTIVITY = 50;
export const MAX_EVENTS_PER_CONNECTION = 200;
export const EVENT_TTL_MS = 7 * 24 * 3_600_000;
export const NONCE_TTL_MS = 10 * 60_000;
export const IDEM_TTL_MS = 24 * 3_600_000;

export interface StoreOpts {
  dataDir?: string;
  pg?: () => SqlClient | null;
  memory?: boolean;
  now?: () => number;
}

export function createIntegrationStore(o: StoreOpts) {
  const col = createCollectionFactory({ dataDir: o.dataDir ?? ".aura-data/platform", pg: o.pg, memory: o.memory });
  const now = o.now ?? Date.now;
  const connections: DocCollection<ConnectionDoc> = col("integration_connections");
  const activity: DocCollection<ActivityDoc> = col("integration_activity");
  const oauthStates: DocCollection<OAuthStateDoc> = col("integration_oauth_state");
  const events: DocCollection<EventDoc> = col("integration_events");
  const nonces: DocCollection<NonceDoc> = col("integration_nonces");
  const idem: DocCollection<IdemDoc> = col("integration_idem");
  const calendar: DocCollection<CalendarDoc> = col("integration_calendar");

  return {
    connections, activity, oauthStates, events, nonces, idem, calendar,

    async log(connectionId: string, ownerEmail: string, entry: Omit<ActivityEntry, "at">) {
      const e: ActivityEntry = { at: new Date(now()).toISOString(), ...entry };
      await activity.update(connectionId, (cur) => ({ ownerEmail, entries: [e, ...(cur?.entries ?? [])].slice(0, MAX_ACTIVITY) }));
    },

    /** Atomically removes and returns the state document (single use). */
    async takeState(id: string): Promise<OAuthStateDoc | null> {
      let got: OAuthStateDoc | null = null;
      await oauthStates.update(id, (cur) => { got = cur; return null; });
      return got;
    },

    async addEvent(doc: EventDoc) {
      const id = `${doc.connectionId}:${String(doc.receivedAt).padStart(15, "0")}:${randomToken(6)}`;
      await events.set(id, doc);
      // Retention: 7 days and the newest 200 per connection.
      const mine = (await events.all({ connectionId: doc.connectionId })).sort((a, b) => b.value.receivedAt - a.value.receivedAt);
      const stale = mine.filter((r, i) => i >= MAX_EVENTS_PER_CONNECTION || now() - r.value.receivedAt > EVENT_TTL_MS);
      await Promise.all(stale.map((r) => events.remove(r.id)));
      return id;
    },

    /** False when the nonce was already seen (replay). Expired nonces of the connection are pruned. */
    async claimNonce(connectionId: string, nonce: string): Promise<boolean> {
      const ok = await nonces.insertIfAbsent(`${connectionId}:${nonce}`, { connectionId, expiresAt: now() + NONCE_TTL_MS });
      if (ok) {
        const old = (await nonces.all({ connectionId })).filter((r) => r.value.expiresAt < now());
        await Promise.all(old.map((r) => nonces.remove(r.id)));
      }
      return ok;
    },

    async removeConnection(id: string) {
      await Promise.all([connections.remove(id), activity.remove(id), calendar.remove(id)]);
      const evs = await events.all({ connectionId: id });
      await Promise.all(evs.map((r) => events.remove(r.id)));
    },
  };
}
export type IntegrationStore = ReturnType<typeof createIntegrationStore>;

/** Fixed-window counters per key. In memory and per process (per instance on serverless): abuse damping, not a quota. */
export class RateLimiter {
  private m = new Map<string, { start: number; n: number }>();
  constructor(private now: () => number = Date.now) {}
  hit(key: string, limit: number, windowMs = 60_000): boolean {
    const t = this.now();
    if (this.m.size > 10_000) for (const [k, v] of this.m) if (t - v.start > windowMs) this.m.delete(k);
    const cur = this.m.get(key);
    if (!cur || t - cur.start >= windowMs) { this.m.set(key, { start: t, n: 1 }); return true; }
    if (cur.n >= limit) return false;
    cur.n++;
    return true;
  }
}
