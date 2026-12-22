import { beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { requireAuth, type AuthConfig } from "../../server/auth";
import { ORG_ADMINS, requireOrgRole, type OrgRole } from "../../server/orgAccess";
import { createCollectionFactory } from "../../server/persist";
import {
  TXT_PREFIX, createSsoAdminRouter, createSsoEnforcement, createSsoPublicRouter, ssoStoreFromFactory, type SsoStore,
} from "../../server/sso";

const PROJECT = "aura-sso-test";
let priv: CryptoKey;
let cfg: AuthConfig;

beforeAll(async () => {
  const kp = await generateKeyPair("RS256");
  priv = kp.privateKey as CryptoKey;
  const jwk = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  cfg = { projectId: PROJECT, production: true, jwks: createLocalJWKSet({ keys: [jwk] }) };
});

const token = (email: string, provider: string) =>
  new SignJWT({ email, firebase: { sign_in_provider: provider } })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(`https://securetoken.google.com/${PROJECT}`)
    .setAudience(PROJECT)
    .setSubject(email)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(priv);

const ROLES: Record<string, Record<string, OrgRole>> = {
  acme: { "owner@acme.com": "OrgOwner", "member@acme.com": "Member" },
  rival: { "boss@rival.io": "OrgOwner" },
};

function build(dns: Record<string, string[][]> = {}, exempt: string[] = []) {
  const store: SsoStore = ssoStoreFromFactory(createCollectionFactory({ dataDir: "", memory: true }));
  const app = express();
  app.use(express.json());
  app.use("/api/sso", createSsoPublicRouter({ store, perMinute: 0 })); // public, before auth
  app.use("/api", requireAuth(() => cfg));
  app.use("/api", createSsoEnforcement({ store, exemptEmails: exempt, cacheTtlMs: 0 }));
  const access = requireOrgRole(ORG_ADMINS, {
    getRole: async (orgId, email) => ROLES[orgId]?.[email] ?? null, available: () => true, production: true,
  });
  app.use("/api/org", createSsoAdminRouter({ store, access, authConfig: () => cfg, resolveTxt: async (d) => dns[d] ?? [] }));
  app.get("/api/ping", (_req, res) => void res.json({ ok: true }));
  return { app, store, dns };
}

const auth = async (email: string, provider = "password") => ({ Authorization: `Bearer ${await token(email, provider)}` });

async function configure(app: express.Express, dns: Record<string, string[][]>, enforce = false) {
  const owner = await auth("owner@acme.com");
  const put = await request(app).put("/api/org/acme/sso").set(owner).send({ type: "saml", providerId: "saml.acme", domains: ["acme.com"], enabled: true });
  expect(put.status).toBe(200);
  const tok = put.body.config.domains[0].token;
  dns["acme.com"] = [[`${TXT_PREFIX}${tok}`]];
  expect((await request(app).post("/api/org/acme/sso/verify-domain").set(owner).send({ domain: "acme.com" })).status).toBe(200);
  if (enforce) {
    const t = await request(app).post("/api/org/acme/sso/test").set(owner).send({ idToken: await token("owner@acme.com", "saml.acme") });
    expect(t.status).toBe(200);
    const e = await request(app).put("/api/org/acme/sso").set(owner).send({ type: "saml", providerId: "saml.acme", domains: ["acme.com"], enabled: true, enforce: true });
    expect(e.status).toBe(200);
  }
}

describe("SSO discovery", () => {
  it("answers only for verified domains, with the provider id and nothing else", async () => {
    const { app, dns } = build();
    const owner = await auth("owner@acme.com");
    await request(app).put("/api/org/acme/sso").set(owner).send({ type: "saml", providerId: "saml.acme", domains: ["acme.com"] });

    const unverified = await request(app).get("/api/sso/discover").query({ email: "a@acme.com" });
    const unknown = await request(app).get("/api/sso/discover").query({ email: "a@nobody.org" });
    expect(unverified.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(unverified.body).toEqual(unknown.body); // no difference between "unverified" and "unknown"

    await configure(app, dns);
    const ok = await request(app).get("/api/sso/discover").query({ email: "Someone@ACME.com" });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ providerId: "saml.acme" });
    expect(JSON.stringify(ok.body)).not.toMatch(/acme"?:|orgId|enforce|Acme Corp/);
  });

  it("rejects malformed email and needs no auth", async () => {
    const { app } = build();
    expect((await request(app).get("/api/sso/discover").query({ email: "nope" })).status).toBe(400);
  });

  it("a disabled config is not discoverable", async () => {
    const { app, dns } = build();
    await configure(app, dns);
    await request(app).put("/api/org/acme/sso").set(await auth("owner@acme.com")).send({ type: "saml", providerId: "saml.acme", domains: ["acme.com"], enabled: false });
    expect((await request(app).get("/api/sso/discover").query({ email: "a@acme.com" })).status).toBe(404);
  });

  it("rate limits discovery", async () => {
    const store = ssoStoreFromFactory(createCollectionFactory({ dataDir: "", memory: true }));
    const app = express().use("/api/sso", createSsoPublicRouter({ store, perMinute: 2 }));
    await request(app).get("/api/sso/discover").query({ email: "a@x.com" });
    await request(app).get("/api/sso/discover").query({ email: "a@x.com" });
    expect((await request(app).get("/api/sso/discover").query({ email: "a@x.com" })).status).toBe(429);
  });
});

describe("SSO admin routes", () => {
  it("members get 403, non-members 404, unauthenticated 401", async () => {
    const { app } = build();
    expect((await request(app).get("/api/org/acme/sso").set(await auth("member@acme.com"))).status).toBe(403);
    expect((await request(app).put("/api/org/acme/sso").set(await auth("member@acme.com")).send({ type: "saml", providerId: "saml.x", domains: [] })).status).toBe(403);
    expect((await request(app).get("/api/org/acme/sso").set(await auth("stranger@else.com"))).status).toBe(404);
    expect((await request(app).get("/api/org/acme/sso")).status).toBe(401);
  });

  it("validates provider ids and refuses public mail domains", async () => {
    const { app } = build();
    const owner = await auth("owner@acme.com");
    expect((await request(app).put("/api/org/acme/sso").set(owner).send({ type: "saml", providerId: "oidc.acme", domains: [] })).status).toBe(400);
    expect((await request(app).put("/api/org/acme/sso").set(owner).send({ type: "oidc", providerId: "oidc.okta", domains: ["gmail.com"] })).status).toBe(400);
  });

  it("verification needs the TXT record, and a domain can only belong to one org", async () => {
    const { app, dns } = build();
    const owner = await auth("owner@acme.com");
    await request(app).put("/api/org/acme/sso").set(owner).send({ type: "saml", providerId: "saml.acme", domains: ["acme.com"] });
    const missing = await request(app).post("/api/org/acme/sso/verify-domain").set(owner).send({ domain: "acme.com" });
    expect(missing.status).toBe(422);
    await configure(app, dns);

    const boss = await auth("boss@rival.io");
    const put = await request(app).put("/api/org/rival/sso").set(boss).send({ type: "oidc", providerId: "oidc.rival", domains: ["acme.com"] });
    dns["acme.com"].push([`${TXT_PREFIX}${put.body.config.domains[0].token}`]);
    const taken = await request(app).post("/api/org/rival/sso/verify-domain").set(boss).send({ domain: "acme.com" });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe("SSO_DOMAIN_TAKEN");
  });

  it("enforce requires a verified domain and a successful test sign-in with that provider", async () => {
    const { app, dns } = build();
    const owner = await auth("owner@acme.com");
    await configure(app, dns);
    const body = { type: "saml", providerId: "saml.acme", domains: ["acme.com"], enabled: true, enforce: true };
    const noTest = await request(app).put("/api/org/acme/sso").set(owner).send(body);
    expect(noTest.status).toBe(409);
    expect(noTest.body.code).toBe("SSO_TEST_REQUIRED");

    const wrong = await request(app).post("/api/org/acme/sso/test").set(owner).send({ idToken: await token("owner@acme.com", "google.com") });
    expect(wrong.status).toBe(422);
    const forged = await request(app).post("/api/org/acme/sso/test").set(owner).send({ idToken: "x.y.z" });
    expect(forged.status).toBe(401);

    const ok = await request(app).post("/api/org/acme/sso/test").set(owner).send({ idToken: await token("owner@acme.com", "saml.acme") });
    expect(ok.status).toBe(200);
    expect((await request(app).put("/api/org/acme/sso").set(await auth("owner@acme.com", "saml.acme")).send(body)).status).toBe(200);
  });
});

describe("SSO enforcement middleware", () => {
  it("rejects password and Google tokens for an enforced domain, allows the SSO provider", async () => {
    const { app, dns } = build({}, ["breakglass@acme.com"]);
    await configure(app, dns, true);
    const pw = await request(app).get("/api/ping").set(await auth("member@acme.com", "password"));
    expect(pw.status).toBe(403);
    expect(pw.body).toMatchObject({ code: "SSO_REQUIRED", providerId: "saml.acme" });
    expect((await request(app).get("/api/ping").set(await auth("member@acme.com", "google.com"))).status).toBe(403);
    expect((await request(app).get("/api/ping").set(await auth("member@acme.com", "saml.acme"))).status).toBe(200);
    expect((await request(app).get("/api/ping").set(await auth("member@acme.com", "saml.other"))).status).toBe(403);
    // Other domains and break-glass accounts are unaffected.
    expect((await request(app).get("/api/ping").set(await auth("someone@elsewhere.com", "password"))).status).toBe(200);
    expect((await request(app).get("/api/ping").set(await auth("breakglass@acme.com", "password"))).status).toBe(200);
  });

  it("does nothing while SSO is configured but not enforced", async () => {
    const { app, dns } = build();
    await configure(app, dns, false);
    expect((await request(app).get("/api/ping").set(await auth("member@acme.com", "password"))).status).toBe(200);
  });
});
