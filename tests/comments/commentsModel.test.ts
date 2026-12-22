import { describe, it, expect } from "vitest";
import { Schema } from "@tiptap/pm/model";
import {
  anchorState, applyMention, captureAnchor, isThreadUnread, locateAnchor, mentionQueryAt, orderThreads, segmentBody, suggestPeople,
  type ThreadView,
} from "../../src/features/comments/model";
import { anchorForRange, anchorRange, buildDecorations, docTextIndex, offsetAt } from "../../src/features/comments/CommentHighlights";

const thread = (over: Partial<ThreadView> = {}): ThreadView => ({
  id: "t1", threadId: "t1", parentId: null, authorEmail: "ann@x.io", body: "b", mentions: [], anchor: null,
  resolved: false, resolvedBy: null, resolvedAt: null, createdAt: 100, editedAt: null, replies: [], ...over,
});

describe("anchoring", () => {
  const text = "The plan is good. The plan is late. Ship the plan.";

  it("captures quote, offset and context; rejects empty selections", () => {
    const a = captureAnchor(text, 22, 26)!;
    expect(a.quote).toBe("plan");
    expect(a.offset).toBe(22);
    expect(a.prefix!.endsWith("good. The ")).toBe(true);
    expect(a.suffix!.startsWith(" is late")).toBe(true);
    expect(captureAnchor(text, 3, 4)).toBeNull(); // whitespace only
    expect(captureAnchor(text, 5, 5)).toBeNull();
  });

  it("disambiguates repeated text with the stored context, even after the text moved", () => {
    const a = captureAnchor(text, 22, 26)!;
    expect(locateAnchor(text, a)).toEqual({ from: 22, to: 26 });
    const edited = "Intro added here. " + text;
    expect(locateAnchor(edited, a)).toEqual({ from: 40, to: 44 });
  });

  it("uses the offset hint when context does not decide", () => {
    expect(locateAnchor("x a x a x", { quote: "a", offset: 6 })).toEqual({ from: 6, to: 7 });
  });

  it("falls back to note-level when the quoted text is gone", () => {
    const a = captureAnchor(text, 22, 26)!;
    expect(locateAnchor("Completely rewritten.", a)).toBeNull();
    expect(anchorState("Completely rewritten.", a)).toBe("detached");
    expect(anchorState(text, a)).toBe("anchored");
    expect(anchorState(text, null)).toBe("note");
    expect(anchorState(null, a)).toBe("anchored");
  });

  it("orders anchored threads by document position, detached and note-level last", () => {
    const t = [
      thread({ id: "note", createdAt: 1 }),
      thread({ id: "late", anchor: { quote: "Ship" }, createdAt: 2 }),
      thread({ id: "gone", anchor: { quote: "missing" }, createdAt: 3 }),
      thread({ id: "early", anchor: { quote: "good" }, createdAt: 4 }),
    ];
    expect(orderThreads(t, text).map((x) => x.id)).toEqual(["early", "late", "note", "gone"]);
  });
});

describe("mentions", () => {
  it("detects the @query being typed, including partial emails", () => {
    expect(mentionQueryAt("hi @vi", 6)).toEqual({ start: 3, query: "vi" });
    expect(mentionQueryAt("hi @vic@x", 9)).toEqual({ start: 3, query: "vic@x" });
    expect(mentionQueryAt("mail@x.io", 9)).toBeNull();
    expect(mentionQueryAt("hi @vic done", 12)).toBeNull();
  });

  it("inserts the chosen email and moves the caret", () => {
    expect(applyMention("hi @vi and", 3, 6, "vic@x.io")).toEqual({ value: "hi @vic@x.io  and", caret: 13 });
  });

  it("suggests prefix matches first and never the current user", () => {
    const people = [{ email: "ann@x.io", role: "Owner" }, { email: "dave@x.io", role: "Viewer" }, { email: "vic@x.io", role: "Viewer" }];
    expect(suggestPeople(people, "v", "ann@x.io").map((p) => p.email)).toEqual(["vic@x.io", "dave@x.io"]);
    expect(suggestPeople(people, "", "ann@x.io")).toHaveLength(2);
  });

  it("highlights only delivered mentions", () => {
    expect(segmentBody("ping @vic@x.io and @eve@x.io", ["vic@x.io"])).toEqual([
      { text: "ping " }, { text: "@vic@x.io", mention: "vic@x.io" }, { text: " and @eve@x.io" },
    ]);
  });
});

describe("unread", () => {
  it("is unread when someone else wrote after the last visit", () => {
    const t = thread({ authorEmail: "bob@x.io", createdAt: 100, replies: [thread({ id: "r", authorEmail: "ann@x.io", createdAt: 300 })] });
    expect(isThreadUnread(t, null, "ann@x.io")).toBe(true);
    expect(isThreadUnread(t, 150, "ann@x.io")).toBe(false);
    expect(isThreadUnread(t, 50, "ann@x.io")).toBe(true);
    expect(isThreadUnread(thread({ authorEmail: "ann@x.io" }), null, "ann@x.io")).toBe(false);
  });
});

describe("editor highlights", () => {
  const schema = new Schema({
    nodes: { doc: { content: "block+" }, paragraph: { group: "block", content: "inline*" }, text: { group: "inline" } },
  });
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("Hello plan")]),
    schema.node("paragraph", null, [schema.text("Second plan here")]),
  ]);

  it("indexes plain text with block separators and maps offsets back to positions", () => {
    const idx = docTextIndex(doc);
    expect(idx.text).toBe("Hello plan\nSecond plan here");
    expect(idx.posAt[0]).toBe(1);
    expect(offsetAt(idx, 1)).toBe(0);
    expect(offsetAt(idx, 13)).toBe(11); // "S" of the second paragraph (para 2 opens at 12)
  });

  it("round-trips a selection to an anchor and back to the same document range", () => {
    const from = 20; // "plan" in paragraph 2: text starts at 13, "Second " = 7 chars
    const a = anchorForRange(doc, from, from + 4)!;
    expect(a.quote).toBe("plan");
    expect(anchorRange(docTextIndex(doc), a)).toEqual({ from, to: from + 4 });
    expect(doc.textBetween(from, from + 4)).toBe("plan");
  });

  it("builds one decoration per locatable anchor", () => {
    const set = buildDecorations(doc, [
      { threadId: "a", anchor: { quote: "Hello" } },
      { threadId: "b", anchor: { quote: "gone" } },
    ], "a");
    const found = set.find();
    expect(found).toHaveLength(1);
    expect(found[0].from).toBe(1);
    expect(found[0].to).toBe(6);
  });
});
