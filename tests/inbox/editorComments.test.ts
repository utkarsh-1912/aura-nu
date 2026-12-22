import { describe, it, expect } from "vitest";
import { commentButtonPosition } from "../../src/editor/AuraEditor";

const vp = { width: 1280, height: 800 };
const at = (left: number, top: number) => ({ left, top, bottom: top + 18 });

describe("commentButtonPosition", () => {
  it("centres above a single-line selection", () => {
    expect(commentButtonPosition(at(400, 300), at(600, 300), vp)).toEqual({ left: 448, top: 260 });
  });
  it("anchors to the start of a multi-line selection", () => {
    expect(commentButtonPosition(at(400, 300), at(200, 340), vp).left).toBe(348);
  });
  it("flips below when there is no room above, and clamps to the viewport", () => {
    expect(commentButtonPosition(at(2, 10), at(20, 10), vp)).toEqual({ left: 8, top: 36 });
    expect(commentButtonPosition(at(1270, 300), at(1279, 300), vp).left).toBe(1280 - 104 - 8);
  });
});
