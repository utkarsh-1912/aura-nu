/**
 * Note operations shared by the public REST API (/api/v1) and the MCP server (/api/mcp).
 *
 * Source of truth is the v2 per-note store (server/noteStore.ts), keyed by the token owner's email; writes go through
 * put() with optimistic revisions, exactly like the sync clients, so API edits sync to every device.
 *
 * Visibility rules (both surfaces):
 *  - Tombstones, locked notes (isLocked) and encrypted notes (vault envelopes) are NEVER returned: they look like
 *    404s, and they cannot be written either.
 *  - Trashed notes are excluded from lists and search; REST GET /notes/:id still returns them (isTrashed: true) so a
 *    script can restore them. MCP never returns trashed notes.
 */
import { randomUUID } from "node:crypto";
import type { NoteStore } from "../noteStore";
import { LIMITS, NOTE_STATUSES, isValidNoteId, validateNoteInput, type NoteInput, type SyncedNote } from "../../src/core/sync";
import { eligibleNotes, isEncryptedText, loadAllNotes, type AskScope } from "../ask/notes";
import { retrieve, type AskEmbedder } from "../ask/retrieve";
import { NO_RESULTS_MESSAGE, buildAskMessages, citedNumbers, quoteSpan, stripInvalidCitations, toSources, type AskSource } from "../ask/prompt";
import type { EmbeddingCache } from "../ask/embeddingCache";
import type { AiMeter } from "../ai/router";
import type { AiRouter } from "../../src/ai/router";
import { AiError, type AiPolicy, type Usage } from "../../src/ai/types";

/** Same id the client uses for the default workspace (src/features/auth/guards.ts DEFAULT_WORKSPACE_ID). */
export const DEFAULT_WORKSPACE_ID = "ws-aura-core";

export interface FolderRow {
  id: string;
  name?: string;
  parentId?: string;
  workspaceId?: string;
}

export interface AskDepsLite {
  getAiRouter: () => Promise<AiRouter | null>;
  resolvePolicy: (email: string) => Promise<AiPolicy> | AiPolicy;
  meter?: AiMeter;
  embeddingCache?: () => EmbeddingCache | null;
}

export interface NotesServiceDeps {
  /** The v2 store. In server/app.ts pass platform.withOwnerRegistration(v2Store) so API creates register owners. */
  notes: NoteStore;
  /** Folder records (legacy /api/folders rows). Optional: folders are also derived from note.folder values. */
  folders?: (email: string) => Promise<FolderRow[]>;
  /** AI for Ask answers. Absent: Ask returns retrieved sources only (answer: null). */
  ask?: AskDepsLite;
  maxNotes?: number;
  now?: () => number;
}

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>) {
    super(message);
  }
}

export interface NoteView {
  id: string;
  title: string;
  content?: string;
  folder: string;
  tags: string[];
  workspaceId: string;
  status: string | null;
  isPinned: boolean;
  isFavorite: boolean;
  isTrashed: boolean;
  wordCount: number;
  createdAt: string;
  updatedAt: string;
  rev: number;
}

export interface FolderView {
  id: string;
  name: string;
  parentId: string | null;
  workspaceId: string | null;
  noteCount: number;
}

export interface SearchHit {
  id: string;
  title: string;
  folder: string;
  updatedAt: string;
  snippet: string;
  score: number;
}

export interface AskResult {
  answer: string | null;
  noResults: boolean;
  message?: string;
  sources: AskSource[];
  citations: AskSource[];
  mode: "hybrid" | "lexical";
  searched: number;
  aiAvailable: boolean;
  aiError?: string;
  provider?: string;
  model?: string;
}

/** Locked, encrypted or tombstoned: never served or written through the API. */
export function isProtected(n: SyncedNote): boolean {
  return !!n.deleted || !!n.isLocked || isEncryptedText(n.content);
}

