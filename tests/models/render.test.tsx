import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ModelManagerSection from "../../src/features/models/ModelManagerSection";

describe("ModelManagerSection (server render smoke)", () => {
  it("renders the catalog with licenses, commercial flags and pull commands, and the local-only notice", () => {
    const html = renderToStaticMarkup(<ModelManagerSection policy="local-only" fetchImpl={async () => { throw new TypeError("offline"); }} />);
    expect(html).toContain("Your organization requires local-only AI");
    expect(html).toContain("microsoft/Phi-4-mini-instruct");
    expect(html).toContain("ollama pull phi4-mini:3.8b");
    expect(html).toContain("Commercial use: no");
    expect(html).toContain("Not measured");
    expect(html).not.toContain("Installed");
  });
});
