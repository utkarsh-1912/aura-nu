/**
 * Pure helpers for the AI chat panel: prompt/attachment assembly, answer title derivation,
 * note-mention segmentation and per-workspace conversation history (localStorage, capped).
 * No React here so it is unit-testable in node (tests/ai-panel).
 */
import type { AiFailure } from "./usage";
import { classifyAiFailure } from "./usage";

export interface ChatAttachment {
  id: string;
  kind: "note" | "file";
  name: string;
  /** Text sent as context. Already capped by the caller (see capText). */
  text: string;
  /** Workspace note id when kind === "note". */
  noteId?: string;
  truncated?: boolean;
}

export interface ChatTurn {
  id: string;
  sender: "user" | "ai";
  text: string;
  at: string;
  /** Names of attachments sent with a user prompt (text is not persisted). */
  attachments?: { kind: "note" | "file"; name: string; noteId?: string }[];
  error?: boolean;
  failure?: AiFailure;
  /** Model id that produced an answer, when one was explicitly selected. */
  model?: string;
  /** Quick-action answers can be applied to the note they ran on. */
  actionNoteId?: string;
}

export interface Conversation {
  id: string;
  title: string;
  noteId?: string;
  noteTitle?: string;
  createdAt: string;
  updatedAt: string;
  turns: ChatTurn[];
}

// ── Caps ────────────────────────────────────────────────────────────────────────────────────────
export const MAX_ATTACHMENTS = 5;
export const MAX_FILE_BYTES = 200 * 1024; // local files read client-side
export const MAX_ATTACHMENT_CHARS = 40_000; // per attachment after reading
export const MAX_CONTEXT_CHARS = 150_000; // whole assembled context (server caps: 1mb body / 200k chars)
export const MAX_NOTE_CONTEXT_CHARS = 60_000;
export const MAX_PRIOR_TURNS = 8;
export const MAX_PRIOR_CHARS = 12_000;
export const MAX_CONVERSATIONS = 20;
export const MAX_TURNS_PER_CONVERSATION = 60;
export const MAX_STORED_TURN_CHARS = 20_000;

export const ACCEPTED_FILE_EXTENSIONS = [".txt", ".md", ".markdown", ".csv", ".json", ".log"];

/** Returns an error message when a local file cannot be attached, otherwise null. */
export function validateLocalFile(file: { name: string; size: number }): string | null {
  const lower = file.name.toLowerCase();
  if (!ACCEPTED_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return `${file.name}: only text files (${ACCEPTED_FILE_EXTENSIONS.join(", ")}) can be attached.`;
  }
  if (file.size > MAX_FILE_BYTES) return `${file.name} is larger than ${Math.round(MAX_FILE_BYTES / 1024)} KB.`;
  return null;
}

export function capText(text: string, max = MAX_ATTACHMENT_CHARS): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  return { text: text.slice(0, max), truncated: true };
}

/** Adds an attachment unless it is a duplicate or the cap is reached. Returns the new list and an optional reason. */
export function addAttachment(list: ChatAttachment[], next: ChatAttachment): { list: ChatAttachment[]; error?: string } {
  if (next.kind === "note" && list.some((a) => a.kind === "note" && a.noteId === next.noteId)) return { list };
  if (next.kind === "file" && list.some((a) => a.kind === "file" && a.name === next.name && a.text === next.text)) return { list };
  if (list.length >= MAX_ATTACHMENTS) return { list, error: `You can attach up to ${MAX_ATTACHMENTS} items per message.` };
  return { list: [...list, next] };
}

// ── Prompt assembly ─────────────────────────────────────────────────────────────────────────────
export interface ContextInput {
  note?: { title: string; content: string } | null;
  attachments: ChatAttachment[];
  priorTurns?: ChatTurn[];
}

/** Last successful turns, oldest first, within MAX_PRIOR_TURNS / MAX_PRIOR_CHARS. */
export function selectPriorTurns(turns: ChatTurn[]): ChatTurn[] {
  const ok = turns.filter((t) => !t.error && t.text.trim());
  const out: ChatTurn[] = [];
  let total = 0;
  for (let i = ok.length - 1; i >= 0 && out.length < MAX_PRIOR_TURNS; i--) {
    const len = ok[i].text.length;
    if (total + len > MAX_PRIOR_CHARS) break;
    total += len;
    out.unshift(ok[i]);
  }
  return out;
}

/**
 * Builds the context block sent with a chat prompt: active note, attachments and (for the
 * single-turn /api/ai/action route) a short transcript of earlier turns. Capped at MAX_CONTEXT_CHARS.
 */
