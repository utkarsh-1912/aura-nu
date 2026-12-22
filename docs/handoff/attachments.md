# Handoff: attachments and export (gap 4)

Everything below is written and tested in its own files; the lines here go into files owned by other tracks.
Design and behaviour: `docs/attachments.md`.

## 1. Server mount (`server/app.ts`)

Import:

```ts
import { createAttachmentStorage, createAttachmentsRouter } from "./attachments";
```

Mount right after the `/api/v2/comments` block (behind the `/api` auth middleware and `waitForDb`, after `platform` exists):

```ts
  // Attachments: upload (raw body, <= 4 MB), streamed download for owners and share grantees, delete (legal-hold aware).
  const attachments = createAttachmentsRouter({
    meta: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })("attachments"),
    storage: createAttachmentStorage({ env, pg, dataDir: path.join(o.dataDir, "platform"), production: o.production }),
    access: platform.accessChecker,
    grants: platform.grants,
    limits: { quotaBytes: (Number(env.AURA_ATTACHMENT_QUOTA_MB) || 1024) * 1024 * 1024 },
    // Governance (retention / legal hold) plugs in here: return true, or a reason string to refuse (answers 423).
    // canDelete: (doc) => governance.canDeleteAttachment(doc),
    audit: (email, action, resource, meta) => log.info("audit", { audit: action, resource, by: email, ...meta }),
    log: (msg, error) => log.error(msg, { error }),
  });
  app.use("/api/attachments", attachments);
```

`attachments.service` (`upload`, `readable`, `remove(by, id, { system: true })`, `usage`, `listForNote`) is exported
for retention jobs and other server code. `onDeleted(doc)` is available for the governance audit trail.

Optional, stricter sharing: `noteReferences: async (owner, noteId, id) => !!(await readOwnerNote(v2Store, owner, noteId))?.content?.includes(id)`
makes a grantee's access depend on the note still embedding the file. `readOwnerNote` pages through the owner's
change feed, so add it only with a cache; without it, access follows the linked note ids (set at upload, owner-managed).

## 2. Body limits (`server/httpPerf.ts`) and Vercel

- No change needed: `mountBodyParsers` only parses `application/json`, so raw uploads reach the router untouched; the
  router applies its own `express.raw` limit (4 MB) and checks `Content-Length` first, answering 413 before reading.
- For documentation, add to `BODY_LIMITS`' comment: "`/api/attachments` uploads are raw bodies parsed in the router
  (4 MB, below Vercel's 4.5 MB request cap)".
- `vercel.json`: no change. `/api/(.*)` already rewrites to the single function; responses stream.
- The global `/api` rate limit (300/min per client) applies to uploads and downloads. An import of many files uploads
  three at a time; at roughly 1 s per upload that stays under the limit, but a very large import on a fast link can hit
  429 (the client retries 429 with backoff).
- Env: `BLOB_READ_WRITE_TOKEN` (enables Vercel Blob; create a **private** Blob store), optional `VERCEL_BLOB_API_URL`,
  `VERCEL_BLOB_API_VERSION`, `AURA_ATTACHMENT_QUOTA_MB`. Without a token, bytes go to Postgres (schema v4).
- If a CSP is added at the hosting layer, it needs `img-src 'self' blob: data:` and `media-src 'self' blob:` for
  previews and the print view.

## 3. Schema

`server/pg.ts`: `SCHEMA_VERSION` 3 -> 4, new table `aura_attachment_chunks (id, seq, data bytea)`. If another track
also bumped the version, keep the higher number and both statements (all statements are idempotent).

## 4. TipTap (`src/editor/AuraEditor.tsx`, owned by the inbox / comments track)

```ts
import { Attachment } from "./extensions/attachment";
// AuraEditorProps: noteId?: string; onAttachmentError?: (message: string) => void;
// extensions list, after Image.configure(...):
      Attachment.configure({ getNoteId: () => cb.current.noteId, onError: (m) => cb.current.onAttachmentError?.(m) }),
```

`src/features/editor/NoteBodyEditor.tsx`: pass `noteId={noteId}` and `onAttachmentError` (toast) to `<AuraEditor>`.
The extension handles pasted and dropped files itself, so remove the `onImageFile` paste path there (or stop passing
`onImageFile` from EditorArea); otherwise a pasted image is inserted twice (once uploaded, once as base64).

Optional toolbar button: `editor.chain().focus().insertAttachment(await uploadAttachment(file, { noteId })).run()`.

## 5. Legacy textarea editor (`src/components/EditorArea.tsx`)

```ts
import { createTextareaAttachmentHandlers } from "../features/attachments";

const attachmentHandlers = useMemo(() => createTextareaAttachmentHandlers({
  getValue: () => textareaRef.current?.value ?? "",
  setValue: (v) => handleContentChange(v),          // whatever EditorArea uses to commit note content
  getSelection: () => ({ start: textareaRef.current?.selectionStart ?? 0, end: textareaRef.current?.selectionEnd ?? 0 }),
  getNoteId: () => note?.id,
  onError: (m) => toast.error(m),
}), [note?.id]);

// on the <textarea>:
onPaste={(e) => attachmentHandlers.onPaste(e)}
onDrop={(e) => attachmentHandlers.onDrop(e)}
onDragOver={(e) => attachmentHandlers.onDragOver(e)}
```

`embedImageFile` (line ~1163, base64 data URIs) can become
`const { markdown } = await uploadAsMarkdown(file, { noteId: note.id }); insertAtCursor(markdown);`.

Preview (`src/features/editor/MarkdownPreview.tsx`): add a ref to the rendered `<div>` and
`useAttachmentHydration(ref, html)` so images load with auth and file links become download chips.

## 6. Export menu entries

Note menu in `EditorArea.tsx` (the "Export Format" row near line 2475), lazy-loaded so fflate stays out of the main chunk:

```tsx
<button onClick={async () => (await import("../features/export")).exportNoteMarkdown(note)}>MD</button>   // .md, or .zip with attachments
<button onClick={async () => (await import("../features/export")).exportNotePdf(note)}>PDF</button>
```

Folder context menu in `Sidebar.tsx`:

```tsx
<MenuItem onSelect={async () => (await import("../features/export")).exportFolderMarkdown(folder, notes, folders)}>Export as Markdown (.zip)</MenuItem>
<MenuItem onSelect={async () => (await import("../features/export")).exportFolderPdf(folder, notes, folders)}>Export as PDF</MenuItem>
```

`exportNoteMarkdown` / `exportFolderMarkdown` resolve to `{ missing }`: show a toast such as "2 attachments could not
be included" when it is non-empty.

## 7. Not verified

- Vercel Blob against a real store (only against a fake HTTP server). Check `PUT /?pathname=`, the
  `x-vercel-blob-access: private` header and `POST /delete` with the current API version before enabling the token.
- The TipTap node views, paste/drop and the print iframe in a real browser (tests run in Node without a DOM: schema,
  parse rules, `toDOM` output and the print HTML are tested; rendering is not).
- No range requests yet (video seeking downloads the whole file).
