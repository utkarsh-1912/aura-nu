/**
 * MCP servers the user registers for workflows. Config (URL, label, discovered tools, approval policy)
 * is kept in `aura-mcp-servers-<email>`; the bearer token is NEVER written there: it lives in memory
 * for the session, or in the OS keychain when running in the desktop app.
 */
import { McpRegistry, qualifiedMcpName, type McpApprovalPolicy, type McpToolDescriptor } from "../../flow/mcp";
import { McpHttpClient, McpHttpTransport, checkMcpUrl, toDescriptor, type FetchLike } from "../../flow/mcpHttp";
import { isDesktop, keychain, type BridgeResult } from "../../desktop/bridge";

export interface McpServerEntry {
  id: string;
  label: string;
  url: string;
  approval: McpApprovalPolicy;
  tools: McpToolDescriptor[];
  /** Where the token is kept: none = server needs no token. */
  tokenStorage: "none" | "memory" | "keychain";
  addedAt: string;
  lastCheckedAt?: string;
  lastError?: string;
}

export interface KeychainLike {
  get(name: string): Promise<string | null>;
  set(name: string, secret: string): Promise<void>;
  delete(name: string): Promise<void>;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;
export const mcpServersKey = (email: string) => `aura-mcp-servers-${email}`;
/** Session-only token store shared by every manager instance in this tab. */
const memoryTokens = new Map<string, string>();

export interface McpManagerOptions {
  fetchFn?: FetchLike;
  keychain?: KeychainLike | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
  now?: () => string;
}

const slug = (s: string) => (s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "server").replace(/^[^a-z]/, "s");

export class McpServerManager {
  readonly registry: McpRegistry;
  private transport = new McpHttpTransport();
  private entries: McpServerEntry[] = [];
  private listeners = new Set<() => void>();

  constructor(private storage: StorageLike, readonly email: string, private o: McpManagerOptions = {}) {
    this.registry = new McpRegistry(this.transport);
    try {
      const d = JSON.parse(storage.getItem(mcpServersKey(email)) ?? "null");
      this.entries = d?.v === 1 && Array.isArray(d.servers) ? d.servers : [];
    } catch { this.entries = []; }
    for (const e of this.entries) this.registerEntry(e);
  }

  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  list(): McpServerEntry[] { return this.entries.map((e) => ({ ...e, tools: [...e.tools] })); }
  /** Every callable tool as `mcp:<server>/<tool>`. */
  toolRefs(): { ref: string; server: McpServerEntry; tool: McpToolDescriptor }[] {
    return this.entries.flatMap((s) => s.tools.map((t) => ({ ref: qualifiedMcpName(s.id, t.name), server: s, tool: t })));
  }
  isConnected(id: string) { return this.transport.has(id); }
  /** True when tokens go to the OS keychain (desktop app); otherwise they live in memory only. */
  get usesKeychain() { return !!this.o.keychain; }

  private save() {
    try { this.storage.setItem(mcpServersKey(this.email), JSON.stringify({ v: 1, servers: this.entries })); } catch { /* quota */ }
    this.listeners.forEach((l) => l());
  }
  private secretName(id: string) { return `aura-mcp:${this.email}:${id}`; }
  private client(url: string, token?: string) {
    return new McpHttpClient({ url, token, fetchFn: this.o.fetchFn, timeoutMs: this.o.timeoutMs, maxResponseBytes: this.o.maxResponseBytes });
  }
  private registerEntry(e: McpServerEntry) {
    // Server-level allow-list = every discovered tool; each flow still has to allow-list the tool itself.
    this.registry.register({ id: e.id, label: e.label, tools: e.tools, allowTools: e.tools.map((t) => t.name), approval: e.approval });
  }

  /** Restores connections for saved servers (memory token this session, or keychain on desktop). */
  async connectAll(): Promise<void> {
    for (const e of this.entries) {
      if (this.transport.has(e.id)) continue;
      let token: string | undefined;
      if (e.tokenStorage === "memory") token = memoryTokens.get(this.secretName(e.id));
      else if (e.tokenStorage === "keychain") token = (await this.o.keychain?.get(this.secretName(e.id)).catch(() => null)) ?? undefined;
      if (e.tokenStorage !== "none" && !token) continue; // needs the token again
      try { this.transport.set(e.id, this.client(e.url, token)); } catch { /* invalid saved URL */ }
    }
    this.listeners.forEach((l) => l());
  }

  needsToken(id: string) {
    const e = this.entries.find((x) => x.id === id);
    return !!e && e.tokenStorage !== "none" && !this.transport.has(id);
  }

