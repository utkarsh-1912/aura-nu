/**
 * Per-org data retention policy (aura_docs "retention_policies", id = orgId).
 *
 * Every period is a whole number of days; `null` means "keep forever". Nothing is purged for an org until an admin saves
 * a policy: the cron job only visits orgs that have one, and DEFAULT_POLICY (shown in the admin UI) keeps everything
 * except the audit log, which is kept for 365 days.
 */
export interface RetentionPolicy {
  /** Purge notes that have been in the trash longer than this. */
  trashDays: number | null;
  versions: {
    /** Keep at most this many entries of a note's version history (newest kept). */
    keepCount: number | null;
    /** Drop version-history entries older than this. */
    keepDays: number | null;
  };
  ai: {
    /** Agent / workflow run records (prompts, plans, model answers). */
    promptsDays: number | null;
    /** Meeting transcripts and the AI meeting note generated from them. */
    transcriptsDays: number | null;
    /** Raw meeting audio kept with keepAudio (or not yet transcribed). */
    audioDays: number | null;
  };
  /** Audit log retention. At least MIN_AUDIT_DAYS; null keeps it forever. */
  auditDays: number | null;
}

export interface RetentionPolicyDoc extends RetentionPolicy {
  orgId: string;
  updatedAt: string;
  updatedBy: string;
}

export const MIN_AUDIT_DAYS = 365;
export const MAX_DAYS = 36_500;
export const MAX_KEEP_COUNT = 1_000;

export const DEFAULT_POLICY: RetentionPolicy = {
  trashDays: null,
  versions: { keepCount: null, keepDays: null },
  ai: { promptsDays: null, transcriptsDays: null, audioDays: null },
  auditDays: MIN_AUDIT_DAYS,
};

export type PolicyValidation = { ok: true; value: RetentionPolicy } | { ok: false; error: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function period(v: unknown, field: string, min = 1, max = MAX_DAYS): number | null | string {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) return `${field} must be a whole number from ${min} to ${max}, or null to keep forever`;
  return v;
}

/** Validates an admin-supplied policy. Missing fields fall back to DEFAULT_POLICY. */
export function validatePolicy(input: unknown): PolicyValidation {
  if (!isObj(input)) return { ok: false, error: "policy must be an object" };
  const versions = isObj(input.versions) ? input.versions : {};
  const ai = isObj(input.ai) ? input.ai : {};
  const pick = (v: unknown, fallback: number | null) => (v === undefined ? fallback : v);
  const fields: Array<[string, number | null | string]> = [
    ["trashDays", period(pick(input.trashDays, DEFAULT_POLICY.trashDays), "trashDays")],
    ["versions.keepCount", period(pick(versions.keepCount, DEFAULT_POLICY.versions.keepCount), "versions.keepCount", 1, MAX_KEEP_COUNT)],
    ["versions.keepDays", period(pick(versions.keepDays, DEFAULT_POLICY.versions.keepDays), "versions.keepDays")],
    ["ai.promptsDays", period(pick(ai.promptsDays, DEFAULT_POLICY.ai.promptsDays), "ai.promptsDays")],
    ["ai.transcriptsDays", period(pick(ai.transcriptsDays, DEFAULT_POLICY.ai.transcriptsDays), "ai.transcriptsDays")],
    ["ai.audioDays", period(pick(ai.audioDays, DEFAULT_POLICY.ai.audioDays), "ai.audioDays")],
    ["auditDays", period(pick(input.auditDays, DEFAULT_POLICY.auditDays), "auditDays", MIN_AUDIT_DAYS)],
  ];
  for (const [, v] of fields) if (typeof v === "string") return { ok: false, error: v };
  const n = Object.fromEntries(fields) as Record<string, number | null>;
  return {
    ok: true,
    value: {
      trashDays: n.trashDays,
      versions: { keepCount: n["versions.keepCount"], keepDays: n["versions.keepDays"] },
      ai: { promptsDays: n["ai.promptsDays"], transcriptsDays: n["ai.transcriptsDays"], audioDays: n["ai.audioDays"] },
      auditDays: n.auditDays,
    },
  };
}

export const DAY_MS = 86_400_000;
/** Instant before which data of `days` age is purged; null when the period is "keep forever". */
export const cutoffOf = (now: number, days: number | null): number | null => (days === null ? null : now - days * DAY_MS);
