/**
 * Minimal Model Context Protocol server core (JSON-RPC 2.0), implemented directly without the SDK.
 *
 * Supports what basic tool use needs: initialize, notifications/initialized (and other notifications), ping,
 * tools/list, tools/call. Stateless: no session ids, no server-initiated messages, no SSE. Every request carries the
 * PAT, so this runs fine on a serverless function.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

export const RPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type JsonRpcId = string | number;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: JsonRpcId | null;
  method: string;
  params?: Record<string, unknown>;
}

export type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId | null; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId | null; error: { code: number; message: string; data?: unknown } };

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface ToolContent {
  type: "text";
  text: string;
}

export interface ToolResult {
  content: ToolContent[];
  isError?: boolean;
}

export interface ToolDefinition<Ctx> {
  name: string;
  title?: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  annotations?: ToolAnnotations;
  /** Whether this caller may see and call the tool (scope check). */
  allowed: (ctx: Ctx) => boolean;
  /** Message returned (as a tool error) when allowed() is false. */
  deniedMessage: string;
  call: (args: Record<string, unknown>, ctx: Ctx) => Promise<ToolResult>;
}

export class McpError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
  }
}

export interface ServerInfo {
  name: string;
  title?: string;
  version: string;
  instructions?: string;
}

export const textResult = (text: string, isError = false): ToolResult => ({ content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) });

const isId = (v: unknown): v is JsonRpcId => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** Validates tool arguments against the small JSON-schema subset our tools use (type, required, enums, bounds). */
export function validateArgs(schema: ToolDefinition<unknown>["inputSchema"], args: Record<string, unknown>): string | null {
  for (const k of schema.required ?? []) if (args[k] === undefined || args[k] === null) return `Missing required argument: ${k}`;
  for (const [k, v] of Object.entries(args)) {
    const p = schema.properties[k] as { type?: string; items?: { type?: string }; minLength?: number; maxLength?: number; minimum?: number; maximum?: number; maxItems?: number } | undefined;
    if (!p) {
      if (schema.additionalProperties === false) return `Unknown argument: ${k}`;
      continue;
    }
    if (v === undefined || v === null) continue;
    if (p.type === "string") {
      if (typeof v !== "string") return `${k} must be a string`;
      if (p.minLength !== undefined && v.length < p.minLength) return `${k} must be at least ${p.minLength} characters`;
      if (p.maxLength !== undefined && v.length > p.maxLength) return `${k} must be at most ${p.maxLength} characters`;
    } else if (p.type === "integer") {
      if (typeof v !== "number" || !Number.isInteger(v)) return `${k} must be an integer`;
      if (p.minimum !== undefined && v < p.minimum) return `${k} must be >= ${p.minimum}`;
      if (p.maximum !== undefined && v > p.maximum) return `${k} must be <= ${p.maximum}`;
    } else if (p.type === "array") {
      if (!Array.isArray(v)) return `${k} must be an array`;
      if (p.maxItems !== undefined && v.length > p.maxItems) return `${k} must have at most ${p.maxItems} items`;
      if (p.items?.type === "string" && !v.every((x) => typeof x === "string")) return `${k} must be a list of strings`;
    }
  }
  return null;
}

export class McpServer<Ctx> {
  constructor(private info: ServerInfo, private tools: ToolDefinition<Ctx>[]) {}

  /** Handles one parsed JSON-RPC message. Returns null for notifications (no response). */
  async handle(msg: unknown, ctx: Ctx): Promise<JsonRpcResponse | null> {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) return this.err(null, RPC.INVALID_REQUEST, "Invalid request");
    const m = msg as Partial<JsonRpcRequest> & { result?: unknown; error?: unknown };
    const hasId = "id" in m && m.id !== undefined;
    if (m.jsonrpc !== "2.0") return this.err(hasId && isId(m.id) ? m.id : null, RPC.INVALID_REQUEST, 'jsonrpc must be "2.0"');
    // A response from the client (we never send requests): accept and ignore.
    if (typeof m.method !== "string") return ("result" in m || "error" in m) ? null : this.err(hasId && isId(m.id) ? m.id : null, RPC.INVALID_REQUEST, "method is required");
    if (!hasId) return null; // notification: notifications/initialized, notifications/cancelled, ...
    if (!isId(m.id)) return this.err(null, RPC.INVALID_REQUEST, "id must be a string or number");
    const id = m.id;
    if (m.params !== undefined && (typeof m.params !== "object" || m.params === null || Array.isArray(m.params))) {
      return this.err(id, RPC.INVALID_PARAMS, "params must be an object");
    }
    const params = (m.params ?? {}) as Record<string, unknown>;
    try {
      switch (m.method) {
        case "initialize":
          return this.ok(id, this.initialize(params));
        case "ping":
          return this.ok(id, {});
        case "tools/list":
          return this.ok(id, { tools: this.tools.filter((t) => t.allowed(ctx)).map(toWire) });
        case "tools/call":
          return this.ok(id, await this.callTool(params, ctx));
        case "resources/list":
          return this.ok(id, { resources: [] });
        case "prompts/list":
          return this.ok(id, { prompts: [] });
        default:
          return this.err(id, RPC.METHOD_NOT_FOUND, `Method not found: ${m.method}`);
      }
    } catch (e) {
      if (e instanceof McpError) return this.err(id, e.code, e.message, e.data);
      return this.err(id, RPC.INTERNAL_ERROR, "Internal error");
    }
  }

  private initialize(params: Record<string, unknown>) {
    const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    const protocolVersion = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
    return {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: this.info.name, version: this.info.version, ...(this.info.title ? { title: this.info.title } : {}) },
      ...(this.info.instructions ? { instructions: this.info.instructions } : {}),
    };
  }

  private async callTool(params: Record<string, unknown>, ctx: Ctx): Promise<ToolResult> {
    const name = params.name;
    if (typeof name !== "string") throw new McpError(RPC.INVALID_PARAMS, "params.name is required");
    const tool = this.tools.find((t) => t.name === name);
    if (!tool) throw new McpError(RPC.INVALID_PARAMS, `Unknown tool: ${name}`);
    const args = params.arguments ?? {};
    if (typeof args !== "object" || args === null || Array.isArray(args)) throw new McpError(RPC.INVALID_PARAMS, "params.arguments must be an object");
    if (!tool.allowed(ctx)) return textResult(tool.deniedMessage, true);
    const bad = validateArgs(tool.inputSchema, args as Record<string, unknown>);
    if (bad) return textResult(bad, true);
    return tool.call(args as Record<string, unknown>, ctx);
  }

  private ok(id: JsonRpcId, result: unknown): JsonRpcResponse {
    return { jsonrpc: "2.0", id, result };
  }
  private err(id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse {
    return { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
  }
}

function toWire<Ctx>(t: ToolDefinition<Ctx>) {
  return {
    name: t.name,
    ...(t.title ? { title: t.title } : {}),
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
  };
}
