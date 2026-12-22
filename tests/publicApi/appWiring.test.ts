/**
 * Reproduces the server/app.ts composition documented in docs/handoff/public-api.md: the real Firebase middleware
 * (production mode, test JWKS) on /api with the bypassFirebaseAuth skip, then the PAT routers and a stand-in for an
 * ordinary Firebase-only route.
 */
import { describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { requireAuth, getUserEmail } from "../../server/auth";
import { MemoryNoteStore } from "../../server/noteStore";
import { MemoryCollection } from "../../server/persist";
import { TokenService, bypassFirebaseAuth, createTokenAdminRouter, type TokenRecord } from "../../server/publicApi/tokens";
import { createPublicApiRouter } from "../../server/publicApi/router";
import { createMcpRouter } from "../../server/mcp/router";
import { authConfig, bearer } from "../server/harness";

async function buildApp() {
  const cfg = await authConfig();
  const tokens = new TokenService({ collection: new MemoryCollection<TokenRecord>(), perMinute: 0 });
  const notes = new MemoryNoteStore();
  const app = express();
  app.use(express.json());
  const auth = requireAuth(() => cfg);
  app.use("/api", (req, res, next) => {
    if (req.path === "/health" || req.path === "/sso/discover" || bypassFirebaseAuth(req)) return next();
    void auth(req, res, next);
  });
  app.get("/api/v2/whoami", (req, res) => void res.json({ email: getUserEmail(req) ?? null }));
  app.use("/api/developer/tokens", createTokenAdminRouter({ tokens }));
  app.use("/api/v1", createPublicApiRouter({ tokens, notes }));
  app.use("/api/mcp", createMcpRouter({ tokens, notes }));
  return app;
}

describe("app wiring with the Firebase skip", () => {
  it("a Firebase session mints a PAT; the PAT works on /api/v1 and /api/mcp only", async () => {
    const app = await buildApp();
    const fb = await bearer("dev@acme.com");
    const created = await request(app).post("/api/developer/tokens").set(fb).send({ name: "CLI", scopes: ["notes:read", "notes:write"], expiresInDays: 30 });
    expect(created.status).toBe(201);
    const pat = { Authorization: `Bearer ${created.body.token}` };

    const c = await request(app).post("/api/v1/notes").set(pat).send({ title: "via PAT" });
    expect(c.status).toBe(201);
    expect((await request(app).get("/api/v1/me").set(pat)).body.data.email).toBe("dev@acme.com");
    const mcp = await request(app).post("/api/mcp").set(pat).send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(mcp.status).toBe(200);
    expect(mcp.body.result.tools.length).toBeGreaterThan(0);

    // A PAT on any other /api route goes to Firebase and is rejected; nothing runs without an identity.
    const other = await request(app).get("/api/v2/whoami").set(pat);
    expect(other.status).toBe(401);
    // Tokens cannot mint tokens.
    expect((await request(app).post("/api/developer/tokens").set(pat).send({ name: "x", scopes: ["search"] })).status).toBe(401);
    // A Firebase session is not accepted by the PAT routers.
    const v1fb = await request(app).get("/api/v1/notes").set(fb);
    expect(v1fb.status).toBe(401);
    expect(v1fb.body.error.code).toBe("invalid_token");
    // The OpenAPI document is public.
    expect((await request(app).get("/api/v1/openapi.json")).status).toBe(200);
    expect((await request(app).get("/api/v2/whoami").set(fb)).body.email).toBe("dev@acme.com");
  });
});
