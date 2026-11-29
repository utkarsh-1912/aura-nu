import { describe, it, expect } from "vitest";
import {
  addAttachment, buildActionChatBody, buildChatMessages, buildContext, capText, classifyChatFailure, consumeSse,
  conversationTitle, deriveDocTitle, loadConversations, newConversation, parseModels, saveConversations,
  segmentMentions, selectPriorTurns, upsertConversation, validateLocalFile,
  MAX_ATTACHMENTS, MAX_CONTEXT_CHARS, MAX_CONVERSATIONS, MAX_FILE_BYTES, MAX_TURNS_PER_CONVERSATION,
  type ChatAttachment, type ChatTurn, type KeyValueStore,
} from "../../src/components/ai/chatModel";

const turn = (sender: "user" | "ai", text: string, extra: Partial<ChatTurn> = {}): ChatTurn => ({ id: Math.random().toString(36), sender, text, at: "2026-01-01T00:00:00Z", ...extra });
const att = (name: string, text: string, kind: "note" | "file" = "file", noteId?: string): ChatAttachment => ({ id: name, kind, name, text, noteId });

describe("deriveDocTitle", () => {
  it("uses the first heading, stripped of inline markdown", () => {
    expect(deriveDocTitle("Intro text\n\n## Launch **plan** for [Q3](http://x)\n\n# Later")).toBe("Launch plan for Q3");
  });
  it("ignores headings inside code fences", () => {
    expect(deriveDocTitle("```\n# not a title\n```\n# Real title")).toBe("Real title");
  });
  it("falls back to the first line without list markers", () => {
    expect(deriveDocTitle("- [ ] Ship the *beta*\n- second")).toBe("Ship the beta");
  });
  it("truncates long first lines and handles empty input", () => {
    expect(deriveDocTitle("x".repeat(200)).length).toBeLessThanOrEqual(80);
    expect(deriveDocTitle("   \n\n")).toBe("AI answer");
  });
});