export function toNoteView(n: SyncedNote, withContent = true): NoteView {
  const v: NoteView = {
    id: n.id,
    title: typeof n.title === "string" ? n.title : "",
    folder: typeof n.folder === "string" ? n.folder : "",
    tags: Array.isArray(n.tags) ? n.tags.filter((t) => typeof t === "string") : [],
    workspaceId: typeof n.workspaceId === "string" ? n.workspaceId : "",
    status: typeof n.status === "string" ? n.status : null,
    isPinned: !!n.isPinned,
    isFavorite: !!n.isFavorite,
    isTrashed: !!n.isTrashed,
    wordCount: typeof n.wordCount === "number" ? n.wordCount : 0,
    createdAt: typeof n.createdAt === "string" ? n.createdAt : "",
    updatedAt: typeof n.updatedAt === "string" ? n.updatedAt : "",
    rev: n.rev,
  };
  if (withContent) v.content = typeof n.content === "string" ? n.content : "";
  return v;
}

export const etagOf = (rev: number) => `"rev-${rev}"`;

/** Accepts `"rev-3"`, `W/"rev-3"`, `"3"` or `3`. Returns null when absent, NaN when unparseable. */
export function parseRevHeader(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const m = /^(?:W\/)?"?(?:rev-)?(\d{1,12})"?$/.exec(String(v).trim());
  return m ? Number(m[1]) : NaN;
}

function encodeCursor(o: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(o)).toString("base64url");
}
function decodeCursor(c: unknown): Record<string, unknown> | null {
  if (c === undefined || c === null || c === "") return null;
  try {
    const o = JSON.parse(Buffer.from(String(c), "base64url").toString("utf8"));
    if (o && typeof o === "object" && !Array.isArray(o)) return o;
  } catch {
    /* fallthrough */
  }
  throw new ApiError(400, "invalid_cursor", "cursor is not valid; pass back nextCursor from a previous page");
}

export function clampLimit(v: unknown, def: number, max: number): number {
  if (v === undefined || v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, "invalid_limit", `limit must be an integer from 1 to ${max}`);
  return n;
}

const countWords = (s: string) => (s.match(/\S+/g) ?? []).length;
const str = (v: unknown, field: string, max: number, required = false): string | undefined => {
  if (v === undefined || v === null) {
    if (required) throw new ApiError(422, "validation_failed", `${field} is required`, { field });
    return undefined;
  }
  if (typeof v !== "string" || v.length > max) throw new ApiError(422, "validation_failed", `${field} must be a string of at most ${max} characters`, { field });
  return v;
};
function tagsOf(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > LIMITS.tags || !v.every((t) => typeof t === "string" && t.length > 0 && t.length <= LIMITS.tagLength)) {
    throw new ApiError(422, "validation_failed", `tags must be a list of at most ${LIMITS.tags} strings (1-${LIMITS.tagLength} chars)`, { field: "tags" });
  }
  return [...new Set(v as string[])];
}
function statusOf(v: unknown): NoteInput["status"] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!(NOTE_STATUSES as readonly unknown[]).includes(v)) throw new ApiError(422, "validation_failed", `status must be one of: ${NOTE_STATUSES.join(", ")}`, { field: "status" });
  return v as NoteInput["status"];
}
function boolOf(v: unknown, field: string): boolean | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new ApiError(422, "validation_failed", `${field} must be boolean`, { field });
  return v;
}

export interface NotePatch {
  title?: unknown;
  content?: unknown;
  folder?: unknown;
  tags?: unknown;
  status?: unknown;
  isPinned?: unknown;
  isFavorite?: unknown;
}

export class NotesService {
  private maxNotes: number;
  private now: () => number;
  constructor(private deps: NotesServiceDeps) {
    this.maxNotes = deps.maxNotes ?? 5000;
    this.now = deps.now ?? (() => Date.now());
  }

  get aiConfigured(): boolean {
    return !!this.deps.ask;
  }

  private async all(email: string): Promise<SyncedNote[]> {
    return loadAllNotes(this.deps.notes, email, this.maxNotes);
  }

  /** The visible note, or null (missing, tombstoned, locked, encrypted). Trashed notes are returned. */
  async get(email: string, id: string): Promise<SyncedNote | null> {
    if (!isValidNoteId(id)) return null;
    const n = (await this.all(email)).find((x) => x.id === id);
    return n && !isProtected(n) ? n : null;
  }

