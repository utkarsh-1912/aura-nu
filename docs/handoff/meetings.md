# Handoff: bot-free meeting capture

Feature docs: `docs/meetings.md`. I did not edit shared files. These are the exact lines for their owners.

## 1. server/app.ts (mount after the `/api/ask` block, inside the authed `/api` section)

Imports (top of file):
```ts
import { buildSttProviders, createMeetingsRouter } from "./meetings";
```
(`createCollectionFactory` and `lazyAskAiRouter` are already imported.)

Mount, directly after the `app.use("/api/ask", createAskRouter({ ... }));` block:
```ts
  // Bot-free meeting capture. Quota gate on the two AI endpoints only; chunk uploads and reads are not metered.
  app.use(["/api/meetings/:id/transcribe", "/api/meetings/:id/note"], platform.aiGuard);
  const meetingStt = buildSttProviders(env);
  app.use("/api/meetings", createMeetingsRouter({
    collection: createCollectionFactory({ dataDir: path.join(o.dataDir, "platform"), pg }),
    resolvePolicy: (email) => platform.resolvePolicy(email),
    stt: () => meetingStt,
    getAiRouter: lazyAskAiRouter(env),
    meter: platform.aiMeter,
    audit: (email, action, resource, meta) => log.info("audit", { audit: action, resource, by: email, ...meta }),
    log: (msg, error) => log.error(msg, { error }),
  }));
```
Notes:
- Chunk uploads are `PUT` with `Content-Type: audio/*`. The global JSON parsers skip them, and the router has its own
  `express.raw` with a 4 MB limit, so `BODY_LIMITS` in `server/httpPerf.ts` needs no change.
- Vercel: `/transcribe` processes up to 4 chunks per call, about 30 s of audio each. If the function `maxDuration` is
  short, pass `maxChunksPerCall: 1` or `2`.
- Storage uses `aura_docs` through DocCollection (collections `meetings`, `meeting_chunks`, `meeting_segments`). No
  migration is needed.

## 2. Workspace UI (src/pages/WorkspacePage.tsx, owner: workspace)

```tsx
import { MeetingRecorder, MeetingNoteView } from "../features/meetings";
```
State:
```tsx
const [meetingPanel, setMeetingPanel] = useState<null | { mode: "record" } | { mode: "view"; id: string }>(null);
```
`handleNewNoteWithContent` must return the id it creates. Add `return newNoteId;` on both exit paths. Today it returns
`undefined` after `addActivity(...)`, so change the early `return;` to `return newNoteId;` and add `return newNoteId;`
at the end. Then render this, for example in a `Sheet` opened from a "Record meeting" command or button:
```tsx
{meetingPanel?.mode === "record" && (
  <MeetingRecorder
    userEmail={userEmail}
    onCancel={() => setMeetingPanel(null)}
    onFinished={(id) => setMeetingPanel({ mode: "view", id })}
  />
)}
{meetingPanel?.mode === "view" && (
  <MeetingNoteView
    meetingId={meetingPanel.id}
    onClose={() => setMeetingPanel(null)}
    onDeleted={() => setMeetingPanel(null)}
    onSaveNote={(n) => handleNewNoteWithContent(n.title, n.markdown, n.folder, n.tags)}
    onRunTasksWorkflow={(input, tpl) =>
      flowRuntime.start(tpl.flow, input, { startedBy: userEmail, trigger: { kind: "manual" } }).then(() => undefined)}
  />
)}
```
`flowRuntime`: `useFlowTriggers` (src/features/flows/useFlowTriggers.ts, owner: flows) returns only `{ library }`
today. Change its last line to `return { library: rt.library, runtime: rt.runtime };`. Then, in WorkspacePage, use
`const flows = useFlowTriggers({ ... });` and `const flowRuntime = flows.runtime;`. Runs appear in Flows run history.
Approval-gated steps (integration sends, medium-risk writes on untrusted input) wait there.

Optional: to share decisions to Slack, Teams or email, pass `shareConnectionId={connectionId}` to `MeetingNoteView`.
The connection id comes from the integrations hub. The send step always waits for approval.

## 3. Flow templates (src/flow/templates.ts, owner: flows), optional

To list the template in the template gallery:
```ts
import { meetingTasksTemplate } from "../features/meetings/flowTemplate";
export const FLOW_TEMPLATES: FlowTemplate[] = [meetingActions, inboxTriage, weeklyDigest, dlpOnPublish, research, researchCritic, supervisedTriage, meetingTasksTemplate()];
```
Then update the count assertions in `tests/flow/executor.test.ts:438` and `tests/flow/expr_schema.test.ts:126` from
7 to 8. `meetingTasksTemplate` imports only `src/flow/schema` and `src/flow/types`, plus a type from `templates`, so it
creates no runtime import cycle.

## 4. On sign-out (src/App.tsx, owner: shell), recommended

Recorded chunks that have not been uploaded stay in IndexedDB `aura-meetings-<email>` until they upload. Uploading
resumes the next time `MeetingRecorder` is mounted for that user. If sign-out should clear device data, add
`indexedDB.deleteDatabase("aura-meetings-" + email.replace(/[^A-Za-z0-9@._-]/g, "_"))` next to the other per-user
cache clears. That discards audio that was never uploaded.

## 5. Environment

See `docs/meetings.md` "Transcription providers". With none of `AURA_STT_BASE_URL`, `AURA_LLM_BASE_URL` or
`GEMINI_API_KEY` set, the feature still records and stores audio, and says plainly that transcription is not
configured.

## Components to promote to src/ui (if wanted)
- `CiteChips` (timestamp citation buttons) and the recording indicator in `MeetingRecorder.tsx` are local.
