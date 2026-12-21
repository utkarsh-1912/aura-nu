# Aura market research, December 2026

Status: 2026-12-14. Research window 2026-12-13/14. Every external claim carries a URL that was
read (official page) or returned by search with the cited outlet. Where only third-party
aggregators were available, the claim is marked **unverified**. Market-size figures are vendor
**estimates** and conflict; they are directional only. Section 1 is verified from this repository.

Pages that could not be read by the fetcher (so their facts are NOT used): Confluence pricing,
Anytype pricing, Reflect pricing (404), Superhuman/Coda docs pricing, Bear FAQ.

---

## 0. Executive summary

**Market shape (Dec 2026).**
1. The category has split into three fights: (a) **all-in-one AI workspaces** (Notion, Confluence+Rovo,
   Microsoft Loop/Copilot, Google Workspace+Gemini/NotebookLM, Superhuman/Coda); (b) **AI meeting-capture
   apps moving up into team knowledge** (Granola, Tana, Otter, Fireflies); (c) **local-first / open-format
   tools** (Obsidian, Logseq, AFFiNE, Anytype, Capacities, Heptabase, Bear, Craft).
2. **Meetings are the new wedge.** Notion shipped a built-in Notetaker (2026-12-01) and lets meeting notes
   trigger Custom Agents; Granola raised $125M at $1.5B (Mar 2026) on meeting notes; Tana ships a free
   botless meeting agent; Google bundles Gemini meeting notes from Workspace Standard.
3. **Agents + MCP are now table stakes for paid tiers.** Notion (MCP connections to 150+ tools, Agent SDK,
   Skills), Granola (MCP + API), Slite (MCP + API on its cheapest plan), Tana (unlimited MCP on Pro),
   Heptabase (MCP & CLI), Evernote (MCP connection).
4. **AI is priced in credits, not flat.** Notion (credits per seat + add-on), Confluence Rovo (25/70/150
   credits by plan), Slite (credits, $10/100), Craft (AI sessions), Heptabase (credits), Tana (credits).
5. **Enterprise gate = SAML SSO + SCIM + audit log + residency + certifications.** Notion Enterprise has all
   of them; Granola, Tana and Slite gate SSO/SCIM/audit to top tiers. Aura has SCIM and an audit log but
   **no SAML/OIDC SSO, no certifications, no residency choice.**
6. **Local-first incumbents are weak on teams.** Obsidian shared vaults: max 20 users, same permissions for
   everyone, no live co-editing; Capacities has no team plans; Logseq DB/sync still beta; Anytype business
   self-hosting "coming soon". This is Aura's opening: *local-first and open format, but team-grade*.
7. **Consolidation/churn creates switchers now.** Mem shuts down 2027-01-15 (read-only from 2026-12-18);
   Evernote retired Personal/Professional plans; Coda folded into the Superhuman suite.

**Top recommendations (detail in section 7).**
Core (Now): SAML/OIDC SSO; meeting capture -> decisions -> tasks workflow with real transcription
(local Whisper-class or BYO provider); threaded comments + @mentions + notifications; inbound/outbound
webhooks + Slack/Teams + Google/Microsoft calendar connectors; publish Aura's own MCP server; Mem/Evernote/
Obsidian import + "switch from" pages.
Secondary (Next): database views (table/calendar) over properties; workspace AI Q&A with citations over
notes + connectors; transparent per-seat pricing + billing; trust centre page (SOC 2 roadmap, residency,
sub-processors).

---

## 1. Aura as built (verified from the repo, not from marketing copy)

Sources: `src/components/marketing/features.tsx`, `docs/architecture.md`, `docs/OVERHAUL_PLAN.md`,
`docs/mobile.md`, `src/features/*`, `src/flow/*`, `server/*`.

| Area | What exists | Evidence | Status / caveat |
|---|---|---|---|
| Local-first sync | Local store first, background sync with per-note revisions, tombstones, field-level merge, conflict copies | `features.tsx` "offline", `docs/architecture.md` System, `/api/v2/notes` changes feed | GA per marketing file |
| Editor | TipTap editor, slash commands, find/replace, image insert, Markdown preview, wikilink suggest | `src/features/editor/*` | |
| Linking/search | `[[wikilinks]]`, backlinks + unlinked mentions, rename updates links, typo-tolerant ranked search, smart folders | `src/features/indexes`, `panels/BacklinksPanel.tsx`, `search/`, `smartFolders/` | No graph view or semantic search verified |
| Views | Board view over notes | `src/features/board/BoardView.tsx` | Table/calendar database views are planned (OVERHAUL_PLAN §2), not found |
| Import/export | Notion .zip, Evernote .enex, Apple Notes, Markdown; export MD/HTML/JSON | `src/features/import`, `features.tsx` | No PDF/DOCX export claimed |
| AI | Provider router: OpenAI-compatible (vLLM, Ollama, LM Studio) and Gemini; workspace policy (cloud / self-hosted only / local only); metering; no fake fallback | `server/ai/router.ts`, `server/aiPolicy.ts`, `features.tsx` "ai" | |
| Workflows | Visual canvas; node types trigger, action, ai, agent, tool_call, branch, loop, approval, subflow, supervisor, critic, final; triggers note.created/updated/tagged, folder.changed, cron, interval; MCP client (stdio-style + HTTP); durable runs with budgets; templates incl. meeting notes -> action items | `src/flow/types.ts`, `src/features/flows/triggers.ts`, `src/flow/mcp*.ts`, `src/flow/templates.ts` | No inbound webhooks or third-party app connectors (Slack, Jira, calendar) found |
| Collaboration | Roles viewer/commenter/editor/owner with inheritance, signed expiring share links, Yjs live co-editing with presence | `src/features/sharing/*`, `server/collab/*`, `server/sharesRoutes.ts` | "Rolling out"; collab needs an always-on host. Threaded comments not found (commenter role only) |
| Admin/enterprise | Server-enforced org roles, departments, SCIM 2.0 with per-org tokens, audit log of admin actions, usage metering, DLP module | `server/orgAccess.ts`, `server/enterprise/scim*.ts`, `aura_audit_logs`, `src/core/dlp.ts` | Identity is Firebase Auth; **no SAML/OIDC SSO found** in `server/` or `src/` (grep for saml/oidc: no hits) |
| Security | Per-note password encryption (AES-GCM, PBKDF2-SHA256), key stays on device | `src/features/encryption`, `features.tsx` | No recovery by design; no compliance attestations claimed |
| Desktop | Vault as plain Markdown on disk, quick-capture window, local model runtime | `src/features/desktop/*`, `docs/desktop.md` | "In development" |
| Mobile/capture | PWA (manifest, service worker, share target), ink canvas, document scan pipeline, audio recorder | `docs/mobile.md`, `src/features/pwa`, `src/capture/*` | OCR and transcription adapters are **no-op** stubs; camera/ink/audio UNTESTED-IN-BROWSER |
| Billing | No payment provider; pricing page publishes no prices | `docs/architecture.md` Billing, `src/pages/marketing/PricingPage.tsx` | |
| Hosting | Vercel single function + Neon Postgres + separate collab host | `docs/architecture.md` | No data-residency choice found |

