/** OpenAPI 3.1 description of /api/v1, served at GET /api/v1/openapi.json. Keep in sync with router.ts. */
import { API_SCOPES, SCOPE_DESCRIPTIONS } from "./tokens";
import { NOTE_STATUSES } from "../../src/core/sync";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const resp = (name: string) => ({ $ref: `#/components/responses/${name}` });
const json = (schema: unknown) => ({ "application/json": { schema } });
const ok = (schema: unknown, description = "OK", headers?: Record<string, unknown>) => ({ description, content: json(schema), ...(headers ? { headers } : {}) });
const sec = (scope: string) => [{ bearerAuth: [scope] }];
const errors = (...codes: string[]) => Object.fromEntries(codes.map((c) => [c, resp(`E${c}`)]));

const idParam = { name: "id", in: "path", required: true, schema: { type: "string", maxLength: 128 } };
const ifMatch = {
  name: "If-Match", in: "header", required: false, description: 'ETag from a previous read, e.g. "rev-3". Stale -> 409.',
  schema: { type: "string" },
};
const etagHeader = { ETag: { description: 'Revision tag, e.g. "rev-3"', schema: { type: "string" } } };
const cursorParam = { name: "cursor", in: "query", required: false, schema: { type: "string" }, description: "nextCursor from the previous page" };

