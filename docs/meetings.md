# Meeting capture (bot-free)

Aura records meetings from the user's own device. No bot joins the call. The browser records the microphone and,
where the browser allows it, the audio of a shared tab or screen. The server transcribes the audio with the
workspace's configured speech-to-text provider. A meeting note (summary, decisions, action items) is then generated
from the transcript, and every decision and action item links back to the transcript timestamps it came from.

Code: `src/features/meetings/**` (client), `server/meetings/**` (API), `tests/meetings/**`.
Mounting: `docs/handoff/meetings.md`.

## Flow

```
consent screen -> POST /api/meetings (client-chosen id, idempotent)
  MediaRecorder per source, restarted every 30 s of recording time -> self-contained audio files
  -> IndexedDB queue (per user) -> PUT /api/meetings/:id/chunks/:seq (raw audio, <= 4 MB)
  -> POST /api/meetings/:id/transcribe (every 4 chunks while recording, and on Stop)
     -> STT provider permitted by the caller's AI policy -> transcript segments (DocCollection)
     -> raw audio deleted (unless "keep audio" was chosen)
  -> POST /api/meetings/:id/note -> AI router (JSON schema) -> grounded note, or the raw transcript note when AI is unavailable
  -> "Save as note" (workspace note) -> "Create tasks" (Meeting -> decisions -> tasks workflow)
```

## Consent and privacy

- A session cannot be created without `consent.confirmed: true`. The UI requires the user to tick
  "Everyone in this meeting knows it is being recorded and transcribed, and agrees". The time of consent is stored
  on the meeting (`consentAt`).
- A visible indicator shows while recording: a pulsing dot (static when `prefers-reduced-motion` is set), "Recording"
  or "Paused", the elapsed time and the active sources (Microphone, Tab audio). Leaving the page while recording
  shows the browser's leave-page warning.
- Raw audio is deleted on the server as soon as its chunk is transcribed. The user can choose "Keep audio after
  transcription", and can purge stored audio at any time (`DELETE /api/meetings/:id/audio`). Deleting a meeting removes
  its audio, transcript and generated note. Workspace notes already saved from it are kept.
- Audio queued on the device is stored in IndexedDB, one database per signed-in user (`aura-meetings-<email>`). A chunk
  is removed after the server acknowledges it.
- **Live captions** use the browser's Web Speech API. In Chromium browsers the browser vendor's cloud service does the
  recognition. Captions are therefore offered only when the caller's effective AI policy is `cloud-allowed`, and the
  setup screen says where the audio goes. Captions are a live aid only. The saved transcript always comes from the
  server provider.

## Transcription providers

Providers are tried in this order. The first one the caller's policy permits is used. If it fails with a transient
error, the next permitted provider is tried.

| Env vars | Provider | Locality |
|---|---|---|
| `AURA_STT_BASE_URL` (+ `AURA_STT_API_KEY`, `AURA_STT_MODEL` default `whisper-1`, `AURA_STT_LOCALITY`) | OpenAI-compatible `POST {base}/audio/transcriptions`, `response_format=verbose_json` | `AURA_STT_LOCALITY` if set; known public APIs (openai.com, groq.com, together, fireworks, deepinfra, openrouter, mistral, googleapis, deepgram, assemblyai) count as `cloud`; anything else counts as `self-host` |
| otherwise `AURA_LLM_BASE_URL` (+ `AURA_LLM_API_KEY`) | same, on the LLM server (vLLM, LocalAI, faster-whisper-server, whisper.cpp server, Ollama-compatible gateways that implement the endpoint) | same rule |
| `GEMINI_API_KEY` (+ `GEMINI_STT_MODEL`, default `gemini-2.5-flash`; `AURA_STT_GEMINI=off` disables it) | Gemini `generateContent` with inline audio, asked for JSON segments | `cloud` |
| `AURA_STT_TIMEOUT_MS` | per-request timeout (default 120 s) | |