  async list(email: string, q: { cursor?: unknown; limit?: unknown; folder?: unknown; workspaceId?: unknown; trashed?: unknown; includeContent?: boolean }) {
    const limit = clampLimit(q.limit, 25, 100);
    const cur = decodeCursor(q.cursor);
    const trashed = q.trashed === true || q.trashed === "true";
    const folder = typeof q.folder === "string" && q.folder !== "" ? q.folder : null;
    const ws = typeof q.workspaceId === "string" && q.workspaceId !== "" ? q.workspaceId : null;
    const rows = (await this.all(email))
      .filter((n) => !isProtected(n) && !!n.isTrashed === trashed)
      .filter((n) => (folder === null || n.folder === folder) && (ws === null || n.workspaceId === ws))
      .map((n) => ({ n, u: String(n.updatedAt ?? "") }))
      // Newest first; id breaks ties so the keyset cursor is total.
      .sort((a, b) => (a.u === b.u ? a.n.id.localeCompare(b.n.id) : a.u < b.u ? 1 : -1));
    let start = 0;
    if (cur) {
      const cu = String(cur.u ?? ""), ci = String(cur.i ?? "");
      start = rows.findIndex((r) => r.u < cu || (r.u === cu && r.n.id > ci));
      if (start < 0) start = rows.length;
    }
    const page = rows.slice(start, start + limit);
    const more = start + limit < rows.length;
    const last = page[page.length - 1];
    return {
      data: page.map((r) => toNoteView(r.n, !!q.includeContent)),
      nextCursor: more && last ? encodeCursor({ u: last.u, i: last.n.id }) : null,
    };
  }

  private async defaultWorkspace(email: string, notes?: SyncedNote[]): Promise<string> {
    const counts = new Map<string, number>();
    for (const n of notes ?? (await this.all(email))) if (typeof n.workspaceId === "string" && n.workspaceId) counts.set(n.workspaceId, (counts.get(n.workspaceId) ?? 0) + 1);
    let best = DEFAULT_WORKSPACE_ID, bestN = 0;
    for (const [k, v] of counts) if (v > bestN) { best = k; bestN = v; }
    return best;
  }

  async create(email: string, body: Record<string, unknown>): Promise<SyncedNote> {
    const title = str(body.title, "title", LIMITS.title) ?? "";
    const content = str(body.content, "content", LIMITS.content) ?? "";
    const folder = str(body.folder, "folder", LIMITS.folder) ?? "";
    const tags = tagsOf(body.tags) ?? [];
    const status = statusOf(body.status);
    let id: string = randomUUID();
    if (body.id !== undefined) {
      if (!isValidNoteId(body.id)) throw new ApiError(422, "validation_failed", "id may contain only letters, digits and . _ : - (max 128)", { field: "id" });
      id = body.id;
    }
    const workspaceId = str(body.workspaceId, "workspaceId", LIMITS.id) || (await this.defaultWorkspace(email));
    const ts = new Date(this.now()).toISOString();
    const wc = countWords(content);
    const input: Record<string, unknown> = {
      id, workspaceId, title, content, tags, folder, isPinned: boolOf(body.isPinned, "isPinned") ?? false, isShared: false,
      isFavorite: boolOf(body.isFavorite, "isFavorite") ?? false, createdAt: ts, updatedAt: ts, wordCount: wc, readingTime: Math.max(1, Math.ceil(wc / 200)),
      ...(status ? { status } : {}),
    };
    const v = validateNoteInput(input);
    if ("error" in v) throw new ApiError(422, "validation_failed", v.error);
    const r = await this.deps.notes.put(email, v.value, null);
    if (r.status === "conflict") throw new ApiError(409, "already_exists", "A note with this id already exists", { id });
    return r.note;
  }