export function buildOpenApiDocument(serverUrl: string) {
  return {
    openapi: "3.1.0",
    info: {
      title: "Aura API",
      version: "1.0.0",
      description:
        "Read and write your Aura notes from scripts and agents. Authenticate with a personal access token " +
        "(Settings > Developer): `Authorization: Bearer aura_pat_...`. Locked and encrypted notes are never served.",
    },
    servers: [{ url: serverUrl }],
    security: [{ bearerAuth: [] }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http", scheme: "bearer", bearerFormat: "aura_pat",
          description: `Personal access token. Scopes: ${API_SCOPES.map((s) => `${s} (${SCOPE_DESCRIPTIONS[s]})`).join("; ")}.`,
        },
      },
      schemas: {
        Error: {
          type: "object", required: ["error"],
          properties: {
            error: {
              type: "object", required: ["code", "message"], additionalProperties: true,
              properties: { code: { type: "string" }, message: { type: "string" }, currentRev: { type: ["integer", "null"] } },
            },
          },
        },
        Note: {
          type: "object",
          required: ["id", "title", "folder", "tags", "workspaceId", "isPinned", "isFavorite", "isTrashed", "createdAt", "updatedAt", "rev"],
          properties: {
            id: { type: "string" }, title: { type: "string" }, content: { type: "string", description: "Markdown. Omitted in lists unless include=content." },
            folder: { type: "string", description: "Folder id (empty = no folder)" }, tags: { type: "array", items: { type: "string" } },
            workspaceId: { type: "string" }, status: { type: ["string", "null"], enum: [...NOTE_STATUSES, null] },
            isPinned: { type: "boolean" }, isFavorite: { type: "boolean" }, isTrashed: { type: "boolean" }, wordCount: { type: "integer" },
            createdAt: { type: "string", format: "date-time" }, updatedAt: { type: "string", format: "date-time" },
            rev: { type: "integer", minimum: 1, description: "Revision; +1 on every write" },
          },
        },
        NoteCreate: {
          type: "object",
          properties: {
            id: { type: "string", pattern: "^[A-Za-z0-9._:-]{1,128}$", description: "Optional client id (idempotent create; 409 if taken)" },
            title: { type: "string", maxLength: 500 }, content: { type: "string" }, folder: { type: "string", maxLength: 200 },
            tags: { type: "array", items: { type: "string", maxLength: 64 }, maxItems: 100 }, workspaceId: { type: "string" },
            status: { type: "string", enum: [...NOTE_STATUSES] }, isPinned: { type: "boolean" }, isFavorite: { type: "boolean" },
          },
        },
        NotePatch: {
          type: "object",
          properties: {
            title: { type: "string" }, content: { type: "string" }, folder: { type: "string" }, tags: { type: "array", items: { type: "string" } },
            status: { type: "string", enum: [...NOTE_STATUSES] }, isPinned: { type: "boolean" }, isFavorite: { type: "boolean" },
            rev: { type: "integer", description: "Alternative to If-Match" },
          },
        },
        Folder: {
          type: "object", required: ["id", "name", "noteCount"],
          properties: { id: { type: "string" }, name: { type: "string" }, parentId: { type: ["string", "null"] }, workspaceId: { type: ["string", "null"] }, noteCount: { type: "integer" } },
        },
        SearchHit: {
          type: "object", required: ["id", "title", "snippet", "score"],
          properties: { id: { type: "string" }, title: { type: "string" }, folder: { type: "string" }, updatedAt: { type: "string" }, snippet: { type: "string" }, score: { type: "number" } },
        },
        AskSource: {
          type: "object",
          properties: {
            n: { type: "integer" }, noteId: { type: "string" }, title: { type: "string" }, quote: { type: "string" }, heading: { type: ["string", "null"] },
            startLine: { type: "integer" }, endLine: { type: "integer" }, score: { type: "number" },
          },
        },
        AskResult: {
          type: "object", required: ["answer", "noResults", "sources", "citations", "aiAvailable"],
          properties: {
            answer: { type: ["string", "null"], description: "Markdown answer citing sources as [n]; null when no AI provider is available or nothing matched" },
            noResults: { type: "boolean" }, message: { type: "string" }, sources: { type: "array", items: ref("AskSource") },
            citations: { type: "array", items: ref("AskSource") }, mode: { type: "string", enum: ["hybrid", "lexical"] }, searched: { type: "integer" },
            aiAvailable: { type: "boolean" }, aiError: { type: "string" }, provider: { type: "string" }, model: { type: "string" },
          },
        },
      },
      responses: {
        E400: ok(ref("Error"), "Bad request"),
        E401: ok(ref("Error"), "Missing, invalid, revoked or expired token"),
        E403: ok(ref("Error"), "Token lacks the required scope"),
        E404: ok(ref("Error"), "Not found (also for locked or encrypted notes)"),
        E409: ok(ref("Error"), "Revision conflict or id already exists"),
        E422: ok(ref("Error"), "Validation failed"),
        E429: ok(ref("Error"), "Per-token rate limit or AI quota exceeded"),
      },
    },
    paths: {
      "/me": {
        get: { summary: "Token identity", operationId: "getMe", responses: { 200: ok({ type: "object" }), ...errors("401") } },
      },
      "/notes": {
        get: {
          summary: "List notes (newest first)", operationId: "listNotes", security: sec("notes:read"),
          parameters: [
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } }, cursorParam,
            { name: "folder", in: "query", schema: { type: "string" } }, { name: "workspaceId", in: "query", schema: { type: "string" } },
            { name: "trashed", in: "query", schema: { type: "boolean", default: false } },
            { name: "include", in: "query", schema: { type: "string", enum: ["content"] } },
          ],
          responses: { 200: ok({ type: "object", properties: { data: { type: "array", items: ref("Note") }, nextCursor: { type: ["string", "null"] } } }), ...errors("400", "401", "403", "429") },
        },
        post: {
          summary: "Create a note", operationId: "createNote", security: sec("notes:write"),
          requestBody: { required: true, content: json(ref("NoteCreate")) },
          responses: { 201: ok({ type: "object", properties: { data: ref("Note") } }, "Created", etagHeader), ...errors("400", "401", "403", "409", "422", "429") },
        },
      },
      "/notes/{id}": {
        get: {
          summary: "Get a note", operationId: "getNote", security: sec("notes:read"), parameters: [idParam],
          responses: { 200: ok({ type: "object", properties: { data: ref("Note") } }, "OK", etagHeader), 304: { description: "Not modified (If-None-Match)" }, ...errors("401", "403", "404", "429") },
        },
        patch: {
          summary: "Update a note", operationId: "updateNote", security: sec("notes:write"), parameters: [idParam, ifMatch],
          requestBody: { required: true, content: json(ref("NotePatch")) },
          responses: { 200: ok({ type: "object", properties: { data: ref("Note") } }, "OK", etagHeader), ...errors("400", "401", "403", "404", "409", "422", "429") },
        },
        delete: {
          summary: "Move a note to the trash", operationId: "trashNote", security: sec("notes:write"), parameters: [idParam, ifMatch],
          responses: { 200: ok({ type: "object", properties: { data: ref("Note") } }, "OK", etagHeader), ...errors("401", "403", "404", "409", "429") },
        },
      },
      "/notes/{id}/restore": {
        post: {
          summary: "Restore a trashed note", operationId: "restoreNote", security: sec("notes:write"), parameters: [idParam, ifMatch],
          responses: { 200: ok({ type: "object", properties: { data: ref("Note") } }, "OK", etagHeader), ...errors("401", "403", "404", "409", "429") },
        },
      },
      "/folders": {
        get: {
          summary: "List folders with note counts", operationId: "listFolders", security: sec("notes:read"),
          responses: { 200: ok({ type: "object", properties: { data: { type: "array", items: ref("Folder") }, nextCursor: { type: "null" } } }), ...errors("401", "403", "429") },
        },
      },
      "/search": {
        get: {
          summary: "Full-text search", operationId: "searchNotes", security: sec("search"),
          parameters: [
            { name: "q", in: "query", required: true, schema: { type: "string", maxLength: 500 } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 10 } }, cursorParam,
            { name: "folder", in: "query", schema: { type: "string" } },
          ],
          responses: {
            200: ok({ type: "object", properties: { data: { type: "array", items: ref("SearchHit") }, nextCursor: { type: ["string", "null"] }, total: { type: "integer" } } }),
            ...errors("400", "401", "403", "429"),
          },
        },
      },
      "/ask": {
        post: {
          summary: "Ask your workspace (cited answer over your notes)", operationId: "ask", security: sec("search"),
          requestBody: {
            required: true,
            content: json({
              type: "object", required: ["question"],
              properties: {
                question: { type: "string", maxLength: 2000 },
                scope: { type: "object", properties: { workspaceIds: { type: "array", items: { type: "string" } }, folderIds: { type: "array", items: { type: "string" } } } },
              },
            }),
          },
          responses: { 200: ok({ type: "object", properties: { data: ref("AskResult") } }), ...errors("400", "401", "403", "429") },
        },
      },
    },
  };
}
