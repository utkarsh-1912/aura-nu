# Integrations

Status: 2026-12-22. Code: `server/integrations/**` (API), `src/features/integrations/**` + `src/pages/IntegrationsPage.tsx` (client),
`src/flow/tools.ts` (workflow tools). Tests: `tests/integrations/**`. Mounting: `docs/handoff/integrations.md`.

A connector is listed as **Available** only when the server can really use it. Otherwise it is **Requires setup** and the
card lists the missing server environment variables. Nothing on the page is simulated: statuses, test results and the
activity log come from the API.

## Connectors

| Connector | Auth | Actions | Needs (server env) | Works without a registered app |
|---|---|---|---|---|
| Slack (incoming webhook) | webhook URL | send_message | `INTEGRATIONS_ENCRYPTION_KEY` | yes |
| Microsoft Teams (Workflows webhook) | webhook URL | send_message (Adaptive Card) | key | yes |
| Discord (webhook) | webhook URL | send_message | key | yes |
| Email (Resend) | API key | send_email | key | yes |
| Email (SMTP) | host + login | send_email | key | yes |
| GitHub | personal access token | create_issue, add_comment, list_repos | key | yes |
| Linear | API key | create_issue, list_teams | key | yes |
| Jira Cloud | email + API token | create_issue | key | yes |
| Notion | internal integration secret | export_note, import_note | key | yes |
| Outgoing webhook | URL (+ generated signing secret) | send_event, send_message, export_note | key | yes |
| Zapier / Make / n8n | catch-hook URL | same as outgoing webhook (signed) | key | yes |
| Incoming webhook | generated signing secret | trigger: starts workflows | key | yes |
| Calendar feed (ICS) | generated secret feed URL | reminders as a subscribable calendar | none | yes |
| Google Drive | OAuth 2.0 + PKCE | export_note (as Google Doc), import_note | key, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `AURA_PUBLIC_URL` | no |
| Google Calendar | OAuth 2.0 + PKCE | list_events, create_event | same as Google Drive | no |
| Slack (app) | OAuth 2.0 (bot token) | send_message to any public channel | key, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `AURA_PUBLIC_URL` | no |
| Microsoft 365 | OAuth 2.0 + PKCE | export_note (OneDrive .md), list_events, create_event (Outlook) | key, `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET`, `AURA_PUBLIC_URL`, optional `MICROSOFT_OAUTH_TENANT` | no |

"key" = `INTEGRATIONS_ENCRYPTION_KEY`. Webhook connectors' Test button sends a clearly labelled test message, because posting
is the only real check a webhook URL allows. API-key connectors are verified against the provider before they are saved
(`/user`, `viewer`, `/myself`, `/users/me`, `/domains`, SMTP AUTH); rejected credentials are not stored.

### Known limits (stated, not hidden)

- **Workflows run in the app.** Incoming webhook events are verified and queued on the server; the app polls
  `GET /api/integrations/events` and starts matching flows while it is open. Events are kept 7 days (200 per connection).
- **Calendar feed** serves reminders the app published (`PUT .../calendar-items`). Reminders are stored on the device, so the
  feed updates when the app is open. Calendar apps refresh subscribed feeds on their own schedule (Google: every few hours).
- **Google Drive** uses the `drive.file` scope: Aura can import only Docs it created (or that were opened with it). A broader
  scope needs Google's restricted-scope verification and is not requested.
- **Slack app** uses state + client secret; Slack's v2 OAuth does not use PKCE here. Tokens from Slack and Microsoft are
  not revoked on disconnect (no revoke call implemented); Google tokens are revoked. Stored tokens are always deleted.
- **Zapier/Make/n8n** are webhooks: Aura sends to them (signed). To start Aura workflows from them, use the Incoming webhook
  and sign the request (Zapier Code step, Make/n8n crypto HMAC).
- Rate limits are in memory per process (per instance on Vercel), like the rest of the API.
- **Calendar reads** use the scopes already requested (`calendar.events` for Google, `Calendars.ReadWrite` for
  Microsoft), so existing connections need no reconnect. Each list call returns at most 50 events per connection
  (no pagination); cancelled events and events the user declined are dropped. A 403 answers `insufficient_scope`
  ("connect again, or enable the calendar API"). Only https links (join link, event link) are passed to the client.

## Environment

