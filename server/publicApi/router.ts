/**
 * Aura public REST API v1. Mount at /api/v1:
 *
 *   app.use("/api/v1", createPublicApiRouter({ tokens, notes: platform.withOwnerRegistration(v2Store), ... }));
 *
 * It sits under the /api Firebase middleware in server/app.ts, which must skip PAT requests to /v1 (see
 * bypassFirebaseAuth in ./tokens and docs/handoff/public-api.md). Everything except GET /openapi.json authenticates
 * with a personal access token (requirePat) and checks scopes per route.
 *
 * Conventions:
 *  - Errors: `{ "error": { "code": "snake_case", "message": "...", ...details } }` with a matching HTTP status.
 *  - Lists: `{ "data": [...], "nextCursor": string|null }`; pass `cursor=<nextCursor>` for the next page.
 *  - Notes carry `rev`; GET/PATCH/DELETE responses set `ETag: "rev-<n>"`. Send `If-Match` (or body `rev`) on writes;
 *    a stale revision is 409 revision_conflict with `currentRev`.
 */
import express, { Router, type NextFunction, type Request, type Response } from "express";
import { getPat, hasScope, requirePat, restError, type ApiScope, type TokenService } from "./tokens";
import { ApiError, NotesService, etagOf, parseRevHeader, toNoteView, type NotesServiceDeps } from "./notesService";
import { buildOpenApiDocument } from "./openapi";

export interface PublicApiDeps extends NotesServiceDeps {
  tokens: TokenService;
  /** Absolute origin used in the OpenAPI `servers` entry (default: derived from the request). */
  publicOrigin?: string;
}

type Handler = (req: Request, res: Response) => Promise<void> | void;

