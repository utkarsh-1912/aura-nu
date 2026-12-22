import { describe, expect, it } from "vitest";
import { AskError, answerToMarkdown, askWorkspace, createSseParser, errorFromResponse, splitCitations, type AskSource } from "../../src/features/ask/askClient";
import { discoverSso, isSsoEnabled, isSsoRequired } from "../../src/features/sso/api";

const src: AskSource = { n: 1, noteId: "n1", title: "Plan", quote: "Ships in March.", heading: null, startLine: 0, endLine: 2, score: 0.1 };

function sseResponse(chunks: string[]) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const ch of chunks) c.enqueue(enc.encode(ch));
      c.close();
    },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

describe("ask client", () => {
  it("SSE parser handles events split across chunks and CRLF", () => {
    const got: Array<[string, string]> = [];
    const p = createSseParser((e, d) => got.push([e, d]));
    p.feed("event: delta\r\ndata: {\"te");
    p.feed("xt\":\"a\"}\r\n\r\n: comment\n\nevent: done\ndata: {}\n");
    p.end();
    expect(got).toEqual([["delta", '{"text":"a"}'], ["done", "{}"]]);
  });

  it("askWorkspace streams sources, deltas and done", async () => {
    const seen: string[] = [];
    const res = await askWorkspace({
      question: "when",
      fetchFn: async () => sseResponse([
        `event: sources\ndata: ${JSON.stringify({ sources: [src] })}\n\n`,
        `event: delta\ndata: {"text":"March "}\n\nevent: delta\ndata: {"text":"[1]"}\n\n`,
        `event: done\ndata: ${JSON.stringify({ answer: "March [1]", noResults: false, sources: [src], citations: [src] })}\n\n`,
      ]),
      onEvent: (e) => seen.push(e.type),
    });
    expect(seen).toEqual(["sources", "delta", "delta", "done"]);
    expect(res.citations[0].noteId).toBe("n1");
  });

  it("stream error events become typed AskErrors", async () => {
    await expect(askWorkspace({ question: "q", fetchFn: async () => sseResponse([`event: error\ndata: {"code":"TIMEOUT"}\n\n`]) })).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("maps HTTP errors to typed codes", () => {
    expect(errorFromResponse(429, { error: "quota_exceeded", resetsAt: "2027-01-01T00:00:00Z" })).toMatchObject({ code: "QUOTA_EXCEEDED", resetsAt: "2027-01-01T00:00:00Z" });
    expect(errorFromResponse(403, { code: "POLICY_BLOCKED", error: "x", sources: [src] }).sources).toHaveLength(1);
    expect(errorFromResponse(503, { code: "AI_UNAVAILABLE" }).code).toBe("AI_UNAVAILABLE");
    expect(errorFromResponse(401, {}).code).toBe("UNAUTHENTICATED");
    expect(errorFromResponse(429, { code: "RATE_LIMITED" }).code).toBe("RATE_LIMITED");
    expect(errorFromResponse(500, {})).toBeInstanceOf(AskError);
  });

  it("splits only known citation markers and renders markdown", () => {
    expect(splitCitations("a [1] b [3]", [src])).toEqual([{ text: "a " }, { n: 1, source: src }, { text: " b [3]" }]);
    expect(answerToMarkdown("when", { answer: "March [1]", citations: [src], sources: [src] })).toContain('1. [[Plan]]: "Ships in March."');
  });
});

describe("sso client", () => {
  it("is shown only when VITE_AUTH_PROVIDERS lists sso", () => {
    expect(isSsoEnabled("google")).toBe(false);
    expect(isSsoEnabled("google, SSO")).toBe(true);
    expect(isSsoEnabled(undefined)).toBe(false);
  });
  it("discovery maps responses", async () => {
    const ok = await discoverSso("a@acme.com", async () => new Response(JSON.stringify({ providerId: "saml.acme" }), { status: 200 }));
    expect(ok).toEqual({ ok: true, providerId: "saml.acme", type: "saml" });
    const none = await discoverSso("a@acme.com", async () => new Response("{}", { status: 404 }));
    expect(none).toMatchObject({ ok: false, code: "SSO_NOT_CONFIGURED" });
    expect(await discoverSso("bad")).toMatchObject({ ok: false, code: "INVALID_EMAIL" });
  });
  it("recognises the enforcement rejection", () => {
    expect(isSsoRequired(403, { code: "SSO_REQUIRED", providerId: "saml.acme" })).toBe(true);
    expect(isSsoRequired(403, { error: "Insufficient role" })).toBe(false);
  });
});
