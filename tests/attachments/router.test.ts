// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import express from "express";
import request from "supertest";
import type { ShareRole } from "../../src/core/acl";
import { createAttachmentsRouter, contentDisposition, type AttachmentDoc, type AttachmentsDeps } from "../../server/attachments/router";
import { MemoryBlobBackend, singleBackend } from "../../server/attachments/storage";
import { MemoryCollection } from "../../server/persist";
import { noteKey, roomOf } from "../../server/grantStore";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("png-body-1")]);
const PDF = Buffer.from("%PDF-1.7\nhello pdf");

/** Role table: `${email} ${room}` -> role. */
let roles: Map<string, ShareRole>;
let meta: MemoryCollection<AttachmentDoc>;
let blobs: MemoryBlobBackend;
let deleted: string[];

function app(over: Partial<AttachmentsDeps> = {}) {
  const a = express();
  a.use((req, _res, next) => { (req as any).userEmail = req.headers["x-test-user"] ?? null; next(); });
  a.use(express.json());
  a.use("/api/attachments", createAttachmentsRouter({
    meta,
    storage: singleBackend(blobs),
    access: { getRole: async (email, room) => roles.get(`${email} ${room}`) ?? null },
    grants: { getDoc: async (_t, key) => (key === noteKey("ann@x.io", "n1") ? { kind: "note", ownerEmail: "ann@x.io", noteId: "n1" } : null) },
    onDeleted: (d) => void deleted.push(d.id),
    ...over,
  }));
  return a;
}

const upload = (a: express.Express, user: string, body: Buffer, type: string, q = "name=photo.png&noteId=n1") =>
  request(a).post(`/api/attachments?${q}`).set("x-test-user", user).set("Content-Type", type).send(body);

beforeEach(() => {
  roles = new Map();
  meta = new MemoryCollection<AttachmentDoc>();
  blobs = new MemoryBlobBackend();
  deleted = [];
});

describe("attachments router: upload", () => {
  it("requires authentication", async () => {
    const r = await request(app()).get("/api/attachments/usage");
    expect(r.status).toBe(401);
  });

  it("stores an allowed file and returns its metadata", async () => {
    const r = await upload(app(), "ann@x.io", PNG, "image/png");
    expect(r.status).toBe(201);
    expect(r.body.attachment).toMatchObject({ name: "photo.png", contentType: "image/png", kind: "image", size: PNG.length, noteIds: ["n1"] });
    expect(r.body.attachment.id).toMatch(/^att_[a-z0-9]{24}$/);
    expect(r.body.attachment.url).toBe(`/api/attachments/${r.body.attachment.id}`);
    expect(blobs.data.size).toBe(1);
  });

  it("rejects types off the allow-list and content that does not match its type", async () => {
    const a = app();
    expect((await upload(a, "ann@x.io", Buffer.from("<svg/>"), "image/svg+xml")).body.error).toBe("type_not_allowed");
    expect((await upload(a, "ann@x.io", Buffer.from("<html><script>"), "text/html")).status).toBe(415);
    const fake = await upload(a, "ann@x.io", Buffer.from("MZ executable"), "image/png");
    expect(fake.status).toBe(415);
    expect(fake.body.error).toBe("content_mismatch");
    expect((await upload(a, "ann@x.io", Buffer.from([0x00, 0x01, 0x02]), "text/plain")).body.error).toBe("content_mismatch");
    expect(blobs.data.size).toBe(0);
  });

  it("enforces the per-file limit (declared length and actual body)", async () => {
    const a = app({ limits: { maxFileBytes: 16 } });
    const r = await upload(a, "ann@x.io", Buffer.concat([PDF, Buffer.alloc(40, 0x41)]), "application/pdf");
    expect(r.status).toBe(413);
    expect(r.body.error).toBe("payload_too_large");
  });

  it("enforces the per-user byte quota and file count", async () => {
    const a = app({ limits: { quotaBytes: PNG.length + 5 } });
    expect((await upload(a, "ann@x.io", PNG, "image/png")).status).toBe(201);
    const r = await upload(a, "ann@x.io", PDF, "application/pdf");
    expect(r.status).toBe(507);
    expect(r.body.error).toBe("quota_exceeded");
    // Other users have their own quota.
    expect((await upload(a, "bob@x.io", PDF, "application/pdf")).status).toBe(201);
    const b = app({ limits: { maxFiles: 1 } });
    expect((await upload(b, "cy@x.io", PNG, "image/png")).status).toBe(201);
    expect((await upload(b, "cy@x.io", PDF, "application/pdf")).status).toBe(507);
  });

  it("deduplicates identical bytes per owner and links the new note", async () => {
    const a = app();
    const first = await upload(a, "ann@x.io", PNG, "image/png");
    const again = await upload(a, "ann@x.io", PNG, "image/png", "name=copy.png&noteId=n2");
    expect(again.status).toBe(200);
    expect(again.body.deduped).toBe(true);
    expect(again.body.attachment.id).toBe(first.body.attachment.id);
    expect(again.body.attachment.noteIds).toEqual(["n1", "n2"]);
    expect(blobs.data.size).toBe(1);
  });

  it("sanitises file names", async () => {
    const r = await upload(app(), "ann@x.io", PNG, "image/png", `name=${encodeURIComponent("../../etc/\u0007pa\"ss.png")}`);
    expect(r.body.attachment.name).toBe("pass.png");
  });

  it("reports usage", async () => {
    const a = app();
    await upload(a, "ann@x.io", PNG, "image/png");
    const r = await request(a).get("/api/attachments/usage").set("x-test-user", "ann@x.io");
    expect(r.body).toMatchObject({ usedBytes: PNG.length, files: 1, maxFileBytes: 4 * 1024 * 1024 });
    expect(r.body.allowedTypes).toContain("application/pdf");
  });
});