export function createPublicApiRouter(deps: PublicApiDeps): Router {
  const r = Router();
  const svc = new NotesService(deps);

  // A no-op when server/app.ts already parsed the body (then its per-path limit applies; see the handoff doc).
  r.use(express.json({ limit: "2mb" }));
  r.use((_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  r.get("/openapi.json", (req, res) => {
    const origin = deps.publicOrigin ?? `${req.protocol}://${req.get("host") ?? "localhost"}`;
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(buildOpenApiDocument(`${origin.replace(/\/$/, "")}/api/v1`));
  });

  r.use(requirePat(deps.tokens));

  const scoped = (scope: ApiScope, fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
    if (!hasScope(getPat(req), scope)) return restError(res, 403, "insufficient_scope", `This token lacks the "${scope}" scope`);
    try {
      await fn(req, res);
    } catch (e) {
      if (e instanceof ApiError) return void res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.details ?? {}) } });
      next(e);
    }
  };
  const email = (req: Request) => getPat(req)!.email;
  const tokenId = (req: Request) => getPat(req)!.tokenId;
  const baseRevOf = (req: Request): number | null => {
    const h = parseRevHeader(req.headers["if-match"]);
    const b = req.body && typeof req.body === "object" && "rev" in req.body ? parseRevHeader((req.body as { rev?: unknown }).rev) : null;
    const rev = h ?? b;
    if (rev !== null && Number.isNaN(rev)) throw new ApiError(400, "invalid_revision", 'If-Match must be an ETag from this API, e.g. "rev-3"');
    return rev;
  };
  const bodyOf = (req: Request): Record<string, unknown> => {
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) throw new ApiError(400, "invalid_body", "A JSON object body is required");
    return req.body as Record<string, unknown>;
  };
  const sendNote = (res: Response, n: Parameters<typeof toNoteView>[0], status = 200) => {
    res.setHeader("ETag", etagOf(n.rev));
    res.status(status).json({ data: toNoteView(n) });
  };

  r.get("/me", (req, res) => {
    const p = getPat(req)!;
    res.json({ data: { email: p.email, tokenId: p.tokenId, scopes: p.scopes } });
  });

  r.get("/notes", scoped("notes:read", async (req, res) => {
    const out = await svc.list(email(req), {
      cursor: req.query.cursor, limit: req.query.limit, folder: req.query.folder, workspaceId: req.query.workspaceId,
      trashed: req.query.trashed, includeContent: req.query.include === "content",
    });
    res.json(out);
  }));

  r.get("/notes/:id", scoped("notes:read", async (req, res) => {
    const n = await svc.get(email(req), req.params.id);
    if (!n) throw new ApiError(404, "not_found", "Note not found");
    res.setHeader("ETag", etagOf(n.rev));
    // Express answers 304 for a matching If-None-Match once the ETag is set.
    if (req.fresh) return void res.status(304).end();
    res.json({ data: toNoteView(n) });
  }));

  r.post("/notes", scoped("notes:write", async (req, res) => {
    const n = await svc.create(email(req), bodyOf(req));
    deps.tokens.audit({ action: "api.note.created", email: email(req), tokenId: tokenId(req), meta: { noteId: n.id } });
    res.setHeader("Location", `${req.baseUrl}/notes/${encodeURIComponent(n.id)}`);
    sendNote(res, n, 201);
  }));

  r.patch("/notes/:id", scoped("notes:write", async (req, res) => {
    const b = bodyOf(req);
    const n = await svc.update(email(req), req.params.id, {
      title: b.title, content: b.content, folder: b.folder, tags: b.tags, status: b.status, isPinned: b.isPinned, isFavorite: b.isFavorite,
    }, baseRevOf(req));
    deps.tokens.audit({ action: "api.note.updated", email: email(req), tokenId: tokenId(req), meta: { noteId: n.id, rev: n.rev } });
    sendNote(res, n);
  }));

  r.delete("/notes/:id", scoped("notes:write", async (req, res) => {
    const n = await svc.trash(email(req), req.params.id, baseRevOf(req));
    deps.tokens.audit({ action: "api.note.trashed", email: email(req), tokenId: tokenId(req), meta: { noteId: n.id } });
    sendNote(res, n);
  }));

  r.post("/notes/:id/restore", scoped("notes:write", async (req, res) => {
    const n = await svc.restore(email(req), req.params.id, baseRevOf(req));
    deps.tokens.audit({ action: "api.note.restored", email: email(req), tokenId: tokenId(req), meta: { noteId: n.id } });
    sendNote(res, n);
  }));

  r.get("/folders", scoped("notes:read", async (req, res) => {
    res.json({ data: await svc.folders(email(req)), nextCursor: null });
  }));

  r.get("/search", scoped("search", async (req, res) => {
    res.json(await svc.search(email(req), { query: req.query.q, limit: req.query.limit, cursor: req.query.cursor, folder: req.query.folder }));
  }));

  r.post("/ask", scoped("search", async (req, res) => {
    const b = bodyOf(req);
    const scope: { workspaceIds?: string[]; folderIds?: string[] } = {};
    const s = b.scope as Record<string, unknown> | undefined;
    const list = (v: unknown, f: string) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === "string" && x && x.length <= 200)) throw new ApiError(400, "invalid_scope", `scope.${f} must be a list of ids`);
      return v as string[];
    };
    if (s !== undefined) {
      if (!s || typeof s !== "object" || Array.isArray(s)) throw new ApiError(400, "invalid_scope", "scope must be an object");
      scope.workspaceIds = list(s.workspaceIds, "workspaceIds");
      scope.folderIds = list(s.folderIds, "folderIds");
    }
    const ac = new AbortController();
    res.on("close", () => { if (!res.writableFinished) ac.abort(); });
    res.json({ data: await svc.ask(email(req), b.question, scope, ac.signal) });
  }));

  r.use((_req, res) => restError(res, 404, "not_found", "Unknown endpoint. See /api/v1/openapi.json"));
  r.use((err: { type?: string } | undefined, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return void res.end();
    if (err?.type === "entity.parse.failed") return restError(res, 400, "invalid_json", "Body is not valid JSON");
    if (err?.type === "entity.too.large") return restError(res, 413, "payload_too_large", "Body is too large");
    restError(res, 500, "internal_error", "Something went wrong");
  });
  return r;
}
