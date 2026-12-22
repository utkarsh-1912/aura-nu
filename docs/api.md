# Aura REST API v1

Base URL: `https://<your-aura-host>/api/v1`. Machine-readable description: `GET /api/v1/openapi.json` (OpenAPI 3.1, public).

Source: `server/publicApi/router.ts` (routes), `server/publicApi/notesService.ts` (note logic shared with MCP),
`server/publicApi/tokens.ts` (tokens, scopes, rate limit), `server/publicApi/openapi.ts`.

## Authentication

Create a personal access token (PAT) in **Settings > Developer**. Send it on every request:

```
Authorization: Bearer aura_pat_<16 hex>_<43 base64url>
```

- The token is shown once. The server stores only a hash: HMAC-SHA256 keyed by `AURA_API_TOKEN_SECRET` when that is set
  (>= 32 chars), otherwise SHA-256 with a random per-token salt. Verification is constant-time.
- A token acts as the user who created it, limited to its scopes. Tokens can expire (1-365 days) or have no expiry.
- Revoked or expired tokens get `401` with `token_revoked` / `token_expired`. Every 401 carries `WWW-Authenticate: Bearer realm="aura"`.
- Tokens cannot create or revoke tokens; that needs a signed-in Aura session (`/api/developer/tokens`).
- Firebase ID tokens are not accepted on `/api/v1` and PATs are not accepted anywhere else.

| Scope | Grants |
|---|---|
| `notes:read` | `GET /notes`, `GET /notes/{id}`, `GET /folders` |
| `notes:write` | `POST /notes`, `PATCH /notes/{id}`, `DELETE /notes/{id}`, `POST /notes/{id}/restore` |
| `search` | `GET /search`, `POST /ask` |
| `flows:run` | Reserved. No endpoint uses it yet. |

Missing scope: `403 insufficient_scope`.

### Rate limits

Per token, fixed one-minute window, shared by REST and MCP: `AURA_API_RATE_PER_MINUTE` (default 120). Responses carry
`RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`; over the limit: `429 rate_limited` with `Retry-After`.
Counters are per server instance (on serverless they reset on cold start). The app-wide per-IP limit on `/api` also applies.
`POST /ask` additionally counts against the user's AI quota (`429 quota_exceeded`).

## What the API can see

Only the token owner's own notes from the v2 note store (the same store the apps sync with; writes sync to every device).

- **Locked notes and encrypted (vault) notes are never returned or writable.** They answer `404`, as if absent.
- Trashed notes are left out of lists and search. `GET /notes/{id}` still returns them with `isTrashed: true` so you can
  restore them; `GET /notes?trashed=true` lists them.
- Notes shared with you by others are not included in v1.

## Conventions

**Errors** always look like this, with a matching HTTP status:

```json
{ "error": { "code": "revision_conflict", "message": "The note changed since you read it", "currentRev": 4 } }
```

Codes: `unauthenticated`, `invalid_token`, `token_revoked`, `token_expired`, `insufficient_scope`, `not_found`,
`invalid_body`, `invalid_json`, `invalid_cursor`, `invalid_limit`, `invalid_query`, `invalid_question`, `invalid_scope`,
`invalid_revision`, `validation_failed` (422, with `field`), `already_exists` (409), `revision_conflict` (409),
`rate_limited`, `quota_exceeded`, `payload_too_large`, `internal_error`.

**Pagination**: lists return `{ "data": [...], "nextCursor": "..." | null }`. Pass `cursor=<nextCursor>` to continue.
Cursors are opaque. Notes are ordered newest `updatedAt` first.

**Revisions and ETags**: every note has `rev` (starts at 1, +1 per write). Reads and writes return `ETag: "rev-<n>"`.
- `GET /notes/{id}` with `If-None-Match: "rev-<n>"` returns `304` when unchanged.
- Send `If-Match: "rev-<n>"` (or `"rev": n` in a PATCH body) on `PATCH`, `DELETE` and `restore`. If the note changed,
  you get `409 revision_conflict` with `currentRev`: re-read, merge, retry. Without `If-Match` the write applies to the
  current revision (last write wins, but a concurrent write in between still yields 409).

