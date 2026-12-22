// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import { createTestPostgres, type SqlClient } from "../../server/pg";
import { OrgStore } from "../../server/orgStore";
import { createPgNoteStore, MemoryNoteStore, type NoteStore } from "../../server/noteStore";
import { createCollectionFactory, MemoryCollection } from "../../server/persist";
import { requireOrgRole, ORG_ADMINS } from "../../server/orgAccess";
import { createSyncRouter } from "../../server/syncRoutes";
import type { NoteInput } from "../../src/core/sync";
import {
  createGovernance, createLegalHolds, checkSeats, csvField, keptVersions, validatePolicy, DAY_MS, MIN_AUDIT_DAYS,
  type Governance, type LegalHold, type SeatEntitlement,
} from "../../server/governance";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * DAY_MS).toISOString();
const OWNER = "owner@acme.test";
const ALICE = "alice@acme.test";
const BOB = "bob@acme.test";
const SECRET = "cron-secret-0123456789";

function note(id: string, over: Partial<NoteInput> = {}): NoteInput {
  return {
    id, workspaceId: "w", title: id, content: `body of ${id}`, tags: [], isPinned: false, isShared: false, isFavorite: false,
    folder: "inbox", createdAt: daysAgo(400), updatedAt: daysAgo(1), wordCount: 3, readingTime: 1, ...over,
  };
}

let sql: SqlClient;
let orgs: OrgStore;
let notes: NoteStore;
let gov: Governance;
let app: express.Express;
let orgId: string;
let entitlements: Map<string, SeatEntitlement>;
let collection: ReturnType<typeof createCollectionFactory>;

function build() {
  collection = createCollectionFactory({ dataDir: ".aura-test-unused", pg: () => sql });
  entitlements = new Map();
  gov = createGovernance({
    collection,
    sql: () => sql,
    notes,
    orgsOf: async (email) => (await orgs.membershipsOf(email)).map((m) => m.orgId),
    memberEmails: async (id) => (await orgs.membersOf(id)).map((m) => m.email),
    orgTier: async (id) => (await orgs.getOrg(id))?.tier ?? null,
    entitlement: async (id) => entitlements.get(id) ?? null,
    appendAudit: (e) => orgs.appendAudit(e),
    env: { CRON_SECRET: SECRET },
    now: () => NOW,
  });
  const a = express();
  a.use("/hooks/cron", gov.cronRouter);
  a.use(express.json());
  a.use("/api", (req, _res, next) => {
    (req as any).userEmail = String(req.headers["x-test-user"] ?? OWNER); // stands in for requireAuth
    next();
  });
  const asAdmin = requireOrgRole(ORG_ADMINS, { getRole: (o, e) => orgs.roleOf(o, e), available: () => true, production: true });
  a.use("/api/org/:orgId/governance", asAdmin, gov.adminRouter);
  // Same shape as the invite route in server/app.ts, with the seat guard inserted after asAdmin.
  a.post("/api/org/:orgId/invite", asAdmin, gov.seatGuard, async (req, res) => {
    res.status(201).json({ invited: await orgs.invite(req.params.orgId, req.body.emails, "Member") });
  });
  a.use("/api/v2", createSyncRouter(gov.guardNotes(notes)));
  app = a;
}

beforeAll(async () => {
  sql = await createTestPostgres();
});
afterAll(async () => {
  await sql.close();
});
beforeEach(async () => {
  await sql.query("DELETE FROM aura_docs");
  await sql.query("DELETE FROM aura_notes");
  await sql.query("DELETE FROM aura_note_counters");
  await sql.query("DELETE FROM aura_audit_logs");
  await sql.query("DELETE FROM aura_ask_embeddings");
  orgs = new OrgStore(sql);
  notes = createPgNoteStore(sql);
  build();
  orgId = (await orgs.createOrg({ name: "Acme", tier: "enterprise", ownerEmail: OWNER })).id;
  await orgs.invite(orgId, [ALICE, BOB], "Member");
});

const policyBody = {
  trashDays: 30,
  versions: { keepCount: 2, keepDays: 90 },
  ai: { promptsDays: 30, transcriptsDays: 60, audioDays: 7 },
  auditDays: MIN_AUDIT_DAYS,
};
const savePolicy = () => request(app).put(`/api/org/${orgId}/governance/retention`).send({ policy: policyBody });

