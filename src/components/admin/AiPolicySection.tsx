import React, { useEffect, useState } from "react";
import { Badge, Button, Panel, cn } from "../../ui";
import { ErrorAlert } from "../org/OrgShell";
import { describeError, formatDate, invalidate, keys, orgApi, useResource, type AiPolicy } from "../org/orgApi";
import { SectionHeader, useAdmin } from "./common";

const OPTIONS: { id: AiPolicy; title: string; description: string }[] = [
  { id: "cloud-allowed", title: "Cloud allowed", description: "AI features may use Aura's hosted model providers." },
  { id: "self-host-only", title: "Self-hosted only", description: "AI requests go only to models your organisation hosts." },
  { id: "local-only", title: "On-device only", description: "AI runs only on members' devices. Cloud AI features are disabled." },
];
const LABEL: Record<AiPolicy, string> = { "cloud-allowed": "Cloud allowed", "self-host-only": "Self-hosted only", "local-only": "On-device only" };

export default function AiPolicySection() {
  const { orgId, canManage, toast } = useAdmin();
  const res = useResource(keys.aiPolicy(orgId), () => orgApi.getAiPolicy(orgId));
  const [choice, setChoice] = useState<AiPolicy | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (res.data) setChoice(res.data.policy ?? res.data.default); }, [res.data]);

  const current = res.data ? res.data.policy ?? res.data.default : null;
  const dirty = choice !== null && choice !== current;

  const save = async () => {
    if (!choice) return;
    setSaving(true);
    try {
      const doc = await orgApi.putAiPolicy(orgId, choice);
      res.mutate(doc);
      invalidate("/api/usage");
      toast("AI policy updated");
    } catch (e) {
      toast(describeError(e).title, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <SectionHeader title="AI data policy" description="Controls where AI requests from this organisation may be processed." />
      {res.error != null && <ErrorAlert error={res.error} onRetry={res.reload} />}
      {res.loading && <Panel className="h-48 animate-pulse" aria-busy="true" />}
      {res.data && (
        <Panel className="space-y-4 p-4">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
            <span>Effective policy</span>
            <Badge tone="accent">{LABEL[res.data.effective]}</Badge>
            {res.data.effective !== current && <span>(the deployment default is stricter)</span>}
            <span className="ml-auto">{res.data.updatedAt ? `Updated ${formatDate(res.data.updatedAt, true)}` : "Using the deployment default"}</span>
          </div>
          <div role="radiogroup" aria-label="AI data policy" className="grid gap-2">
            {OPTIONS.map((o) => {
              const selected = choice === o.id;
              return (
                <label
                  key={o.id}
                  className={cn(
                    "flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition-colors",
                    selected ? "border-accent bg-accent-soft" : "border-line hover:bg-hover",
                    !canManage && "cursor-default opacity-80",
                  )}
                >
                  <input
                    type="radio"
                    name="ai-policy"
                    value={o.id}
                    checked={selected}
                    disabled={!canManage}
                    onChange={() => setChoice(o.id)}
                    className="mt-0.5 h-4 w-4 accent-[var(--c-accent)]"
                  />
                  <span>
                    <span className="block text-[13px] font-medium text-fg">
                      {o.title}
                      {res.data!.default === o.id && <span className="ml-2 text-[12px] font-normal text-fg-subtle">Deployment default</span>}
                    </span>
                    <span className="block text-[12px] text-fg-muted">{o.description}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {canManage ? (
            <div className="flex justify-end gap-2">
              <Button disabled={!dirty || saving} onClick={() => setChoice(current)}>Discard</Button>
              <Button variant="primary" disabled={!dirty} loading={saving} onClick={() => void save()}>Save policy</Button>
            </div>
          ) : (
            <p className="text-[12px] text-fg-subtle">Only owners and admins can change this policy.</p>
          )}
        </Panel>
      )}
    </div>
  );
}