| Variable | Purpose |
|---|---|
| `INTEGRATIONS_ENCRYPTION_KEY` | 32 random bytes, base64 or hex. Required for every connector that stores a credential. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. Without it the server refuses to store secrets (503 `requires_setup`). |
| `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` | Comma-separated old keys, decrypt only (key rotation). Values are re-sealed with the new key when next written (for example on token refresh). |
| `AURA_PUBLIC_URL` | Public https origin of the app, e.g. `https://app.example.com`. Used for OAuth redirect URIs, incoming-webhook URLs and feed URLs. Required for OAuth. |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | Google Drive and Google Calendar. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack app. |
| `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET`, `MICROSOFT_OAUTH_TENANT` | Microsoft 365 (tenant defaults to `common`). |
| `INTEGRATIONS_ALLOW_PRIVATE_NETWORK=1` | Development only (ignored when `NODE_ENV=production`): allows http and private/loopback targets, for local test servers. |

## Provider setup

OAuth redirect URI for every provider: `<AURA_PUBLIC_URL>/hooks/integrations/oauth/callback`.

- **Google (Drive + Calendar):** Google Cloud Console > APIs & Services: enable *Google Drive API* and *Google Calendar API*;
  configure the OAuth consent screen (scopes `drive.file`, `calendar.events`); Credentials > Create OAuth client ID > Web
  application; add the redirect URI; set the two env vars.
- **Slack app:** api.slack.com/apps > Create app > OAuth & Permissions: bot scopes `chat:write`, `chat:write.public`; add the
  redirect URL; Basic Information gives client id/secret. Enable distribution to install in other workspaces.
- **Microsoft 365:** Entra admin center > App registrations > New registration (Web, the redirect URI); Certificates & secrets
  > new client secret; API permissions (delegated): `User.Read`, `Files.ReadWrite`, `Calendars.ReadWrite`, `offline_access`.
- **Slack / Teams / Discord webhooks, GitHub, Linear, Jira, Notion, Resend, SMTP:** step-by-step instructions are shown in each
  connect dialog (from `setup` in the connector definition).

## Security model

- **Secrets never reach the client.** Credentials are sent once (connect), sealed with **AES-256-GCM** (random 96-bit IV,
  the connection id as associated data so ciphertexts cannot be moved between records, key id recorded for rotation) and
  stored in `aura_docs` (`integration_connections`). Responses carry only `secretFields` (names) and a non-secret `account`
  hint (webhook host, account login). Nothing is written to localStorage. Generated signing secrets and feed URLs are shown
  **once** and can be rotated; the feed token is stored only as a SHA-256 hash.
- **Redaction.** Every error message that can reach the client, the activity log or server logs passes `redact()`: the
  connection's own secret values plus token-shaped strings (Bearer/Basic, Slack, GitHub, Linear, Resend, Notion, Google, JWT,
  webhook URLs, credential query parameters). Logs carry connector ids, codes and durations only.
- **SSRF.** Every outgoing request (HTTP and SMTP) resolves the host in our own `lookup` and refuses loopback, private,
  link-local (cloud metadata), CGNAT, multicast, reserved, documentation, IPv4-mapped and NAT64 ranges; the socket connects
  to the checked address (no DNS-rebinding window). IP-literal hosts are checked separately. https only, no credentials in
  URLs, redirects are never followed, 10-30 s timeouts, 5 MB request and 1-5 MB response caps. Provider hosts are fixed in
  code; user-supplied hosts are restricted where a token is attached (Jira: `*.atlassian.net`; Slack/Teams/Discord webhook
  host allow-lists). SMTP requires TLS (implicit or STARTTLS, TLS 1.2+).
- **Outgoing webhooks are signed:** `X-Aura-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`, plus
  `X-Aura-Event` and a unique `X-Aura-Delivery` id for receiver-side de-duplication.
- **Incoming webhooks** require the same signature over the raw body (the public router is mounted before the JSON parser and
  fails closed otherwise), reject timestamps more than 5 minutes off, and remember each signature for 10 minutes so a replay
  answers 409. Bodies are capped at 256 KB.
- **OAuth:** state is 256-bit random, stored hashed, single use, 10-minute expiry, bound to the Aura user **and** to the
  starting browser (HttpOnly SameSite=Lax cookie scoped to `/hooks/integrations/oauth`), so a forwarded authorize link cannot
  attach someone else's provider account. PKCE S256 for Google and Microsoft; the verifier is sealed at rest. Tokens are
  exchanged and refreshed server-side only (refreshed 60 s before expiry).