Policy: `local-only` permits only `local` providers, `self-host-only` permits `self-host` and `local`, and
`cloud-allowed` permits all of them. Set `AURA_STT_LOCALITY=local` only for a provider that really runs on the same
host or device.

Honesty rules:
- No provider configured: `/transcribe` answers `503 STT_UNAVAILABLE`. The audio is kept so it can be transcribed
  once a provider is configured, or deleted by the user. `GET /api/meetings/stt/status` reports this before anyone
  records, and the recorder shows it on the setup screen.
- Providers exist but the policy blocks all of them: `403 POLICY_BLOCKED`. No audio leaves the server.
- Quota exhausted: `429 QUOTA_EXCEEDED`.
- Provider down (5xx, timeout, network): the chunk stays pending, `502 STT_FAILED`. After 3 attempts the chunk is
  marked failed. `retryFailed: true` retries failed chunks whose audio is still stored.
- Provider rejects the audio (400/415/422) or returns unusable output: the chunk is marked failed at once.
- Empty results stay empty. No placeholder text is ever stored. Upstream error bodies are never sent to clients.

Speaker labels: microphone chunks are labelled "You" and tab or system audio chunks "Others", unless the provider
returns its own labels (Gemini returns "Speaker 1", "Speaker 2", and so on). OpenAI-compatible Whisper servers do not
diarize. Gemini timestamps are estimates from the model, not acoustic alignment. They are clamped to the chunk.

## Meeting note

`POST /api/meetings/:id/note` sends the numbered transcript (`[S12 03:15] You: ...`, wrapped as untrusted data,
capped at 120k characters) to the AI router under the caller's policy, with a JSON schema. The server then enforces
these rules on the answer:

- Citations must name real segment ids. Unknown ids are dropped. A decision or action item that is left with no
  valid citation is dropped, and the number dropped is shown (`droppedUncited`).
- An owner is kept only if the name appears in a cited segment's text or is that segment's speaker.
- A due date is kept only if it is a real `YYYY-MM-DD` date. "Next Friday" is not converted.
- If the transcript was truncated for the model, the note says so.

If no AI provider is configured, the policy blocks every provider, the quota is exhausted, or the model output is
unusable, the note contains the raw transcript only. `ai.status` is `unavailable`, `blocked`, `quota` or `failed`,
and `ai.message` explains why. The Markdown always ends with the full timestamped transcript.

## Workflow: Meeting -> decisions -> tasks

`meetingTasksTemplate()` and `buildMeetingFlowInput(note, { noteId, connectionId? })` in
`src/features/meetings/flowTemplate.ts`:

1. A `create_reminder` for each action item with a stated due date. The reminder is linked to the saved meeting note.
2. A "Tasks: <meeting>" checklist note in the `Tasks` folder. It has one `- [ ]` line per action item, with owner, due
   date and transcript timestamps.
3. Only when a connection id is passed: `integration_send_message` with the decisions and tasks. Integration tools
   always require approval, so the run pauses until a human approves in Flows. Nothing is sent before that.

The run input carries the meeting note, so the executor treats it as untrusted input.

## Limits (router options)

| Option | Default | Why |
|---|---|---|
| `maxChunkBytes` | 4 MB | below Vercel's 4.5 MB request body limit |
| `maxChunksPerMeeting` | 720 | 6 h at 30 s chunks |
| `maxChunksPerCall` | 4 | keeps one `/transcribe` call short on serverless |
| `maxMeetingsPerUser` | 1000 | |
| `maxPromptChars` | 120 000 | transcript characters sent for the note |
| `maxAttempts` | 3 | transient failures before a chunk is marked failed |
| capture `segmentMs` / `maxDurationMs` | 30 s / 4 h | client side |

Metering: each `POST /transcribe` and `POST /note` call counts as one AI action when mounted behind
`platform.aiGuard`. The client requests transcription every 4 uploaded chunks while recording, and once on Stop.
Uploads and reads are free.

## Meetings hub (/meetings)

