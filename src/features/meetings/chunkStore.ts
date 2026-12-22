/**
 * Durable queue of recorded audio chunks waiting for upload. Chunks are written here first (IndexedDB in the browser),
 * then uploaded; a chunk is removed only after the server acknowledged it. Recording therefore keeps working offline
 * and survives a reload or crash: pending chunks are uploaded the next time the uploader drains.
 *
 * IndexedDbChunkQueue is UNTESTED-IN-BROWSER (no IndexedDB in the node test environment); MemoryChunkQueue implements
 * the same contract and backs the unit tests.
 */
import type { AudioSource } from "./types";

export interface QueuedChunk {
  /** `${meetingId}:${seq}` */
  key: string;
  meetingId: string;
  seq: number;
  source: AudioSource;
  startMs: number;
  durationMs: number;
  mimeType: string;
  blob: Blob;
  createdAt: number;
  attempts: number;
  /** Set when the server rejected the chunk permanently (e.g. too large); it is kept so the user can see it. */
  rejected: string | null;
}

export interface ChunkQueue {
  put(c: QueuedChunk): Promise<void>;
  /** All queued chunks (optionally for one meeting), ordered by meeting then seq. */
  list(meetingId?: string): Promise<QueuedChunk[]>;
  remove(key: string): Promise<void>;
  patch(key: string, p: Partial<Pick<QueuedChunk, "attempts" | "rejected">>): Promise<void>;
}

export const chunkKey = (meetingId: string, seq: number) => `${meetingId}:${String(seq).padStart(5, "0")}`;

const order = (a: QueuedChunk, b: QueuedChunk) => a.meetingId.localeCompare(b.meetingId) || a.seq - b.seq;

export class MemoryChunkQueue implements ChunkQueue {
  private m = new Map<string, QueuedChunk>();
  async put(c: QueuedChunk) {
    this.m.set(c.key, { ...c });
  }
  async list(meetingId?: string) {
    return [...this.m.values()].filter((c) => !meetingId || c.meetingId === meetingId).sort(order).map((c) => ({ ...c }));
  }
  async remove(key: string) {
    this.m.delete(key);
  }
  async patch(key: string, p: Partial<Pick<QueuedChunk, "attempts" | "rejected">>) {
    const c = this.m.get(key);
    if (c) this.m.set(key, { ...c, ...p });
  }
}

const DB_NAME = "aura-meetings";
const STORE = "chunks";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** One database per signed-in user so accounts on a shared device never see each other's audio. */
export class IndexedDbChunkQueue implements ChunkQueue {
  private db: Promise<IDBDatabase> | null = null;
  constructor(private userKey: string, private idb: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const r = this.idb.open(`${DB_NAME}-${this.userKey}`, 1);
      r.onupgradeneeded = () => {
        if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE, { keyPath: "key" });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => {
        this.db = null;
        reject(r.error);
      };
    });
    return this.db;
  }
  private async tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.open();
    const t = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
    done.catch(() => undefined); // observed below; avoids an unhandled rejection when the request itself fails first
    const out = await req(fn(t.objectStore(STORE)));
    await done;
    return out;
  }
  async put(c: QueuedChunk) {
    await this.tx("readwrite", (s) => s.put(c));
  }
  async list(meetingId?: string) {
    const all = (await this.tx("readonly", (s) => s.getAll())) as QueuedChunk[];
    return all.filter((c) => !meetingId || c.meetingId === meetingId).sort(order);
  }
  async remove(key: string) {
    await this.tx("readwrite", (s) => s.delete(key));
  }
  async patch(key: string, p: Partial<Pick<QueuedChunk, "attempts" | "rejected">>) {
    const cur = (await this.tx("readonly", (s) => s.get(key))) as QueuedChunk | undefined;
    if (cur) await this.put({ ...cur, ...p });
  }
}

/** Browser queue when IndexedDB exists, otherwise an in-memory queue (audio is then lost on reload; the UI says so). */
export function createChunkQueue(userKey: string): { queue: ChunkQueue; durable: boolean } {
  if (typeof indexedDB !== "undefined") return { queue: new IndexedDbChunkQueue(userKey.replace(/[^A-Za-z0-9@._-]/g, "_")), durable: true };
  return { queue: new MemoryChunkQueue(), durable: false };
}
