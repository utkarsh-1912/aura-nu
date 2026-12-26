import { describe, expect, it, vi } from "vitest";
import { createLocalAskRunner, mustRunLocally } from "../../src/features/ask/localAsk";
import { AskError } from "../../src/features/ask/askClient";

const notes = [{ id: "n1", title: "Q1 plan", content: "Budget is 40k." }, { id: "n2", title: "", content: "Other" }];

function fakeAsk(answer = "Budget is 40k [1].") {
  return {
    indexed: 2,
    index: vi.fn(async () => ({ indexed: 2, skipped: 0 })),
    ask: vi.fn(async () => ({
      answer, model: "llama3.2", mode: "lexical" as const, flagged: [],
      citations: answer ? [{ noteId: "n1", chunkId: "n1:0", startLine: 1, endLine: 1, heading: null, score: 1.2, snippet: "Budget is 40k." }] : [],
    })),
  };
}

describe("on-device Ask", () => {
  it("routes: blocked throws POLICY_BLOCKED with the reason, local runs here, server falls through", () => {
    expect(() => mustRunLocally({ target: "blocked", reason: "No local runtime." })).toThrow(AskError);
    try { mustRunLocally({ target: "blocked", reason: "No local runtime." }); } catch (e) { expect((e as AskError).code).toBe("POLICY_BLOCKED"); }
    expect(mustRunLocally({ target: "local", reason: "" })).toBe(true);
    expect(mustRunLocally({ target: "server", reason: "" })).toBe(false);
  });

  it("indexes once, answers with sources shaped like the server's, and re-indexes when notes change", async () => {
    const engine = fakeAsk();
    const createAsk = vi.fn(() => engine as never);
    const opts = { route: () => ({ target: "local" as const, reason: "" }), createAsk, notes };
    const run = createLocalAskRunner(opts);
    const r = await run("What is the budget?");
    expect(r).toMatchObject({ answer: "Budget is 40k [1].", noResults: false, provider: "local", model: "llama3.2" });
    expect(r.sources[0]).toMatchObject({ n: 1, noteId: "n1", title: "Q1 plan", quote: "Budget is 40k." });
    await run("Again?");
    expect(engine.index).toHaveBeenCalledTimes(1);
    opts.notes = [...notes];
    await run("After an edit?");
    expect(createAsk).toHaveBeenCalledTimes(2);
  });

  it("reports no results honestly and turns runtime failures into AI_UNAVAILABLE", async () => {
    const empty = createLocalAskRunner({ route: () => ({ target: "local", reason: "" }), createAsk: () => fakeAsk("") as never, notes });
    expect(await empty("Unknown?")).toMatchObject({ answer: null, noResults: true });

    const broken = { ...fakeAsk(), ask: async () => { throw new Error("connection refused"); } };
    const run = createLocalAskRunner({ route: () => ({ target: "local", reason: "" }), createAsk: () => broken as never, notes });
    await expect(run("x")).rejects.toMatchObject({ code: "AI_UNAVAILABLE" });
  });
});