`src/pages/MeetingsPage.tsx`. Three sections, all from real data:

- **Upcoming (next 24 hours)** from `GET /api/integrations/calendar/upcoming` (see `docs/integrations.md`). Each event
  shows time, attendees, an "In progress" / "In N min" badge and the join link. **Start notes** creates a meeting note
  from the event (When, Join, Attendees, then Agenda, Notes, Decisions, Action items), tagged `meeting` and stamped
  with `meetingEventId`, so a second click opens the same note. **Record** does the same and opens the recorder with the
  event title; saving the generated note appends it to the event's note under "## Recording". When no calendar is
  connected (or none is configured on the server, with the missing variables) the section links to Integrations; a
  connection that fails is shown with its reason next to the events of the others.
- **Recent recordings** from `GET /api/meetings`: status Recording, Transcribing (N left), N failed, Note ready,
  Transcribed or No audio. A row opens `MeetingNoteView` in a sheet.
- **Open action items**: unchecked task lines across meeting notes, dated first, overdue in red. A row opens the note.

Notes are written to the notes backup (`aura-notes-backup-<email>`), into the "Meetings" folder when one exists (else the
default folder). The workspace loads that backup when it opens and syncs it, as it does for Workflow Studio writes. If a
workspace tab is open at the same time it may write its own copy of the backup over the new note; reopen the hub note
from the workspace after reloading it.

### Open action items helper (for the inbox and other features)

```ts
import { listOpenActionItems, readOpenActionItems, type OpenActionItem } from "../features/meetings";
listOpenActionItems(notes, { limit: 50 });          // notes you already hold (NoteLike[])
readOpenActionItems(localStorage, userEmail);       // from the notes backup, outside the workspace
```

A note is a meeting note when it is tagged `meeting` (what "Save as note" and "Start notes" write) or has
`meetingEventId`. Items are the unchecked `- [ ]` lines under an "Action items" heading (also "Actions", "Next steps",
"Tasks", "To-dos"); a meeting note without such a heading contributes all its unchecked task lines. `owner` and `due`
come from `(Owner: X, Due: YYYY-MM-DD)` (the generated note format), `@name`, or `due YYYY-MM-DD`; timestamp citations
are removed from `text`. `id` is `<noteId>:<line>`. Sorted by due date (dated first), then newest note. Pure function,
no network.

## Verification status

- Tested (vitest, `tests/meetings`): the router with memory collections and with PGlite (real Postgres `aura_docs`);
  a fake OpenAI-compatible and Gemini STT HTTP server; the no-provider, policy, quota, transient-failure, rejection,
  empty-result, size and seq limits, idempotent upload, client-id create, ownership and delete cases; note grounding,
  parsing and Markdown; the uploader's offline backoff, reconnect, rejection, batching and pending-create replay; the
  capture state machine with fake MediaRecorder and streams (rotation, pause, tab-audio end, errors); live-caption
  merging and restart; the workflow template run end to end on the flow executor (reminders, checklist note, approval
  gate).
- UNTESTED-IN-BROWSER: real `getUserMedia`, `getDisplayMedia`, `MediaRecorder` output and codecs, `SpeechRecognition`,
  IndexedDB, and the React components' rendering. Safari records `audio/mp4`, and some STT servers may reject it.
- Meetings hub: helpers (action items, note from event) unit-tested; the page is server-rendered in a test (sections,
  action items from storage, no emoji). Calendar endpoint and `list_events` are tested against a fake Google/Graph
  server with the real OAuth callback, token refresh, partial failure and caching. Not tested with real Google or
  Microsoft accounts, and the page's interactive flows (Start notes, Record, opening notes) are UNTESTED-IN-BROWSER.
- Not done: auto start of recording from the calendar (the `calendar.event_starting` trigger runs workflows, it does
  not start the recorder), real diarization for mixed audio, a server-side cleanup job for audio that
  stays untranscribed when no provider is configured (the user can purge it), and resumable uploads larger than one
  chunk.