async function seedUser(email: string) {
  await notes.put(email, note("old-trash", { isTrashed: true, updatedAt: daysAgo(45) }), null);
  await notes.put(email, note("new-trash", { isTrashed: true, updatedAt: daysAgo(5) }), null);
  await notes.put(email, note("versions", {
    versionHistory: [
      { timestamp: daysAgo(200), content: "v1" }, { timestamp: daysAgo(50), content: "v2" },
      { timestamp: daysAgo(20), content: "v3" }, { timestamp: daysAgo(10), content: "v4" },
    ],
  }), null);
  await notes.put(email, note("live"), null);
  await sql.query(
    `INSERT INTO aura_ask_embeddings (user_email, note_id, provider, model, chunk_index, rev, content_hash, vector)
     VALUES ($1, 'old-trash', 'p', 'm', 0, 1, 'h', '[]'::jsonb)`, [email]);
  const runs = collection<{ ownerEmail: string; createdAt: number }>("agent_runs");
  await runs.set(`${email}:r-old`, { ownerEmail: email, createdAt: NOW - 40 * DAY_MS });
  await runs.set(`${email}:r-new`, { ownerEmail: email, createdAt: NOW - 2 * DAY_MS });
  const meetings = collection<any>("meetings");
  await meetings.set(`m-old-${email}`, { owner: email, title: "Old", createdAt: daysAgo(90), updatedAt: daysAgo(90), note: { summary: "x" } });
  await meetings.set(`m-new-${email}`, { owner: email, title: "New", createdAt: daysAgo(3), updatedAt: daysAgo(3), note: { summary: "y" } });
  const segs = collection<any>("meeting_segments");
  await segs.set(`m-old-${email}:0`, { meetingId: `m-old-${email}`, owner: email, seq: 0, segments: [{ text: "hi" }] });
  await segs.set(`m-new-${email}:0`, { meetingId: `m-new-${email}`, owner: email, seq: 0, segments: [{ text: "yo" }] });
  const chunks = collection<any>("meeting_chunks");
  await chunks.set(`m-old-${email}:0`, { meetingId: `m-old-${email}`, owner: email, seq: 0, audio: "AAAA", status: "pending", uploadedAt: daysAgo(10) });
  await chunks.set(`m-new-${email}:0`, { meetingId: `m-new-${email}`, owner: email, seq: 0, audio: "BBBB", status: "done", uploadedAt: daysAgo(1) });
}

async function liveNotes(email: string) {
  return (await notes.changes(email, 0, 500)).notes.filter((n) => !n.deleted);
}