### Gaps visible from the codebase alone (no market data needed)
These are facts about Aura, useful regardless of what the competitor research finds:
1. No SAML/OIDC SSO (SCIM without SSO is unusual for enterprise buyers; to be confirmed against competitor plans).
2. Meeting capture is not usable end to end: transcription and OCR adapters are no-ops.
3. No inbound/outbound webhooks or connectors to Slack/Teams, Google/Microsoft calendar, Drive/OneDrive, Jira/Linear/GitHub, email.
4. No threaded comments, mentions or notifications pipeline verified (a `NotificationsSheet.tsx` exists in `board/`; scope unverified).
5. No database/table/calendar views over note properties (board only).
6. No semantic/AI search over the workspace verified (embedding model env var `AURA_EMBED_MODEL` exists; end-to-end Q&A not verified).
7. No billing, so no self-serve paid conversion.
8. Desktop and mobile not GA.


---

## 2. Competitor profiles

Prices are list prices per user (seat) per month unless stated; "annual" means billed yearly.

### 2.1 All-in-one AI workspaces

**Notion** - connected workspace + agents; SMB to enterprise.
- Pricing: Free $0, Plus $10, Business $20, Enterprise custom; "save up to 20% with yearly" [N1].
  Business includes 1,500 Standard + 500 Select AI credits/seat/month [N1].
- AI: Notion Agent, Custom Agents, Notetaker, Enterprise Search (beta), Workers (beta) on Enterprise [N1];
  Custom Agents triggered after meeting notes (2026-07-31), agent suggested edits (2026-08-28), admin model
  controls (2026-09-09), Notion 3.7 Skills library, sub-agents, Agent SDK beta (2026-09-15), Notion 3.8 MCP
  connections to 150+ tools, column permissions (2026-10-13), Auto model router + BYOK private alpha +
  new credit system (2026-10-19), Notion Notetaker with calendar sync (2026-12-01) [N2].
- AI connectors: Slack, Microsoft Teams, Google Drive, GitHub, Jira (beta), Linear, SharePoint/OneDrive,
  Outlook, Google Calendar, Gmail (beta); answers cite sources and respect source permissions; ingest can
  take up to 36 h [N5].
- Offline: offline view/edit/create on desktop and mobile since Notion 2.53 (2025-08-19), opt-in per page;
  same release shipped Notion MCP server, Mail on iOS, Calendar tasks [N4].
- Enterprise: SAML SSO, SCIM, audit log, DLP/SIEM connections, domain management, zero data retention with
  LLM providers [N1]; SOC 2, ISO 27001, ISO 27701/27018, ISMAP, BSI C5, HIPAA BAA (Enterprise), data
  residency (Enterprise; regions not named on page) [N3].
- Scale: revenue passed $500M (Sep 2025), $11B tender valuation Jan 2026, "100 million" users [M1];
  Sacra **estimate** $865M ARR (Jul 2026) [M2].

**Atlassian Confluence (+ Rovo)** - team wiki for Jira-centric orgs; mid-market/enterprise.
- Pricing: official page not readable; third-party figures conflict (Standard $5.42-$5.78) - **unverified** [C2][C3].
  Rovo credits included: 25/user/month Standard, 70 Premium, 150 Enterprise (search summary of [C1]).
- AI roadmap (snapshots, dates conflict by locale): natural-language automations from Rovo chat, "Remix with Rovo"
  (turn text/tables into charts, databases, slides), Confluence approvals Q1 2027, Rovo ISO 42001 Q4 2026 [C4][C5];
  BYOK encryption roadmap item [C6].

**Microsoft Loop / OneNote / Copilot** - bundled with Microsoft 365; enterprise default.
- Loop app available to any work/school account; since Feb 2026 anyone with access can create workspaces;
  Copilot features need a Copilot licence [MS1]. Copilot Notebooks can be created from Loop, OneNote or Chat;
  notebooks are private, only pages shareable [MS2]. Business Premium + Copilot bundle $32/user/month annual [MS3].
  Third-party: E3 $36->$39, E5 $57->$60 from 2026-07-01 - **unverified** with Microsoft [MS4].

**Google Workspace (Docs, Keep, Gemini, NotebookLM)** - bundled; SMB to enterprise.
- Pricing shown in INR to an India visitor: Base Rs 99, Starter Rs 270, Standard Rs 1,080, Enterprise contact sales.
  Gemini in Docs/Meet from Standard; Gemini meeting notes from Standard; "Enterprise data regions" only on
  Enterprise; NotebookLM basic on Base/Starter, expanded on Standard+ [G1].
- NotebookLM notebooks usable as sources in the Gemini app (Jan 2026) [G2]; "Ask NotebookLM" step in Workspace
  Studio (May 2026) [G3]; NotebookLM/NotebookLM Plus are Workspace core services [G4].

**Superhuman (Coda)** - Grammarly bought Superhuman (Jul 2025) and renamed itself Superhuman (Oct 2025); suite is
Superhuman Go, Grammarly, Coda, Superhuman Mail [SH1][SH2]. coda.io/pricing now redirects to
superhuman.com/plans/docs (observed 2026-12-14); prices not readable - **unverified**.

**Slite** - AI knowledge base for SMB teams.
- Basic $10 annual (AI Ask, doc verification, MCP + API); Pro $20 (Slite Agent, search across Slack/Jira/Drive/
  GitHub, agent workflows, 50 credits/seat, OpenID SSO); Enterprise custom (audit logs, SCIM, reader seats, SLA);
  SOC 2 Type II, HIPAA/BAA; credits top-up $10 per 100 [SL1].

**Evernote** (Bending Spoons) - legacy personal/pro notes.
- Plans Free/Starter/Advanced/Flexible/Unlimited; Free capped at 50 notes, 1 notebook, 1 device; AI Assistant,
  semantic search, AI Transcribe, MCP connection; SSO and activity logs listed without plan mapping [E1].
  Personal/Professional retired for Starter/Advanced [E2]. Third-party prices (Starter $99/yr, Advanced $249.99/yr)
  **unverified** [E3].

### 2.2 AI meeting capture moving into team knowledge

**Granola** - bot-free meeting notes; individuals -> teams -> enterprise.
- Basic $0 (30-day history, Slack, limited MCP); Business $14/user/month, billed monthly (unlimited history,
  pre-meeting briefs, follow-up emails, Notion/Zapier/HubSpot/Salesforce, API, MCP); Enterprise from $35 (SSO for
  50+ seats, SCIM, HIPAA workspaces, audit API, workspace retention policy); SOC 2 Type II on all plans; audio deleted
  after transcription [GR1].
