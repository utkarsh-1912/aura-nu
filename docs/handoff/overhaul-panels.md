# Overhaul: Dashboard, AI panel, Settings (handoff, append-only)

## Lead must wire (src/pages/WorkspacePage.tsx, not owned by panels)
All new props are optional; without them the UI hides the control or shows "Not reported".
- `<Dashboard>`: `syncStatus={noteSync.status}` `pendingChanges={noteSync.pending}` `onOpenImport={...open Settings > Workspace...}` `onStartWorkflow={() => navigate(`/org/${orgId}/workflows`)}`, optional `currentUserName`.
- `<SettingsModal>`: `onSignOut={onSignOut}` `syncStatus={noteSync.status}` `pendingChanges={noteSync.pending}` `workspace={{ id, name, role }}`.
- Dashboard/AiPanel/SettingsModal are imported eagerly by WorkspacePage; consider `React.lazy` for Dashboard and SettingsModal.

## Removed (no real backend)
Dashboard Departments/Members/Admin tabs (client-only invites, fake audit IPs, fake API keys, inert policies), folder/tag charts, AI activity, "Good morning" greeting, `sandbox@aura.io` default.
Settings: Language, Notifications, Connected accounts, API keys, Billing, 2FA toggle, fake sessions, AI model/temperature (server hardcodes model), shortcuts on/off switch (not consumed), fake 5 MB allotment.
AiPanel: unused offline translation dictionaries/fallback generator, raw agent icon strings, fake tokensUsed (now 0).

## For other owners
- `src/pages/AgentStudioPage.tsx` shows `tokensUsed` and creates runs with `tokensUsed: 960` (fake).
- `src/lib/agentTools.ts` default agent has `icon: "🤖"` (emoji); AiPanel falls back to a Bot icon.
- AiPanel still sends `X-Gemini-API-Key` from `aura-gemini-api-key-*`, but no UI sets it.
- Promote candidates: `src/components/ai/usage.ts` (`useAiUsage`, `classifyAiFailure`) and `ai/UsageSummary.tsx`.