describe("retention policy", () => {
  it("validates periods, enforces the audit minimum and fills defaults", () => {
    expect(validatePolicy({ auditDays: 30 })).toMatchObject({ ok: false });
    expect(validatePolicy({ trashDays: 0 })).toMatchObject({ ok: false });
    expect(validatePolicy({ trashDays: 1.5 })).toMatchObject({ ok: false });
    const v = validatePolicy({ trashDays: 30 });
    expect(v).toMatchObject({ ok: true, value: { trashDays: 30, auditDays: MIN_AUDIT_DAYS, versions: { keepCount: null } } });
    expect(validatePolicy({ auditDays: null })).toMatchObject({ ok: true, value: { auditDays: null } });
  });

  it("keptVersions applies age then count, newest kept", () => {
    const h = [{ timestamp: daysAgo(100) }, { timestamp: daysAgo(30) }, { timestamp: daysAgo(20) }, { timestamp: "bad" }];
    expect(keptVersions(h, { keepDays: 60, keepCount: null }, NOW)).toHaveLength(3);
    expect(keptVersions(h, { keepDays: 60, keepCount: 2 }, NOW)).toEqual([{ timestamp: daysAgo(20) }, { timestamp: "bad" }]);
  });

  it("saves and reads the policy (admin only, audited)", async () => {
    const empty = await request(app).get(`/api/org/${orgId}/governance/retention`);
    expect(empty.body).toMatchObject({ saved: false, policy: { trashDays: null, auditDays: 365 } });
    expect((await request(app).put(`/api/org/${orgId}/governance/retention`).send({ policy: { auditDays: 10 } })).status).toBe(400);
    expect((await savePolicy().set("x-test-user", ALICE)).status).toBe(403);
    const saved = await savePolicy();
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ saved: true, updatedBy: OWNER, policy: policyBody });
    const { logs } = await orgs.auditLogs(orgId, { page: 1, limit: 10 });
    expect(logs.map((l) => l.action)).toContain("retention.policy_updated");
  });

  it("dry run counts without deleting; run purges what expired and is audited", async () => {
    await seedUser(ALICE);
    await orgs.appendAudit({ orgId, userEmail: ALICE, action: "old.event", resource: "x", timestamp: daysAgo(400) });
    await orgs.appendAudit({ orgId, userEmail: ALICE, action: "new.event", resource: "x", timestamp: daysAgo(10) });
    expect((await request(app).post(`/api/org/${orgId}/governance/retention/run`).send({ dryRun: true })).status).toBe(409); // no policy
    await savePolicy();

    const dry = await request(app).post(`/api/org/${orgId}/governance/retention/run`).send({ dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.body.dryRun).toBe(true);
    expect(dry.body.totals).toEqual({
      trashedNotes: 1, versionEntries: 2, notesTrimmed: 1, agentRuns: 1, transcripts: 1, meetingNotes: 1, audioChunks: 1, auditLogs: 1,
    });
    expect((await liveNotes(ALICE)).map((n) => n.id).sort()).toEqual(["live", "new-trash", "old-trash", "versions"]);

    const run = await request(app).post(`/api/org/${orgId}/governance/retention/run`).send({ dryRun: false });
    expect(run.body.totals).toMatchObject({ trashedNotes: 1, versionEntries: 2, agentRuns: 1, transcripts: 1, meetingNotes: 1, audioChunks: 1, auditLogs: 1 });
    expect(run.body.orgs[0].errors).toBe(0);

    const live = await liveNotes(ALICE);
    expect(live.map((n) => n.id).sort()).toEqual(["live", "new-trash", "versions"]);
    expect(live.find((n) => n.id === "versions")!.versionHistory!.map((v) => v.content)).toEqual(["v3", "v4"]);
    expect((await sql.query("SELECT 1 FROM aura_ask_embeddings")).rows).toHaveLength(0);
    expect((await collection<any>("agent_runs").all({ ownerEmail: ALICE })).map((r) => r.id)).toEqual([`${ALICE}:r-new`]);
    expect((await collection<any>("meeting_segments").all({ owner: ALICE })).map((r) => r.id)).toEqual([`m-new-${ALICE}:0`]);
    expect((await collection<any>("meetings").get(`m-old-${ALICE}`)).note).toBeNull();
    const oldChunk = await collection<any>("meeting_chunks").get(`m-old-${ALICE}:0`);
    expect(oldChunk).toMatchObject({ audio: null, status: "failed" });
    expect((await collection<any>("meeting_chunks").get(`m-new-${ALICE}:0`)).audio).toBe("BBBB");

    const actions = (await orgs.auditLogs(orgId, { page: 1, limit: 50 })).logs.map((l) => l.action);
    expect(actions).not.toContain("old.event");
    expect(actions).toEqual(expect.arrayContaining(["new.event", "retention.dry_run", "retention.purged"]));

    // Idempotent: nothing left to purge.
    const again = await gov.run(NOW, { orgId, dryRun: true });
    expect(again.totals.trashedNotes + again.totals.versionEntries + again.totals.agentRuns).toBe(0);
  });

  it("the cron endpoint needs CRON_SECRET and runs every org with a policy", async () => {
    await seedUser(ALICE);
    await savePolicy();
    const other = await orgs.createOrg({ name: "NoPolicy", tier: "team", ownerEmail: "x@other.test" });
    expect((await request(app).get("/hooks/cron/retention")).status).toBe(401);
    expect((await request(app).get("/hooks/cron/retention").set("Authorization", "Bearer wrong-secret-xxxxxxxx")).status).toBe(401);
    const dry = await request(app).get("/hooks/cron/retention?dryRun=1").set("Authorization", `Bearer ${SECRET}`);
    expect(dry.status).toBe(200);
    expect(dry.body.orgs.map((o: any) => o.orgId)).toEqual([orgId]);
    expect(dry.body.orgs.map((o: any) => o.orgId)).not.toContain(other.id);
    expect(dry.body.totals.trashedNotes).toBe(1);
    const real = await request(app).post("/hooks/cron/retention").set("Authorization", `Bearer ${SECRET}`);
    expect(real.body).toMatchObject({ dryRun: false, partial: false, totals: { trashedNotes: 1 } });
    expect((await liveNotes(ALICE)).map((n) => n.id)).not.toContain("old-trash");
  });

  it("answers 503 when CRON_SECRET is not set", async () => {
    const g = createGovernance({
      collection: createCollectionFactory({ memory: true, dataDir: "" }), sql: () => null, notes: new MemoryNoteStore(),
      orgsOf: async () => [], memberEmails: async () => [], orgTier: async () => null, appendAudit: async () => undefined, env: {},
    });
    const a = express();
    a.use("/hooks/cron", g.cronRouter);
    expect((await request(a).get("/hooks/cron/retention").set("Authorization", "Bearer anything")).body.error).toBe("CRON_NOT_CONFIGURED");
  });
});

