/**
 * Client for personal access token management (server/publicApi/tokens.ts createTokenAdminRouter, mounted at
 * /api/developer/tokens behind the normal Firebase session) and the MCP / REST setup snippets.
 */
export type ApiScope = "notes:read" | "notes:write" | "search" | "flows:run";

export interface TokenInfo {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiScope[];
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  status: "active" | "revoked" | "expired";
}

export interface ScopeInfo {
  id: ApiScope;
  description: string;
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class DeveloperApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

export const TOKENS_PATH = "/api/developer/tokens";

async function call<T>(path: string, init?: RequestInit, fetchFn?: FetchFn): Promise<T> {
  const f: FetchFn = fetchFn ?? (async (i, o) => (await import("../../lib/apiClient")).apiFetch(i, o));
  const res = await f(path, { ...init, headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = body?.error;
    const msg = typeof err?.message === "string" ? err.message : typeof err === "string" ? err : "Request failed.";
    throw new DeveloperApiError(msg, res.status, typeof err?.code === "string" ? err.code : undefined);
  }
  return body as T;
}

export const developerApi = {
  list: (f?: FetchFn) => call<{ tokens: TokenInfo[]; scopes: ScopeInfo[] }>(TOKENS_PATH, undefined, f),
  create: (input: { name: string; scopes: ApiScope[]; expiresInDays: number | null }, f?: FetchFn) =>
    call<{ token: string; tokenInfo: TokenInfo }>(TOKENS_PATH, { method: "POST", body: JSON.stringify(input) }, f),
  revoke: (id: string, f?: FetchFn) => call<{ tokenInfo: TokenInfo }>(`${TOKENS_PATH}/${encodeURIComponent(id)}`, { method: "DELETE" }, f),
};

export type SnippetId = "claude-desktop" | "claude-code" | "cursor" | "curl";

export interface Snippet {
  id: SnippetId;
  label: string;
  /** Where the snippet goes. */
  where: string;
  code: string;
}

/** Placeholder shown until a token has just been created (the real token is never retrievable again). */
export const TOKEN_PLACEHOLDER = "aura_pat_YOUR_TOKEN";

/**
 * Setup snippets for the Aura MCP endpoint and REST API. `token` is the freshly created token or the placeholder.
 * Claude Desktop runs remote servers through the `mcp-remote` bridge; the header value is passed via env so the
 * space in "Bearer <token>" survives Windows argument quoting.
 */
export function buildSnippets(origin: string, token: string = TOKEN_PLACEHOLDER): Snippet[] {
  const base = origin.replace(/\/$/, "");
  const mcpUrl = `${base}/api/mcp`;
  const claudeDesktop = {
    mcpServers: {
      aura: {
        command: "npx",
        args: ["-y", "mcp-remote", mcpUrl, "--header", "Authorization:${AURA_AUTH_HEADER}"],
        env: { AURA_AUTH_HEADER: `Bearer ${token}` },
      },
    },
  };
  const cursor = { mcpServers: { aura: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } };
  return [
    { id: "claude-desktop", label: "Claude Desktop", where: "claude_desktop_config.json (Settings > Developer > Edit Config)", code: JSON.stringify(claudeDesktop, null, 2) },
    { id: "claude-code", label: "Claude Code", where: "Terminal", code: `claude mcp add --transport http aura ${mcpUrl} --header "Authorization: Bearer ${token}"` },
    { id: "cursor", label: "Cursor", where: "~/.cursor/mcp.json (or .cursor/mcp.json in a project)", code: JSON.stringify(cursor, null, 2) },
    { id: "curl", label: "REST (curl)", where: "Terminal", code: `curl -H "Authorization: Bearer ${token}" "${base}/api/v1/notes?limit=5"` },
  ];
}

export function formatWhen(iso: string | null, empty = "Never"): string {
  if (!iso) return empty;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? empty : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