- $125M Series C at $1.5B (Mar 2026), with Spaces team workspaces, APIs and MCP server [GR2][GR3]; Teams on
  Windows/Mac with Outlook calendar, no bot [GR4]; Recipes, Sign in with Microsoft and Attio/Zapier (Jan 2026) [GR5].

**Tana** - knowledge graph + meeting agent.
- Free (botless meeting agent for Zoom/Teams/Meet, 30-day history); Pro $15/member annual (unlimited MCP, up to 15
  members); Business from $30 (US/EU data residency and EU inference, admin controls for agents); Enterprise custom
  (SAML SSO, audit logs, SOC 2 Type 2). HIPAA expected Q1 2027 [T1].

**Otter / Fireflies** (third-party, Nov 2026): Otter Pro $8.33 annual, Business $19.99 annual; Fireflies Pro $10,
Business $19, Enterprise $39 annual [OF1][OF2][OF3] - treat as **unverified**.

**Mem** - winding down: no new paid subscriptions, read-only 2026-12-18, shutdown 2027-01-15 [ME1].

### 2.3 Local-first, open-format and personal-knowledge tools

**Obsidian** - local Markdown vault, plugins; prosumers, developers, privacy-minded teams.
- App free, including commercial use; optional commercial licence $50/user/year; Sync $4 annual / $5 monthly (E2E,
  version history, shared vaults); Publish $8 annual / $10 monthly per site [OB1].
- Teams: shared vaults max 20 users; each collaborator needs own Sync; all collaborators get owner-level permissions;
  no live co-editing [OB2]. No official SSO found.
- Bases (database/table views over Markdown properties) beta 2025-05-21, API + Maps 2025-10-01 [OB3][OB4]; CLI in Feb
  2026 line [OB5].

**Logseq** - open-source outliner. DB version still beta; DB + real-time sync opened to monthly Open Collective backers
2026-07-13 [LQ1]; Markdown round-trip and CLI queries in Apr-May 2026 DB changelog [LQ2]. Sync pricing unconfirmed.

**AFFiNE** - open-source, "local-first by design" docs + whiteboard. Free cloud (3 members); Pro $6.75; Team $10/seat;
self-hosted FOSS free; self-hosted Team $10/seat annual; AI add-on $8.9/month annual; Enterprise (100+ seats) with
source code for review and hybrid hosting; BlockSuite editor MIT; no SSO on pricing page [AF1].

**Anytype** - local-first, E2E. Official pricing not readable; business page says business self-hosting "coming soon"
[AT1]; third-party prices conflict - **unverified** [AT2].

**Capacities** - object-based PKM. Basic free; Pro $9.99 annual; Believer $12.49 annual; offline on all plans; AI connectors
for ChatGPT/Claude/Cursor; "designed for individuals", no team plans [CA1].

**Heptabase** - visual whiteboard research. Pro $8.99, Premium $17.99, Premium+ $53.99 (yearly saves 25%); MCP & CLI access;
AI credits 100/1,800/8,100 [HB1].

**Craft** - polished docs (Apple-first). INR prices shown: Plus Rs 493.8/month, Team Rs 300/member/month (min 3), Enterprise
custom with SSO & SCIM; offline on every plan; AI sessions metered [CR1].

**Apple Notes** - free, Apple-only. iOS/iPadOS/macOS 26: call recordings + transcripts into Notes (Apple Intelligence),
"Export as Markdown" (Markdown import disputed between sources) [AP1][AP2].

**Bear** - Apple-only Markdown notes; Pro reported at $2.99/month or $29.99/year by aggregators - **unverified** [BE1].
**Reflect** - reported ~$10/month with E2E encryption; official page 404 - **unverified** [RF1].

---

## 3. Feature matrix (verified cells only)

Legend: Y = verified yes; N = verified no / explicitly absent; P = partial/beta/limited; ? = not verified (do not read as no).

| Capability | Notion | Confluence | Obsidian | Granola | Tana | Slite | AFFiNE | Aura |
|---|---|---|---|---|---|---|---|---|
| Offline editing | Y opt-in per page [N4] | ? | Y (local vault) [OB1] | ? | ? | ? | Y local-first [AF1] | Y [§1] |
| Open on-disk format | N | N | Y Markdown [OB3] | N | N | N | P | P desktop vault in dev [§1] |
| E2E encryption | ? | ? | Y Sync [OB1] | ? | ? | ? | ? | P per-note password [§1] |
| Live co-editing | Y | Y | N [OB2] | ? | ? | ? | ? | P rolling out [§1] |
| Database/table views | Y | P roadmap "Remix" [C4] | Y Bases [OB3] | N | ? | N | ? | N (board only) [§1] |
| Meeting transcription | Y Notetaker [N2] | ? | N | Y [GR1] | Y [T1] | ? | ? | N (stub) [§1] |
| Workspace AI Q&A w/ citations | Y [N5] | Y Rovo [C1] | N (plugins) | Y [GR1] | Y [T1] | Y [SL1] | ? | ? [§1] |
| Agents / automations | Y Custom Agents [N1] | Y Rovo automations [C4] | P plugins | P Recipes [GR5] | Y agents [T1] | Y agent workflows [SL1] | ? | Y workflow designer + approvals [§1] |
| Approvals in workflows | P agent suggested edits [N2] | P roadmap Q1 2027 [C4] | N | N | ? | ? | ? | Y [§1] |
| Bring-your-own / local model | P BYOK alpha [N2] | ? | P plugins | P model selection [GR1] | ? | ? | ? | Y OpenAI-compatible, local-only policy [§1] |
| MCP | Y [N2][N4] | ? | ? | Y [GR1] | Y [T1] | Y [SL1] | ? | P MCP client in flows; no Aura MCP server [§1] |
| Public API | Y (Workers/SDK) [N2] | ? | P plugin API | Y [GR1] | ? | Y [SL1] | ? | P internal REST only [§1] |
| Third-party connectors (Slack, Drive, Jira...) | Y [N5] | ? | P plugins | Y [GR1] | ? | Y [SL1] | ? | N [§1] |
| SAML/OIDC SSO | Y Ent [N1] | ? | N | Y Ent 50+ [GR1] | Y Ent [T1] | Y OpenID Pro [SL1] | N on page [AF1] | **N** [§1] |
| SCIM | Y Ent [N1] | ? | N | Y Ent [GR1] | ? | Y Ent [SL1] | ? | Y [§1] |
| Audit log | Y [N1] | ? | N | Y audit API [GR1] | Y Ent [T1] | Y Ent [SL1] | ? | Y admin actions [§1] |
| Data residency | Y Ent [N3] | P roadmap [C4] | n/a local | ? | Y US/EU Business [T1] | ? | Y self-host [AF1] | N [§1] |
| SOC 2 / ISO 27001 | Y [N3] | ? | ? | Y SOC 2 [GR1] | Y Ent [T1] | Y SOC 2 [SL1] | ? | N [§1] |
| HIPAA / BAA | Y Ent [N3] | ? | ? | Y Ent [GR1] | Q1 2027 [T1] | Y [SL1] | ? | N [§1] |
| Self-hosting | N | ? (Data Center not checked) | n/a | N | N | N | Y [AF1] | P architecture allows (Node + Postgres) [§1] |

