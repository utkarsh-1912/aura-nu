# Handoff: threaded comments + database views

No schema change. Comments are stored in `aura_docs` (PgCollection) collections `comments`, `comment_mentions`, `comment_activity` and `comment_reads`. `server/pg.ts` is untouched.

## Server mount (server/app.ts, the lead adds this)

```ts
import { createCommentsRouter, createCommentStore } from "./comments";
// after platform.mountAuthed(app, ...) (so it is behind the /api auth middleware), next to the v2 shares router:
app.use("/api/v2/comments", createCommentsRouter({
  store: createCommentStore(createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg })),
  grants: platform.grants,
  access: platform.accessChecker,
  audit: (email, action, resource, meta) => log.info("audit", { audit: action, resource, by: email, ...meta }),
  log: (m, error) => log.error(m, { error }),
}));
```

Routes (`:ref` is the caller's own note id or a shared note's 40-hex grant key):
`GET/POST /note/:ref`, `PATCH|DELETE /note/:ref/:commentId`, `POST /note/:ref/:threadId/resolve {resolved}`, `POST /note/:ref/seen`, `GET /note/:ref/people`, `GET /note/:ref/activity`, `GET /activity` (notes the caller owns), `GET /mentions?unread=1`, `POST /mentions/read {ids}|{all:true}`.
Authorisation: Owner, Editor and Commenter comment and resolve. Only the author edits. The author or the note owner deletes, and deleting a root deletes its thread. Viewer is read-only (403 on writes). Everyone else gets 404. A note must have synced once (owner registration) before it can take comments. Mentions are `@email` in the body, and only people who can read the note are notified. The others come back in `mentions.ignored`.

## Client: comments (`src/features/comments`)

- `CommentsPanel` (default export of `CommentsPanel.tsx`) props: `noteRef: string | null`, `currentUserEmail`, `documentText?` (plain text, use `editorPlainText(editor)`), `pendingAnchor?`, `onClearPendingAnchor?`, `activeThreadId?`, `onSelectThread?`, `onAnchorsChange?(anchors)`, `onClose?`, `pollMs?`.
  - Owner: `noteRef = note.id`. Shared note: `noteRef = key` from `/api/v2/shares/with-me`.
- Editor (AuraEditor extension list): `CommentHighlights.configure({ onClickThread: setActiveThreadId })`. Pass `onAnchorsChange={(a) => editor.commands.setCommentAnchors(a, activeThreadId)}` to the panel.
- "Add comment": `<AddCommentButton onClick={() => setPendingAnchor(selectionAnchor(editor))} disabled={editor.state.selection.empty} />` in the selection toolbar, then open the panel.
- Notifications sheet: `listMyMentions({ unreadOnly })` returns `{ items, unread, nextCursor }`, and `markMentionsRead(ids | "all")`. Open `item.noteId` when it is set (the recipient owns the note), otherwise the shared note by `item.noteKey`. Activity feed: `listMyCommentActivity()` / `listNoteActivity(ref)`.

## Client: views (`src/features/views`)

- `ViewSwitcher` props: `value`, `onChange`, `views?` (default `["board","table","calendar","list"]`), `size?`, `compact?`. `useViewPreference(userEmail, workspaceId)` returns `[view, setView]` and persists in localStorage under `aura-view:<email>:<workspaceId>`. In BoardView's header, replace the board/list `Segmented` with `<ViewSwitcher value={view} onChange={setView} />`. `BoardViewMode` ("board" | "list") is a subset of `ViewKind`.
- `TableView` props: `notes`, `folders`, `onOpenNote`, `onUpdateNote?(id, {status?|tags?|folder?})` (omit it for read-only), `filter?`, `sort?`/`onSortChange?`, `columns?`, `loading?`, `height?`.
- `CalendarView` props: `notes`, `reminders`, `onOpenNote`, `onMoveItem?(item, newDate)` (item.kind is "reminder" or "note", newDate keeps the stored format), `field?`/`onFieldChange?` ("reminder" | "createdAt" | "updatedAt"), `editableFields?` (default `["reminder"]`), `onOpenReminder?`, `weekStartsOn?`, `loading?`.
- Mount point in WorkspacePage, where BoardView renders:
  `view === "table" ? <TableView .../> : view === "calendar" ? <CalendarView .../> : <BoardView view={view === "list" ? "list" : "board"} .../>`

## Not verified

- Not run in a browser: panel layout, drag-and-drop between days, column resizing and the TipTap highlight rendering. Only the pure logic and the decoration building are tested.
- No polling or realtime push for comments. They refresh on open, after each action, and every `pollMs` if the host sets it.
- Reads are O(comments on the note) per request (`aura_docs` containment filter, then sorted in memory). That is fine up to the 5,000-comment cap per note. A dedicated table would be the next step at scale.
- No reactions (optional in the brief).
