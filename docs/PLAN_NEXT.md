# Aura: requirements check and next plan (2026-12-22)

Checked against `docs/OVERHAUL_PLAN.md` (Apple Notes parity, desktop, workflow designer, AI/open-weight models,
phases 0 to 7) and `docs/research/market-research-2026-12.md` section 7 (Now / Next / Later). "Done" means in the code on
`main` with tests; nothing below has been checked signed in, in a browser.

## Done

| Area | Status |
|---|---|
| Phase 0 hardening | Server-verified identity, no demo user, Helmet, rate limits, CI, honest AI errors |
| Phase 1 sync | Per-note v2 sync, conflict copies, offline queue, Neon Postgres |
| Phase 2 notes parity | TipTap editor, checklists, backlinks, `[[links]]`/`![[embeds]]`, smart folders, note encryption, full-text search, importers (Markdown, Notion, Evernote, Apple Notes, Mem) |
| Phase 3 AI | Provider router, OpenAI-compatible adapter, retrieval, model catalog (`models/catalog.json`), Aura-Bench (`bench/`), Ask with citations |
| Phase 4 desktop | Tauri v2 scaffold, vault on disk, Quick Note (never compiled: no Rust toolchain here) |
| Phase 5 workflows | Flow executor, canvas, 8 templates, approval nodes, MCP tools, triggers (note, schedule, webhook), server sync |
| Phase 6 enterprise | Live collab server (not on Vercel), sharing, SSO, SCIM, DLP, AI policy and metering, audit log |
| Phase 7 capture | Sketch, scan pipeline, audio notes, PWA, bot-free meeting capture |
| Research "Now" | SSO, meeting capture, comments, MCP server + REST API, integrations, switch pages, trust page, billing, self-host |

## Gaps (verified in the code)

| # | Gap | Source | Tier |
|---|---|---|---|
| 1 | @mentions never reach the notifications sheet; comment highlights are not in the editor | Research 7.3 Now | Core |
| 2 | No approvals / "My tasks" inbox: pending workflow approvals only show inside Workflow Studio | Research 7.4 Next | Core |
| 3 | No Meetings hub, no calendar events, no `calendar.event_starting` trigger | Research 7.2, 7.4, integrations #1 | Core |
| 4 | No file attachments stored on the server; importers drop attachments; no PDF / Markdown export | Plan 2 parity | Core |
| 5 | No retention policies, legal hold or audit export; paid seats not enforced on invite | Research 7.1 Next | Secondary |
| 6 | No local model runtime detection (Ollama / LM Studio) or model manager UI for the catalog | Plan 4, 6.3 | Secondary |
| 7 | No graph view of linked notes | Plan 2 differentiator | Secondary |
| 8 | Workflows missing: doc review and approval, decision log, knowledge verification | Research 7.2 Next / Later | Secondary |
| 9 | Marketing: no use-case or sourced comparison pages | Research 7.4 Next | Secondary |
| 10 | ESLint reports 63 errors / 237 warnings | Quality | After the above |
| 11 | Desktop never compiled; live collab needs an always-on host | Infrastructure | Needs a Rust machine / host choice |

## Build plan

Six parallel tracks with separate file ownership; each ends with tests and a typecheck, then is mounted and committed to
`main` one at a time.

1. Inbox and approvals: gaps 1, 2, 8.
2. Meetings hub and calendar: gap 3.
3. Attachments and export: gap 4.
4. Governance: gap 5.
5. Local models and graph: gaps 6, 7.
6. Marketing: gap 9.

Gap 10 runs after these land (it touches every file). Gap 11 needs a machine with Rust and a decision on where live
collaboration is hosted.
