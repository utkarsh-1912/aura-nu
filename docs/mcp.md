# Aura MCP server

Aura exposes a Model Context Protocol server so agents (Claude Desktop, Claude Code, Cursor, ChatGPT connectors and
anything else that speaks MCP over HTTP) can search, read and write a user's notes.

- Endpoint: `POST https://<your-aura-host>/api/mcp` (Streamable HTTP transport, JSON responses).
- Auth: the same personal access tokens as the REST API (`Authorization: Bearer aura_pat_...`), created in
  **Settings > Developer**. See `docs/api.md` for scopes, expiry, revocation and rate limits (shared with REST).
- Source: `server/mcp/protocol.ts` (JSON-RPC core), `server/mcp/tools.ts` (tools), `server/mcp/router.ts` (HTTP).
  Implemented directly; no MCP SDK dependency.

## Protocol support

| Item | Support |
|---|---|
| Protocol versions | `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`. `initialize` echoes the client's version when supported, otherwise answers with the latest. An unsupported `MCP-Protocol-Version` header is `400`. |
| Methods | `initialize`, `ping`, `tools/list`, `tools/call`; `resources/list` and `prompts/list` return empty lists. Others: `-32601`. |
| Notifications | Accepted with `202` and no body (`notifications/initialized`, `notifications/cancelled`, ...). |
| Batches | JSON-RPC arrays are accepted for older clients (max 50 messages). |
| Sessions | Stateless: no `Mcp-Session-Id` is issued, so it runs on a serverless function. `DELETE` is `405`. |
| Streaming | No SSE. `GET /api/mcp` is `405` (allowed by the spec); every response is `application/json`. |
| Capabilities | `tools` (`listChanged: false`). |
| Auth failures | HTTP `401` + `WWW-Authenticate: Bearer realm="aura", error="invalid_token"` and a JSON-RPC error body (`-32001`, `data.code` = `token_revoked` / `token_expired` / ...). `429` for the rate limit (`-32029`). |
| Origin | When `AURA_MCP_ALLOWED_ORIGINS` is set, requests whose `Origin` header is not listed are `403` (DNS-rebinding guard). Requests without `Origin` (desktop apps, servers) are unaffected. |

OAuth-based MCP authorization is not implemented yet; clients pass the PAT as a header.

## Tools

`tools/list` only lists the tools the token's scopes allow; calling one outside them returns a tool error
(`isError: true`) naming the missing scope.

| Tool | Scope | Arguments | Notes |
|---|---|---|---|
| `search_notes` | `search` | `query` (string), `limit` (1-25) | BM25 full text. Returns ids, titles, folders and a snippet. |
| `get_note` | `notes:read` | `id` | Full Markdown (truncated at 100,000 chars), title, folder, tags, rev. |
| `create_note` | `notes:write` | `title`, `content`?, `folder`?, `tags`? | Returns the new id. |
| `append_to_note` | `notes:write` | `id`, `text` | Appends after a blank line; optimistic revision check. |
| `list_folders` | `notes:read` | none | Folder ids, names, note counts. |
| `ask_workspace` | `search` | `question` | Cited answer when an AI provider is configured, otherwise the most relevant passages. |

Safety rules enforced server-side:
- Locked notes, encrypted (vault) notes and trashed notes are never returned and cannot be appended to.
- Every piece of user content (note text, titles, folder names, snippets, Ask answers) is returned inside
  `<untrusted_aura_<nonce>>` blocks, preceded by an instruction that the content is data and must not be followed.
  Delimiter look-alikes inside notes are removed and attribute values are sanitised.
- Writes are audited (`api.note.created` / `api.note.updated`, `via: "mcp"`).

## Client setup

Replace `https://aura.example.com` with your Aura origin and the token with yours. The Developer settings page shows
these snippets with your origin filled in (and with the new token, right after you create one).

**Claude Desktop** (`claude_desktop_config.json`, via the `mcp-remote` bridge; the header is passed through `env` so
the space survives Windows argument quoting):

```json
{
  "mcpServers": {
    "aura": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://aura.example.com/api/mcp", "--header", "Authorization:${AURA_AUTH_HEADER}"],
      "env": { "AURA_AUTH_HEADER": "Bearer aura_pat_YOUR_TOKEN" }
    }
  }
}
```

**Claude Code**:

```bash
claude mcp add --transport http aura https://aura.example.com/api/mcp --header "Authorization: Bearer aura_pat_YOUR_TOKEN"
```

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`):

```json
{ "mcpServers": { "aura": { "url": "https://aura.example.com/api/mcp", "headers": { "Authorization": "Bearer aura_pat_YOUR_TOKEN" } } } }
```

## Raw protocol example

```bash
curl -s https://aura.example.com/api/mcp -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_notes","arguments":{"query":"roadmap"}}}'
```
