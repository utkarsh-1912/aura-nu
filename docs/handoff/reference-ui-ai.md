# Reference UI: AI panel (handoff)

Owner files: `src/components/AiPanel.tsx`, `src/components/ai/{chatModel.ts,ChatThread.tsx,Composer.tsx}` (new), `tests/ai-panel/chatModel.test.ts`.

## Contract (implemented)
- `initialPrompt?: { text; nonce }`: each new nonce switches to Chat and sends the text (once per nonce).
- `onCreateDoc?: (title, markdown)`: "Create a doc" chip on answers; title = first Markdown heading, else first line, else "AI answer".
  AiPanel already shows a success toast after calling it, so the caller does not need its own.

## For the lead / WorkspacePage engineer
1. The panel root is now a floating panel at md+ (`md:rounded-2xl md:border md:border-line md:shadow-panel`, no `border-l`).
   The parent supplies the canvas gap and inset. On phones it stays full-bleed.
2. Pass `initialPrompt` and `onCreateDoc` from WorkspacePage (`aiPanelEl`).
3. Web search toggle: omitted. The server reports no such capability (`GET /api/ai/models` returns `{ policy, models }` only).
   If you add one, e.g. `capabilities: { webSearch: true }` plus a request flag, the composer is where it goes.
4. Model pill: lists `GET /api/ai/models` chat models (embeddings filtered out). "Default model" uses the legacy
   `/api/ai/action` chat route (keeps the per-user Gemini key header). A selected model uses `POST /api/ai/chat` with `stream: true` (SSE).
5. `RATE_LIMITED` (429 from the AI router) is shown with the router's message, not as "monthly quota".

## Not verified
- Not checked in a browser (no Browser pane available): visual layout, popover positions, streaming against a real provider.
