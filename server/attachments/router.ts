/**
 * Attachments API. Mount at /api/attachments AFTER the /api auth middleware (see docs/handoff/attachments.md).
 *
 *   POST   /?name=&noteId=        raw body (the file), Content-Type = its type. 201 {attachment} (200 + deduped when the
 *                                 caller already stored identical bytes; the note is linked to the existing one)
 *   GET    /usage                 {usedBytes, quotaBytes, files, maxFiles, maxFileBytes, allowedTypes}
 *   GET    /?noteId=<ref>         attachments linked to a note. ref = the caller's own note id, or a note's grant key
 *                                 (40 hex) for notes shared with the caller
 *   GET    /:id/meta              metadata
 *   GET    /:id                   the bytes (streamed). ETag = sha256; If-None-Match -> 304
 *   POST   /:id/notes             {noteId}  link to another of the owner's notes (owner only)
 *   DELETE /:id/notes/:noteId     unlink (owner only)
 *   DELETE /:id                   delete bytes + metadata (owner only; `canDelete` may refuse, e.g. legal hold -> 423)
 *
 * Authorisation: the owner, or anyone holding a share role on a note the attachment is linked to (resolved through the
 * same AccessChecker as comments and collab). When `noteReferences` is provided, a grantee additionally needs the
 * note's current content to reference the attachment, so un-embedding a file also un-shares it.
 * Missing and forbidden answer the same 404, so ids cannot be probed.
 *
 * Upload checks, in order: size (Content-Length, then the parser's limit), declared type on the allow-list, magic bytes
 * matching the declared type, per-user file count and byte quota. Request bodies stay below Vercel's 4.5 MB limit.
 */
import { createHash, randomBytes } from "node:crypto";
import express, { Router, type NextFunction, type Request, type Response } from "express";
import type { ShareRole } from "../../src/core/acl";
import { getUserEmail } from "../auth";
import type { AccessChecker } from "../collab/server";
import { KEY_RE, noteKey as defaultNoteKey, roomOf } from "../grantStore";
import type { DocCollection } from "../persist";
import { ALLOWED_TYPES, isInlineType, safeFileName, verifyContent, type AttachmentKind } from "../../src/features/attachments/mime";
import { ATTACHMENT_ID_RE } from "../../src/features/attachments/refs";
import type { AttachmentStorage, BackendKind } from "./storage";

export interface AttachmentDoc {
  id: string;
  ownerEmail: string;
  name: string;
  contentType: string;
  kind: AttachmentKind;
  size: number;
  sha256: string;
  backend: BackendKind;
  key: string;
  /** The owner's note ids this attachment is linked to. */
  noteIds: string[];
  createdAt: number;
}

export interface AttachmentLimits {
  /** Max bytes per file. Default 4 MB (Vercel request bodies are capped at ~4.5 MB). */
  maxFileBytes: number;
  /** Max total bytes per user. Default 1 GB. */
  quotaBytes: number;
  /** Max files per user. Default 10 000. */
  maxFiles: number;
  /** Max notes one attachment can be linked to. Default 100. */
  maxNotesPerAttachment: number;
}
export const DEFAULT_ATTACHMENT_LIMITS: AttachmentLimits = {
  maxFileBytes: 4 * 1024 * 1024,
  quotaBytes: 1024 * 1024 * 1024,
  maxFiles: 10_000,
  maxNotesPerAttachment: 100,
};

export interface GrantLookup {
  getDoc(type: "note", key: string): Promise<{ kind: string; ownerEmail: string; noteId?: string; deleted?: boolean } | null>;
}

export interface AttachmentsDeps {
  /** Metadata collection, e.g. createCollectionFactory(...)("attachments"). */
  meta: DocCollection<AttachmentDoc>;
  storage: AttachmentStorage;
  /** platform.accessChecker. Without it only owners can read. */
  access?: AccessChecker;
  /** platform.grants (resolves a grant key to its note for GET /?noteId=<key>). */
  grants?: GrantLookup;
  /** Owner-qualified note key; defaults to grantStore.noteKey. */
  noteKey?: (owner: string, noteId: string) => string;
  /** Optional: does the owner's note currently reference the attachment? (grantee reads only) */
  noteReferences?: (owner: string, noteId: string, attachmentId: string) => Promise<boolean>;
  /** Governance hook: return true to allow, or a reason string to refuse (legal hold, retention). */
  canDelete?: (doc: AttachmentDoc) => Promise<true | string>;
  onDeleted?: (doc: AttachmentDoc) => void;
  limits?: Partial<AttachmentLimits>;
  audit?: (email: string, action: string, resource: string, meta?: Record<string, unknown>) => void;
  log?: (msg: string, err: unknown) => void;
  now?: () => number;
}

