import type { DocCollection } from "../persist";
import type { NoteStore } from "../noteStore";
import type { NoteInput, SyncedNote } from "../../src/core/sync";
import type { ChunkDoc, MeetingDoc, SegmentsDoc } from "../meetings";
import type { LegalHolds } from "./legalHold";
import { cutoffOf, type RetentionPolicy, type RetentionPolicyDoc } from "./policy";
import type { AuditLogStore } from "./auditLog";

/**
 * The retention purge job. `runRetention(deps, now, opts)` visits every org with a saved policy (or one org), skips
 * everything under legal hold, and either counts (dryRun) or deletes what the policy says is expired:
 *
 *  trashDays            trashed notes whose trash time (trashedAt, else updatedAt: trashing stamps it) is older -> tombstone
 *                       via NoteStore.remove (the delete syncs to every device), then onNotePurged (Ask embeddings).
 *  versions             versionHistory entries older than keepDays, then all but the newest keepCount -> note rewritten.
 *  ai.promptsDays       agent run records (aura_docs "agent_runs": prompts, plans, model output) by createdAt.
 *  ai.transcriptsDays   meeting transcript segments and the generated meeting note of meetings created before the cutoff.
 *  ai.audioDays         stored meeting audio (uploadedAt) -> audio cleared, a still-pending chunk becomes failed.
 *  auditDays            audit log rows older than the cutoff, except rows of users on hold.
 *
 * Notes and AI data are per user: the job applies an org's policy to the data of that org's current members. A member of
 * several orgs is governed by each of them (the shortest period wins in practice); a hold in any org protects them.
 * An org-wide hold skips the org entirely, including its audit log.
 */
export interface RetentionDeps {
  policies: DocCollection<RetentionPolicyDoc>;
  holds: LegalHolds;
  /** Current member emails of the org. */
  members: (orgId: string) => Promise<string[]>;
  /** The raw (unguarded) note store. */
  notes: NoteStore;
  /** Drops derived data of a purged note (e.g. Ask embeddings). */
  onNotePurged?: (email: string, noteId: string) => Promise<void>;
  agentRuns?: DocCollection<{ ownerEmail: string; createdAt: number }>;
  meetings?: {
    meetings: DocCollection<MeetingDoc>;
    chunks: DocCollection<ChunkDoc>;
    segments: DocCollection<SegmentsDoc>;
  };
  auditLog?: AuditLogStore;
  /** Records each org's (non-dry) run in its audit log. */
  audit?: (orgId: string, actor: string, action: string, metadata: Record<string, unknown>) => Promise<void>;
}

export interface RetentionCounts {
  trashedNotes: number;
  versionEntries: number;
  notesTrimmed: number;
  agentRuns: number;
  transcripts: number;
  meetingNotes: number;
  audioChunks: number;
  auditLogs: number;
}

export interface OrgRetentionResult {
  orgId: string;
  /** "org_on_hold": nothing was touched. "no_policy": the org has no saved policy. */
  skipped: "org_on_hold" | "no_policy" | null;
  /** Members skipped because they are on hold. */
  heldUsers: number;
  usersProcessed: number;
  counts: RetentionCounts;
  /** Writes that lost a race with a concurrent edit; they are retried on the next run. */
  conflicts: number;
  errors: string[];
}

export interface RetentionRun {
  dryRun: boolean;
  now: string;
  startedAt: string;
  finishedAt: string;
  /** True when the time budget ran out before every org was processed. Run again to continue. */
  partial: boolean;
  orgs: OrgRetentionResult[];
  totals: RetentionCounts;
}

export interface RetentionOptions {
  dryRun?: boolean;
  /** Only this org (admin "Run now"). Default: every org with a saved policy (cron). */
  orgId?: string;
  /** Who started the run, for the audit log. */
  actor?: string;
  /** Wall-clock deadline (epoch ms). Users and orgs not reached are left for the next run. */
  deadline?: number;
}