export function buildContext({ note, attachments, priorTurns = [] }: ContextInput): string {
  const parts: string[] = [];
  if (note && note.content.trim()) {
    const { text, truncated } = capText(note.content, MAX_NOTE_CONTEXT_CHARS);
    parts.push(`Active note: "${note.title || "Untitled"}"\n${text}${truncated ? "\n[note truncated]" : ""}`);
  }
  for (const a of attachments) {
    const label = a.kind === "note" ? `Attached note: "${a.name}"` : `Attached file: ${a.name}`;
    parts.push(`${label}\n${a.text}${a.truncated ? "\n[attachment truncated]" : ""}`);
  }
  if (priorTurns.length) {
    const transcript = priorTurns.map((t) => `${t.sender === "user" ? "User" : "Assistant"}: ${t.text}`).join("\n\n");
    parts.push(`Earlier in this conversation:\n${transcript}`);
  }
  const joined = parts.join("\n\n---\n\n");
  return joined.length > MAX_CONTEXT_CHARS ? joined.slice(0, MAX_CONTEXT_CHARS) + "\n[context truncated]" : joined;
}

export const CHAT_SYSTEM_PROMPT =
  "You are Aura, an assistant inside an enterprise notes app. Answer concisely and helpfully in clean Markdown. " +
  "Use the provided note and attachment context when relevant; say so when the context does not contain the answer.";

/** Message list for the provider-agnostic POST /api/ai/chat route (used when a model is selected). */
export function buildChatMessages(input: { note?: { title: string; content: string } | null; attachments: ChatAttachment[]; history: ChatTurn[]; prompt: string }) {
  const context = buildContext({ note: input.note, attachments: input.attachments });
  const messages: { role: "system" | "user" | "assistant"; content: string }[] = [
    { role: "system", content: context ? `${CHAT_SYSTEM_PROMPT}\n\nContext:\n${context}` : CHAT_SYSTEM_PROMPT },
  ];
  for (const t of selectPriorTurns(input.history)) messages.push({ role: t.sender === "user" ? "user" : "assistant", content: t.text });
  messages.push({ role: "user", content: input.prompt });
  return messages;
}

/** Body for the legacy POST /api/ai/action chat route (default model). */
export function buildActionChatBody(input: { note?: { title: string; content: string } | null; attachments: ChatAttachment[]; history: ChatTurn[]; prompt: string }) {
  return {
    action: "chat",
    content: buildContext({ note: input.note, attachments: input.attachments, priorTurns: selectPriorTurns(input.history) }),
    userQuery: input.prompt,
  };
}

// ── Answers ─────────────────────────────────────────────────────────────────────────────────────
function stripInline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_m, a, _b, c) => c || a)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Title for "Create a doc": first Markdown heading, else first non-empty line, else a fallback. */
export function deriveDocTitle(markdown: string, fallback = "AI answer"): string {
  const lines = markdown.split(/\r?\n/);
  let inFence = false;
  let firstLine = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (/^(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence || !line) continue;
    const h = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (h) {
      const t = stripInline(h[1]);
      if (t) return t.slice(0, 120);
    }
    if (!firstLine && !/^(---|\*\*\*|___)$/.test(line)) firstLine = line;
  }
  const t = stripInline(firstLine.replace(/^([-*+]|\d+[.)]|>)\s+/, "").replace(/^\[[ xX]\]\s+/, ""));
  if (!t) return fallback;
  return t.length > 80 ? t.slice(0, 79).trimEnd() + "…" : t;
}

// ── Mentions ────────────────────────────────────────────────────────────────────────────────────
export type Segment = { kind: "text"; text: string } | { kind: "mention"; text: string; noteId: string };

/**
 * Splits prompt text into plain text and note mentions. A mention is "@Title", "[[Title]]" or a bare
 * occurrence of an existing note title (case-insensitive, word-bounded, titles of 3+ chars). Longest title wins.
 */
