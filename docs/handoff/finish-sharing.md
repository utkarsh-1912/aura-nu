# Handoff: sharing + live collaboration (finish pass)

## Schema decision
One schema everywhere: the note body is the **Y.XmlFragment `"prosemirror"`** (`src/collab/fragment.ts`, the layout `@tiptap/extension-collaboration` binds to). `meta.seeded` marks a seeded room. The old Y.Text `"body"` is gone from client code. The server relay never cared about the schema. It now exports the fragment to Markdown (`fragment -> HTML -> htmlToMarkdown`) to write it back to the owner's note.

## New / changed
- `src/features/sharing/ShareDialog.tsx`: `{ noteId, noteTitle, open, onClose }`. Invite by email with role and expiry, change role, revoke, create/copy/revoke links (503 shows an Alert), and Leave when the caller is a grantee (pass the 40-hex key as `noteId`).
- `src/features/sharing/collab.ts`: `useNoteCollab(noteId, { enabled, roomId? })`, `getCollabExtensions(ydoc, provider, user)`, `seedFromMarkdown(ydoc, md, baseExtensions)`, `FLAG_LIVE_COLLAB`.
- `src/features/sharing/SharedWithMeSection.tsx` (mounted in Sidebar), `SharedNoteView.tsx` (Sheet: read-only, or a live editor for Editors when the flag is on), `LiveSharedEditor.tsx`, `api.ts`, `sharing.css` (remote caret styles).
- Share links are `/#share=<token>`. The Sidebar section redeems them after sign-in and removes the token from the URL.
- `src/collab/provider.ts`: `createNoteCollab({ roomId, ... })` (server-issued room only), exposes `fragment`.
- Server: `/with-me` items now include `title` and `sharedVia`. New `POST /api/v2/shares/with-me/leave {type,key}`. `GrantStore.registerNote` stores the title. Added `readOwnerNote` and `removeUserGrants`. `attachCollabServer` takes a new `persist` option. New `server/collab/writeback.ts`.

## Lead to-dos (files I may not edit)
1. **Mount the shared-content route** in `server/app.ts` after `v2Store` exists and before `finalize()`:
   ```ts
   import { createSharedNoteRouter } from "./sharesRoutes";
   import { markdownFromUpdates } from "./collab/writeback";
   app.use("/api/v2/shares", createSharedNoteRouter({ grants: platform.grants, access: platform.accessChecker, notes: v2Store /*, docs: <collab DocStore>, exportMarkdown: markdownFromUpdates */ }));
   ```
   (`docs` is optional. It makes grantees see unsaved live state. It needs the same DocStore that `startCollab` builds, so hoist that store if you want it.)
2. **Enable write-back** in `startCollab`:
   `persist: { onPersist: createNoteWriteback({ grants: platform.grants, notes: v2Store, log: (m, meta) => log.warn(m, meta) }), debounceMs: 5000 }`.
3. **Editor engineer:** behind `aura-flag-live-collab`, do not pass `content`/`setContent` while collaborating. Use StarterKit `undoRedo: false`, append `getCollabExtensions(...)`, and call `seedFromMarkdown` once after `provider.whenSynced`. `LiveSharedEditor.tsx` is a working reference.
4. `@tiptap/y-tiptap` is imported directly. It is installed as a peer of the collaboration extension but is not listed in package.json. Add it (`^3.0.7`) when installs are allowed.
5. Client env: `VITE_COLLAB_URL` (wss://host/collab). Without it the client uses the same origin `/collab`.

## Known limits / unverified
- No browser run (dev server was down). The UI is type-checked only. No jsdom component tests.
- Encrypted notes (features/encryption) would be shared as ciphertext. Sharing should be blocked for them in the editor's Share button.
- The owner's local editor and the server write-back can both PUT the same note. Write-back skips identical Markdown and retries once on a rev conflict. Real behaviour needs a two-browser test.
- Commenter has no comment UI yet (it is read-only). There is no group-principal grant UI.
- `readOwnerNote` pages through the owner's change feed (O(notes)). A `NoteStore.get` would be better.