export type ServiceError = { status: number; error: string; detail?: string };
const err = (status: number, error: string, detail?: string): ServiceError => ({ status, error, ...(detail ? { detail } : {}) });
const isErr = (v: unknown): v is ServiceError => !!v && typeof v === "object" && "status" in v && "error" in v;

export const newAttachmentId = () => {
  const A = "abcdefghijklmnopqrstuvwxyz234567";
  let s = "";
  for (const x of randomBytes(24)) s += A[x & 31];
  return `att_${s}`;
};
const norm = (e: string) => e.trim().toLowerCase();
const NOTE_ID_RE = /^[^\s/\\]{1,200}$/;

export const viewAttachment = (d: AttachmentDoc) => ({
  id: d.id, name: d.name, contentType: d.contentType, kind: d.kind, size: d.size, sha256: d.sha256,
  noteIds: d.noteIds, createdAt: new Date(d.createdAt).toISOString(), url: `/api/attachments/${d.id}`,
});

/** Business logic, usable without HTTP (governance retention jobs, tests). */
export function createAttachmentsService(deps: AttachmentsDeps) {
  const L: AttachmentLimits = { ...DEFAULT_ATTACHMENT_LIMITS, ...deps.limits };
  const now = () => (deps.now ?? Date.now)();
  const nk = deps.noteKey ?? defaultNoteKey;
  const log = deps.log ?? ((m, e) => console.error("attachments:", m, e));

  async function usage(owner: string) {
    const rows = await deps.meta.all({ ownerEmail: norm(owner) });
    return { usedBytes: rows.reduce((n, r) => n + r.value.size, 0), files: rows.length, rows };
  }

  async function upload(ownerRaw: string, input: { bytes: Buffer; declaredType: string; name?: string; noteId?: string }) {
    const owner = norm(ownerRaw);
    const { bytes } = input;
    if (bytes.length > L.maxFileBytes) return err(413, "payload_too_large", `Files may be at most ${L.maxFileBytes} bytes`);
    if (input.noteId !== undefined && !NOTE_ID_RE.test(input.noteId)) return err(400, "invalid_note_id");
    const v = verifyContent(input.declaredType, bytes);
    if (v.ok === false) {
      const reason = (v as Extract<typeof v, { ok: false }>).reason;
      if (reason === "type_not_allowed") return err(415, "type_not_allowed", "This file type is not supported");
      if (reason === "empty") return err(400, "empty_file");
      return err(415, "content_mismatch", "The file's content does not match its type");
    }
    const ok = v as Extract<typeof v, { ok: true }>;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const u = await usage(owner);
    const dupe = u.rows.find((r) => r.value.sha256 === sha256 && r.value.contentType === ok.type);
    if (dupe) {
      const linked = input.noteId ? await linkNote(owner, dupe.id, input.noteId) : dupe.value;
      if (isErr(linked)) return linked;
      return { doc: linked, deduped: true };
    }
    if (u.files >= L.maxFiles) return err(507, "quota_exceeded", `File limit reached (${L.maxFiles})`);
    if (u.usedBytes + bytes.length > L.quotaBytes) return err(507, "quota_exceeded", "Attachment storage quota reached");
    const id = newAttachmentId();
    const backend = deps.storage.writer();
    const ref = await backend.put(id, bytes, ok.type);
    const doc: AttachmentDoc = {
      id, ownerEmail: owner, name: safeFileName(input.name, `file.${ALLOWED_TYPES[ok.type].exts[0]}`), contentType: ok.type, kind: ok.kind,
      size: bytes.length, sha256, backend: ref.backend, key: ref.key, noteIds: input.noteId ? [input.noteId] : [], createdAt: now(),
    };
    await deps.meta.set(id, doc);
    deps.audit?.(owner, "attachment.uploaded", `attachment:${id}`, { size: doc.size, contentType: doc.contentType, noteId: input.noteId });
    return { doc, deduped: false };
  }

  async function get(id: string) {
    return ATTACHMENT_ID_RE.test(id) ? deps.meta.get(id) : null;
  }

  const roleOn = async (caller: string, owner: string, noteId: string): Promise<ShareRole | null> => {
    if (!deps.access) return null;
    try {
      return await deps.access.getRole(caller, roomOf(nk(owner, noteId)));
    } catch {
      return null; // fail closed
    }
  };

  /** The attachment if `caller` may read it, else null. */
  async function readable(callerRaw: string, id: string): Promise<AttachmentDoc | null> {
    const caller = norm(callerRaw);
    const doc = await get(id);
    if (!doc) return null;
    if (doc.ownerEmail === caller) return doc;
    for (const noteId of doc.noteIds) {
      if (!(await roleOn(caller, doc.ownerEmail, noteId))) continue;
      if (deps.noteReferences) {
        const refd = await deps.noteReferences(doc.ownerEmail, noteId, doc.id).catch(() => false);
        if (!refd) continue;
      }
      return doc;
    }
    return null;
  }

  async function owned(callerRaw: string, id: string): Promise<AttachmentDoc | null> {
    const doc = await get(id);
    return doc && doc.ownerEmail === norm(callerRaw) ? doc : null;
  }

  async function linkNote(owner: string, id: string, noteId: string): Promise<AttachmentDoc | ServiceError> {
    if (!NOTE_ID_RE.test(noteId)) return err(400, "invalid_note_id");
    let tooMany = false;
    const next = await deps.meta.update(id, (cur) => {
      if (!cur || cur.ownerEmail !== norm(owner)) return cur;
      if (cur.noteIds.includes(noteId)) return cur;
      if (cur.noteIds.length >= L.maxNotesPerAttachment) {
        tooMany = true;
        return cur;
      }
      return { ...cur, noteIds: [...cur.noteIds, noteId] };
    });
    if (!next || next.ownerEmail !== norm(owner)) return err(404, "not_found");
    if (tooMany) return err(409, "too_many_notes", `An attachment can be linked to at most ${L.maxNotesPerAttachment} notes`);
    return next;
  }

  async function unlinkNote(owner: string, id: string, noteId: string): Promise<AttachmentDoc | ServiceError> {
    const next = await deps.meta.update(id, (cur) =>
      cur && cur.ownerEmail === norm(owner) ? { ...cur, noteIds: cur.noteIds.filter((n) => n !== noteId) } : cur);
    return next && next.ownerEmail === norm(owner) ? next : err(404, "not_found");
  }

  /** Deletes bytes and metadata. `by` must be the owner unless `system` is set (retention jobs). */
  async function remove(by: string, id: string, opts: { system?: boolean } = {}): Promise<true | ServiceError> {
    const doc = opts.system ? await get(id) : await owned(by, id);
    if (!doc) return err(404, "not_found");
    if (deps.canDelete) {
      const okToDelete = await deps.canDelete(doc).catch((e) => {
        log("canDelete hook failed", e);
        return "Deletion check failed";
      });
      if (okToDelete !== true) return err(423, "locked", okToDelete);
    }
    const backend = deps.storage.reader(doc.backend);
    if (backend) await backend.delete(doc.key);
    await deps.meta.remove(id);
    deps.audit?.(by, "attachment.deleted", `attachment:${id}`, { size: doc.size, system: !!opts.system });
    deps.onDeleted?.(doc);
    return true;
  }

  /** Attachments linked to a note the caller can read (own note id, or a grant key of a note shared with them). */
  async function listForNote(callerRaw: string, ref: string): Promise<AttachmentDoc[] | null> {
    const caller = norm(callerRaw);
    if (!ref || ref.length > 200) return null;
    if (KEY_RE.test(ref) && deps.grants) {
      const g = await deps.grants.getDoc("note", ref);
      if (g && !g.deleted && g.kind === "note" && g.noteId && g.ownerEmail !== caller) {
        if (!(await roleOn(caller, g.ownerEmail, g.noteId))) return null;
        const rows = (await deps.meta.all({ ownerEmail: g.ownerEmail, noteIds: g.noteId })).map((r) => r.value);
        if (!deps.noteReferences) return rows;
        const out: AttachmentDoc[] = [];
        for (const d of rows) if (await deps.noteReferences(g.ownerEmail, g.noteId, d.id).catch(() => false)) out.push(d);
        return out;
      }
    }
    return (await deps.meta.all({ ownerEmail: caller, noteIds: ref })).map((r) => r.value);
  }

  return { limits: L, usage, upload, get, readable, owned, linkNote, unlinkNote, remove, listForNote, storage: deps.storage };
}