export function segmentMentions(text: string, notes: { id: string; title: string }[]): Segment[] {
  const titles = notes
    .filter((n) => n.title && n.title.trim().length >= 3)
    .map((n) => ({ id: n.id, title: n.title.trim() }))
    .sort((a, b) => b.title.length - a.title.length)
    .slice(0, 500);
  if (!titles.length || !text) return [{ kind: "text", text }];
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(\\[\\[|@)?(?<![\\p{L}\\p{N}])(${titles.map((t) => esc(t.title)).join("|")})(?![\\p{L}\\p{N}])(\\]\\])?`, "giu");
  const byLower = new Map(titles.map((t) => [t.title.toLowerCase(), t.id]));
  const out: Segment[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    const id = byLower.get(m[2].toLowerCase());
    if (!id) continue;
    if (idx > last) out.push({ kind: "text", text: text.slice(last, idx) });
    out.push({ kind: "mention", text: m[0], noteId: id });
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out.length ? out : [{ kind: "text", text }];
}

// ── Failures ────────────────────────────────────────────────────────────────────────────────────
/** classifyAiFailure plus the /api/ai router codes (RATE_LIMITED, INVALID_REQUEST). */
export function classifyChatFailure(status: number, body: any): AiFailure {
  if (status === 429 && body?.code === "RATE_LIMITED") {
    return { kind: "quota", title: "AI usage limit reached", message: (typeof body.error === "string" && body.error) || "Try again later." };
  }
  if (status === 400 && body?.code === "INVALID_REQUEST") {
    return { kind: "unavailable", title: "Request was rejected", message: `${body.error || "Invalid request"}. Try removing some attachments.` };
  }
  return classifyAiFailure(status, body);
}

// ── Streaming (text/event-stream from POST /api/ai/chat with stream: true) ────────────────────────
export interface SseEvent { event?: string; data: string }

/** Splits a buffer into complete SSE events; returns the incomplete remainder to prepend to the next chunk. */
export function consumeSse(buffer: string): { events: SseEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: SseEvent[] = [];
  for (const block of blocks) {
    let event: string | undefined;
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) event = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length || event) events.push({ event, data: data.join("\n") });
  }
  return { events, rest };
}

// ── Models ──────────────────────────────────────────────────────────────────────────────────────
export interface ModelOption { id: string; provider: string }

/** Chat-capable models from GET /api/ai/models. Anything malformed is dropped; never invents names. */
export function parseModels(body: unknown): ModelOption[] {
  const list = body && typeof body === "object" && Array.isArray((body as any).models) ? (body as any).models : [];
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  for (const m of list) {
    if (!m || typeof m.id !== "string" || !m.id || m.kind === "embedding") continue;
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({ id: m.id, provider: typeof m.provider === "string" ? m.provider : "" });
  }
  return out;
}

// ── History ─────────────────────────────────────────────────────────────────────────────────────
export interface KeyValueStore { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export function historyKey(userEmail: string, workspaceId: string) {
  return `aura-ai-chat-v1-${userEmail || "anon"}-${workspaceId}`;
}

export function conversationTitle(turns: ChatTurn[]): string {
  const first = turns.find((t) => t.sender === "user" && t.text.trim());
  if (!first) return "New chat";
  const t = first.text.replace(/\s+/g, " ").trim();
  return t.length > 60 ? t.slice(0, 59).trimEnd() + "…" : t;
}

function trimConversation(c: Conversation): Conversation {
  const turns = c.turns.slice(-MAX_TURNS_PER_CONVERSATION).map((t) =>
    t.text.length > MAX_STORED_TURN_CHARS ? { ...t, text: t.text.slice(0, MAX_STORED_TURN_CHARS) + "\n\n[truncated in history]" } : t,
  );
  return { ...c, turns };
}

export function loadConversations(store: KeyValueStore | undefined, key: string): Conversation[] {
  if (!store) return [];
  try {
    const raw = store.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((c) => c && typeof c.id === "string" && Array.isArray(c.turns));
  } catch {
    return [];
  }
}

/** Upserts a conversation (most recent first), drops empty ones and caps count and size. */
export function upsertConversation(list: Conversation[], conv: Conversation): Conversation[] {
  const rest = list.filter((c) => c.id !== conv.id);
  if (!conv.turns.length) return rest;
  return [trimConversation(conv), ...rest].slice(0, MAX_CONVERSATIONS);
}

export function saveConversations(store: KeyValueStore | undefined, key: string, list: Conversation[]): void {
  if (!store) return;
  let next = list.slice(0, MAX_CONVERSATIONS);
  // Quota errors: drop the oldest conversations until it fits.
  while (true) {
    try {
      if (next.length) store.setItem(key, JSON.stringify(next));
      else store.removeItem(key);
      return;
    } catch {
      if (next.length <= 1) return;
      next = next.slice(0, -1);
    }
  }
}

export function newConversation(note?: { id: string; title: string } | null): Conversation {
  const now = new Date().toISOString();
  return { id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, title: "New chat", noteId: note?.id, noteTitle: note?.title, createdAt: now, updatedAt: now, turns: [] };
}

export function makeTurnId() {
  return `t-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}
