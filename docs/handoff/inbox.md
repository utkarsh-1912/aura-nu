# Handoff: inbox, mentions, inline comments, review templates

Built and tested (see `docs/inbox.md`). Not edited (owned by the lead): `src/App.tsx`, `src/components/Sidebar.tsx`,
`src/components/EditorArea.tsx`, `src/pages/WorkspacePage.tsx`. Below are the exact lines to add.

## 1. Route `/inbox` (`src/App.tsx`)

```tsx
// with the other lazy pages
const InboxPage = lazy(() => import("./pages/InboxPage"));

// next to <Route path="/workflows" ... />
<Route path="/inbox" element={<Guard><InboxPage userEmail={email} /></Guard>} />
```

## 2. Sidebar nav (`src/components/Sidebar.tsx`, next to line 744 "Workflow Studio")

```tsx
import { Inbox } from "lucide-react";
{ id: "inbox", label: "Inbox", icon: <Inbox size={14} />, onSelect: () => navigate("/inbox") },
```

## 3. Notifications sheet (`src/pages/WorkspacePage.tsx`, optional, it already works without)

```tsx
import { useUnreadMentions } from "../features/inbox";
const { unread: unreadMentions, refresh: refreshMentions } = useUnreadMentions(!!userEmail);

<NotificationsSheet
  ...existing props
  onOpenMentionNote={(noteId) => {
    const n = notes.find((x) => x.id === noteId);
    if (!n) { addToast("That note is no longer available", "info"); return; }
    setIsNotificationsOpen(false);
    openNoteInScope(n.id, n.folder || "All Notes", n.workspaceId);
  }}
  onUnreadMentionsChange={() => void refreshMentions()}
/>
```
Then show the badge on the bell as `dueReminderList.length + unreadMentions`.

## 4. Inline comments (`src/components/EditorArea.tsx`)

Share one comments fetch between the editor highlights and the panel (CommentsPanel accepts an injected
`comments` hook result), so highlights show even while the panel is closed.

```tsx
// imports
import { useComments } from "../features/comments/useComments";
import { editorPlainText } from "../features/comments/CommentHighlights";
import type { CommentAnchor } from "../features/comments/model";

// state, next to `const [commentsOpen, setCommentsOpen] = useState(false);` (line 175)
const [pendingAnchor, setPendingAnchor] = useState<CommentAnchor | null>(null);
const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
const commentsData = useComments(currentUserEmail && !note.isTrashed ? note.id : null);
const commentAnchors = useMemo(
  () => commentsData.threads.filter((t) => t.anchor && !t.resolved).map((t) => ({ threadId: t.id, anchor: t.anchor! })),
  [commentsData.threads],
);
useEffect(() => { setPendingAnchor(null); setActiveThreadId(null); }, [note.id]);

// <NoteBodyEditor ... collab={bodyCollab}  (line ~2911) add:
comments={currentUserEmail ? {
  anchors: commentAnchors,
  activeThreadId,
  onThreadClick: (id) => { setActiveThreadId(id); setCommentsOpen(true); },
  onCommentSelection: commentsData.canComment
    ? (anchor) => { setPendingAnchor(anchor); setActiveThreadId(null); setCommentsOpen(true); }
    : undefined,
} : undefined}

// <CommentsPanel ...> (line ~3068) becomes:
<CommentsPanel
  noteRef={note.id}
  currentUserEmail={currentUserEmail}
  comments={commentsData}
  documentText={tiptapEditor && !tiptapEditor.isDestroyed ? editorPlainText(tiptapEditor) : note.content}
  pendingAnchor={pendingAnchor}
  onClearPendingAnchor={() => setPendingAnchor(null)}
  activeThreadId={activeThreadId}
  onSelectThread={setActiveThreadId}
  onClose={() => setCommentsOpen(false)}
/>
```
`documentText` must be the editor's plain text when TipTap is on, so the panel and the highlights locate anchors
in the same text. `useComments(null)` is inert, so signed-out / trashed notes make no request.

## 5. Optional follow-ups

- Workflow Studio `NodeInspector` has no field for the new `ApprovalNode.assignee` yet (templates set it). Add a
  text input (template) under Role, with the hint "Email of the person who must decide; leave empty for the role."
- Cross-account approvals need a server-side approvals queue: runs are per account and resume only on the device
  that started them.
- `MentionList` could be promoted to `src/ui` if another surface needs it.

## Files

New: `src/pages/InboxPage.tsx`, `src/features/inbox/{model.ts,useInbox.ts,MentionList.tsx,index.ts}`,
`tests/inbox/{inboxModel,approvalAssignee,templates,editorComments}.test.ts`, `docs/inbox.md`, this file.
Changed: `src/features/board/NotificationsSheet.tsx`, `src/editor/AuraEditor.tsx`,
`src/features/editor/NoteBodyEditor.tsx` (one pass-through prop), `src/flow/templates.ts`,
`src/flow/types.ts` / `schema.ts` / `executor.ts` (additive assignee), template counts in
`tests/flow/executor.test.ts` and `tests/flow/expr_schema.test.ts`.
