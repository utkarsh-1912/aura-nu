import React, { useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, Dialog, Field, Input, Panel } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { describeError, formatDate, useResource } from "../org/orgApi";
import { SectionHeader, useAdmin } from "./common";
import { MoreMenu } from "../org/PageBar";
import { Trash2 } from "lucide-react";
import { MIN_AUDIT_DAYS, governanceApi, governanceKeys, type RetentionCounts, type RetentionPolicy, type RetentionRun } from "./governanceApi";

/** Form state: one string per field; "" means keep forever. */
type FormKey = "trashDays" | "keepCount" | "keepDays" | "promptsDays" | "transcriptsDays" | "audioDays" | "auditDays";
type Form = Record<FormKey, string>;

const FIELDS: { key: FormKey; group: string; label: string; hint: string; unit: string; min: number }[] = [
  { key: "trashDays", group: "Notes", label: "Purge trashed notes after", hint: "Notes in the trash longer than this are deleted for good.", unit: "days", min: 1 },
  { key: "keepCount", group: "Notes", label: "Keep version history entries", hint: "Newest entries per note are kept.", unit: "versions", min: 1 },
  { key: "keepDays", group: "Notes", label: "Drop versions older than", hint: "Applies to each note's version history.", unit: "days", min: 1 },
  { key: "promptsDays", group: "AI data", label: "Agent and workflow runs", hint: "Prompts, plans and model answers stored with runs.", unit: "days", min: 1 },
  { key: "transcriptsDays", group: "AI data", label: "Meeting transcripts", hint: "Transcript segments and the generated meeting note.", unit: "days", min: 1 },
  { key: "audioDays", group: "AI data", label: "Meeting audio", hint: "Audio kept after transcription or not yet transcribed.", unit: "days", min: 1 },
  { key: "auditDays", group: "Audit log", label: "Keep audit events for", hint: `At least ${MIN_AUDIT_DAYS} days.`, unit: "days", min: MIN_AUDIT_DAYS },
];

const COUNT_LABELS: { key: keyof RetentionCounts; label: string }[] = [
  { key: "trashedNotes", label: "Trashed notes" },
  { key: "versionEntries", label: "Version history entries" },
  { key: "agentRuns", label: "Agent and workflow runs" },
  { key: "transcripts", label: "Transcript segments" },
  { key: "meetingNotes", label: "Generated meeting notes" },
  { key: "audioChunks", label: "Audio recordings" },
  { key: "auditLogs", label: "Audit events" },
];

const str = (n: number | null) => (n === null ? "" : String(n));
const toForm = (p: RetentionPolicy): Form => ({
  trashDays: str(p.trashDays), keepCount: str(p.versions.keepCount), keepDays: str(p.versions.keepDays),
  promptsDays: str(p.ai.promptsDays), transcriptsDays: str(p.ai.transcriptsDays), audioDays: str(p.ai.audioDays), auditDays: str(p.auditDays),
});

function parse(form: Form): { policy: RetentionPolicy | null; errors: Partial<Record<FormKey, string>> } {
  const errors: Partial<Record<FormKey, string>> = {};
  const n: Partial<Record<FormKey, number | null>> = {};
  for (const f of FIELDS) {
    const raw = form[f.key].trim();
    if (!raw) { n[f.key] = null; continue; }
    const v = Number(raw);
    if (!Number.isInteger(v) || v < f.min) errors[f.key] = `Enter a whole number of at least ${f.min}, or leave empty to keep forever.`;
    else n[f.key] = v;
  }
  if (Object.keys(errors).length) return { policy: null, errors };
  return {
    errors,
    policy: {
      trashDays: n.trashDays ?? null,
      versions: { keepCount: n.keepCount ?? null, keepDays: n.keepDays ?? null },
      ai: { promptsDays: n.promptsDays ?? null, transcriptsDays: n.transcriptsDays ?? null, audioDays: n.audioDays ?? null },
      auditDays: n.auditDays ?? null,
    },
  };
}

