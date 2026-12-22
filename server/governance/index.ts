import type { RequestHandler, Router } from "express";
import type { DocCollection } from "../persist";
import type { SqlClient } from "../pg";
import type { NoteStore } from "../noteStore";
import type { ChunkDoc, MeetingDoc, SegmentsDoc } from "../meetings";
import { createLegalHolds, guardNoteStore, type LegalHold, type LegalHolds } from "./legalHold";
import type { RetentionPolicyDoc } from "./policy";
import { runRetention, type RetentionDeps, type RetentionOptions, type RetentionRun } from "./retention";
import { createPgAuditLogStore, type AuditLogStore } from "./auditLog";
import { createSeatGuard, type SeatEntitlement } from "./seats";
import { createGovernanceAdminRouter, createGovernanceCronRouter, type GovernanceAudit } from "./router";

export * from "./policy";
export * from "./legalHold";
export * from "./retention";
export * from "./auditLog";
export * from "./seats";
export * from "./router";

/**
 * Governance: retention policies + purge job, legal holds, audit export, seat enforcement.
 * Built once in server/app.ts; see docs/handoff/governance.md for the mount lines and docs/governance.md for behaviour.
 */
export interface GovernanceDeps {
  /** The app's collection factory (createCollectionFactory: Postgres aura_docs / files / memory). */
  collection: <T extends object>(name: string) => DocCollection<T>;
  /** Postgres, for the audit log (aura_audit_logs) and Ask embeddings. */
  sql: () => SqlClient | null;
  /** The raw v2 note store (not the hold-guarded one). */
  notes: NoteStore;
  orgsOf: (email: string) => Promise<string[]>;
  memberEmails: (orgId: string) => Promise<string[]>;
  orgTier: (orgId: string) => Promise<"personal" | "team" | "enterprise" | null>;
  entitlement?: (orgId: string) => Promise<SeatEntitlement | null>;
  appendAudit: GovernanceAudit;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  budgetMs?: number;
  log?: (msg: string, meta?: Record<string, unknown>) => void;
  /** Overrides (tests). */
  auditLog?: AuditLogStore;
}

export interface Governance {
  holds: LegalHolds;
  /** For other modules: true when the user's data is under legal hold (refuse permanent deletes with 409 LEGAL_HOLD). */
  isOnHold: (email: string) => Promise<boolean>;
  policies: DocCollection<RetentionPolicyDoc>;
  retentionDeps: RetentionDeps;
  run: (now: number, opts?: RetentionOptions) => Promise<RetentionRun>;
  /** Mount at /api/org/:orgId/governance behind orgDb + asAdmin. */
  adminRouter: Router;
  /** Mount at /hooks/cron (outside /api auth). */
  cronRouter: Router;
  /** Insert into POST /api/org/:orgId/invite after asAdmin. */
  seatGuard: RequestHandler;
  /** Wrap the v2 note store passed to the sync router: hard deletes of held users throw LegalHoldError. */
  guardNotes: (store: NoteStore) => NoteStore;
}

export function createGovernance(d: GovernanceDeps): Governance {
  const holds = createLegalHolds({ collection: d.collection<LegalHold>("legal_holds"), orgsOf: d.orgsOf, now: d.now });
  const policies = d.collection<RetentionPolicyDoc>("retention_policies");
  const auditLog = d.auditLog ?? createPgAuditLogStore(d.sql);
  const retentionDeps: RetentionDeps = {
    policies,
    holds,
    members: d.memberEmails,
    notes: d.notes,
    onNotePurged: async (email, noteId) => {
      const sql = d.sql();
      if (sql) await sql.query("DELETE FROM aura_ask_embeddings WHERE user_email = $1 AND note_id = $2", [email, noteId]);
    },
    agentRuns: d.collection<{ ownerEmail: string; createdAt: number }>("agent_runs"),
    meetings: {
      meetings: d.collection<MeetingDoc>("meetings"),
      chunks: d.collection<ChunkDoc>("meeting_chunks"),
      segments: d.collection<SegmentsDoc>("meeting_segments"),
    },
    // The audit log store needs Postgres; resolved per run so a late connection is picked up.
    get auditLog() {
      return d.auditLog || d.sql() ? auditLog : undefined;
    },
    audit: async (orgId, actor, action, metadata) => {
      await d.appendAudit({ orgId, userEmail: actor, action, resource: "retention_policy", severity: "warning", metadata });
    },
  };

  return {
    holds,
    isOnHold: (email) => holds.isOnHold(email),
    policies,
    retentionDeps,
    run: (now, opts) => runRetention(retentionDeps, now, opts),
    adminRouter: createGovernanceAdminRouter({ policies, holds, retention: retentionDeps, auditLog, appendAudit: d.appendAudit, orgTier: d.orgTier, now: d.now, budgetMs: d.budgetMs }),
    cronRouter: createGovernanceCronRouter({ retention: retentionDeps, secret: () => (d.env ?? process.env).CRON_SECRET, now: d.now, budgetMs: d.budgetMs, log: d.log }),
    seatGuard: createSeatGuard({ memberEmails: d.memberEmails, orgTier: d.orgTier, entitlement: d.entitlement }),
    guardNotes: (store) => guardNoteStore(store, (email) => holds.isOnHold(email)),
  };
}
