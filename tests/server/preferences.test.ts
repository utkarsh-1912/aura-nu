// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import { requireAuth } from "../../server/auth";
import { createPreferencesRouter, createPreferencesStore, validatePreferencesPatch, MAX_PREFERENCES_BYTES } from "../../server/preferences";
import { authConfig, bearer } from "./harness";

const onboarding = { workspaceName: "Acme", role: "Product", teamSize: "2-10", useCase: "projects", completedAt: "2026-11-01T10:00:00.000Z" };
const smart = { id: "sf1", name: "Pinned", rule: { type: "cond", field: "pinned", op: "is", value: true } };

let clock = 1_000;
async function makeApp(store = createPreferencesStore({ dataDir: "unused", memory: true, now: () => clock })) {
  const cfg = await authConfig();
  const app = express();
  app.use(express.json({ limit: "100kb" }));
  app.use("/api", requireAuth(() => cfg));
  app.use("/api/me", createPreferencesRouter({ store, log: () => undefined }));
  return app;
}

describe("GET/PUT /api/me/preferences", () => {
  beforeEach(() => {
    clock = 1_000;
  });

  it("401 for signed-out and bad-token callers", async () => {
    const app = await makeApp();
    expect((await request(app).get("/api/me/preferences")).status).toBe(401);
    expect((await request(app).put("/api/me/preferences").send({ theme: "dark" })).status).toBe(401);
    expect((await request(app).get("/api/me/preferences").set({ Authorization: "Bearer not.a.jwt" })).status).toBe(401);
  });

  it("returns null before the first write, then the merged record with a server timestamp", async () => {
    const app = await makeApp();
    const h = await bearer("a@corp.com");
    const empty = await request(app).get("/api/me/preferences").set(h);
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ preferences: null });

    const put = await request(app).put("/api/me/preferences").set(h).send({ onboarding, auraMode: "ocean", theme: "dark", updatedAt: 5 });
    expect(put.status).toBe(200);
    expect(put.body.preferences).toEqual({ onboarding, auraMode: "ocean", theme: "dark", updatedAt: 1_000 });

    clock = 2_000;
    const put2 = await request(app).put("/api/me/preferences").set(h).send({ flags: { "aura-flag-tiptap-editor": true }, smartFolders: [smart] });
    expect(put2.body.preferences).toMatchObject({ onboarding, auraMode: "ocean", theme: "dark", flags: { "aura-flag-tiptap-editor": true }, updatedAt: 2_000 });
    expect(put2.body.preferences.smartFolders[0]).toMatchObject({ id: "sf1", name: "Pinned" });

    const got = await request(app).get("/api/me/preferences").set(h);
    expect(got.body.preferences).toEqual(put2.body.preferences);
  });

  it("last write wins per field and updatedAt is monotonic", async () => {
    const app = await makeApp();
    const h = await bearer("a@corp.com");
    clock = 5_000;
    await request(app).put("/api/me/preferences").set(h).send({ theme: "dark" });
    clock = 4_000; // server clock stepped back
    const r = await request(app).put("/api/me/preferences").set(h).send({ theme: "light" });
    expect(r.body.preferences.theme).toBe("light");
    expect(r.body.preferences.updatedAt).toBe(5_001);
  });

  it("isolates users and normalises email case", async () => {
    const app = await makeApp();
    await request(app).put("/api/me/preferences").set(await bearer("a@corp.com")).send({ theme: "dark" });
    expect((await request(app).get("/api/me/preferences").set(await bearer("b@corp.com"))).body.preferences).toBeNull();
    expect((await request(app).get("/api/me/preferences").set(await bearer("A@Corp.com"))).body.preferences.theme).toBe("dark");
  });

  it.each([
    [{ theme: "blue" }],
    [{ auraMode: "Not A Mode!" }],
    [{ flags: { x: "yes" } }],
    [{ flags: { "bad key!": true } }],
    [{ onboarding: { ...onboarding, workspaceName: " " } }],
    [{ onboarding: { ...onboarding, completedAt: "not a date" } }],
    [{ smartFolders: [{ id: "x", name: "y", rule: { type: "cond", field: "nope", op: "is", value: 1 } }] }],
    [{ smartFolders: [smart, smart] }],
    [{ somethingElse: 1 }],
    [[1, 2]],
  ])("400 on invalid body %j", async (body) => {
    const app = await makeApp();
    const r = await request(app).put("/api/me/preferences").set(await bearer("a@corp.com")).send(body as object);
    expect(r.status).toBe(400);
  });

  it("413 when the preferences exceed the size bound", () => {
    const flags: Record<string, boolean> = {};
    const v = validatePreferencesPatch({ smartFolders: [{ ...smart, name: "x".repeat(MAX_PREFERENCES_BYTES) }], flags });
    expect(v).toEqual({ ok: false, error: "payload_too_large" });
  });

  it("persists across store instances with the file backend", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aura-prefs-"));
    try {
      const s1 = createPreferencesStore({ dataDir: dir });
      await s1.patch("a@corp.com", { onboarding, theme: "system" });
      const s2 = createPreferencesStore({ dataDir: dir });
      expect(await s2.get("a@corp.com")).toMatchObject({ onboarding, theme: "system" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