function Counts({ run }: { run: RetentionRun }) {
  const org = run.orgs[0];
  if (org?.skipped === "org_on_hold") {
    return <Alert tone="warning" title="Nothing will be deleted">An organisation-wide legal hold is active. Release it to apply the policy.</Alert>;
  }
  const total = COUNT_LABELS.reduce((s, c) => s + run.totals[c.key], 0);
  return (
    <div className="space-y-3">
      <dl className="divide-y divide-line rounded-lg border border-line">
        {COUNT_LABELS.map((c) => (
          <div key={c.key} className="flex items-center justify-between px-3 py-2 text-[13px]">
            <dt className="text-fg-muted">{c.label}</dt>
            <dd className="tabular-nums text-fg">{run.totals[c.key].toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      <p className="text-[12px] text-fg-muted">
        {total === 0 ? "Nothing has expired under this policy." : `${total.toLocaleString()} items in total.`}
        {org && org.heldUsers > 0 && ` ${org.heldUsers} member${org.heldUsers === 1 ? " is" : "s are"} on legal hold and skipped.`}
        {org && org.errors > 0 && ` ${org.errors} item${org.errors === 1 ? "" : "s"} could not be processed.`}
        {run.partial && " The run stopped at its time limit; run again to continue."}
      </p>
    </div>
  );
}

export default function RetentionSection() {
  const { orgId, canManage, toast } = useAdmin();
  const res = useResource(governanceKeys.retention(orgId), () => governanceApi.getRetention(orgId));
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<RetentionRun | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState<RetentionRun | null>(null);

  useEffect(() => { if (res.data) setForm(toForm(res.data.policy)); }, [res.data]);

  const parsed = useMemo(() => (form ? parse(form) : null), [form]);
  const savedForm = res.data ? toForm(res.data.policy) : null;
  const dirty = !!form && !!savedForm && (FIELDS.some((f) => form[f.key].trim() !== savedForm[f.key]) || !res.data?.saved);

  const save = async () => {
    if (!parsed?.policy) return;
    setSaving(true);
    try {
      res.mutate(await governanceApi.putRetention(orgId, parsed.policy));
      setPreview(null);
      toast("Retention policy saved");
    } catch (e) {
      toast(describeError(e).title, "error");
    } finally {
      setSaving(false);
    }
  };

  const dryRun = async (thenConfirm: boolean) => {
    setPreviewing(true);
    try {
      const run = await governanceApi.runRetention(orgId, true);
      setPreview(run);
      if (thenConfirm) setConfirmOpen(true);
    } catch (e) {
      const d = describeError(e);
      toast(d.detail || d.title, "error");
    } finally {
      setPreviewing(false);
    }
  };

  const runNow = async () => {
    setRunning(true);
    try {
      const run = await governanceApi.runRetention(orgId, false);
      setLastRun(run);
      setPreview(null);
      setConfirmOpen(false);
      toast(run.partial ? "Retention ran partly; run again to finish" : "Retention policy applied");
    } catch (e) {
      toast(describeError(e).title, "error");
    } finally {
      setRunning(false);
    }
  };

  const groups = [...new Set(FIELDS.map((f) => f.group))];
  const previewTotal = preview ? COUNT_LABELS.reduce((s, c) => s + preview.totals[c.key], 0) : 0;

  return (
    <div className="space-y-3">
      <SectionHeader
        title="Data retention"
        description="How long trashed notes, versions, AI data and audit events are kept. Empty keeps data forever; legal holds are never purged."
        action={canManage && res.data?.saved ? (
          <>
            <Button variant="secondary" size="sm" loading={previewing && !confirmOpen} disabled={dirty} onClick={() => void dryRun(false)} className="max-md:h-10">Preview</Button>
            <MoreMenu label="More retention actions" items={[{ id: "run", label: "Run now...", icon: <Trash2 size={13} />, danger: true, disabled: dirty || previewing, onSelect: () => void dryRun(true) }]} />
          </>
        ) : undefined}
      />
      {res.error != null && <ErrorAlert error={res.error} onRetry={res.reload} />}
      {res.loading && <Panel className="h-72 animate-pulse" aria-busy="true" />}

      {res.data && form && (
        <Panel className="space-y-4 p-3">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
            {res.data.saved
              ? <><Badge tone="success">Active</Badge><span>Updated {formatDate(res.data.updatedAt, true)}{res.data.updatedBy ? ` by ${res.data.updatedBy}` : ""}. Applied daily and when you run it.</span></>
              : <><Badge tone="neutral">Not set</Badge><span>Nothing is purged until a policy is saved.</span></>}
          </div>

          {groups.map((g) => (
            <fieldset key={g} className="space-y-3">
              <legend className="text-[13px] font-medium text-fg">{g}</legend>
              <div className="grid gap-3 sm:grid-cols-2">
                {FIELDS.filter((f) => f.group === g).map((f) => (
                  <Field key={f.key} label={`${f.label} (${f.unit})`} hint={f.hint} error={parsed?.errors[f.key]}>
                    {(p) => (
                      <Input
                        {...p}
                        inputMode="numeric"
                        placeholder="Keep forever"
                        value={form[f.key]}
                        disabled={!canManage}
                        onChange={(e) => setForm({ ...form, [f.key]: e.target.value })}
                      />
                    )}
                  </Field>
                ))}
              </div>
            </fieldset>
          ))}

          {canManage && (
            <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
              {dirty && res.data.saved && <Button variant="ghost" size="sm" onClick={() => setForm(toForm(res.data!.policy))}>Discard changes</Button>}
              <Button variant="primary" size="sm" loading={saving} disabled={!dirty || !parsed?.policy} onClick={() => void save()}>Save policy</Button>
            </div>
          )}
        </Panel>
      )}

      {preview && !confirmOpen && (
        <Panel className="space-y-2 p-3">
          <h3 className="text-[13px] font-medium text-fg">Preview: what would be deleted now</h3>
          <Counts run={preview} />
        </Panel>
      )}

      {lastRun && (
        <Panel className="space-y-2 p-3">
          <h3 className="text-[13px] font-medium text-fg">Last run: deleted {formatDate(lastRun.now, true)}</h3>
          <Counts run={lastRun} />
        </Panel>
      )}

      <Dialog
        open={confirmOpen && !!preview}
        onClose={() => setConfirmOpen(false)}
        title="Apply the retention policy now?"
        description="These items will be permanently deleted. This cannot be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmOpen(false)}>Cancel</Button>
            <Button variant="danger" loading={running} disabled={previewTotal === 0 || preview?.orgs[0]?.skipped === "org_on_hold"} onClick={() => void runNow()}>
              Delete {previewTotal.toLocaleString()} items
            </Button>
          </>
        }
      >
        {preview && <Counts run={preview} />}
      </Dialog>
    </div>
  );
}
