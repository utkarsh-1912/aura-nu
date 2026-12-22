# Aura security overview

Status: 2026-12-22. This document describes the controls in the code today and states their limits. Every statement
maps to source files in this repository (listed in brackets). Where something is not built or not certified, it says so.

## 1. Architecture and data flow

```
Browser (React app)
  ├─ Firebase Authentication (Google) ── sign-in; issues an ID token                [src/firebase.ts, firebase/auth only]
  ├─ local store (IndexedDB / localStorage) ── offline-first copy of the user's notes
  └─ HTTPS /api/* with "Authorization: Bearer <Firebase ID token>"
        │
        ▼
Aura server (Express, server/app.ts) ── one Vercel function, or a long-lived Node host / Docker container
  ├─ verifies the ID token (RS256, Google's published keys, issuer + audience)      [server/auth.ts]
  ├─ Postgres (Neon in the hosted setup; any Postgres 14+ when self-hosted)          [server/pg.ts, server/persist.ts]
  ├─ optional: AI provider the operator configured (Gemini and/or OpenAI-compatible) [server/ai, server/ask]
  ├─ optional: integrations a user connected (Slack, GitHub, Notion, ...)            [server/integrations]
  ├─ optional: Stripe, when online billing is enabled                                [server/billing]
  └─ optional: Sentry error reporting, when SENTRY_DSN is set                        [server/observability.ts]
Realtime collaboration: WebSocket host on a long-lived Node process (not on Vercel)  [server/collab]
```

What is stored where (production):

| Data | Location |
|---|---|
| Notes, folders (per-note revisions and tombstones) | Postgres |
| Organisations, members, departments, audit log | Postgres (`aura_docs` collections) |
| Sharing grants, SCIM directory and tokens, AI policy, usage metering, SSO configs | Postgres (`aura_docs`) |
| Integration credentials | Postgres, sealed with AES-256-GCM using `INTEGRATIONS_ENCRYPTION_KEY` |
| Collaboration document updates (Yjs log) | Postgres (`aura_collab_updates`) |
| Billing mirror (Stripe customer/subscription id, plan, seats, status) | Postgres (`billing_*` collections) |
| Account identity (email, sign-in providers, password hashes if password sign-in is used) | Firebase Authentication |
| Offline copy of the signed-in user's notes | The user's browser |

Connections to Postgres use TLS unless the URL is local or says `sslmode=disable` [server/pg.ts].

## 2. Subprocessors and external services

Only the first two are always used by a hosted deployment. The rest are used only when the operator or a user turns
them on. A self-hosted deployment replaces Neon and Vercel with its own infrastructure.

| Service | Used when | Data it receives |
|---|---|---|
| Google Firebase Authentication | Always | Email, display name, sign-in events; SAML/OIDC assertions when SSO is configured (Identity Platform) |
| Neon (Postgres) | Hosted setup (`DATABASE_URL`) | All stored application data listed above |
| Vercel | Hosted setup on Vercel | Every HTTP request and response in transit; request logs |
| Google Gemini API | `GEMINI_API_KEY` set and AI policy allows cloud | Prompt text, including note content the user sends to AI |
| OpenAI-compatible endpoint | `AURA_LLM_BASE_URL` set | Prompt text and, for Ask, note passages and embeddings input. Can be a self-hosted server (vLLM, Ollama, ...) |
| Sentry | `SENTRY_DSN` / `VITE_SENTRY_DSN` set | Error reports (stack traces, request metadata) |
| Stripe | `STRIPE_SECRET_KEY` set | Organisation id, billing admin email, plan and seat count. Card details are entered on Stripe's pages and never reach Aura |
| Slack, Microsoft Teams, Discord, Resend, an SMTP server, GitHub, Linear, Jira, Notion, Google Drive, Google Calendar, Microsoft 365, outgoing webhooks (incl. Zapier, Make, n8n) | A user connects the integration and runs an action | The note, message or event that action sends |

Fonts are bundled with the app; no third-party font or analytics scripts are loaded.

## 3. Data residency

- **Hosted setup:** data at rest lives in the region of the Neon project behind `DATABASE_URL`. Neon lets you choose the
  region when you create the project. Firebase Authentication data is stored by Google according to the Firebase project's
  settings. Vercel function region is set in the Vercel project. Aura has no in-app region selector.
- **Self-host:** run the Docker image and Postgres in the region (or on the premises) you choose; see `docs/self-host.md`.
  Firebase Authentication remains an external dependency even when self-hosting.
- **AI:** set the organisation's AI policy to `self-host-only` or `local-only` to keep note text away from cloud models.
- Any optional service in section 2 that you enable processes data in its own regions.

## 4. Identity and access

- Every `/api` request needs a Firebase ID token; the server verifies signature, issuer and audience. In production,
  identity is never taken from a client header [server/auth.ts].
- Organisation roles (owner, admin, billing admin, department lead, member) are enforced on the server for every
  organisation route; non-members get 404 so ids cannot be probed [server/orgAccess.ts].
- Per-note grants (viewer, commenter, editor, owner) with optional expiry; signed share links expire within 90 days
  [server/grantStore.ts, server/sharesRoutes.ts].
- Enterprise SSO (SAML/OIDC via Firebase Identity Platform) with DNS-verified domains and optional enforcement; SCIM 2.0
  provisioning with per-org bearer tokens [server/sso.ts, server/enterprise/scim.ts].

## 5. Data protection

- Optional per-note encryption on the device: AES-256-GCM, key from PBKDF2-SHA256 (600,000 iterations). Only ciphertext
  is synced. No recovery if the password is lost. Title, folder, tags and dates stay visible [src/core/vaultCrypto.ts].
- Integration secrets sealed with AES-256-GCM; key rotation supported [server/integrations/crypto.ts].
- Notes export as Markdown, HTML or JSON.

## 6. AI controls

- AI is optional. Per-organisation policy: `cloud-allowed`, `self-host-only`, `local-only` [server/aiPolicy.ts].
- Encrypted notes are never indexed on the server and are only processed by a local model.
- Note text given to a model is delimited as untrusted data; likely prompt-injection text is flagged. This reduces the
  risk; it does not remove it.
- AI actions are metered and the monthly plan limit is enforced on the server [server/enterprise/metering.ts].

## 7. Billing

- Stripe Checkout and the Stripe customer portal; Aura never handles card numbers [server/billing].
- Webhooks are verified with the Stripe-Signature HMAC over the raw body, with a 5-minute replay window; each event id
  is processed once.
- Without `STRIPE_SECRET_KEY`, billing routes return 503 and no payment data leaves the deployment.

## 8. Operations

- Rate limits: 300 requests/min for the API, 30 for AI, 600 for SCIM. Counters are per instance (abuse damping, not a
  guarantee) [server/httpPerf.ts].
- Standard security headers (helmet), per-route body size limits, request ids, structured JSON logs.
- Audit log of AI policy changes, SCIM token and provisioning events, viewable by org owners and admins.

## 9. What we do not claim

- No SOC 2, ISO 27001, HIPAA or other certification or attestation.
- No published third-party penetration test.
- No uptime commitment or SLA.
- No in-app data-residency selector, and no customer-managed encryption keys.
- No audit log export yet; member invites and role changes are not audited yet.
- No bug bounty programme.
- No end-to-end encryption for notes that are not individually encrypted: the server can read them.

## 10. Reporting a vulnerability

Use the contact address configured for the deployment (`VITE_CONTACT_EMAIL`) or the contact form at `/contact?topic=security`.
Please keep exploit details private until we reply.