describe("attachments", () => {
  it("validates extension and size", () => {
    expect(validateLocalFile({ name: "a.MD", size: 10 })).toBeNull();
    expect(validateLocalFile({ name: "a.pdf", size: 10 })).toMatch(/only text files/);
    expect(validateLocalFile({ name: "a.txt", size: MAX_FILE_BYTES + 1 })).toMatch(/larger than/);
  });
  it("caps text", () => {
    expect(capText("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(capText("ab", 3)).toEqual({ text: "ab", truncated: false });
  });
  it("dedupes notes and enforces the cap", () => {
    let list: ChatAttachment[] = [];
    list = addAttachment(list, att("A", "1", "note", "n1")).list;
    list = addAttachment(list, att("A again", "1", "note", "n1")).list;
    expect(list).toHaveLength(1);
    for (let i = 0; i < MAX_ATTACHMENTS + 2; i++) list = addAttachment(list, att(`f${i}`, String(i))).list;
    expect(list).toHaveLength(MAX_ATTACHMENTS);
    expect(addAttachment(list, att("x", "y")).error).toMatch(/up to/);
  });
});

describe("prompt assembly", () => {
  it("includes the active note, attachments and prior turns in order", () => {
    const ctx = buildContext({ note: { title: "Plan", content: "Body" }, attachments: [att("brief.md", "Brief text"), att("Spec", "Spec text", "note", "n2")], priorTurns: [turn("user", "hi"), turn("ai", "hello")] });
    const iNote = ctx.indexOf('Active note: "Plan"');
    const iFile = ctx.indexOf("Attached file: brief.md\nBrief text");
    const iNote2 = ctx.indexOf('Attached note: "Spec"\nSpec text');
    const iPrior = ctx.indexOf("Earlier in this conversation:\nUser: hi\n\nAssistant: hello");
    expect(iNote).toBeGreaterThanOrEqual(0);
    expect(iFile).toBeGreaterThan(iNote);
    expect(iNote2).toBeGreaterThan(iFile);
    expect(iPrior).toBeGreaterThan(iNote2);
  });
  it("omits an empty note and caps total size", () => {
    expect(buildContext({ note: { title: "x", content: "  " }, attachments: [] })).toBe("");
    const big = Array.from({ length: 6 }, (_, i) => att(`f${i}`, "x".repeat(40_000)));
    expect(buildContext({ attachments: big }).length).toBeLessThanOrEqual(MAX_CONTEXT_CHARS + 30);
  });
  it("prior turns skip errors and keep the most recent", () => {
    const history = [turn("user", "old"), turn("ai", "boom", { error: true }), ...Array.from({ length: 10 }, (_, i) => turn("user", `m${i}`))];
    const sel = selectPriorTurns(history);
    expect(sel.some((t) => t.error)).toBe(false);
    expect(sel[sel.length - 1].text).toBe("m9");
    expect(sel.length).toBeLessThanOrEqual(8);
  });
  it("builds /api/ai/action and /api/ai/chat payloads", () => {
    const input = { note: { title: "N", content: "C" }, attachments: [att("a.txt", "AT")], history: [turn("user", "q1"), turn("ai", "a1")], prompt: "q2" };
    const body = buildActionChatBody(input);
    expect(body.action).toBe("chat");
    expect(body.userQuery).toBe("q2");
    expect(body.content).toContain("AT");
    expect(body.content).toContain("User: q1");
    const msgs = buildChatMessages(input);
    expect(msgs[0].role).toBe("system");
    expect(msgs[0].content).toContain("Attached file: a.txt");
    expect(msgs.slice(1).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(msgs[msgs.length - 1].content).toBe("q2");
  });
});

describe("mentions", () => {
  const notes = [{ id: "1", title: "Product Launch Plan" }, { id: "2", title: "Launch" }, { id: "3", title: "AI" }];
  it("matches longest titles, @ and [[ ]] forms, case-insensitively", () => {
    const segs = segmentMentions("Use product launch plan and @Launch or [[Launch]].", notes);
    const m = segs.filter((s) => s.kind === "mention");
    expect(m.map((s) => (s as any).noteId)).toEqual(["1", "2", "2"]);
    expect(segs.map((s) => s.text).join("")).toBe("Use product launch plan and @Launch or [[Launch]].");
  });
  it("respects word boundaries and ignores short titles", () => {
    expect(segmentMentions("Relaunching AI", notes).every((s) => s.kind === "text")).toBe(true);
  });
});

describe("models, failures and SSE", () => {
  it("parses models and drops embeddings and junk", () => {
    expect(parseModels({ models: [{ id: "m1", provider: "p" }, { id: "e", kind: "embedding" }, { id: "" }, null, { id: "m1" }] })).toEqual([{ id: "m1", provider: "p" }]);
    expect(parseModels(null)).toEqual([]);
  });
  it("classifies router errors", () => {
    expect(classifyChatFailure(429, { code: "RATE_LIMITED", error: "slow down" }).message).toBe("slow down");
    expect(classifyChatFailure(403, { code: "POLICY_BLOCKED", error: "no cloud" }).kind).toBe("policy");
    expect(classifyChatFailure(429, { error: "quota_exceeded" }).kind).toBe("quota");
    expect(classifyChatFailure(503, { code: "AI_UNAVAILABLE" }).kind).toBe("unavailable");
  });
  it("splits SSE events and keeps the remainder", () => {
    const { events, rest } = consumeSse('data: {"delta":"a"}\n\nevent: error\ndata: {"code":"X"}\n\ndata: {"del');
    expect(events).toEqual([{ event: undefined, data: '{"delta":"a"}' }, { event: "error", data: '{"code":"X"}' }]);
    expect(rest).toBe('data: {"del');
  });
});

describe("history", () => {
  const memStore = (): KeyValueStore & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
  };
  it("upserts most recent first, drops empty and caps", () => {
    let list = [] as ReturnType<typeof newConversation>[];
    for (let i = 0; i < MAX_CONVERSATIONS + 3; i++) list = upsertConversation(list, { ...newConversation(), id: `c${i}`, turns: [turn("user", `q${i}`)] });
    expect(list).toHaveLength(MAX_CONVERSATIONS);
    expect(list[0].id).toBe(`c${MAX_CONVERSATIONS + 2}`);
    expect(upsertConversation(list, { ...list[3], turns: [] })).toHaveLength(MAX_CONVERSATIONS - 1);
    const long = upsertConversation([], { ...newConversation(), id: "x", turns: Array.from({ length: MAX_TURNS_PER_CONVERSATION + 5 }, (_, i) => turn("user", `t${i}`)) });
    expect(long[0].turns).toHaveLength(MAX_TURNS_PER_CONVERSATION);
  });
  it("round-trips through storage and tolerates bad data", () => {
    const s = memStore();
    const conv = { ...newConversation({ id: "n", title: "Note" }), turns: [turn("user", "hello world")] };
    saveConversations(s, "k", [conv]);
    expect(loadConversations(s, "k")[0].noteTitle).toBe("Note");
    s.setItem("bad", "{not json");
    expect(loadConversations(s, "bad")).toEqual([]);
    expect(conversationTitle(conv.turns)).toBe("hello world");
    expect(conversationTitle([])).toBe("New chat");
  });
  it("drops oldest conversations when storage is full", () => {
    const s = memStore();
    let calls = 0;
    const full: KeyValueStore = { ...s, setItem: (k, v) => { calls++; if (JSON.parse(v).length > 2) throw new Error("quota"); s.setItem(k, v); } };
    const list = [1, 2, 3, 4].map((i) => ({ ...newConversation(), id: `c${i}`, turns: [turn("user", "x")] }));
    saveConversations(full, "k", list);
    expect(JSON.parse(s.getItem("k")!).map((c: any) => c.id)).toEqual(["c1", "c2"]);
    expect(calls).toBe(3);
  });
});
