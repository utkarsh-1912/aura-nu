import { describe, it, expect } from "vitest";
import { findMatches, replaceAll, replaceNth, stepMatch, buildFindRegExp, MAX_MATCHES } from "../../src/features/editor/findReplace";

const md = "# Plan\n\nThe plan is a **plan**. See [[Plan B]] and `plan()`.\n- [ ] planning";

describe("findMatches", () => {
  it("is case-insensitive by default and finds every occurrence in Markdown source", () => {
    expect(findMatches(md, "plan")).toHaveLength(6);
  });
  it("supports case-sensitive search", () => {
    expect(findMatches(md, "Plan", { caseSensitive: true })).toHaveLength(2);
  });
  it("supports whole-word search (unicode-aware)", () => {
    expect(findMatches(md, "plan", { wholeWord: true })).toHaveLength(5);
    expect(findMatches("café cafés", "café", { wholeWord: true })).toEqual([{ index: 0, length: 4 }]);
  });
  it("treats regex metacharacters literally", () => {
    expect(findMatches("a.b axb a.b", "a.b")).toEqual([{ index: 0, length: 3 }, { index: 8, length: 3 }]);
    expect(findMatches(md, "[[Plan B]]")).toHaveLength(1);
    expect(findMatches("(x) (x)", "(x)")).toHaveLength(2);
  });
  it("returns [] for empty query or text", () => {
    expect(findMatches(md, "")).toEqual([]);
    expect(findMatches("", "x")).toEqual([]);
    expect(buildFindRegExp("")).toBeNull();
  });
  it("caps the number of matches", () => {
    expect(findMatches("a".repeat(MAX_MATCHES + 50), "a")).toHaveLength(MAX_MATCHES);
  });
});

describe("replace", () => {
  it("replaceAll replaces literally and reports the count", () => {
    const r = replaceAll(md, "plan", "goal", { wholeWord: true });
    expect(r.count).toBe(5);
    expect(r.text).toContain("**goal**");
    expect(r.text).toContain("[[goal B]]");
    expect(r.text).toContain("planning");
    expect(replaceAll("a$b", "a", "$&$1").text).toBe("$&$1$b");
  });
  it("replaceAll with no match returns the same text", () => {
    expect(replaceAll(md, "nothing", "x")).toEqual({ text: md, count: 0 });
  });
  it("replaceNth replaces only the chosen match", () => {
    expect(replaceNth("x x x", "x", "y", 1).text).toBe("x y x");
    expect(replaceNth("x x x", "x", "y", 5)).toEqual({ text: "x x x", replaced: false });
  });
  it("stepMatch wraps both ways", () => {
    expect(stepMatch(0, 3, 1)).toBe(1);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(0, 0, 1)).toBe(0);
  });
});
