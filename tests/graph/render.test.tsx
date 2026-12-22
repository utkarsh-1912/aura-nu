import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import GraphView from "../../src/features/graph/GraphView";
import { LocalGraph } from "../../src/features/graph/LocalGraph";

const notes = [
  { id: "a", title: "Alpha", content: "[[Beta]]" },
  { id: "b", title: "Beta", content: "" },
  { id: "c", title: "Gamma", content: "" },
];

describe("graph components (server render smoke)", () => {
  it("GraphView shows the honest empty state with no notes", () => {
    expect(renderToStaticMarkup(<GraphView notes={[]} onOpenNote={() => {}} />)).toContain("No notes yet");
  });
  it("GraphView explains when notes exist but none link", () => {
    const html = renderToStaticMarkup(<GraphView notes={[{ id: "x", title: "X", content: "" }]} onOpenNote={() => {}} />);
    expect(html).toContain("<canvas"); // orphans are shown by default
    expect(html).toContain("1 note · 0 links · 1 unlinked");
  });
  it("GraphView renders the keyboard list with a button per note", () => {
    const html = renderToStaticMarkup(<GraphView notes={notes} onOpenNote={() => {}} />);
    expect(html).toContain('aria-label="Notes in the graph"');
    expect(html).toContain("Show local graph for Alpha");
    expect(html).toContain("3 notes · 1 link · 1 unlinked");
  });
  it("LocalGraph lists neighbours or explains there are none", () => {
    expect(renderToStaticMarkup(<LocalGraph noteId="a" notes={notes} onOpenNote={() => {}} />)).toContain("Beta");
    expect(renderToStaticMarkup(<LocalGraph noteId="c" notes={notes} onOpenNote={() => {}} />)).toContain("No links to or from this note yet");
  });
});