---

## 4. Segments, personas, size signals

**Size signals (all estimates; definitions differ, use directionally).**
- Note-taking app market: $11.02B (2025) -> $28.05B (2030), 20.5% CAGR per The Business Research Company [MK1];
  ~$797M (2025) -> $1,657M (2031), 13.0% per LP Information [MK2]. The ~14x gap is definitional.
- AI note-taking: +$821.0M growth 2024-2029, 21.3% CAGR (Technavio) [MK3].
- Company signals (stronger than market reports): Notion revenue >$500M (Sep 2025) [M1]; Granola $1.5B valuation
  (Mar 2026) with revenue up 250% in a quarter per Bloomberg as cited by SiliconANGLE [GR3].
- Adoption: 19% of US full-time professionals frequently use AI for meeting notes, 26% of hybrid workers [AD1];
  vendor-funded surveys claim ~75% [AD2]. Conflicting.

**Segments.**
| Segment | Buys on | Incumbent default | Aura fit |
|---|---|---|---|
| Prosumer / PKM individual | Speed, ownership, offline, price < $10 | Obsidian, Apple Notes, Bear, Capacities | Strong (local-first, open Markdown) but crowded and low ARPU |
| Small team (5-50) | Easy sharing, meetings -> tasks, integrations, flat price | Notion, Slite, Granola, Google Docs | Good if collaboration + Slack/calendar ship |
| Privacy-sensitive / regulated team (legal, health, public sector, EU) | Self-host, residency, local AI, audit, E2E | Confluence Data Center, self-hosted wikis, AFFiNE | **Best fit**: AI policy "local only", SCIM, audit already exist |
| Enterprise (1,000+) | SSO/SCIM, compliance, residency, admin, vendor stability | Notion Enterprise, Confluence, Microsoft 365, Google Workspace | Weak until SSO + certifications |

**Personas.** (1) Team lead/ops who runs recurring meetings and needs decisions -> owners -> follow-ups;
(2) IT/security admin who must approve AI use (wants SSO, SCIM, model policy, audit, retention);
(3) Engineer/PM who lives in Jira/Linear/GitHub and wants notes linked to issues; (4) Privacy-first individual
who wants local files and local models.

**Switching triggers observed in sources.** Vendor shutdown or plan changes (Mem shutdown [ME1]; Evernote plan
retirement [E2]); AI moved to credits/higher tiers (Notion credits [N1][N2], Rovo credits [C1]); privacy concerns
with meeting bots (bot-free capture is a selling point for Granola [GR4] and Tana [T1]; privacy as barrier [AD3]);
team limits of local-first tools (Obsidian 20-user shared vaults, no live co-editing [OB2]).

**What wins deals (synthesis, from the plan-gating pattern above).** SMB: free tier, meeting capture, Slack +
calendar, per-seat price at or under ~$15-20. Enterprise: SAML SSO + SCIM + audit + residency + SOC 2/ISO + HIPAA
option + AI data-retention controls + admin model controls (all gated to Enterprise by Notion [N1][N3], Granola [GR1],
Tana [T1], Slite [SL1]).

---

## 5. Pricing benchmarks (per seat per month, USD unless stated)

| Product | Free | Entry paid | Team / Business | Enterprise | AI model |
|---|---|---|---|---|---|
| Notion [N1] | Y | Plus $10 | Business $20 | Custom | Credits/seat + add-on |
| Slite [SL1] | trial | Basic $10 (annual) | Pro $20 | Custom | Credits, $10/100 |
| Granola [GR1] | Y | - | Business $14 | From $35 | Included |
| Tana [T1] | Y | Pro $15 (annual) | Business from $30 | Custom | Credits |
| AFFiNE [AF1] | Y | Pro $6.75 | Team $10 | Custom | AI add-on $8.9 |
| Obsidian [OB1] | App free | Sync $4 (annual) | Commercial licence $50/user/yr optional | - | None built in |
| Capacities [CA1] | Y | Pro $9.99 (annual) | none | none | Budget + add-on |
| Heptabase [HB1] | - | Pro $8.99 | - | - | Credits |
| Microsoft 365 [MS3] | - | - | Business Premium + Copilot $32 | E-suites (unverified) | Copilot licence |
| Confluence | Y | Standard ~$5.4-5.8 **unverified** [C2][C3] | Premium | Enterprise | Rovo credits [C1] |
| Otter / Fireflies | Y | ~$8-10 **unverified** | ~$19-20 **unverified** | $39 Fireflies **unverified** | Included/credits |

Benchmarks: team note/knowledge tools cluster at **$10-20/seat** for the business tier; meeting-first tools at
**$14-20**; enterprise floors where published start at **$30-39**. Aura currently publishes no prices [§1].

---

## 6. Gap analysis vs Aura

| Gap | Who has it | Impact | Segment lost |
|---|---|---|---|
| No SAML/OIDC SSO | Notion, Granola, Tana, Slite, Craft (Ent) | Blocks every enterprise security review | Enterprise, regulated |
| Meeting capture not working (transcription no-op) | Notion, Granola, Tana, Apple Notes, Otter, Fireflies | Misses the category's main acquisition wedge | SMB, enterprise |
| No connectors (Slack/Teams, calendar, Drive, Jira/Linear/GitHub) | Notion connectors [N5], Slite [SL1], Granola [GR1] | AI answers limited to Aura notes; workflows cannot act outside | SMB, enterprise |
| No Aura MCP server / public API | Notion, Granola, Slite, Tana, Heptabase, Evernote | Aura is invisible to ChatGPT/Claude/Cursor users | Prosumer, SMB dev teams |
| No threaded comments/mentions | Notion, Confluence (not verified here) | Collaboration feels incomplete | Teams |
| No table/calendar views | Notion, Obsidian Bases | Can't run lightweight trackers | Teams, prosumer |
| No certifications/trust centre, no residency | Notion, Granola, Tana, Slite | Procurement blocker | Enterprise, EU |
| No billing / prices | All | No self-serve revenue | SMB |
| Desktop/mobile not GA | Most | Local-first promise is unproven to users | Prosumer |