- **Authorization.** Connections belong to a user; org connections (when the router gets `orgRole`/`orgsOf`) can be used by
  members and managed by org owners/admins. Other users get 404.
- **Abuse limits** (per process): actions 30/min and tests 10/min per connection, connects 20/min and OAuth starts 20/min per
  user, incoming webhooks 60/min per connection and 120/min per IP, feeds 60/min per token; 50 connections per user.
- **Idempotency.** `Idempotency-Key` on action calls (the workflow executor sends its step key) replays the first result for
  24 h, so retried or resumed workflow steps never send twice.
- **Workflows.** Integration tools are risk `high` with `alwaysRequireApproval`: every call pauses for human approval, even
  with trusted input and even if a flow turned off the untrusted-content gate. Dry runs produce a plan and never call out.

## API

Authenticated (`/api/integrations`): `GET /`, `POST /connections`, `GET|PATCH|DELETE /connections/:id`,
`POST /connections/:id/test`, `POST /connections/:id/rotate`, `POST /connections/:id/actions/:action` (`{ args }`,
optional `Idempotency-Key`), `GET /connections/:id/activity`, `PUT /connections/:id/calendar-items`, `GET /events?after=`,
`POST /oauth/:connectorId/start`, `GET /calendar/upcoming?hours=24`. Public (`/hooks/integrations`): `POST /in/:connectionId`, `GET /ics/:token.ics`,
`GET /oauth/callback`. Wire types: `src/features/integrations/types.ts`.

## Workflow tools

| Tool | Server action | Connectors |
|---|---|---|
| `integration_send_message` | send_message | Slack webhook/app, Teams, Discord, webhooks |
| `integration_send_email` | send_email | Resend, SMTP |
| `integration_call_webhook` | send_event | Outgoing webhook, Zapier, Make, n8n |
| `integration_create_issue` | create_issue | GitHub, Linear, Jira |
| `integration_create_event` | create_event | Google Calendar, Microsoft 365 |
| `integration_export_note` | export_note | Google Drive, Microsoft 365, Notion, webhooks |

Every tool takes `connectionId` (from the Integrations page) plus the action's arguments. The **Webhook** trigger starts a flow
for events on the connection named in its `connectionId` config (empty = any incoming webhook) and optional `event` filter.

## Upcoming calendar events

`GET /api/integrations/calendar/upcoming?hours=24` (1..168) runs `list_events` on every Google Calendar and Microsoft 365
connection the user can use (own and org), merges the results sorted by start, and drops the same meeting seen through two
connections (same title and start). Response `UpcomingCalendar` (`src/features/integrations/types.ts`):

| `status` | Meaning |
|---|---|
| `ok` | every connection answered |
| `partial` | some failed; `sources[]` has `{ ok:false, code, message }` per failing connection, the rest are returned |
| `error` | every connection failed |
| `not_connected` | a calendar connector is configured on the server but the user has no connection |
| `requires_setup` | neither connector is configured; `connectors[].missingEnv` lists the variables |

Events carry title, start/end (UTC ISO, or `YYYY-MM-DD` for all-day), attendees (name, email, response, organizer),
organizer, an https conferencing link (Meet/Teams join URL, or a known meeting host found in the location or
description), location and the provider link. Tokens are refreshed as for actions. Results are cached in memory for 60 s
per connection and window (so the Meetings page and the trigger pump share one provider call), and upstream calls are
limited to 20/min per connection. Failures are written to the connection's activity log; successful polls are not.

The **calendar.event_starting** workflow trigger polls this endpoint (6 hours ahead, every 60 s, only while an enabled flow
uses the trigger and the app is open) and starts each matching flow once per event occurrence, `minutesBefore` (default 5,
max 240) before the start. Config: `minutesBefore`, `titleContains`, `connectionId`, `includeAllDay` (`"true"`). A flow
still fires up to 10 minutes after the start (app opened late); fires are de-duplicated per flow, event id and start time
in `localStorage` (`aura-flows-calendar-fired-<email>`, 3 days), so a reload never fires twice and a rescheduled event
fires again. The payload is `{ event, minutesBefore, startsInMinutes }`; as with every non-manual trigger it is treated as
untrusted input. Code: `src/features/flows/triggers.ts` (engine), `src/features/flows/calendarTriggers.ts` (pump, ledger).