  /**
   * Applies a patch with optimistic concurrency. baseRev null = use the current revision (a concurrent write between
   * read and put still yields 409). Protected notes are 404.
   */
  async update(email: string, id: string, patch: NotePatch, baseRev: number | null, extra: Partial<NoteInput> = {}): Promise<SyncedNote> {
    const cur = await this.get(email, id);
    if (!cur) throw new ApiError(404, "not_found", "Note not found");
    if (baseRev !== null && baseRev !== cur.rev) throw new ApiError(409, "revision_conflict", "The note changed since you read it", { currentRev: cur.rev });
    const next: Record<string, unknown> = {
      workspaceId: DEFAULT_WORKSPACE_ID, title: "", content: "", tags: [], folder: "", isPinned: false, isShared: false, isFavorite: false,
      createdAt: new Date(this.now()).toISOString(), wordCount: 0, readingTime: 1,
    };
    for (const [k, v] of Object.entries(cur)) if (v !== undefined && k !== "rev" && k !== "seq" && k !== "deleted") next[k] = v;
    const title = str(patch.title, "title", LIMITS.title);
    const content = str(patch.content, "content", LIMITS.content);
    const folder = str(patch.folder, "folder", LIMITS.folder);
    const tags = tagsOf(patch.tags);
    const status = statusOf(patch.status);
    const isPinned = boolOf(patch.isPinned, "isPinned");
    const isFavorite = boolOf(patch.isFavorite, "isFavorite");
    if (title !== undefined) next.title = title;
    if (content !== undefined) {
      next.content = content;
      const wc = countWords(content);
      next.wordCount = wc;
      next.readingTime = Math.max(1, Math.ceil(wc / 200));
    }
    if (folder !== undefined) next.folder = folder;
    if (tags !== undefined) next.tags = tags;
    if (status !== undefined) next.status = status;
    if (isPinned !== undefined) next.isPinned = isPinned;
    if (isFavorite !== undefined) next.isFavorite = isFavorite;
    Object.assign(next, extra);
    next.updatedAt = new Date(this.now()).toISOString();
    const v = validateNoteInput(next);
    if ("error" in v) throw new ApiError(422, "validation_failed", v.error);
    const r = await this.deps.notes.put(email, v.value, cur.rev);
    if (r.status === "conflict") throw new ApiError(409, "revision_conflict", "The note changed since you read it", { currentRev: r.current?.rev ?? null });
    return r.note;
  }

  async append(email: string, id: string, text: string): Promise<SyncedNote> {
    const cur = await this.get(email, id);
    if (!cur || cur.isTrashed) throw new ApiError(404, "not_found", "Note not found");
    const body = typeof cur.content === "string" ? cur.content : "";
    const sep = !body ? "" : body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
    return this.update(email, id, { content: body + sep + text }, cur.rev);
  }

  trash(email: string, id: string, baseRev: number | null) {
    return this.update(email, id, {}, baseRev, { isTrashed: true });
  }
  restore(email: string, id: string, baseRev: number | null) {
    return this.update(email, id, {}, baseRev, { isTrashed: false });
  }