const zero = (): RetentionCounts => ({ trashedNotes: 0, versionEntries: 0, notesTrimmed: 0, agentRuns: 0, transcripts: 0, meetingNotes: 0, audioChunks: 0, auditLogs: 0 });
const ms = (iso: unknown): number => (typeof iso === "string" ? Date.parse(iso) : typeof iso === "number" ? iso : NaN);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Entries of a version history that a policy keeps (array order: oldest first, as the sync validator keeps the tail). */
export function keptVersions<V extends { timestamp: string }>(history: V[], policy: RetentionPolicy["versions"], now: number): V[] {
  const cut = cutoffOf(now, policy.keepDays);
  let kept = cut === null ? history : history.filter((v) => !(ms(v.timestamp) < cut)); // unparsable timestamps are kept
  if (policy.keepCount !== null && kept.length > policy.keepCount) kept = kept.slice(kept.length - policy.keepCount);
  return kept;
}

async function allNotes(store: NoteStore, email: string): Promise<SyncedNote[]> {
  const out: SyncedNote[] = [];
  let since = 0;
  for (;;) {
    const page = await store.changes(email, since, 500);
    out.push(...page.notes);
    if (!page.hasMore || page.cursor === since) return out;
    since = page.cursor;
  }
}

function toInput(n: SyncedNote): NoteInput {
  const { rev: _rev, seq: _seq, deleted: _deleted, ...rest } = n;
  return rest as NoteInput;
}

async function purgeUser(deps: RetentionDeps, email: string, p: RetentionPolicy, now: number, dry: boolean, r: OrgRetentionResult) {
  const c = r.counts;
  const trashCut = cutoffOf(now, p.trashDays);
  const trimVersions = p.versions.keepCount !== null || p.versions.keepDays !== null;

  if (trashCut !== null || trimVersions) {
    for (const n of await allNotes(deps.notes, email)) {
      if (n.deleted) continue;
      const trashedAt = ms((n as { trashedAt?: string }).trashedAt ?? n.updatedAt);
      if (trashCut !== null && n.isTrashed && trashedAt < trashCut) {
        c.trashedNotes++;
        if (dry) continue;
        const res = await deps.notes.remove(email, n.id, n.rev);
        if (res.status === "conflict") {
          c.trashedNotes--;
          r.conflicts++;
        } else await deps.onNotePurged?.(email, n.id).catch((e) => r.errors.push(`embeddings: ${errMsg(e)}`));
        continue;
      }
      const history = Array.isArray(n.versionHistory) ? n.versionHistory : [];
      if (!trimVersions || !history.length) continue;
      const kept = keptVersions(history, p.versions, now);
      const dropped = history.length - kept.length;
      if (!dropped) continue;
      c.versionEntries += dropped;
      c.notesTrimmed++;
      if (dry) continue;
      const res = await deps.notes.put(email, { ...toInput(n), versionHistory: kept }, n.rev);
      if (res.status === "conflict") {
        c.versionEntries -= dropped;
        c.notesTrimmed--;
        r.conflicts++;
      }
    }
  }

  const promptCut = cutoffOf(now, p.ai.promptsDays);
  if (promptCut !== null && deps.agentRuns) {
    for (const row of await deps.agentRuns.all({ ownerEmail: email })) {
      if (!(ms(row.value.createdAt) < promptCut)) continue;
      c.agentRuns++;
      if (!dry) await deps.agentRuns.remove(row.id);
    }
  }

  const m = deps.meetings;
  const transcriptCut = cutoffOf(now, p.ai.transcriptsDays);
  if (m && transcriptCut !== null) {
    for (const row of await m.meetings.all({ owner: email })) {
      if (!(ms(row.value.createdAt) < transcriptCut)) continue;
      for (const seg of await m.segments.all({ meetingId: row.id, owner: email })) {
        c.transcripts++;
        if (!dry) await m.segments.remove(seg.id);
      }
      if (row.value.note) {
        c.meetingNotes++;
        if (!dry) await m.meetings.update(row.id, (cur) => (cur ? { ...cur, note: null, updatedAt: new Date(now).toISOString() } : cur));
      }
    }
  }
  const audioCut = cutoffOf(now, p.ai.audioDays);
  if (m && audioCut !== null) {
    for (const row of await m.chunks.all({ owner: email })) {
      if (row.value.audio === null || !(ms(row.value.uploadedAt) < audioCut)) continue;
      c.audioChunks++;
      if (!dry) {
        await m.chunks.update(row.id, (cur) => cur && {
          ...cur, audio: null,
          ...(cur.status === "pending" ? { status: "failed" as const, error: "Audio deleted by the retention policy before transcription." } : {}),
        });
      }
    }
  }
}

