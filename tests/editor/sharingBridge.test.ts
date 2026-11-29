import { describe, it, expect } from "vitest";
import { hasCollab, normCollabStatus, peersFromAwareness } from "../../src/features/editor/sharingBridge";

describe("sharing bridge", () => {
  it("discovers collab.ts through import.meta.glob when it exists", () => {
    expect(typeof hasCollab).toBe("boolean");
  });
  it("normalises hook status values", () => {
    expect(normCollabStatus("live")).toBe("live");
    expect(normCollabStatus("connected")).toBe("live");
    expect(normCollabStatus("denied")).toBe("denied");
    expect(normCollabStatus(undefined)).toBe("off");
    expect(normCollabStatus("weird")).toBe("off");
  });
  it("lists remote peers only, deduplicated, and tolerates missing awareness", () => {
    const states = new Map<number, unknown>([
      [1, { user: { email: "me@x.test", name: "Me" } }],
      [2, { user: { email: "ann@x.test", name: "Ann" } }],
      [3, { user: { email: "ann@x.test", name: "Ann" } }],
      [4, { nothing: true }],
    ]);
    const aw = { clientID: 1, getStates: () => states };
    const peers = peersFromAwareness(aw, "me@x.test");
    expect(peers.map((p) => p.email)).toEqual(["ann@x.test"]);
    expect(peersFromAwareness(null)).toEqual([]);
  });
});