describe("legal hold", () => {
  it("user hold: purge skips the user, permanent delete answers 409 LEGAL_HOLD until released", async () => {
    await seedUser(ALICE);
    await seedUser(BOB);
    await savePolicy();
    expect((await request(app).post(`/api/org/${orgId}/governance/holds`).send({ scope: "user", reason: "x" })).status).toBe(400);
    const placed = await request(app).post(`/api/org/${orgId}/governance/holds`).send({ scope: "user", email: "Alice@Acme.test", reason: "Matter 42", matter: "M-42" });
    expect(placed.status).toBe(201);
    expect(placed.body.hold).toMatchObject({ scope: "user", email: ALICE, matter: "M-42", releasedAt: null });
    expect(await gov.isOnHold(ALICE)).toBe(true);
    expect(await gov.isOnHold(BOB)).toBe(false);

    const run = await gov.run(NOW, { orgId });
    expect(run.orgs[0]).toMatchObject({ heldUsers: 1, usersProcessed: 2 });
    expect((await liveNotes(ALICE)).map((n) => n.id)).toContain("old-trash");
    expect((await liveNotes(BOB)).map((n) => n.id)).not.toContain("old-trash");
    expect((await collection<any>("agent_runs").all({ ownerEmail: ALICE }))).toHaveLength(2);

    const trashed = (await liveNotes(ALICE)).find((n) => n.id === "new-trash")!;
    const refused = await request(app).delete(`/api/v2/notes/new-trash?baseRev=${trashed.rev}`).set("x-test-user", ALICE);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: "LEGAL_HOLD", current: { id: "new-trash", isTrashed: true, deleted: false } });
    // Moving to the trash (a put) still works.
    const live = (await liveNotes(ALICE)).find((n) => n.id === "live")!;
    expect((await request(app).put("/api/v2/notes/live").set("x-test-user", ALICE).send({ baseRev: live.rev, note: note("live", { isTrashed: true }) })).status).toBe(200);
    // Bob is not held.
    const bobNote = (await liveNotes(BOB)).find((n) => n.id === "new-trash")!;
    expect((await request(app).delete(`/api/v2/notes/new-trash?baseRev=${bobNote.rev}`).set("x-test-user", BOB)).status).toBe(200);

    expect((await request(app).delete(`/api/org/${orgId}/governance/holds/${placed.body.hold.id}`).set("x-test-user", ALICE)).status).toBe(403);
    const released = await request(app).delete(`/api/org/${orgId}/governance/holds/${placed.body.hold.id}`);
    expect(released.body.hold).toMatchObject({ releasedBy: OWNER });
    expect((await request(app).delete(`/api/org/${orgId}/governance/holds/${placed.body.hold.id}`)).status).toBe(404);
    expect(await gov.isOnHold(ALICE)).toBe(false);
    expect((await request(app).delete(`/api/v2/notes/new-trash?baseRev=${trashed.rev}`).set("x-test-user", ALICE)).status).toBe(200);

    const list = await request(app).get(`/api/org/${orgId}/governance/holds?includeReleased=1`);
    expect(list.body.holds).toHaveLength(1);
    expect((await request(app).get(`/api/org/${orgId}/governance/holds`)).body.holds).toHaveLength(0);
    const actions = (await orgs.auditLogs(orgId, { page: 1, limit: 50 })).logs.map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(["legal_hold.placed", "legal_hold.released"]));
  });

  it("org hold: the whole org is skipped (including its audit log) and every member is on hold", async () => {
    await seedUser(ALICE);
    await savePolicy();
    await orgs.appendAudit({ orgId, userEmail: ALICE, action: "old.event", resource: "x", timestamp: daysAgo(800) });
    await request(app).post(`/api/org/${orgId}/governance/holds`).send({ scope: "org", reason: "Litigation" }).expect(201);
    expect(await gov.isOnHold(BOB)).toBe(true);
    expect(await gov.isOnHold("stranger@else.test")).toBe(false);
    const run = await gov.run(NOW, { orgId });
    expect(run.orgs[0].skipped).toBe("org_on_hold");
    expect(run.totals.auditLogs).toBe(0);
    expect((await liveNotes(ALICE)).map((n) => n.id)).toContain("old-trash");
    expect((await orgs.auditLogs(orgId, { page: 1, limit: 50 })).logs.map((l) => l.action)).toContain("old.event");
  });

  it("a user held in one org is protected when another org purges", async () => {
    const holds = createLegalHolds({ collection: new MemoryCollection<LegalHold>(), orgsOf: async (e) => (e === ALICE ? ["org-a", "org-b"] : ["org-b"]) });
    await holds.place("org-a", { scope: "user", email: ALICE, reason: "r" }, OWNER);
    expect(await holds.isOnHold(ALICE)).toBe(true);
    expect(await holds.heldEmails("org-b")).toEqual([]);
    await holds.place("org-a", { scope: "org", reason: "r" }, OWNER);
    expect(await holds.isOnHold(BOB)).toBe(false); // Bob is not in org-a
    expect(await holds.orgOnHold("org-a")).toBe(true);
  });

  it("audit rows of held users survive the audit purge", async () => {
    await savePolicy();
    await orgs.appendAudit({ orgId, userEmail: ALICE, action: "alice.old", resource: "x", timestamp: daysAgo(500) });
    await orgs.appendAudit({ orgId, userEmail: BOB, action: "bob.old", resource: "x", timestamp: daysAgo(500) });
    await gov.holds.place(orgId, { scope: "user", email: ALICE, reason: "r" }, OWNER);
    const run = await gov.run(NOW, { orgId });
    expect(run.totals.auditLogs).toBe(1);
    const actions = (await orgs.auditLogs(orgId, { page: 1, limit: 50 })).logs.map((l) => l.action);
    expect(actions).toContain("alice.old");
    expect(actions).not.toContain("bob.old");
  });
});