**Where Aura is already differentiated (verified in §1):** workflow designer with **approval steps** and durable runs
(Notion has agent suggested edits [N2]; Confluence approvals only on roadmap [C4]); **AI policy with local-only mode**
and OpenAI-compatible self-hosted models (Notion BYOK is a private alpha [N2]); **local-first + Markdown vault + live
collab + SCIM** in one product (Obsidian lacks live co-editing and team permissions [OB2]; AFFiNE lacks SSO on its pricing page [AF1]).

---

## 7. Prioritised roadmap

Effort: S (< 2 weeks), M (2-6 weeks), L (> 6 weeks), for a small team. "Core" = must do to compete; "Secondary" = strengthens position.

### 7.1 Features
| Pri | Item | Rationale | Effort | Wins |
|---|---|---|---|---|
| Now (core) | SAML 2.0 + OIDC SSO (Okta, Entra ID, Google), enforce-SSO toggle, JIT + SCIM tie-in | Every enterprise competitor gates on it; SCIM without SSO is incomplete | M | Enterprise |
| Now (core) | Real transcription: pluggable adapter (local Whisper-class model on desktop, BYO cloud STT), bot-free system-audio capture on desktop | Replace no-op stub; matches Granola/Tana bot-free capture | L | SMB, regulated |
| Now (core) | Threaded comments, @mentions, notifications inbox | Commenter role exists without comments | M | Teams |
| Now (core) | Aura MCP server (read/search/create notes, run flows) + public REST API with tokens | Category standard on paid tiers | M | Prosumer, SMB |
| Next (secondary) | Table + calendar views over note properties (frontmatter) | Notion databases / Obsidian Bases parity | L | Teams, prosumer |
| Next (secondary) | Workspace AI Q&A with citations over notes + connectors, permission-aware | Notion connectors, Slite Ask, Rovo | M | SMB |
| Next | Retention policies, legal hold, AI data-retention settings | Granola/Notion Enterprise features | M | Regulated |
| Later | Data residency (EU/US) + customer-managed keys | Notion residency, Tana EU, Atlassian BYOK roadmap | L | EU enterprise |
| Later | Self-host package (Docker/Helm) with licence | AFFiNE self-host; Aura's Node+Postgres stack suits it | M | Regulated |

### 7.2 Workflows (end-to-end jobs)
| Pri | Workflow | Steps | Effort |
|---|---|---|---|
| Now | Meeting -> decisions -> tasks -> follow-up | Calendar event creates note from template -> capture/transcribe -> AI extracts decisions, owners, due dates -> **approval node** -> push tasks to Jira/Linear/Asana -> post summary to Slack/Teams -> reminder on due date | M (template exists; needs connectors + STT) |
| Now | Import & switch | Mem / Evernote / Notion / Obsidian vault import -> map tags/folders -> link check report | S-M |
| Next | Weekly status digest | Cron -> gather notes tagged project -> AI summary -> approval -> email/Slack | S |
| Next | Doc review & approval | Request review -> assigned approvers -> comment threads -> approved version locked -> audit event | M |
| Next | Incident/decision log | Slack message action -> new note -> linked issue -> postmortem template | M |
| Later | Knowledge verification | Owner + review date on page -> reminder -> AI flags stale facts (Slite has doc verification [SL1]) | M |

### 7.3 Components (UI building blocks)
Now: CommentThread + MentionPicker; NotificationsInbox; MeetingRecorder bar (record/pause/consent banner) and
TranscriptView with speaker labels; ActionItemsExtractor card (owner/due/confirm); ConnectorCard + OAuth connect
dialog; SSO settings panel (metadata upload, test login, enforce toggle); API token manager.
Next: PropertyEditor + TableView + CalendarView; CitationChip for AI answers; ApprovalInbox; RetentionPolicy editor.
Later: Residency selector; key-management panel; usage/billing meter.

### 7.4 Pages
App (Now): Meetings hub (upcoming from calendar, recent notes, open action items); Integrations directory; Admin > SSO;
Developer settings (API tokens, MCP, webhooks). App (Next): My tasks / approvals inbox; Billing & plans.
Marketing (Now): "Switch from Mem" (time-bound to 2027-01-15), "Switch from Evernote/Obsidian/Notion" pages; Integrations page;
Trust centre (security controls, sub-processors, AI data handling, certification roadmap stated honestly).
Marketing (Next): Pricing with real numbers (benchmark $10-20 business tier); Use-case pages (meetings, regulated teams, engineering);
comparison pages that cite sources.

---

## 8. Integration priorities (ranked by demand evidence)

| Rank | Integration | How competitors integrate | Aura approach | Effort |
|---|---|---|---|---|
| 1 | Calendar: Google Calendar, Outlook/Microsoft 365 | Notion Notetaker calendar sync [N2]; Granola Outlook calendar [GR4]; Google Calendar AI connector [N5] | Read events -> meeting notes + flow trigger `calendar.event_starting` | M |
| 2 | Slack + Microsoft Teams | Notion AI connectors [N5]; Granola Slack on all plans [GR1]; Granola Teams [GR4] | Post summaries, message action -> note, link unfurl, search connector | M |
| 3 | MCP server + public API | Notion MCP [N4], Granola [GR1], Slite [SL1], Tana [T1], Heptabase [HB1] | Expose notes/search/flows; reuse existing MCP client code | M |
| 4 | Webhooks (in/out) + Zapier/Make/n8n | Granola Zapier [GR1][GR5] | Signed outbound webhooks on note/flow events; inbound webhook trigger node; then Zapier app | S-M |
| 5 | SSO providers (Okta, Entra ID, Google) | Notion/Granola/Tana Enterprise; Slite OpenID [SL1] | SAML + OIDC | M |
| 6 | Jira, Linear, GitHub | Notion connectors (Jira beta, Linear, GitHub) [N5]; Slite search across Jira/GitHub [SL1] | Create/link issues from action items; backlink issue status | M |
| 7 | Google Drive, OneDrive/SharePoint | Notion connectors [N5]; Slite Drive [SL1] | Attach/link files; search connector | M |
| 8 | Email (Gmail/Outlook) | Granola follow-up emails [GR1]; Notion Gmail connector beta [N5] | Send follow-up from flow; email-to-note address | S-M |
| 9 | CRM (HubSpot, Salesforce, Attio) | Granola [GR1][GR5] | Later; only if sales-team segment chosen | M |

---

## 9. Risks

