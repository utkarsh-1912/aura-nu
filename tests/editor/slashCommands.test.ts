import { describe, it, expect } from "vitest";
import { SLASH_COMMANDS, filterSlashCommands, detectSlashTrigger } from "../../src/features/editor/slashCommands";

describe("filterSlashCommands", () => {
  it("returns every command in registry order for an empty query", () => {
    expect(filterSlashCommands("").map((c) => c.id)).toEqual(SLASH_COMMANDS.map((c) => c.id));
    expect(filterSlashCommands("   ")).toHaveLength(SLASH_COMMANDS.length);
  });
  it("covers the parity set", () => {
    const ids = SLASH_COMMANDS.map((c) => c.id);
    for (const id of ["h1", "h2", "bullet", "ordered", "todo", "table", "code", "quote", "divider", "image", "wikilink"]) expect(ids).toContain(id);
  });
  it("ranks label prefixes first", () => {
    const r = filterSlashCommands("head");
    expect(r.slice(0, 3).map((c) => c.id)).toEqual(["h1", "h2", "h3"]);
  });
  it("matches keywords and is case-insensitive", () => {
    expect(filterSlashCommands("TODO")[0].id).toBe("todo");
    expect(filterSlashCommands("hr")[0].id).toBe("divider");
    expect(filterSlashCommands("ol")[0].id).toBe("ordered");
  });
  it("matches later words of a label", () => {
    expect(filterSlashCommands("note")[0].id).toBe("wikilink");
    expect(filterSlashCommands("list").map((c) => c.id)).toEqual(expect.arrayContaining(["bullet", "ordered"]));
  });
  it("returns nothing for an unknown query", () => {
    expect(filterSlashCommands("zzzz")).toEqual([]);
  });
});

describe("detectSlashTrigger", () => {
  it("fires at block start and after whitespace", () => {
    expect(detectSlashTrigger("/")).toEqual({ query: "", offset: 0 });
    expect(detectSlashTrigger("/hea")).toEqual({ query: "hea", offset: 0 });
    expect(detectSlashTrigger("some text /tab")).toEqual({ query: "tab", offset: 10 });
  });
  it("ignores slashes inside words, paths and after a space in the query", () => {
    expect(detectSlashTrigger("and/or")).toBeNull();
    expect(detectSlashTrigger("see /usr/bin")).toBeNull();
    expect(detectSlashTrigger("/head ing")).toBeNull();
    expect(detectSlashTrigger("1/2")).toBeNull();
  });
  it("caps the query length", () => {
    expect(detectSlashTrigger("/" + "a".repeat(32))).not.toBeNull();
    expect(detectSlashTrigger("/" + "a".repeat(33))).toBeNull();
  });
});
