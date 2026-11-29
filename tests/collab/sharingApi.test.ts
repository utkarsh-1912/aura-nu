// @vitest-environment node
import { describe, it, expect } from "vitest";
import {
  ShareApiError, changeRole, expiryFrom, formatExpiry, partitionGrants, shareErrorMessage, shareLinkUrl, sharesApi,
  validateInviteEmail, roleCanEdit, type ShareGrant,
} from "../../src/features/sharing/api";
import { readShareToken } from "../../src/features/sharing/SharedWithMeSection";

const json = (status: number, body: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const grant = (over: Partial<ShareGrant>): ShareGrant => ({
  id: "g", resourceType: "note", principal: { type: "user", email: "b@x.io" }, role: "Viewer",
  expiresAt: null, createdAt: 1, createdBy: "a@x.io", via: null, ...over,
});

describe("sharing api client", () => {
  it("shapes requests", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const f = async (url: string, init?: RequestInit) => { calls.push({ url, init }); return json(201, { grant: grant({}), roomId: "note:x" }); };
    await sharesApi.inviteUser("my note/1", "b@x.io", "Editor", 123, f);
    expect(calls[0].url).toBe("/api/v2/shares/note/my%20note%2F1/grants");
    expect(calls[0].init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ principal: { type: "user", email: "b@x.io" }, role: "Editor", expiresAt: 123 });
    expect((calls[0].init?.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    await sharesApi.createLink("n", "Viewer", null, f);
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({ principal: { type: "link" }, role: "Viewer" });
    await changeRole("n", grant({ expiresAt: 99 }), "Commenter", f);
    expect(JSON.parse(String(calls[2].init?.body))).toMatchObject({ role: "Commenter", expiresAt: 99 });
    expect(() => changeRole("n", grant({ principal: { type: "link", linkId: "l" } }), "Editor", f)).toThrow();
  });

  it("maps errors (503 links off, 403 not owner, network)", async () => {
    await expect(sharesApi.createLink("n", "Viewer", null, async () => json(503, { error: "x" }))).rejects.toMatchObject({ status: 503 });
    await expect(sharesApi.listGrants("n", async () => json(403, { error: "Only the owner can manage sharing" }))).rejects.toMatchObject({ status: 403, message: "Only the owner can manage sharing" });
    await expect(sharesApi.sharedWithMe(async () => { throw new TypeError("fetch failed"); })).rejects.toBeInstanceOf(ShareApiError);
    expect(await sharesApi.revoke("n", "g", async () => new Response(null, { status: 204 }))).toBeUndefined();
    expect(shareErrorMessage(500, "stack trace")).toBe("Something went wrong. Try again.");
  });

  it("validates emails and expiry", () => {
    expect(validateInviteEmail("")).toMatch(/Enter/);
    expect(validateInviteEmail("nope")).toMatch(/valid/);
    expect(validateInviteEmail("A@X.io", "a@x.io")).toMatch(/own/);
    expect(validateInviteEmail(" b@x.io ")).toBeNull();
    expect(expiryFrom("never", 0)).toBeNull();
    expect(expiryFrom("7d", 0)).toBe(7 * 86400_000);
    expect(formatExpiry(null)).toBe("");
    expect(formatExpiry(5, 10)).toBe("Expired");
    expect(formatExpiry(3 * 86400_000, 0)).toBe("Expires in 3 days");
  });

  it("partitions grants and builds links", () => {
    const { people, links } = partitionGrants([
      grant({ id: "2", principal: { type: "user", email: "z@x.io" } }),
      grant({ id: "1", principal: { type: "user", email: "a@x.io" } }),
      grant({ id: "l", principal: { type: "link", linkId: "l" }, createdAt: 5 }),
    ]);
    expect(people.map((p) => p.id)).toEqual(["1", "2"]);
    expect(links.map((l) => l.id)).toEqual(["l"]);
    expect(shareLinkUrl("a.b", "https://app.io/")).toBe("https://app.io/#share=a.b");
    expect(readShareToken("#share=abc.def-123")).toBe("abc.def-123");
    expect(readShareToken("#other=1")).toBeNull();
    expect(readShareToken("#share=<script>")).toBeNull();
    expect(roleCanEdit("Editor")).toBe(true);
    expect(roleCanEdit("Commenter")).toBe(false);
  });
});
