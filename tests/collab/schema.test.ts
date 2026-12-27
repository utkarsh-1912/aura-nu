// @vitest-environment node
import { describe, it, expect } from "vitest";
import * as Y from "yjs";
import { getSchema, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import Image from "@tiptap/extension-image";
import { TaskList } from "@tiptap/extension-task-list";
import { TaskItem } from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import { yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { FRAGMENT_KEY, fragmentToHtml, getFragment, hasCollabContent } from "../../src/collab/fragment";
import { exportMarkdown, seedOnce } from "../../src/collab/markdown";
import { seedFromProsemirrorJSON, toHexColor, mapStatus, statusForRoomError, collabServerUrl } from "../../src/features/sharing/collab";
import { ShareApiError } from "../../src/features/sharing/api";

const extensions = [
  StarterKit.configure({ link: false, undoRedo: false }),
  Link, Image, TaskList, TaskItem.configure({ nested: true }), Table, TableRow, TableHeader, TableCell,
];
const schema = getSchema(extensions);

const text = (t: string, marks?: Array<{ type: string; attrs?: Record<string, unknown> }>): JSONContent => ({ type: "text", text: t, ...(marks ? { marks } : {}) });
const p = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
const DOC: JSONContent = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 2 }, content: [text("Plan")] },
    p(text("Ship "), text("fast", [{ type: "bold" }]), text(" and "), text("safe", [{ type: "italic" }]), text(", see "),
      text("docs", [{ type: "link", attrs: { href: "https://example.com" } }]), text(" or "), text("x()", [{ type: "code" }])),
    { type: "bulletList", content: [{ type: "listItem", content: [p(text("one"))] }, { type: "listItem", content: [p(text("two"))] }] },
    { type: "orderedList", attrs: { start: 3 }, content: [{ type: "listItem", content: [p(text("three"))] }] },
    { type: "taskList", content: [
      { type: "taskItem", attrs: { checked: true }, content: [p(text("done"))] },
      { type: "taskItem", attrs: { checked: false }, content: [p(text("todo"))] },
    ] },
    { type: "blockquote", content: [p(text("quoted <b>not html</b>"))] },
    { type: "codeBlock", attrs: { language: "ts" }, content: [text("const a = 1 < 2;")] },
    { type: "horizontalRule" },
    { type: "table", content: [
      { type: "tableRow", content: [{ type: "tableHeader", content: [p(text("A"))] }, { type: "tableHeader", content: [p(text("B"))] }] },
      { type: "tableRow", content: [{ type: "tableCell", content: [p(text("1"))] }, { type: "tableCell", content: [p(text("2"))] }] },
    ] },
  ],
};

describe("collab schema: XmlFragment 'prosemirror'", () => {
  it("uses the fragment TipTap Collaboration binds to", () => {
    const d = new Y.Doc();
    expect(FRAGMENT_KEY).toBe("prosemirror");
    expect(getFragment(d)).toBe(d.getXmlFragment("prosemirror"));
    expect(hasCollabContent(d)).toBe(false);
  });

  it("seeds from ProseMirror JSON once and round-trips through y-prosemirror", () => {
    const d = new Y.Doc();
    expect(seedFromProsemirrorJSON(d, DOC, schema, "seed-md")).toBe(true);
    expect(seedFromProsemirrorJSON(d, DOC, schema, "seed-md")).toBe(false);
    const back = yXmlFragmentToProsemirrorJSON(getFragment(d));
    expect(back.content[0]).toMatchObject({ type: "heading", attrs: { level: 2 } });
    expect(hasCollabContent(d)).toBe(true);
  });

  it("exports the shared document to Markdown (server write-back path)", () => {
    const d = new Y.Doc();
    seedFromProsemirrorJSON(d, DOC, schema, "k");
    const md = exportMarkdown(d);
    expect(md).toContain("## Plan");
    expect(md).toContain("Ship **fast** and *safe*, see [docs](https://example.com) or `x()`");
    expect(md).toMatch(/- one\n- two/);
    expect(md).toContain("3. three");
    expect(md).toContain("- [x] done");
    expect(md).toContain("- [ ] todo");
    expect(md).toContain("> quoted");
    expect(md).toContain("```ts\nconst a = 1 < 2;\n```");
    expect(md).toContain("---");
    expect(md).toContain("| A | B |");
    expect(md).toContain("| 1 | 2 |");
  });

  it("escapes text so user content can never become markup", () => {
    const d = new Y.Doc();
    seedFromProsemirrorJSON(d, { type: "doc", content: [p(text('<img src=x onerror="alert(1)">'))] }, schema, "x");
    const html = fragmentToHtml(getFragment(d));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("concurrent seeding of the same Markdown by two clients does not duplicate", () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    seedFromProsemirrorJSON(a, DOC, schema, "same");
    seedFromProsemirrorJSON(b, DOC, schema, "same");
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    expect(getFragment(a).length).toBe(DOC.content!.length);
    expect(exportMarkdown(a)).toBe(exportMarkdown(b));
  });

  it("never reseeds a doc that has content, and ignores empty seeds", () => {
    const d = new Y.Doc();
    getFragment(d).insert(0, [new Y.XmlElement("paragraph")]);
    expect(seedOnce(d, "x", (f) => f.insert(0, [new Y.XmlElement("paragraph")]))).toBe(false);
    expect(seedOnce(new Y.Doc(), "", () => undefined)).toBe(false);
    expect(seedOnce(new Y.Doc(), "k", () => undefined)).toBe(false); // build produced nothing
  });
});

describe("live collab client helpers", () => {
  it("maps provider status to hook status", () => {
    expect(mapStatus("connected")).toBe("live");
    expect(mapStatus("connecting")).toBe("connecting");
    expect(mapStatus("offline")).toBe("offline");
    expect(mapStatus("denied")).toBe("denied");
    expect(mapStatus("closed")).toBe("off");
    expect(statusForRoomError(new ShareApiError(404, "x"))).toBe("offline");
    expect(statusForRoomError(new ShareApiError(401, "x"))).toBe("denied");
  });
  it("derives the collab URL", () => {
    expect(collabServerUrl("wss://c.example.com/collab/", null)).toBe("wss://c.example.com/collab");
    expect(collabServerUrl("javascript:alert(1)", null)).toBeNull();
    expect(collabServerUrl(undefined, { protocol: "https:", host: "app.io" })).toBe("wss://app.io/collab");
    expect(collabServerUrl("", { protocol: "http:", host: "localhost:3000" })).toBe("ws://localhost:3000/collab");
  });
  it("converts presence colours to the hex CollaborationCaret accepts", () => {
    expect(toHexColor("hsl(0 100% 50%)")).toBe("#ff0000");
    expect(toHexColor("#ABCDEF")).toBe("#abcdef");
    expect(toHexColor("red;x")).toBe("#6b7280");
  });
});