async function runOrg(deps: RetentionDeps, orgId: string, doc: RetentionPolicyDoc | null, now: number, o: RetentionOptions): Promise<{ result: OrgRetentionResult; partial: boolean }> {
  const r: OrgRetentionResult = { orgId, skipped: null, heldUsers: 0, usersProcessed: 0, counts: zero(), conflicts: 0, errors: [] };
  if (!doc) return { result: { ...r, skipped: "no_policy" }, partial: false };
  if (await deps.holds.orgOnHold(orgId)) return { result: { ...r, skipped: "org_on_hold" }, partial: false };
  const dry = !!o.dryRun;
  let partial = false;

  const members = [...new Set((await deps.members(orgId)).map((e) => e.toLowerCase()))];
  const held = new Set(await deps.holds.heldEmails(orgId));
  for (const email of members) {
    if (o.deadline !== undefined && Date.now() > o.deadline) {
      partial = true;
      break;
    }
    if (held.has(email) || (await deps.holds.isOnHold(email))) {
      held.add(email);
      r.heldUsers++;
      continue;
    }
    try {
      await purgeUser(deps, email, doc, now, dry, r);
      r.usersProcessed++;
    } catch (e) {
      r.errors.push(`${email}: ${errMsg(e)}`);
    }
  }

  const auditCut = cutoffOf(now, doc.auditDays);
  if (auditCut !== null && deps.auditLog && !partial) {
    try {
      const before = new Date(auditCut).toISOString();
      const excluded = [...held];
      r.counts.auditLogs = dry ? await deps.auditLog.countBefore(orgId, before, excluded) : await deps.auditLog.purgeBefore(orgId, before, excluded);
    } catch (e) {
      r.errors.push(`audit log: ${errMsg(e)}`);
    }
  }

  if (!dry && deps.audit) {
    await deps.audit(orgId, o.actor ?? "system:retention", "retention.purged", {
      counts: r.counts, heldUsers: r.heldUsers, usersProcessed: r.usersProcessed, conflicts: r.conflicts, partial, errors: r.errors.length,
    }).catch((e) => r.errors.push(`audit write: ${errMsg(e)}`));
  }
  return { result: r, partial };
}

export async function runRetention(deps: RetentionDeps, now: number, o: RetentionOptions = {}): Promise<RetentionRun> {
  const startedAt = new Date().toISOString();
  const targets: Array<{ orgId: string; doc: RetentionPolicyDoc | null }> = o.orgId
    ? [{ orgId: o.orgId, doc: await deps.policies.get(o.orgId) }]
    : (await deps.policies.all()).map((row) => ({ orgId: row.value.orgId ?? row.id, doc: row.value })).sort((a, b) => a.orgId.localeCompare(b.orgId));

  const orgs: OrgRetentionResult[] = [];
  let partial = false;
  for (const t of targets) {
    if (o.deadline !== undefined && Date.now() > o.deadline) {
      partial = true;
      break;
    }
    const out = await runOrg(deps, t.orgId, t.doc, now, o);
    orgs.push(out.result);
    if (out.partial) {
      partial = true;
      break;
    }
  }
  const totals = zero();
  for (const r of orgs) for (const k of Object.keys(totals) as Array<keyof RetentionCounts>) totals[k] += r.counts[k];
  return { dryRun: !!o.dryRun, now: new Date(now).toISOString(), startedAt, finishedAt: new Date().toISOString(), partial, orgs, totals };
}