  async folders(email: string): Promise<FolderView[]> {
    const notes = (await this.all(email)).filter((n) => !isProtected(n) && !n.isTrashed);
    const counts = new Map<string, number>();
    for (const n of notes) {
      const f = typeof n.folder === "string" ? n.folder : "";
      if (f) counts.set(f, (counts.get(f) ?? 0) + 1);
    }
    const rows = this.deps.folders ? await this.deps.folders(email).catch(() => [] as FolderRow[]) : [];
    const out: FolderView[] = [];
    const seen = new Set<string>();
    for (const f of rows) {
      if (!f || typeof f.id !== "string" || !f.id || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push({
        id: f.id, name: typeof f.name === "string" && f.name ? f.name : f.id, parentId: typeof f.parentId === "string" && f.parentId ? f.parentId : null,
        workspaceId: typeof f.workspaceId === "string" && f.workspaceId ? f.workspaceId : null, noteCount: counts.get(f.id) ?? 0,
      });
    }
    // Folder values used by notes but without a folder record (imports, older clients): name = the value itself.
    for (const [id, c] of counts) if (!seen.has(id)) out.push({ id, name: id, parentId: null, workspaceId: null, noteCount: c });
    return out.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }

  /** Full-text (BM25) search over eligible notes (not trashed / locked / encrypted). Offset cursor. */
  async search(email: string, q: { query: unknown; limit?: unknown; cursor?: unknown; folder?: unknown }) {
    const query = typeof q.query === "string" ? q.query.trim() : "";
    if (!query) throw new ApiError(400, "invalid_query", "q is required");
    if (query.length > 500) throw new ApiError(400, "invalid_query", "q is too long (max 500 characters)");
    const limit = clampLimit(q.limit, 10, 50);
    const cur = decodeCursor(q.cursor);
    const offset = cur && Number.isInteger(cur.o) && (cur.o as number) >= 0 ? (cur.o as number) : 0;
    const scope: AskScope = typeof q.folder === "string" && q.folder ? { folderIds: [q.folder] } : {};
    const { notes } = eligibleNotes(await this.all(email), scope);
    const found = await retrieve({ question: query, notes, email, k: 500, candidates: 1000, embedder: null });
    const byNote = new Map<string, SearchHit>();
    for (const h of found.hits) {
      if (byNote.has(h.note.id)) continue; // fused order: first hit per note is its best chunk
      byNote.set(h.note.id, { id: h.note.id, title: h.note.title, folder: h.note.folder, updatedAt: h.note.updatedAt, snippet: quoteSpan(h.chunk.text, query), score: Number(h.score.toFixed(6)) });
    }
    const all = [...byNote.values()];
    const page = all.slice(offset, offset + limit);
    return { data: page, nextCursor: offset + limit < all.length ? encodeCursor({ o: offset + limit }) : null, total: all.length };
  }

  /** Ask: retrieval (hybrid when an embedder is permitted) + a cited answer when an AI provider is available. */
  async ask(email: string, questionRaw: unknown, scope: AskScope = {}, signal?: AbortSignal): Promise<AskResult> {
    const question = typeof questionRaw === "string" ? questionRaw.trim() : "";
    if (!question) throw new ApiError(400, "invalid_question", "question is required");
    if (question.length > 2000) throw new ApiError(400, "invalid_question", "question is too long (max 2000 characters)");
    const a = this.deps.ask;
    if (a?.meter) {
      const c = await a.meter.check(email, "chat");
      if (!c.allowed) throw new ApiError(429, "quota_exceeded", c.reason ?? "AI usage limit reached");
    }
    const { notes } = eligibleNotes(await this.all(email), scope);
    const meter = (provider: string, model: string, kind: "chat" | "embed", usage: Usage, ok: boolean, errorCode?: string) => {
      if (a?.meter) void Promise.resolve(a.meter.record(email, { kind, provider, model, usage, ok, errorCode })).catch(() => undefined);
    };
    let routed: AiRouter | null = null;
    if (a) {
      const base = await a.getAiRouter().catch(() => null);
      routed = base ? base.withPolicy(await a.resolvePolicy(email)) : null;
    }
    const embedder: AskEmbedder | null = routed ? { embed: (texts) => routed!.embed({ input: texts, sensitivity: "normal", signal }) } : null;
    const found = await retrieve({
      question, notes, email, k: 6, embedder, cache: a?.embeddingCache?.() ?? null,
      onEmbedUsage: (ev) => meter(ev.provider, ev.model, "embed", ev.usage, ev.ok, ev.errorCode),
    });
    const sources = toSources(found.hits, question);
    const base = { mode: found.mode, searched: notes.length, aiAvailable: !!routed };
    if (!sources.length) return { answer: null, noResults: true, message: NO_RESULTS_MESSAGE, sources: [], citations: [], ...base };
    if (!routed) return { answer: null, noResults: false, sources, citations: [], ...base };
    try {
      const { messages } = buildAskMessages(question, found.hits);
      const out = await routed.chat({ messages, sensitivity: "normal", temperature: 0.1, maxTokens: 1200, signal });
      meter(out.provider, out.model, "chat", out.usage, true);
      const clean = stripInvalidCitations(out.text, sources.length).trim();
      const used = citedNumbers(clean, sources.length);
      return { answer: clean, noResults: false, sources, citations: sources.filter((s) => used.includes(s.n)), provider: out.provider, model: out.model, ...base };
    } catch (e) {
      const code = e instanceof AiError ? e.code : "AI_UNAVAILABLE";
      return { answer: null, noResults: false, sources, citations: [], aiError: code, ...base };
    }
  }
}
