# Governance: retention, legal hold, audit export, seats

Code: `server/governance/**` (built by `createGovernance` in `server/governance/index.ts`). Admin UI:
`src/components/admin/RetentionSection.tsx`, `LegalHoldSection.tsx`, and the export action in `AuditSection.tsx`.
Tests: `tests/governance/governance.test.ts` (PGlite + memory stores). Mount lines: `docs/handoff/governance.md`.

No new tables. Policies and holds are aura_docs collections (`retention_policies`, `legal_holds`); the audit log is
the existing `aura_audit_logs` table.

## Retention policies

One policy per org, edited by owners and admins under Admin console > Data retention. Every period is whole days; an
empty field keeps data forever. **Nothing is purged until a policy is saved**; the default keeps everything except the
audit log, which is kept 365 days.

| Field | What is purged | Measured from |
|---|---|---|
| `trashDays` | Notes in the trash. The note becomes a tombstone (content dropped, delete syncs to every device); its Ask embeddings are deleted. | `trashedAt`, else `updatedAt` (trashing stamps it) |
| `versions.keepDays` / `keepCount` | Version history entries older than keepDays, then all but the newest keepCount. The note is rewritten. | entry `timestamp` |
| `ai.promptsDays` | Agent / workflow run records (`agent_runs`: prompts, plans, model output). | `createdAt` |
| `ai.transcriptsDays` | Meeting transcript segments and the generated meeting note (the meeting record stays). | meeting `createdAt` |
| `ai.audioDays` | Stored meeting audio; a chunk still pending becomes `failed`. | chunk `uploadedAt` |
| `auditDays` | Audit events. Minimum 365 days. | event `ts` |

Notes and AI data are per user: an org's policy applies to the data of its current members. A member of several orgs is
governed by each policy (the shortest period wins in practice). Ask answers are not stored on the server, so there is
nothing to purge for them. Not covered yet: flow run history (`server/flowsStore.ts`), legacy whole-set notes, and
attachments (the attachments module should read the same policy and hold API).

Known limit: a device that was offline during a version trim can push its longer local history back on its next edit;
the next run trims it again.

### Running the job

`runRetention(deps, now, { dryRun, orgId, actor, deadline })` in `server/governance/retention.ts`.

- **Preview (dry run)**: counts only. Admin UI "Preview", `POST /api/org/:orgId/governance/retention/run {"dryRun":true}`
  (the default when `dryRun` is omitted). Audited as `retention.dry_run`.
- **Run now**: the UI always runs a dry run first and asks for confirmation with the counts.
  `POST .../retention/run {"dryRun":false}`. Audited per org as `retention.purged` with the counts.
- **Daily cron**: `GET|POST /hooks/cron/retention` (outside `/api` auth) with `Authorization: Bearer $CRON_SECRET`.
  Vercel Cron sends that header automatically when `CRON_SECRET` is set on the project. `?dryRun=1` counts only.
  Without `CRON_SECRET` (or shorter than 16 chars) it answers 503 `CRON_NOT_CONFIGURED`; a wrong token is 401.

Add to `vercel.json` (Hobby allows one run per day; the time within the hour is not guaranteed):

```json
"crons": [{ "path": "/hooks/cron/retention", "schedule": "0 3 * * *" }]
```

Each run has a 45 s budget (serverless limit). Orgs or users not reached are reported with `partial: true` and are
picked up by the next run; the job is idempotent. Writes that lose a race with a concurrent edit are counted as
`conflicts` and retried next time.

## Legal hold

Admin console > Legal hold. A hold covers one member (`scope: "user"`, by email) or the whole org (`scope: "org"`), with a
reason and optional matter reference. Released holds are kept with `releasedAt` / `releasedBy`. Placing and releasing
are audited (`legal_hold.placed`, `legal_hold.released`, severity critical).

A user is on hold when they have an active user hold in any org, or belong to an org with an active org-wide hold.
While on hold:

- every retention purge skips their notes, AI data and their audit events; an org-wide hold skips the org entirely;
- permanent deletes refuse: `DELETE /api/v2/notes/:id` (trash emptying and "delete forever") answers
  `409 { error: "LEGAL_HOLD", detail, current }`. `current` is the untouched note, so the sync client adopts it and the
  note simply stays in the trash. Moving a note to the trash is still allowed.

### For other modules (attachments, meetings, ...)

```ts
// governance is the object from createGovernance (server/app.ts)
if (await governance.isOnHold(email)) return res.status(409).json(legalHoldBody());
```

`isOnHold(email): Promise<boolean>` and `legalHoldBody()` / `LegalHoldError` / `LEGAL_HOLD` are exported from
`server/governance`. Call it before any permanent delete of user data (meeting delete, audio purge on request,
attachment delete); soft deletes do not need it. Stores can throw `LegalHoldError` and the route maps it to the 409.

## Audit export

Admin console > Audit log > "Export audit log" (owners and admins). `GET /api/org/:orgId/governance/audit-export`:

| Query | Meaning |
|---|---|
| `format` | `csv` (default) or `json` |
| `from`, `to` | ISO date or date-time; `from` inclusive, `to` exclusive (the UI's end date is inclusive: it sends the next day) |
| `severity` | `info`, `warning`, `critical` |
| `action` | exact action, or a prefix ending in `*` (`legal_hold.*`) |
| `actor` | actor email, case-insensitive |

Rows are streamed oldest first in keyset-paginated batches of 500, so large logs do not load into memory. CSV is
RFC 4180 with a UTF-8 BOM; fields starting with `= + - @` are prefixed with `'` (spreadsheet formula injection).
Every export is audited as `audit_log.exported` (with the format and filters) before the first byte is sent. Export
needs a plan with `canExportAuditLogs` (Enterprise, `src/lib/tierPermissions.ts`); others get
`403 feature_unavailable`.

## Seat enforcement

`seatGuard` runs before `POST /api/org/:orgId/invite`:

- **Paid** (Stripe entitlement on a paid tier with a seat count, status active / trialing / past_due): members + new
  addresses may not exceed the purchased seats, else `402 { error: "SEATS_EXHAUSTED", limit, used, requested, paid: true }`.
- **Unpaid**: the plan's `maxMembersPerWorkspace` (personal 1, team 25, enterprise unlimited), else `409 SEATS_EXHAUSTED`
  with `paid: false`.

Addresses that are already members do not count. The check is not atomic with the insert (two concurrent invites can
overshoot by one batch). SCIM provisioning does not go through the invite route and is not seat-checked yet.

## Environment

| Variable | Used for |
|---|---|
| `CRON_SECRET` | Bearer token for `/hooks/cron/retention` (16+ chars). Vercel Cron sends it automatically. |
| `DATABASE_URL` | Policies, holds and the audit log live in Postgres (dev without it: policies/holds use files; audit purge/export need Postgres). |
