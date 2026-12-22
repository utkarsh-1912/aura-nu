# Handoff: Meetings hub, calendar events, `calendar.event_starting`

Feature docs: `docs/meetings.md` ("Meetings hub"), `docs/integrations.md` ("Upcoming calendar events").
I did not edit `server/app.ts`, `src/App.tsx`, `src/pages/WorkspacePage.tsx`, the Sidebar or `src/flow/templates.ts`.

## 1. Server (server/app.ts): nothing to do

`GET /api/integrations/calendar/upcoming` lives in the existing integrations router, already mounted at
`/api/integrations` behind `requireAuth`. No new env vars: it uses the Google / Microsoft OAuth settings already
documented. Existing connections keep working (the scopes requested already cover reading events).

## 2. Route (src/App.tsx, owner: shell)

Import next to the other loaders (the loader is already exported from `src/features/auth/prefetch.ts`):
```ts
import { /* ... */ loadMeetingsPage } from "./features/auth/prefetch";
const MeetingsPage = lazy(loadMeetingsPage);
```
Route, next to `/integrations`:
```tsx
<Route path="/meetings" element={<Guard><MeetingsPage userEmail={email} /></Guard>} />
```

## 3. Navigation (owner: workspace / sidebar)

Add an entry that navigates to `/meetings`, next to Integrations / Workflows, e.g. in `src/components/Sidebar.tsx`:
```tsx
<NavItem icon={<CalendarDays size={15} />} label="Meetings" onClick={() => navigate("/meetings")} />
```
(use whatever row component the sidebar uses for Workflows; `CalendarDays` is from lucide-react). A command palette
entry "Open Meetings" -> `navigate("/meetings")` is also useful.

## 4. Workflow trigger: already wired

`useFlowTriggers` (src/features/flows/useFlowTriggers.ts) now polls the calendar while an enabled flow uses the
`calendar.event_starting` trigger. WorkspacePage needs no change. Workflow Studio lists the new kind in the trigger
inspector, with a JSON config field (`minutesBefore`, `titleContains`, `connectionId`, `includeAllDay`).

Optional (owner of `src/flow/templates.ts`): a "Meeting prep" template using
`{ type: "trigger", kind: "calendar.event_starting", config: { minutesBefore: "10" } }`; the payload is
`trigger.payload.event` (title, start, attendees, conferenceUrl...). Update the template count assertions if added.

## 5. Inbox (owner: inbox)

Open meeting action items: `readOpenActionItems(localStorage, userEmail)` or `listOpenActionItems(notes)` from
`src/features/meetings` (documented in `docs/meetings.md`). Each item has `noteId`, `workspaceId`, `text`, `owner`,
`due`; open it with `/w/<workspaceId>/note/<noteId>`.

## Components to promote to src/ui (if wanted)

- `Section` (panel with a 44px titled header) in `MeetingsPage.tsx` is local.