describe("attachments router: download and authorisation", () => {
  it("streams the bytes to the owner with safe headers and caching", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    const r = await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io").buffer(true).parse((res, cb) => {
      const parts: Buffer[] = [];
      res.on("data", (c: Buffer) => parts.push(c));
      res.on("end", () => cb(null, Buffer.concat(parts)));
    });
    expect(r.status).toBe(200);
    expect(Buffer.compare(r.body as Buffer, PNG)).toBe(0);
    expect(r.headers["content-type"]).toBe("image/png");
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["content-disposition"]).toMatch(/^inline; filename="photo.png"/);
    expect(r.headers["cache-control"]).toBe("private, max-age=3600");
    expect(r.headers["content-security-policy"]).toContain("sandbox");
    const etag = r.headers.etag;
    const again = await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io").set("If-None-Match", etag);
    expect(again.status).toBe(304);
  });

  it("forces a download for non-inline types and on ?download=1", async () => {
    const a = app();
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);
    const id = (await upload(a, "ann@x.io", zip, "application/zip", "name=archive.zip")).body.attachment.id;
    const r = await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io");
    expect(r.headers["content-disposition"]).toMatch(/^attachment;/);
    const png = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    expect((await request(a).get(`/api/attachments/${png}?download=1`).set("x-test-user", "ann@x.io")).headers["content-disposition"]).toMatch(/^attachment;/);
  });

  it("answers 404 to others, and lets anyone with a share role on a linked note read", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "eve@x.io")).status).toBe(404);
    expect((await request(a).get(`/api/attachments/${id}/meta`).set("x-test-user", "eve@x.io")).status).toBe(404);
    roles.set(`bob@x.io ${roomOf(noteKey("ann@x.io", "n1"))}`, "Viewer");
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(200);
    // A role on a different note of the owner does not help.
    roles.clear();
    roles.set(`bob@x.io ${roomOf(noteKey("ann@x.io", "other"))}`, "Editor");
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(404);
    // Unknown and malformed ids answer the same.
    expect((await request(a).get(`/api/attachments/att_aaaaaaaaaaaaaaaaaaaaaaaa`).set("x-test-user", "ann@x.io")).status).toBe(404);
    expect((await request(a).get(`/api/attachments/..%2F..%2Fetc`).set("x-test-user", "ann@x.io")).status).toBe(404);
  });

  it("requires the note to still reference the attachment when noteReferences is given", async () => {
    let references = true;
    const a = app({ noteReferences: async () => references });
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    roles.set(`bob@x.io ${roomOf(noteKey("ann@x.io", "n1"))}`, "Viewer");
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(200);
    references = false;
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(404);
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io")).status).toBe(200); // owner always
  });

  it("fails closed when the access checker throws", async () => {
    const a = app({ access: { getRole: async () => { throw new Error("db down"); } } });
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(404);
  });

  it("answers 410 when the bytes are gone", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    blobs.data.clear();
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io")).status).toBe(410);
  });
});