1. **Bundling pressure:** Microsoft and Google include notes + AI meeting notes in suites customers already pay for [MS1][G1]. Mitigation: target segments the suites under-serve (local-first, self-host, local AI, cross-platform).
2. **Notion's pace:** ~10 dated AI launches Jul-Dec 2026 alone [N2]. Feature-for-feature parity is not winnable; differentiate on ownership/privacy/approvals.
3. **Meeting-recording legal exposure:** consent laws vary, and coverage of iOS 26 reports that call recording warns both parties (one source in the [AP1]-[AP3] set; not verified on apple.com). Ship consent banners and retention controls with the recorder.
4. **Trust gap:** no certifications; SOC 2 takes months. Publish an honest trust page and roadmap early.
5. **Local-first + collab complexity:** collab needs an always-on host [§1]; E2E and server-side AI/search conflict. Make the trade-offs explicit per workspace policy.
6. **Data quality of this report:** several prices are third-party (marked unverified) and market sizes conflict by >10x. Re-check before using in pricing decisions or investor material.

---

## 10. Sources (read or returned by search, 2026-12-13/14)

Notion: [N1] https://www.notion.com/pricing · [N2] https://www.notion.com/releases · [N3] https://www.notion.com/security · [N4] https://www.notion.com/releases/2025-08-19 , https://9to5mac.com/2025/08/20/notion-offline-mode/ · [N5] https://www.notion.com/help/guides/use-ai-connectors-to-access-more-of-your-teams-knowledge , https://www.notion.com/help/category/notion-ai-connectors · [M1] https://aimagazine.com/news/notion-ai-agents-for-a-workspace-used-by-100-million-people , https://fortune.com/2026/06/12/it-isnt-our-goal-for-design-to-be-distinctive-says-notion-design-head-randy-hunt-on-prioritizing-quality-over-novelty-when-building-ai-apps/ · [M2] https://sacra.com/research/notion-at-865m-year-growing-82-yoy/

Atlassian: [C1] https://www.atlassian.com/software/rovo/pricing · [C2] https://www.lilachbullock.com/confluence-pricing/ · [C3] https://www.capterra.com/p/136446/Confluence/pricing/ · [C4] https://www.atlassian.com/roadmap/cloud · [C5] https://community.atlassian.com/forums/Customer-Success/Feature-Focus-2026-Vol-6-May-Post-Team-26/ba-p/3235384 · [C6] https://www.atlassian.com/roadmap/cloud/byok-encryption

Microsoft: [MS1] https://support.microsoft.com/office/loop-access-via-microsoft-365-subscriptions-92915461-4b14-49a4-9cd4-d1c259292afa · [MS2] https://support.microsoft.com/en-US/Microsoft-365-Copilot/compare-microsoft-loop-copilot-pages-and-copilot-notebooks · [MS3] https://www.microsoft.com/en-us/copilot/pricing/business · [MS4] https://redresscompliance.com/microsoft-loop-licensing-what-is-included.html

Google: [G1] https://workspace.google.com/pricing · [G2] https://workspaceupdates.googleblog.com/2026/01/take-notebooks-further-notebooklm-gemini.html · [G3] https://workspaceupdates.googleblog.com/2026/05/notebooklm-in-workspace-studio.html · [G4] https://workspaceupdates.googleblog.com/2025/02/notebooklm-and-notebooklm-plus-now-workspace-core-service.html

Superhuman/Coda: [SH1] https://techcrunch.com/2025/10/29/grammarly-rebrands-to-superhuman-launches-a-new-ai-assistant/ · [SH2] https://techcrunch.com/2025/07/01/grammarly-acquires-ai-email-client-superhuman/

Slite: [SL1] https://slite.com/pricing · Evernote: [E1] https://evernote.com/compare-plans · [E2] https://help.evernote.com/hc/en-us/articles/46317642175763 · [E3] https://www.eesel.ai/blog/evernote-pricing

Granola: [GR1] https://www.granola.ai/pricing · [GR2] https://techcrunch.com/2026/03/25/granola-raises-125m-hits-1-5b-valuation-as-it-expands-from-meeting-notetaker-to-enterprise-ai-app/ · [GR3] https://siliconangle.com/2026/03/25/granola-raises-125m-1-5b-valuation-ai-note-taking-app/ · [GR4] https://www.granola.ai/integrations/microsoft-teams · [GR5] https://granola.ai/updates

Tana: [T1] https://tana.inc/pricing · Otter/Fireflies: [OF1] https://tldv.io/blog/otter-pricing/ · [OF2] https://guide.fireflies.ai/articles/3734844560-learn-about-the-fi · [OF3] https://dupple.com/learn/fireflies-ai-pricing · Mem: [ME1] https://get.mem.ai/pricing

Obsidian: [OB1] https://obsidian.md/pricing · [OB2] https://obsidian.md/help/sync/collaborate , https://obsidian.md/help/teams/sync · [OB3] https://obsidian.md/changelog/2025-05-21-desktop-v1.9.0 · [OB4] https://obsidian.md/changelog/2025-10-01-desktop-v1.10.0/ · [OB5] https://obsidian.md/changelog/2026-02-27-desktop-v1.12.4/

Logseq: [LQ1] https://opencollective.com/logseq/updates · [LQ2] https://discuss.logseq.com/t/logseq-db-changelog/30013/37 · AFFiNE: [AF1] https://affine.pro/pricing · Anytype: [AT1] https://business.anytype.io/ · [AT2] https://doc.anytype.io/anytype/resources/memberships · Capacities: [CA1] https://capacities.io/pricing · Heptabase: [HB1] https://heptabase.com/pricing · Craft: [CR1] https://www.craft.do/pricing

Apple: [AP1] https://9to5mac.com/2025/06/12/heres-everything-new-for-apple-notes-in-ios-26/ · [AP2] https://appleinsider.com/articles/25/06/11/markdown-and-menu-bars-how-apple-notes-on-ipados-26-has-matured · [AP3] https://www.macrumors.com/guide/ios-26-notes-app-reminders-app/ · Bear: [BE1] https://costbench.com/changelog/bear-price-increase-2026-02/ · Reflect: [RF1] https://makerstack.co/reviews/reflect-review/

Market/adoption: [MK1] https://thebusinessresearchcompany.com/report/note-taking-app-global-market-report · [MK2] https://marketresearch.com/LP-Information-Inc-v4134/Global-Note-App-Growth-Status-39430974 · [MK3] https://www.technavio.com/report/ai-note-taking-market-industry-analysis · [AD1] https://tech.co/news/third-workers-skipped-meeting-ai · [AD2] https://laxis.com/blog/state-of-meeting-note-taking-2026 · [AD3] https://mspoweruser.com/ai-meeting-notetakers-privacy/

[§1] = this repository, section 1.

---