## Endpoints

### `GET /me`
Token identity: `{ "data": { "email", "tokenId", "scopes" } }`.

### `GET /notes` (notes:read)
Query: `limit` (1-100, default 25), `cursor`, `folder` (folder id), `workspaceId`, `trashed=true`, `include=content`.
Content is omitted from list items unless `include=content`.

### `GET /notes/{id}` (notes:read)
`{ "data": Note }`.

```json
{ "id": "6f1c...", "title": "Q1 plan", "content": "# Plan\n...", "folder": "f-plans", "tags": ["planning"],
  "workspaceId": "ws-aura-core", "status": null, "isPinned": false, "isFavorite": false, "isTrashed": false,
  "wordCount": 120, "createdAt": "2026-12-01T09:00:00.000Z", "updatedAt": "2026-12-02T10:00:00.000Z", "rev": 3 }
```

### `POST /notes` (notes:write)
Body: `title`, `content` (Markdown), optional `folder`, `tags`, `status` (`Draft` | `In Review` | `Published` | `Archived`),
`isPinned`, `isFavorite`, `workspaceId` (default: the workspace most of your notes are in), `id` (optional client id
for idempotent creates; `409 already_exists` if taken). Returns `201` with `Location` and `ETag`.

### `PATCH /notes/{id}` (notes:write)
Any of `title`, `content`, `folder`, `tags`, `status`, `isPinned`, `isFavorite`. Fields you leave out keep their value.

### `DELETE /notes/{id}` (notes:write)
Moves the note to the trash (soft delete) and returns it. `POST /notes/{id}/restore` takes it out again.
Permanent deletion is not available through the API.

### `GET /folders` (notes:read)
All folders with `noteCount` (non-trashed, visible notes). Folder values used by notes without a folder record are
listed with `name` equal to the id. Not paginated (`nextCursor` is always null).

### `GET /search?q=...` (search)
BM25 full-text search over titles and bodies (the Ask retrieval index). Query: `q` (required, <= 500 chars),
`limit` (1-50, default 10), `cursor`, `folder`. Returns `{ data: [{ id, title, folder, updatedAt, snippet, score }], nextCursor, total }`.

### `POST /ask` (search)
Body: `{ "question": "...", "scope": { "workspaceIds"?: [...], "folderIds"?: [...] } }`.
Uses the same retrieval as Ask in the app (hybrid BM25 + vectors when an embedding provider is allowed by the workspace
AI policy). With an AI provider configured, returns a Markdown `answer` that cites sources as `[n]`; every citation maps
to a real note and a verbatim `quote`. Without one, `answer` is `null` and `aiAvailable` is `false`, but `sources` are
still returned. A provider failure returns sources with `aiError`.

## Examples

```bash
TOKEN=aura_pat_...
curl -H "Authorization: Bearer $TOKEN" "https://aura.example.com/api/v1/notes?limit=5"
curl -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"title":"From a script","content":"Hello"}' https://aura.example.com/api/v1/notes
curl -X PATCH -H "Authorization: Bearer $TOKEN" -H 'If-Match: "rev-1"' -H "Content-Type: application/json" \
  -d '{"content":"Hello again"}' https://aura.example.com/api/v1/notes/<id>
curl -H "Authorization: Bearer $TOKEN" "https://aura.example.com/api/v1/search?q=roadmap"
```

## Limits

- Request bodies up to 2 MB (needs the body-limit line in `docs/handoff/public-api.md`; otherwise the app default of 100 KB applies).
- Each request reads the owner's notes from the change feed (up to 5,000 notes), like Ask. Very large workspaces will
  need a per-id lookup in the note store; tracked as a follow-up.