describe("attachments router: listing, linking and deletion", () => {
  it("lists a note's attachments for the owner and for grantees addressing the grant key", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    await upload(a, "ann@x.io", PDF, "application/pdf", "name=spec.pdf&noteId=n2");
    const own = await request(a).get("/api/attachments?noteId=n1").set("x-test-user", "ann@x.io");
    expect(own.body.attachments.map((x: { id: string }) => x.id)).toEqual([id]);
    const key = noteKey("ann@x.io", "n1");
    expect((await request(a).get(`/api/attachments?noteId=${key}`).set("x-test-user", "bob@x.io")).status).toBe(404);
    roles.set(`bob@x.io ${roomOf(key)}`, "Commenter");
    const shared = await request(a).get(`/api/attachments?noteId=${key}`).set("x-test-user", "bob@x.io");
    expect(shared.body.attachments.map((x: { id: string }) => x.id)).toEqual([id]);
    expect((await request(a).get("/api/attachments?noteId=n1").set("x-test-user", "bob@x.io")).body.attachments).toEqual([]);
  });

  it("links and unlinks notes (owner only)", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    expect((await request(a).post(`/api/attachments/${id}/notes`).set("x-test-user", "eve@x.io").send({ noteId: "x" })).status).toBe(404);
    const l = await request(a).post(`/api/attachments/${id}/notes`).set("x-test-user", "ann@x.io").send({ noteId: "n9" });
    expect(l.body.attachment.noteIds).toEqual(["n1", "n9"]);
    const u = await request(a).delete(`/api/attachments/${id}/notes/n1`).set("x-test-user", "ann@x.io");
    expect(u.body.attachment.noteIds).toEqual(["n9"]);
  });

  it("deletes bytes and metadata for the owner only", async () => {
    const a = app();
    const id = (await upload(a, "ann@x.io", PNG, "image/png")).body.attachment.id;
    expect((await request(a).delete(`/api/attachments/${id}`).set("x-test-user", "bob@x.io")).status).toBe(404);
    expect((await request(a).delete(`/api/attachments/${id}`).set("x-test-user", "ann@x.io")).status).toBe(200);
    expect(blobs.data.size).toBe(0);
    expect(await meta.get(id)).toBeNull();
    expect(deleted).toEqual([id]);
    expect((await request(a).get(`/api/attachments/${id}`).set("x-test-user", "ann@x.io")).status).toBe(404);
  });

  it("refuses deletion while the governance hook holds it (legal hold) and fails closed if the hook throws", async () => {
    const held = app({ canDelete: async () => "Under legal hold" });
    const id = (await upload(held, "ann@x.io", PNG, "image/png")).body.attachment.id;
    const r = await request(held).delete(`/api/attachments/${id}`).set("x-test-user", "ann@x.io");
    expect(r.status).toBe(423);
    expect(r.body).toEqual({ error: "locked", detail: "Under legal hold" });
    expect(blobs.data.size).toBe(1);
    const broken = app({ canDelete: async () => { throw new Error("x"); }, log: () => undefined });
    expect((await request(broken).delete(`/api/attachments/${id}`).set("x-test-user", "ann@x.io")).status).toBe(423);
  });

  it("exposes the service for system deletions (retention jobs)", async () => {
    const router = createAttachmentsRouter({ meta, storage: singleBackend(blobs) });
    const a = express();
    a.use((req, _res, next) => { (req as any).userEmail = "ann@x.io"; next(); });
    a.use("/api/attachments", router);
    const id = (await request(a).post("/api/attachments?name=a.pdf").set("Content-Type", "application/pdf").send(PDF)).body.attachment.id;
    expect(await router.service.remove("retention-job", id, { system: true })).toBe(true);
    expect(blobs.data.size).toBe(0);
  });
});

describe("contentDisposition", () => {
  it("adds an ASCII fallback and the UTF-8 name", () => {
    expect(contentDisposition("attachment", "Résumé \"final\".pdf")).toBe(`attachment; filename="R_sum_ _final_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22.pdf`);
  });
});

describe("mount wiring", () => {
  it("accepts the platform's GrantStore as the grant lookup", async () => {
    const { GrantStore } = await import("../../server/grantStore");
    const grants: AttachmentsDeps["grants"] = new GrantStore(new MemoryCollection());
    expect(await grants!.getDoc("note", "0".repeat(40))).toBeNull();
  });
});