  /** Connects, lists tools and saves the server. Throws McpError with a readable message on failure. */
  async add(input: { label: string; url: string; token?: string; approval?: McpApprovalPolicy }): Promise<McpServerEntry> {
    const url = input.url.trim();
    const bad = checkMcpUrl(url);
    if (bad) throw new Error(bad);
    const token = input.token?.trim() || undefined;
    const c = this.client(url, token);
    const raw = await c.listTools();
    const tools = raw.map(toDescriptor).filter((t): t is McpToolDescriptor => !!t);
    let id = slug(input.label || new URL(url).hostname), i = 2;
    while (this.entries.some((e) => e.id === id)) id = `${slug(input.label || "server")}-${i++}`;
    const storage: McpServerEntry["tokenStorage"] = !token ? "none" : this.o.keychain ? "keychain" : "memory";
    if (token && storage === "keychain") await this.o.keychain!.set(this.secretName(id), token);
    if (token && storage === "memory") memoryTokens.set(this.secretName(id), token);
    const now = (this.o.now ?? (() => new Date().toISOString()))();
    const entry: McpServerEntry = { id, label: input.label.trim() || c.serverInfo?.name || id, url, approval: input.approval ?? "always", tools, tokenStorage: storage, addedAt: now, lastCheckedAt: now };
    this.entries.push(entry);
    this.registerEntry(entry);
    this.transport.set(id, c);
    this.save();
    return { ...entry };
  }

  /** Re-lists tools (picks up new or removed tools). Supplying a token reconnects a server that needs one. */
  async test(id: string, token?: string): Promise<McpServerEntry> {
    const e = this.entries.find((x) => x.id === id);
    if (!e) throw new Error("Unknown MCP server");
    const now = (this.o.now ?? (() => new Date().toISOString()))();
    try {
      let tok = token?.trim() || undefined;
      if (!tok && e.tokenStorage === "memory") tok = memoryTokens.get(this.secretName(id));
      if (!tok && e.tokenStorage === "keychain") tok = (await this.o.keychain?.get(this.secretName(id)).catch(() => null)) ?? undefined;
      const c = this.client(e.url, tok);
      e.tools = (await c.listTools()).map(toDescriptor).filter((t): t is McpToolDescriptor => !!t);
      if (token?.trim()) {
        if (e.tokenStorage === "keychain" && this.o.keychain) await this.o.keychain.set(this.secretName(id), token.trim());
        else { e.tokenStorage = this.o.keychain ? "keychain" : "memory"; if (e.tokenStorage === "keychain") await this.o.keychain!.set(this.secretName(id), token.trim()); else memoryTokens.set(this.secretName(id), token.trim()); }
      }
      e.lastCheckedAt = now;
      delete e.lastError;
      this.registry.unregister(id);
      this.registerEntry(e);
      this.transport.set(id, c);
      return { ...e };
    } catch (err) {
      e.lastCheckedAt = now;
      e.lastError = (err as Error).message.slice(0, 300);
      throw err;
    } finally {
      this.save();
    }
  }

  setApproval(id: string, approval: McpApprovalPolicy) {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return;
    e.approval = approval;
    this.registry.unregister(id);
    this.registerEntry(e);
    this.save();
  }

  async remove(id: string) {
    const e = this.entries.find((x) => x.id === id);
    this.entries = this.entries.filter((x) => x.id !== id);
    this.registry.unregister(id);
    this.transport.delete(id);
    memoryTokens.delete(this.secretName(id));
    if (e?.tokenStorage === "keychain") await this.o.keychain?.delete(this.secretName(id)).catch(() => undefined);
    this.save();
  }
}

const managers = new Map<string, McpServerManager>();

/** Shared per-user manager for the app (Studio and background triggers use the same connections). */
export function getMcpManager(email: string): McpServerManager {
  let m = managers.get(email);
  if (!m) {
    m = new McpServerManager(localStorage, email, { keychain: desktopKeychain() });
    managers.set(email, m);
    void m.connectAll();
  }
  return m;
}

/** OS keychain via the desktop bridge when available; null in the browser. */
function desktopKeychain(): KeychainLike | null {
  if (!isDesktop()) return null;
  const unwrap = <T,>(r: BridgeResult<T>): T => {
    if (r.ok === true) return (r as { ok: true; value: T }).value;
    throw new Error((r as { error?: string }).error ?? "keychain unavailable");
  };
  return {
    get: async (name) => unwrap(await keychain.get(name)),
    set: async (name, secret) => { unwrap(await keychain.set(name, secret)); },
    delete: async (name) => { unwrap(await keychain.delete(name)); },
  };
}