export type AttachmentsService = ReturnType<typeof createAttachmentsService>;

/** RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 name. */
export function contentDisposition(type: "inline" | "attachment", name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${type}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function createAttachmentsRouter(deps: AttachmentsDeps): Router & { service: AttachmentsService } {
  const r = Router() as Router & { service: AttachmentsService };
  const svc = createAttachmentsService(deps);
  r.service = svc;
  const log = deps.log ?? ((m, e) => console.error("attachments:", m, e));
  const L = svc.limits;

  r.use((req, res, next) => {
    if (!getUserEmail(req)) return void res.status(401).json({ error: "Authentication required" });
    next();
  });

  const send = (res: Response, e: ServiceError) => void res.status(e.status).json({ error: e.error, ...(e.detail ? { detail: e.detail } : {}) });
  const fail = (res: Response, e: unknown, msg = "attachment_operation_failed") => {
    log(msg, e);
    if (!res.headersSent) res.status(500).json({ error: msg });
  };
  const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response) => void fn(req, res).catch((e) => fail(res, e));

  // ---- upload
  const raw = express.raw({ type: () => true, limit: L.maxFileBytes });
  r.post("/", (req: Request, res: Response, next: NextFunction) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > L.maxFileBytes) {
      res.setHeader("Connection", "close");
      return send(res, err(413, "payload_too_large", `Files may be at most ${L.maxFileBytes} bytes`));
    }
    raw(req, res, (e?: any) => {
      if (e?.type === "entity.too.large") return send(res, err(413, "payload_too_large", `Files may be at most ${L.maxFileBytes} bytes`));
      if (e) return next(e);
      next();
    });
  }, wrap(async (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body)) return send(res, err(400, "empty_file"));
    const q = (k: string) => (typeof req.query[k] === "string" ? (req.query[k] as string) : undefined);
    const out = await svc.upload(getUserEmail(req), { bytes: body, declaredType: String(req.headers["content-type"] ?? ""), name: q("name"), noteId: q("noteId") });
    if (isErr(out)) return send(res, out);
    res.status(out.deduped ? 200 : 201).json({ attachment: viewAttachment(out.doc), deduped: out.deduped });
  }));

  r.get("/usage", wrap(async (req, res) => {
    const u = await svc.usage(getUserEmail(req));
    res.json({ usedBytes: u.usedBytes, files: u.files, quotaBytes: L.quotaBytes, maxFiles: L.maxFiles, maxFileBytes: L.maxFileBytes, allowedTypes: Object.keys(ALLOWED_TYPES) });
  }));

  r.get("/", wrap(async (req, res) => {
    const ref = typeof req.query.noteId === "string" ? req.query.noteId : "";
    if (!ref) return send(res, err(400, "note_id_required"));
    const rows = await svc.listForNote(getUserEmail(req), ref);
    if (!rows) return send(res, err(404, "not_found"));
    res.json({ attachments: rows.sort((a, b) => a.createdAt - b.createdAt).map(viewAttachment) });
  }));

  r.get("/:id/meta", wrap(async (req, res) => {
    const doc = await svc.readable(getUserEmail(req), req.params.id);
    if (!doc) return send(res, err(404, "not_found"));
    res.json({ attachment: viewAttachment(doc) });
  }));

  r.get("/:id", wrap(async (req, res) => {
    const doc = await svc.readable(getUserEmail(req), req.params.id);
    if (!doc) return send(res, err(404, "not_found"));
    const etag = `"${doc.sha256}"`;
    // Content is immutable per id; the browser may reuse it for an hour but authorisation is re-checked on revalidation.
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.setHeader("Vary", "Authorization, X-User-Email");
    res.setHeader("ETag", etag);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", doc.kind === "pdf" ? "default-src 'none'; object-src 'self'" : "default-src 'none'; sandbox");
    const inm = String(req.headers["if-none-match"] ?? "");
    if (inm.split(",").map((s) => s.trim().replace(/^W\//, "")).includes(etag)) return void res.status(304).end();
    const backend = svc.storage.reader(doc.backend);
    const stream = backend ? await backend.get(doc.key) : null;
    if (!stream) return send(res, err(410, "content_unavailable", "The file's content is no longer stored"));
    res.status(200);
    res.setHeader("Content-Type", doc.kind === "text" ? `${doc.contentType}; charset=utf-8` : doc.contentType);
    res.setHeader("Content-Length", String(doc.size));
    const dl = req.query.download === "1" || !isInlineType(doc.contentType);
    res.setHeader("Content-Disposition", contentDisposition(dl ? "attachment" : "inline", doc.name));
    if (req.method === "HEAD") {
      stream.destroy();
      return void res.end();
    }
    stream.on("error", (e) => {
      log("attachment stream failed", e);
      res.destroy(e as Error);
    });
    stream.pipe(res);
  }));

  r.post("/:id/notes", express.json({ limit: "4kb" }), wrap(async (req, res) => {
    const noteId = req.body && typeof req.body.noteId === "string" ? req.body.noteId : "";
    const out = await svc.linkNote(getUserEmail(req), req.params.id, noteId);
    if (isErr(out)) return send(res, out);
    res.json({ attachment: viewAttachment(out) });
  }));

  r.delete("/:id/notes/:noteId", wrap(async (req, res) => {
    const out = await svc.unlinkNote(getUserEmail(req), req.params.id, req.params.noteId);
    if (isErr(out)) return send(res, out);
    res.json({ attachment: viewAttachment(out) });
  }));

  r.delete("/:id", wrap(async (req, res) => {
    const out = await svc.remove(getUserEmail(req), req.params.id);
    if (isErr(out)) return send(res, out);
    res.json({ ok: true });
  }));

  return r;
}