## Appendix A. Research log (verified notes as captured, kept for traceability)
- Notion pricing (read 2026-12-14, https://www.notion.com/pricing): Free $0; Plus $10; Business $20; Enterprise custom (monthly per seat; "save up to 20% with yearly"). Business: 1,500 Standard + 500 Select AI credits/seat/month. Enterprise: Notion Agent, Custom Agents, Notetaker, Enterprise Search (beta), Workers (beta), SAML SSO, SCIM, audit log, DLP/SIEM connections, domain management, zero data retention with LLM providers.
- Notion releases (https://www.notion.com/releases): 2026-07-31 meeting notes trigger Custom Agents; 2026-08-28 agents suggest edits for approval; 2026-09-09 admin model controls; 2026-09-15 Notion 3.7 Skills library, sub-agents, Agent SDK beta, iOS Agents app; 2026-10-13 Notion 3.8 MCP connections to 150+ tools, Skills API, column permissions; 2026-10-19 Auto model router, BYOK (private alpha, Enterprise), new credit system; 2026-12-01 Notion Notetaker syncing with calendar.
- Obsidian (https://obsidian.md/pricing): app free incl. commercial use (commercial license optional, $50/user/year); Sync $4/user/mo annual ($5 monthly) with E2E encryption, version history, shared vaults; Publish $8/site/mo annual ($10 monthly); Catalyst $25 one-time.
- Granola (https://www.granola.ai/pricing): Basic $0 (30-day history, Slack, limited MCP); Business $14/user/mo (unlimited history, pre-meeting briefs, follow-up emails, Notion/Zapier/HubSpot/Salesforce, API, MCP); Enterprise from $35 (SSO for 50+ seats, SCIM, HIPAA workspaces, audit API, workspace retention policy). SOC 2 Type II all plans; audio deleted after transcription.
- Evernote (https://evernote.com/compare-plans): plans Free/Starter/Advanced/Flexible/Unlimited; page showed no prices in fetch. Free: 50 notes, 1 notebook, 1 device. AI: AI Assistant, Semantic Search, AI Transcribe, AI Edit, MCP connection. Team: admin, activity logs, SSO (plan mapping not shown).
- Craft (https://www.craft.do/pricing, INR shown to an India visitor): Plus Rs 493.8/mo; Team Rs 300/member/mo (min 3); Enterprise custom with SSO & SCIM. Offline on every plan. AI sessions metered per plan.
- Confluence pricing page did not render for the fetcher (https://www.atlassian.com/software/confluence/pricing): unverified.
- Coda now redirects to Superhuman Docs (coda.io/pricing -> https://superhuman.com/plans/docs, HTTP 307 observed 2026-12-14); page content did not render, so prices unverified.
- Slite (https://slite.com/pricing): Basic $10/user/mo yearly (AI Ask, doc verification, MCP + API); Pro $20 (Slite Agent, search across Slack/Jira/Drive/GitHub, agent workflows, 50 credits/seat, OpenID SSO); Enterprise custom (reader seats, audit logs, SCIM, SLA). SOC 2 Type II; HIPAA with BAA. Credits top-up $10 per 100.
- AFFiNE (https://affine.pro/pricing): Free cloud (3 members); Pro $6.75/mo; Team $10/seat/mo; Self-hosted FOSS free; Self-hosted Team $10/seat/mo annual; AI add-on $8.9/mo annual; Enterprise custom (100+ seats, source code for review, hybrid). "Local-first by design"; BlockSuite editor MIT; 70K+ GitHub stars claimed. No SSO mentioned on the page.
- Anytype pricing page did not render for the fetcher (https://anytype.io/pricing): unverified.
- Tana (https://tana.inc/pricing): Free (botless meeting agent for Zoom/Teams/Meet, 30-day history); Pro $15/member/mo yearly (unlimited MCP, up to 15 members); Business from $30 (US/EU data residency + EU inference, admin controls for agents); Enterprise custom (SAML SSO, audit logs, SOC 2 Type 2). HIPAA expected Q1 2027.
- Capacities (https://capacities.io/pricing): Basic free; Pro $9.99/mo annual ($11.99 monthly); Believer $12.49/mo annual; offline on all plans; "designed for individuals", no team plans; AI chat connectors for ChatGPT/Claude/Cursor.
- Heptabase (https://heptabase.com/pricing): Pro $8.99/mo; Premium $17.99; Premium+ $53.99 (yearly saves 25%); MCP & CLI access; AI credits 100/1,800/8,100.
- Mem (https://get.mem.ai/pricing, read 2026-12-14): "Mem is winding down"; no new paid subscriptions; notes read-only 2026-12-18; shutdown 2027-01-15. Displaced users are a near-term import opportunity.
- Reflect: official pricing page 404 to fetcher; third-party sources say ~$10/mo with E2E ("zero-knowledge") encryption but conflict on monthly vs annual (https://makerstack.co/reviews/reflect-review/, https://toolradar.com/tools/reflect/pricing). Unverified.
- Bear: official FAQ https://bear.app/faq/features-and-price-of-bear-pro/ (not read in full); aggregators list Pro $2.99/mo or $29.99/yr (https://costbench.com/changelog/bear-price-increase-2026-02/). Treat as unverified. Education discount 30% first year (https://blog.bear.app/2025/11/bears-educational-discount-program/).
- Google Workspace (https://workspace.google.com/pricing, INR shown): Base Rs 99, Starter Rs 270, Standard Rs 1,080 list, Enterprise contact sales. Gemini in Docs/Meet etc from Standard; Gemini meeting notes from Standard; "Enterprise data regions" Enterprise only; NotebookLM ("Gemini Notebook") basic on Base/Starter, expanded on Standard+.
- Confluence: Atlassian page not rendered; search summary (https://www.atlassian.com/software/rovo/pricing) says Rovo credits included: 25/user/mo Standard, 70 Premium, 150 Enterprise. Per-seat prices conflict across third parties ($5.78 vs $5.42 Standard) (https://www.lilachbullock.com/confluence-pricing/, https://www.capterra.com/p/136446/Confluence/pricing/). Unverified.
- Granola funding: $125M Series C at $1.5B valuation, March 2026, led by Index; launched Spaces team workspaces, APIs and updated MCP server (https://techcrunch.com/2026/03/25/granola-raises-125m-hits-1-5b-valuation-as-it-expands-from-meeting-notetaker-to-enterprise-ai-app/, https://siliconangle.com/2026/03/25/granola-raises-125m-1-5b-valuation-ai-note-taking-app/). Prior: $43M Series B May 2025 at $250M (same SiliconANGLE piece).
- Microsoft Loop/OneNote/Copilot: Loop app available to any work/school (Entra) account; since Feb 2026 anyone with Loop access meeting storage requirements can create workspaces; Copilot features need a Copilot license (https://support.microsoft.com/office/loop-access-via-microsoft-365-subscriptions-92915461-4b14-49a4-9cd4-d1c259292afa). Copilot Notebooks can be created from Loop, OneNote or Chat; only pages are shareable, notebooks private (https://support.microsoft.com/en-US/Microsoft-365-Copilot/compare-microsoft-loop-copilot-pages-and-copilot-notebooks). Microsoft 365 Business Premium + Copilot bundle $32/user/mo yearly (https://www.microsoft.com/en-us/copilot/pricing/business). Third-party: E3 $36->$39, E5 $57->$60 from 2026-07-01 (https://redresscompliance.com/microsoft-loop-licensing-what-is-included.html), unverified with Microsoft.
- Apple Notes (iOS/iPadOS/macOS 26, 2025): call recordings + transcripts saved into Notes (Apple Intelligence), Export as Markdown (import disputed across sources) (https://9to5mac.com/2025/06/12/heres-everything-new-for-apple-notes-in-ios-26/, https://appleinsider.com/articles/25/06/11/markdown-and-menu-bars-how-apple-notes-on-ipados-26-has-matured, https://www.macrumors.com/guide/ios-26-notes-app-reminders-app/). Free with Apple devices; Apple-only platforms.
- Anytype: official pricing not rendered; business page says self-hosting for business "coming soon" (https://business.anytype.io/); third-party prices conflict (Plus $4-5, Pro $8-10; business ~EUR 20/editor) (https://doc.anytype.io/anytype/resources/memberships). Unverified.
- Logseq: DB version still beta; DB beta + RTC sync opened to active monthly Open Collective backers 2026-07-13 (https://opencollective.com/logseq/updates); DB changelog Apr-May 2026: Markdown round-trip, CLI queries, rebuilt graph view (https://discuss.logseq.com/t/logseq-db-changelog/30013/37). Pricing for sync unconfirmed.
- Notion scale: revenue passed $500M (Sep 2025); Jan 2026 employee tender at $11B valuation; "100 million" users; 62% of Fortune 100 (https://aimagazine.com/news/notion-ai-agents-for-a-workspace-used-by-100-million-people, https://fortune.com/2026/06/12/it-isnt-our-goal-for-design-to-be-distinctive-says-notion-design-head-randy-hunt-on-prioritizing-quality-over-novelty-when-building-ai-apps/). Sacra ESTIMATE $865M ARR July 2026 (https://sacra.com/research/notion-at-865m-year-growing-82-yoy/). Notion credits $10 per 1,000 add-on from May 2026 (per search summary of the same sources; not checked on notion.com).
- Market size ESTIMATES conflict widely: The Business Research Company $11.02B (2025) -> $28.05B (2030), 20.5% CAGR (https://thebusinessresearchcompany.com/report/note-taking-app-global-market-report); LP Information ~$797M (2025) -> $1,657M (2031), 13.0% (https://marketresearch.com/LP-Information-Inc-v4134/Global-Note-App-Growth-Status-39430974); Technavio AI note-taking +$821.0M 2024-2029, 21.3% CAGR (https://www.technavio.com/report/ai-note-taking-market-industry-analysis). Definitions differ; use as directional only.
- Meeting tools (third-party, Nov 2026): Otter Pro $8.33/user/mo annual, Business $19.99 annual ($30 monthly) (https://tldv.io/blog/otter-pricing/, https://www.claap.io/blog/otter-pricing); Fireflies Pro $10, Business $19, Enterprise $39 annual (https://guide.fireflies.ai/articles/3734844560-learn-about-the-fi, https://dupple.com/learn/fireflies-ai-pricing).
- Obsidian Bases: table views over Markdown properties, beta in v1.9.0 2025-05-21 (https://obsidian.md/changelog/2025-05-21-desktop-v1.9.0); Bases API + Maps v1.10.0 2025-10-01 (https://obsidian.md/changelog/2025-10-01-desktop-v1.10.0/); CLI in the Feb 2026 line (https://obsidian.md/changelog/2026-02-27-desktop-v1.12.4/). No official user count found.
- Notion security (https://www.notion.com/security): SOC 2, ISO 27001, ISMAP, BSI C5; ISO 27701/27018 attested; HIPAA BAA for Enterprise; data residency for Enterprise (regions not named on page); AES-256 at rest; SAML SSO + SCIM on Enterprise; audit log with DLP/SIEM integration.
- Notion offline mode, Notion 2.53, 2025-08-19: offline view/edit/create on desktop & mobile, per-page opt-in; auto-download recent/favourites on paid plans; same release: Notion Mail iOS, Calendar tasks, Notion MCP server (https://www.notion.com/releases/2025-08-19, https://9to5mac.com/2025/08/20/notion-offline-mode/).
- Obsidian teams: shared vaults capped at 20 users, each collaborator needs own Sync subscription, all collaborators get owner-equivalent permissions (only owner invites), no live co-editing (https://obsidian.md/help/sync/collaborate, https://obsidian.md/help/teams/sync). No official SSO found.
- Evernote: Personal/Professional retired, replaced by Starter/Advanced (https://help.evernote.com/hc/en-us/articles/46317642175763); third-party prices Starter $99/yr, Advanced $249.99/yr (https://www.eesel.ai/blog/evernote-pricing) - unverified; Teams plan status conflicting.
- Coda/Superhuman: Grammarly acquired Superhuman (Jul 2025) and renamed the company Superhuman (Oct 2025); suite = Superhuman Go assistant, Grammarly, Coda, Superhuman Mail (https://techcrunch.com/2025/10/29/grammarly-rebrands-to-superhuman-launches-a-new-ai-assistant/, https://techcrunch.com/2025/07/01/grammarly-acquires-ai-email-client-superhuman/). coda.io/pricing now 307-redirects to superhuman.com/plans/docs (observed); no source read confirms a "Superhuman Docs" rename.
- Confluence/Rovo roadmap (snapshots; dates conflict between locales): Rovo natural-language automations in Confluence, "Remix with Rovo" (text/table -> charts, databases, slides), Confluence approvals Q1 2027, Rovo ISO 42001 Q4 2026 (https://www.atlassian.com/roadmap/cloud, https://community.atlassian.com/forums/Customer-Success/Feature-Focus-2026-Vol-6-May-Post-Team-26/ba-p/3235384). BYOK encryption roadmap item (https://www.atlassian.com/roadmap/cloud/byok-encryption).
- Granola features: bot-free capture from device audio, Teams on Windows/Mac with Outlook calendar (https://www.granola.ai/integrations/microsoft-teams); Recipes (saved prompts), Spaces, APIs, Sign in with Microsoft Jan 2026, Attio + Zapier Jan 2026 (https://granola.ai/updates).
- AI meeting-notes adoption (directional, survey-based): 19% of 1,000 US full-time professionals frequently use AI for meeting notes, 26% of hybrid workers (https://tech.co/news/third-workers-skipped-meeting-ai); vendor-funded surveys claim ~75% (Fellow/Laxis, https://laxis.com/blog/state-of-meeting-note-taking-2026). Conflicting; privacy is a commonly cited barrier (https://mspoweruser.com/ai-meeting-notetakers-privacy/).