describe("audit export", () => {
  beforeEach(async () => {
    for (let i = 0; i < 1203; i++) {
      await sql.query("INSERT INTO aura_audit_logs (id, org_id, ts, severity, data) VALUES ($1, $2, $3, $4, $5::jsonb)", [
        `a-${String(i).padStart(5, "0")}`, orgId, daysAgo(30 - (i % 30)), i % 3 === 0 ? "critical" : "info",
        JSON.stringify({ id: `a-${i}`, orgId, userEmail: i % 2 ? ALICE : BOB, action: i % 5 ? "member.invited" : "sso.updated", resource: "r", ipAddress: "0.0.0.0", timestamp: daysAgo(30 - (i % 30)), severity: i % 3 === 0 ? "critical" : "info" }),
      ]);
    }
  });

  it("streams all matching rows as JSON across pages, oldest first, and audits the export", async () => {
    const res = await request(app).get(`/api/org/${orgId}/governance/audit-export?format=json`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/application\/json/);
    expect(res.headers["content-disposition"]).toMatch(/attachment; filename="aura-audit-.*\.json"/);
    const rows = JSON.parse(res.text);
    // 1203 seeded + the audit_log.exported record written before streaming.
    expect(rows).toHaveLength(1204);
    const ts = rows.map((r: any) => r.timestamp);
    expect([...ts].sort()).toEqual(ts);
    expect(rows.some((r: any) => r.action === "audit_log.exported")).toBe(true);
  });

  it("filters by date range, severity, action prefix and actor in CSV", async () => {
    const q = new URLSearchParams({ format: "csv", from: daysAgo(10), to: daysAgo(5), severity: "critical", action: "member.*", actor: ALICE.toUpperCase() });
    const res = await request(app).get(`/api/org/${orgId}/governance/audit-export?${q}`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    const lines = res.text.replace(/^\uFEFF/, "").trim().split("\r\n");
    expect(lines[0]).toBe("timestamp,id,severity,userEmail,action,resource,resourceId,ipAddress,userAgent,metadata");
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines.slice(1)) {
      expect(l).toContain(",critical,");
      expect(l).toContain(ALICE);
      expect(l).toContain("member.invited");
      const t = l.split(",")[0];
      expect(t >= daysAgo(10) && t < daysAgo(5)).toBe(true);
    }
    const exp = (await orgs.auditLogs(orgId, { page: 1, limit: 1 })).logs[0];
    expect(exp).toMatchObject({ action: "audit_log.exported", userEmail: OWNER, metadata: { format: "csv", filter: { severity: "critical", action: "member.*" } } });
  });

  it("rejects bad input, non-admins and plans without export", async () => {
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export?format=xml`)).status).toBe(400);
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export?from=nope`)).status).toBe(400);
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export?from=${daysAgo(1)}&to=${daysAgo(2)}`)).status).toBe(400);
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export?severity=loud`)).status).toBe(400);
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export`).set("x-test-user", ALICE)).status).toBe(403);
    expect((await request(app).get(`/api/org/${orgId}/governance/audit-export`).set("x-test-user", "stranger@x.test")).status).toBe(404);
    const team = await orgs.createOrg({ name: "Team", tier: "team", ownerEmail: OWNER });
    const res = await request(app).get(`/api/org/${team.id}/governance/audit-export`);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("feature_unavailable");
  });

  it("CSV fields are quoted and formula-safe", () => {
    expect(csvField('a,"b"')).toBe('"a,""b"""');
    expect(csvField("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvField({ k: 1 })).toBe('"{""k"":1}"');
    expect(csvField(undefined)).toBe("");
  });
});

describe("seat enforcement", () => {
  it("paid seats: 402 SEATS_EXHAUSTED once the purchased seats are used", async () => {
    entitlements.set(orgId, { tier: "team", seats: 4, status: "active" });
    expect((await request(app).post(`/api/org/${orgId}/invite`).send({ emails: ["c@acme.test"] })).status).toBe(201); // 4 of 4
    const res = await request(app).post(`/api/org/${orgId}/invite`).send({ emails: ["d@acme.test"] });
    expect(res.status).toBe(402);
    expect(res.body).toMatchObject({ error: "SEATS_EXHAUSTED", limit: 4, used: 4, requested: 1, paid: true });
    // Existing members do not consume a seat (the route itself then reports the duplicate).
    expect((await checkSeats({ memberEmails: async () => [OWNER, ALICE], orgTier: async () => "team", entitlement: async () => ({ tier: "team", seats: 2, status: "active" }) }, "o", [ALICE])).ok).toBe(true);
  });

  it("canceled subscriptions fall back to the plan limit; unpaid plans answer 409", async () => {
    const personal = await orgs.createOrg({ name: "Solo", tier: "personal", ownerEmail: OWNER });
    const res = await request(app).post(`/api/org/${personal.id}/invite`).send({ emails: ["c@acme.test"] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ error: "SEATS_EXHAUSTED", limit: 1, paid: false });
    entitlements.set(orgId, { tier: "team", seats: 1, status: "canceled" });
    expect((await request(app).post(`/api/org/${orgId}/invite`).send({ emails: ["c@acme.test"] })).status).toBe(201); // enterprise: unlimited
    const team = { memberEmails: async () => Array.from({ length: 25 }, (_, i) => `u${i}@t.test`), orgTier: async () => "team" as const };
    expect(await checkSeats(team, "t", ["new@t.test"])).toMatchObject({ ok: false, status: 409, limit: 25 });
  });
});
