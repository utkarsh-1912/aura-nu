# Attachments and export

Files in notes (images, PDFs, office documents, audio, video), imported with notes from other apps, and exported with
them to Markdown (ZIP) or PDF. Mount instructions are in `docs/handoff/attachments.md`.

## Storage

| Condition | Bytes go to | Notes |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN` set | Vercel Blob (private access) | HTTP API via `fetch`, no SDK. `VERCEL_BLOB_API_URL` and `VERCEL_BLOB_API_VERSION` override the API base (default `https://vercel.com/api/blob`) and the `x-api-version` header (default `11`). |
| Postgres connected | `aura_attachment_chunks` (bytea, 512 KB chunks) | Schema v4 in `server/pg.ts`. Streamed one chunk at a time. |
| Neither (dev only) | `<dataDir>/platform/attachments/<id>.bin` | Refused in production. |

Metadata (owner, name, type, size, sha256, linked note ids, backend locator) is a document collection
(`attachments`), so it lives in Postgres `aura_docs` or dev files like the other platform stores. Each record remembers
its backend, so switching backends later keeps old files readable as long as the old backend stays configured.

The Vercel Blob API is versioned by header and the request shape here (`PUT /?pathname=`, `x-vercel-blob-access:
private`, `x-add-random-suffix`, `POST /delete {urls}`) follows the SDK's REST calls. It is covered by tests against a
fake server only; verify it against a real store before relying on it (see the handoff).

## API (`/api/attachments`, authenticated)

| Method | Path | Purpose |
|---|---|---|
| POST | `/?name=&noteId=` | Upload. Raw body; `Content-Type` is the file's type. 201 new, 200 when identical bytes already exist for the user (deduplicated, note linked). |
| GET | `/usage` | Used bytes, file count, quota and limits, allowed types. |
| GET | `/?noteId=<id or grant key>` | Attachments linked to a note (own note id, or the 40-hex grant key of a note shared with you). |
| GET | `/:id` | The bytes, streamed. `?download=1` forces a download. |
| GET | `/:id/meta` | Metadata. |
| POST | `/:id/notes` | `{noteId}` link to another of your notes. |
| DELETE | `/:id/notes/:noteId` | Unlink. |
| DELETE | `/:id` | Delete bytes and metadata. 423 `locked` while governance holds it. |

**Upload checks**: max 4 MB per file (Vercel caps request bodies at about 4.5 MB; checked from `Content-Length` before
reading, then by the parser); declared type on the allow-list; leading bytes must match the declared type (text types
must be valid UTF-8 without NUL bytes); per-user quota (default 1 GB, 10 000 files). The quota check is best effort under
concurrent uploads from the same user. SVG and HTML are not allowed (both can carry script).

**Allowed types** (`src/features/attachments/mime.ts`): PNG, JPEG, GIF, WebP, HEIC/HEIF, AVIF, PDF, MP3, M4A, WAV, WebM
audio and video, Ogg, MP4, QuickTime, ZIP, DOCX/XLSX/PPTX, Pages/Numbers/Keynote, DOC/XLS/PPT, plain text, Markdown, CSV
and JSON.

**Download**: authorised for the owner, or for anyone with a share role (Viewer and up) on a note the attachment is
linked to, resolved with the same `AccessChecker` as comments and live collaboration. Optionally (`noteReferences`
dependency) a grantee also needs the note's current content to reference the file. Missing and forbidden both answer
404. Headers: `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox` (PDF without
`sandbox` so browsers can render it), `Cross-Origin-Resource-Policy: same-origin`, RFC 6266 `Content-Disposition`
(inline for images, PDF, media and text; attachment otherwise), `Cache-Control: private, max-age=3600`, `ETag` = sha256
with `304` on `If-None-Match` (authorisation is checked before the 304). Range requests are not supported yet, so video
seeking downloads the whole file.

**Governance**: `canDelete(doc)` may return a reason string to refuse deletion (legal hold). It fails closed: if the
hook throws, the deletion is refused. `router.service.remove(by, id, { system: true })` deletes on behalf of retention
jobs; `onDeleted(doc)` fires after each deletion.

## In notes

Markdown references use a relative URL: `![photo.png](/api/attachments/att_...)` for images and
`[report.pdf](/api/attachments/att_...)` for other files. `aura-attachment://att_...` is accepted on input and
normalised. A relative URL survives the shared sanitiser and the editor's HTML/Markdown round trip unchanged.

`<img>` cannot send the Authorization header, so the client fetches each file with the signed-in user's token and shows
an object URL (`resolveAttachmentUrl`, a bounded cache that revokes URLs on eviction).

- TipTap: `src/editor/extensions/attachment.ts` adds `attachmentImage` (block) and `attachmentFile` (inline chip)
  nodes that parse only attachment URLs, plus paste and drop upload.
- Rendered Markdown: `hydrateAttachments(element)` / `useAttachmentHydration(ref, html)` swap images to object URLs
  and links to download chips.
- Textarea editor: `createTextareaAttachmentHandlers(...)` inserts an "Uploading ..." placeholder, uploads, then
  replaces it with the reference or an "Upload failed" marker.
- Upload (`uploadAttachment`): checks size and type locally with the server's rules, uploads with XMLHttpRequest for
  progress, and retries network errors, 408, 429 and 5xx (not 507 quota) with exponential backoff and jitter.

## Imports

With `{ attachments: true }` (what Settings > Import now uses), importers keep the files a note references and put an
`aura-import:N` placeholder in its Markdown. After the user confirms, `uploadImportAttachments` uploads them (three at a
time, linked to the planned note ids) and rewrites each placeholder to the final reference, or to `[attachment: name]`
when a file cannot be uploaded (too large, unsupported, not found, signed out). No placeholder reaches a saved note.

| Source | What is imported |
|---|---|
| Evernote `.enex` | Base64 resources, matched to `<en-media hash>` by MD5 (pure TS, `src/import/md5.ts`) and embedded in place; unreferenced resources are appended at the end. |
| Notion `.zip` | Files a page links or embeds by relative path (`Page <id>/image.png`). Oversize files are never inflated. |
| Markdown folder | Relative links and images, and Obsidian `![[file.png]]` embeds resolved by file name. Bytes are read from the picked files only when uploaded. |
| Mem `.zip` or folder | Files under `attachments/` that notes reference. |
| Apple Notes | No attachments (exporter tools write HTML/text only). |

Files over 4 MB stay as markers and are counted in the import notices. The type is sniffed from the bytes when an
export's name or MIME type is wrong.

## Export

`src/features/export`:

- **Markdown**: one note without attachments downloads as `<Title>.md`; a note with attachments, or a folder (with its
  sub-folders, trashed notes excluded), downloads as a ZIP built with fflate: directories mirror folders, each note is a
  `.md` with front matter (title, tags, created, updated), attachments are stored once under `attachments/` and linked
  by depth-correct relative paths. Files that cannot be downloaded keep their original reference and are reported in
  `missing`.
- **PDF**: a print-ready HTML document (one note per page, print stylesheet with page-break rules, external link URLs
  printed after the link text, attachment images loaded as object URLs, other files shown as "name (attached file)") in
  a hidden iframe, then `window.print()`; the user chooses "Save as PDF". No PDF library.
