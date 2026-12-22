# Inbox, mentions, inline comments and review workflows

Covers gaps 1, 2 and 8 in `docs/PLAN_NEXT.md`. All lists show real data only; each source has its own loading,
error and empty state, and one failing source never hides the others.

## Inbox (`/inbox`, `src/pages/InboxPage.tsx`, `src/features/inbox/`)

| Section | Source | Actions |
|---|---|---|
| Approvals | Waiting approval steps of `paused_approval` runs in the user's run store (`getFlowSession(email).runs`, the same `SyncedRunStore` Workflow Studio uses; remote runs are pulled first) | Approve, Reject (optional comment), Close as timed out, Open note, View workflow |
| Unread mentions | `GET /api/v2/comments/mentions?unread=1` | Open note (marks read), Mark read, Mark all read |
| Due reminders | `aura-reminders-<email>` in localStorage (the record WorkspacePage reads and writes) | Mark done, Open note |
| Meeting action items | `/api/meetings`: action items of generated notes of the last 14 days (at most 10 meetings) | Read-only (Aura does not track completion; the page says so) |

**Approval guarantees.** Decisions call `FlowExecutor.resolveApproval` on an executor wired exactly like Studio's
"real" runtime (`createFlowRuntime` + `localBinding` + the session's MCP registry), so the executor still checks
that the step is waiting, enforces the assignee and resumes the run durably under the same idempotency keys.
On top of that, `decideApproval` refuses:
- runs started on another device (`SyncedRunStore` cannot resume them; the run must be decided where it lives);
- steps assigned to someone else;
- expired steps: they are not approved, they are resumed so the executor records a timed-out rejection.

The "All" tab count is decidable approvals + unread mentions + due reminders.

## Notifications sheet (`src/features/board/NotificationsSheet.tsx`)

Two sections: **Mentions** (newest 30, unread dot and count, Mark all read) and **Reminders** (unchanged).
Mentions load every time the sheet opens. Opening a mention marks it read. A note the user owns (`item.noteId`)
opens through `onOpenMentionNote(noteId)`, falling back to the existing `onOpenNote` handler with a reminder-shaped
object carrying only `noteId` (WorkspacePage's handler only reads `noteId`), so the sheet already works without
WorkspacePage changes. A note shared with the user (`noteId` null) is looked up in `/api/v2/shares/with-me` by
`item.noteKey` and opens in `SharedNoteView`; revoked access shows "You no longer have access to that note."
Mention rows are `src/features/inbox/MentionList.tsx`, shared with the Inbox.

`useUnreadMentions()` (`src/features/inbox`) returns the unread count for a badge (polls every 60 s while visible).

## Inline comment highlights (`src/editor/AuraEditor.tsx`)

`CommentHighlights` is always registered. The new `comments` prop (passed through `NoteBodyEditor`) drives it:

```ts
comments?: {
  anchors?: HighlightAnchor[];          // open anchored threads
  activeThreadId?: string | null;       // emphasised highlight
  onThreadClick?: (threadId) => void;   // highlighted text clicked
  onCommentSelection?: (anchor) => void // enables the selection "Comment" button and Ctrl/Cmd+Alt+M
}
```

Highlights are decorations only (no document change, no autosave, no undo entry). They are rebuilt when anchors
change and after an external content replace (note switch, sync, version restore). The floating "Comment" button
appears above a non-empty selection while the editor has focus, flips below near the top edge, stays in the
viewport and hides on scroll / resize. It does not steal the selection. `AuraEditorHandle.selectionCommentAnchor()`
returns the current anchor for other entry points. Mounting in EditorArea: `docs/handoff/inbox.md`.

## Approval assignee (`src/flow`)

`ApprovalNode.assignee?: string` is a template (for example `{{ trigger.payload.reviewer }}`) rendered when the step
opens, trimmed and lower-cased. A value that is not an email address leaves the step unassigned (role only, the
previous behaviour). The waiting step records `approval.assignee`; `resolveApproval` throws
`only <email> can decide this approval` for anyone else. The approval node's output now also carries `assignee`
and `decidedAt`. The schema validates the template. Existing flows are unaffected.

Limitation: runs are stored per account and resume only on the device that started them. An assignee therefore
restricts who may decide *on that account*; routing an approval to a different account needs a server-side
approvals queue (not built).

## Workflow templates (`src/flow/templates.ts`, 11 in total)

| Template | Trigger | What it does |
|---|---|---|
| Doc review and approval | note tagged `review-requested` | Tags `in-review`; approval assigned to the `Reviewer: email` line of the note (or `payload.reviewer`), 7 days. Approve: tag `approved` + an "Approved: <title>" note in Approvals with who, when, comment, a link and a snapshot of the approved content. Reject: tag `changes-requested` + a reminder with the reviewer's comment. |
| Decision log | note tagged `decision` | Finds the note tagged `decision-log`; appends `- YYYY-MM-DD: [[Title]]` (approval-gated, because the text comes from note content) or creates the log in Decisions on first use; tags the decision `decision-logged`. |
| Knowledge verification | schedule, Mondays 09:00 | Searches notes mentioning "review"; for each with an `Owner:` line and a `Review by: YYYY-MM-DD` date before the run date (`payload.scheduledFor`, or `payload.asOf` for a manual run), an editor approves, then a reminder "Verify '<title>' (owner: ..., review by ...)" is created. Rejecting skips that note. A manual run without `asOf` does nothing. |

Only existing node and tool types are used. There is no "lock" tool, so "lock the version" is the approved
snapshot note. Reminders are created in the account that runs the flow; to reach an owner on another account, add an
`integration_send_email` step after the approval (it is approval-gated on every call).

Expressions allow at most two nested function calls (`LIMITS.maxDepth`), so the templates parse note fields with
`split(split(text, 'Label:')[1] ?? '', '\n')[0]`.

## Tests

`tests/inbox/`: `inboxModel.test.ts` (approval collection, decide guards, expiry, double decision, reminders,
meeting items, note links), `approvalAssignee.test.ts`, `templates.test.ts` (each new template end to end on the
real executor), `editorComments.test.ts` (selection button placement). Template counts in
`tests/flow/executor.test.ts` and `tests/flow/expr_schema.test.ts` are 11.
