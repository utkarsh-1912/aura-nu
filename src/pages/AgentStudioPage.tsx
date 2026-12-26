import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot, BookOpen, CheckSquare, FolderTree, Info, Play, Plus, RefreshCw, ShieldAlert, Terminal, Trash2, Workflow } from "lucide-react";
import type {
  AgentAutonomyLevel, AgentDefinition, AgentExecutionStep, AgentRun, AgentToolCall, AgentToolName, AgentTriggerType, Note,
} from "../types";
import {
  AGENT_TOOL_METADATA, buildDeterministicAgentPlan, executeSingleToolCall, loadAgentRuns, loadEnterpriseAgents,
  saveAgentRun, saveEnterpriseAgents,
} from "../lib/agentTools";
import { apiFetch } from "../lib/apiClient";
import { agentToFlow } from "../flow/schema";
import { FlowLibrary } from "../features/flows/flowLibrary";
import { localBinding, readLocalNotes } from "../features/flows/localBinding";
import {
  Alert, Badge, Button, Checkbox, DataTable, Dialog, EmptyState, Field, Input, Select, Sheet,
  Switch, Tabs, Textarea, ToastViewport, cn,
} from "../ui";
import { MoreMenu, StatStrip } from "../components/org/PageBar";
import type { BadgeTone, Column, ToastItem } from "../ui";
import { OrgTopBar } from "../components/org/OrgShell";
import { formatDate, formatRelative, useResolvedOrgId } from "../components/org/orgApi";

interface AgentStudioPageProps {
  userEmail: string;
  activeTheme: "light" | "dark";
}

/** The app's primary workspace (same id App.tsx routes to after sign-in). */
const WORKSPACE_ID = "ws-aura-core";

const ALL_TOOLS: AgentToolName[] = [
  "search_workspace_notes",
  "create_structured_note",
  "update_existing_note",
  "organize_notes_into_folders",
  "create_workspace_reminders",
  "run_compliance_audit",
];

const RUN_TONE: Record<AgentRun["status"], BadgeTone> = {
  completed: "success", awaiting_approval: "warning", running: "accent", failed: "danger", rejected: "danger",
};
const RUN_LABEL: Record<AgentRun["status"], string> = {
  completed: "Completed", awaiting_approval: "Awaiting approval", running: "Running", failed: "Failed", rejected: "Rejected",
};
const STEP_LABEL: Record<AgentExecutionStep["type"], string> = {
  thought: "Thought", tool_call: "Tool call", observation: "Observation", approval_gate: "Approval gate", final_answer: "Result",
};
const AUTONOMY_LABEL: Record<AgentAutonomyLevel, string> = {
  autonomous: "Autonomous", require_approval: "Requires approval", advisory_only: "Advisory only",
};
const TRIGGER_LABEL: Record<AgentTriggerType, string> = {
  manual: "Manual", on_note_publish: "On note publish", scheduled_daily: "Daily", on_compliance_flag: "On compliance flag",
};

const ICON_BY_NAME: Record<string, React.ReactNode> = {
  BookOpen: <BookOpen size={16} />, FolderTree: <FolderTree size={16} />, CheckSquare: <CheckSquare size={16} />, ShieldAlert: <ShieldAlert size={16} />,
};
/** Built-ins use a lucide icon name; anything else (including legacy emoji) renders the neutral glyph. */
function AgentGlyph({ icon }: { icon: string }) {
  return (
    <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted">
      {ICON_BY_NAME[icon] ?? <Bot size={16} />}
    </span>
  );
}

const isBuiltInAgent = (a: AgentDefinition) => a.isBuiltIn ?? (a.id.startsWith("agent-") && !a.id.startsWith("agent-custom-"));

type Section = "agents" | "runs";

export default function AgentStudioPage(props: AgentStudioPageProps) {
  // Works without an organisation: personal scope, the user's own notes and runs.
  const resolution = useResolvedOrgId();
  if (resolution.state === "loading") return <AgentStudio orgId={null} resolving {...props} />;
  return <AgentStudio orgId={resolution.state === "resolved" ? resolution.orgId : null} {...props} />;
}

function AgentStudio({ orgId, userEmail, resolving = false }: AgentStudioPageProps & { orgId: string | null; resolving?: boolean }) {
  const navigate = useNavigate();
  const [agents, setAgents] = useState<AgentDefinition[]>(() => loadEnterpriseAgents());
  const [runs, setRuns] = useState<AgentRun[]>(() => loadAgentRuns().filter((r) => !r.userEmail || r.userEmail === userEmail));
  const [section, setSection] = useState<Section>("agents");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [toDelete, setToDelete] = useState<AgentDefinition | null>(null);
  const [runningAgentId, setRunningAgentId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [syncState, setSyncState] = useState<"loading" | "ok" | "offline">("loading");

  const toast = useCallback((text: string, type: ToastItem["type"] = "success") => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((p) => [...p, { id, text, type }]);
    setTimeout(() => setToasts((p) => p.filter((t) => t.id !== id)), 3600);
  }, []);

  const persistAgents = (next: AgentDefinition[]) => { setAgents(next); saveEnterpriseAgents(next); };

  const loadRemoteRuns = useCallback(() => {
    if (resolving) return;
    setSyncState("loading");
    apiFetch(orgId ? `/api/agents/runs?orgId=${encodeURIComponent(orgId)}` : "/api/agents/runs")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((data) => {
        const remote: AgentRun[] = Array.isArray(data?.runs) ? data.runs : [];
        const merged = new Map<string, AgentRun>();
        // Only this user's runs; the endpoint is not yet scoped server-side.
        [...remote, ...loadAgentRuns()].filter((r) => r.userEmail === userEmail).forEach((r) => merged.set(r.id, r));
        setRuns([...merged.values()].sort((a, b) => +new Date(b.createdAt) - +new Date(a.createdAt)));
        setSyncState("ok");
      })
      .catch(() => setSyncState("offline"));
  }, [orgId, userEmail, resolving]);

  useEffect(() => { loadRemoteRuns(); }, [loadRemoteRuns]);

  const runStats = useMemo(() => {
    const m = new Map<string, { count: number; last?: string }>();
    for (const r of runs) {
      const s = m.get(r.agentId) ?? { count: 0 };
      s.count++;
      if (!s.last || r.createdAt > s.last) s.last = r.createdAt;
      m.set(r.agentId, s);
    }
    return m;
  }, [runs]);

  const updateAgent = (id: string, patch: Partial<AgentDefinition>, msg?: string) => {
    persistAgents(agents.map((a) => (a.id === id ? { ...a, ...patch } : a)));
    if (msg) toast(msg);
  };

  const convertToWorkflow = (agent: AgentDefinition) => {
    try {
      const lib = new FlowLibrary(localStorage, userEmail);
      const graph = agentToFlow({ ...agent, allowedTools: agent.allowedTools as readonly string[] });
      graph.name = `${agent.name} (workflow)`;
      const created = lib.create(graph);
      navigate(`/org/${encodeURIComponent(orgId ?? "new")}/workflows?flow=${encodeURIComponent(created.id)}`);
    } catch {
      toast("Could not convert this agent to a workflow", "error");
    }
  };

  const dispatch = (agent: AgentDefinition) => {
    const binding = localBinding(localStorage, userEmail, WORKSPACE_ID);
    const notes = readLocalNotes(localStorage, userEmail).filter((n) => !n.isTrashed) as unknown as Note[];
    if (notes.length === 0) {
      toast("You have no notes yet. Create notes in your workspace, then run the agent.", "error");
      return;
    }
    setRunningAgentId(agent.id);
    const startedAt = new Date().toISOString();
    const ctx = { workspaceId: WORKSPACE_ID, userEmail, notes, folders: [], reminders: [], activeNote: notes[0] ?? null };
    const goal = `Run ${agent.name} across ${notes.length} note${notes.length === 1 ? "" : "s"}`;
    const plan = buildDeterministicAgentPlan(agent, goal, ctx);

    const steps: AgentExecutionStep[] = [...plan.steps];
    let pool = [...notes];
    const pending: AgentToolCall[] = [];
    let wrote = false;
    plan.proposedCalls.forEach((call, idx) => {
      const label = AGENT_TOOL_METADATA[call.toolName]?.label || call.toolName;
      if (call.status === "pending_approval") {
        pending.push(call);
        steps.push({
          id: `gate-${idx}-${Date.now()}`, type: "approval_gate", title: `Awaiting approval: ${label}`,
          detail: "This agent requires human approval before write actions run.", timestamp: new Date().toISOString(), toolCall: call,
        });
        return;
      }
      const exec = executeSingleToolCall(call, { ...ctx, notes: pool, activeNote: pool[0] ?? null });
      if (exec.updatedNotes !== pool) wrote = true;
      pool = exec.updatedNotes;
      steps.push({
        id: `tool-${idx}-${Date.now()}`, type: "tool_call", title: `Executed ${label}`, detail: `Result: ${exec.summary}`,
        timestamp: new Date().toISOString(), toolCall: { ...call, status: "executed", resultSummary: exec.summary },
      });
    });

    if (wrote) {
      // Write back to the same storage the workspace reads; untouched trashed notes are preserved.
      const all = readLocalNotes(localStorage, userEmail);
      const byId = new Map(pool.map((n) => [n.id, n]));
      const next = [...all.map((n) => (byId.has(n.id) ? { ...n, ...byId.get(n.id)! } : n)), ...pool.filter((n) => !all.some((a) => a.id === n.id))];
      try { binding.updateNotes(next as any); } catch { toast("Could not save changes to your notes", "error"); }
    }

    steps.push({
      id: `final-${Date.now()}`, type: "final_answer", title: pending.length ? "Awaiting approval" : "Completed",
      detail: plan.finalSummary, timestamp: new Date().toISOString(),
    });

    const run: AgentRun = {
      id: `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      orgId: orgId ?? "", workspaceId: WORKSPACE_ID, agentId: agent.id, agentName: agent.name, userEmail, goal,
      status: pending.length ? "awaiting_approval" : "completed",
      steps, pendingToolCalls: pending.length ? pending : undefined, finalSummary: plan.finalSummary,
      tokensUsed: 0, // deterministic planner: no model call
      createdAt: startedAt, completedAt: pending.length ? undefined : new Date().toISOString(),
    };
    setRuns(saveAgentRun(run).filter((r) => r.userEmail === userEmail));
    apiFetch("/api/agents/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ run }) }).catch(() => undefined);
    setRunningAgentId(null);
    setSection("runs");
    setSelectedRunId(run.id);
    toast(pending.length ? `${agent.name} is waiting for approval` : `${agent.name} finished`);
  };

  const enabledCount = agents.filter((a) => a.isEnabled).length;
  const awaiting = runs.filter((r) => r.status === "awaiting_approval").length;
  const notesCreated = runs.reduce((acc, r) => acc + r.steps.filter((s) => s.toolCall?.toolName === "create_structured_note" && s.toolCall.status === "executed").length, 0);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) ?? null;
  const selectedRun = runs.find((r) => r.id === selectedRunId) ?? null;

  const agentCols: Column<AgentDefinition>[] = [
    {
      key: "agent", header: "Agent",
      render: (a) => (
        <div className="flex min-w-0 items-center gap-2.5">
          <AgentGlyph icon={a.icon} />
          <div className="min-w-0">
            <p className="truncate font-medium text-fg">{a.name}{isBuiltInAgent(a) && <span className="ml-1.5 text-[11px] font-normal text-fg-subtle">Template</span>}</p>
            <p className="truncate text-[12px] text-fg-muted">{a.role}</p>
          </div>
        </div>
      ),
    },
    { key: "autonomy", header: "Autonomy", hideOnMobile: true, render: (a) => <span className="text-fg-muted">{AUTONOMY_LABEL[a.autonomyLevel]}</span> },
    { key: "runs", header: "Runs", align: "right", hideOnMobile: true, render: (a) => runStats.get(a.id)?.count ?? 0 },
    { key: "last", header: "Last run", hideOnMobile: true, render: (a) => <span className="text-fg-muted">{formatRelative(runStats.get(a.id)?.last ?? null)}</span> },
    {
      key: "enabled", header: "Enabled",
      render: (a) => (
        <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Switch checked={a.isEnabled} onChange={(v) => updateAgent(a.id, { isEnabled: v })} label={`${a.isEnabled ? "Disable" : "Enable"} ${a.name}`} />
        </span>
      ),
    },
    {
      key: "run", header: "", align: "right", className: "w-px whitespace-nowrap",
      render: (a) => (
        <span className="inline-flex items-center gap-0.5" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
          <Button
            size="sm" variant="ghost" leadingIcon={<Play size={12} />} loading={runningAgentId === a.id} disabled={!a.isEnabled || !!runningAgentId}
            onClick={() => dispatch(a)} className="max-md:h-10"
          >
            Run
          </Button>
          <MoreMenu
            label={`More for ${a.name}`}
            items={[
              { id: "open", label: "Details and settings", icon: <Info size={13} />, onSelect: () => setSelectedAgentId(a.id) },
              { id: "flow", label: "Convert to workflow", icon: <Workflow size={13} />, onSelect: () => convertToWorkflow(a) },
              ...(!isBuiltInAgent(a) ? ["separator" as const, { id: "delete", label: "Delete", icon: <Trash2 size={13} />, danger: true, onSelect: () => setToDelete(a) }] : []),
            ]}
          />
        </span>
      ),
    },
  ];

  const runCols: Column<AgentRun>[] = [
    { key: "agent", header: "Agent", render: (r) => <span className="font-medium">{r.agentName}</span> },
    { key: "status", header: "Status", render: (r) => <Badge tone={RUN_TONE[r.status]}>{RUN_LABEL[r.status]}</Badge> },
    { key: "steps", header: "Steps", align: "right", hideOnMobile: true, render: (r) => r.steps.length },
    { key: "started", header: "Started", render: (r) => <span className="text-fg-muted">{formatDate(r.createdAt, true)}</span> },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-surface text-fg">
      <ToastViewport toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      <OrgTopBar orgId={orgId} />
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-3 py-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-[16px] font-semibold text-fg">Agent Studio</h1>
            <p className="text-[12px] text-fg-muted">
              {orgId ? "Agents that work across your notes, with approval gates for write actions." : "Personal scope: agents run on your own notes. Join or create an organisation to share governance."}
            </p>
          </div>
          <Button variant="primary" size="sm" leadingIcon={<Plus size={14} />} onClick={() => setBuilderOpen(true)} className="max-md:h-10">New agent</Button>
          <MoreMenu label="More Agent Studio actions" items={[{ id: "refresh", label: "Refresh runs", icon: <RefreshCw size={13} />, onSelect: loadRemoteRuns }]} />
        </div>

        <StatStrip
          items={[
            { label: "Enabled agents", value: `${enabledCount} / ${agents.length}` },
            { label: "Runs recorded", value: runs.length },
            { label: "Awaiting approval", value: awaiting },
            { label: "Notes created by agents", value: notesCreated },
          ]}
        />

        <Tabs<Section>
          value={section}
          onChange={setSection}
          items={[
            { id: "agents", label: "Agents", count: agents.length },
            { id: "runs", label: "Runs", count: runs.length },
          ]}
        />

        {section === "agents" && (
          <DataTable dense
            caption="Agents"
            columns={agentCols}
            rows={agents}
            rowKey={(a) => a.id}
            onRowClick={(a) => setSelectedAgentId(a.id)}
            empty={
              <EmptyState icon={<Bot size={18} />} title="No agents" description="Create an agent to automate work across your notes."
                action={<Button variant="primary" onClick={() => setBuilderOpen(true)}>New agent</Button>} />
            }
          />
        )}

        {section === "runs" && (
          <div className="space-y-2">
            {syncState === "offline" && (
              <Alert tone="warning" title="Could not reach the server" action={<Button size="sm" onClick={loadRemoteRuns}>Retry</Button>}>
                Showing runs stored on this device.
              </Alert>
            )}
            <DataTable dense
              caption="Agent runs"
              columns={runCols}
              rows={runs}
              rowKey={(r) => r.id}
              loading={syncState === "loading" && runs.length === 0}
              onRowClick={(r) => setSelectedRunId(r.id)}
              empty={<EmptyState icon={<Terminal size={18} />} title="No runs yet" description="Run an agent to see its step-by-step trace here." />}
            />
          </div>
        )}
      </main>

      <Sheet
        open={!!selectedAgent}
        onClose={() => setSelectedAgentId(null)}
        title={selectedAgent?.name ?? "Agent"}
        width={460}
        footer={selectedAgent && (
          <>
            {!isBuiltInAgent(selectedAgent) && (
              <Button variant="ghost" className="mr-auto text-danger" leadingIcon={<Trash2 size={14} />} onClick={() => setToDelete(selectedAgent)}>Delete</Button>
            )}
            <Button leadingIcon={<Workflow size={14} />} onClick={() => convertToWorkflow(selectedAgent)}>Convert to workflow</Button>
            <Button variant="primary" leadingIcon={<Play size={14} />} disabled={!selectedAgent.isEnabled || !!runningAgentId} loading={runningAgentId === selectedAgent.id}
              onClick={() => { setSelectedAgentId(null); dispatch(selectedAgent); }}>Run now</Button>
          </>
        )}
      >
        {selectedAgent && (
          <div className="space-y-4">
            <p className="text-[13px] text-fg-muted">{selectedAgent.description}</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Autonomy">
                {(p) => (
                  <Select {...p} value={selectedAgent.autonomyLevel} onChange={(e) => updateAgent(selectedAgent.id, { autonomyLevel: e.target.value as AgentAutonomyLevel }, "Autonomy updated")}>
                    {(Object.keys(AUTONOMY_LABEL) as AgentAutonomyLevel[]).map((k) => <option key={k} value={k}>{AUTONOMY_LABEL[k]}</option>)}
                  </Select>
                )}
              </Field>
              <Field label="Trigger" hint="Automatic triggers run from Workflow Studio.">
                {(p) => (
                  <Select {...p} value={selectedAgent.trigger} onChange={(e) => updateAgent(selectedAgent.id, { trigger: e.target.value as AgentTriggerType }, "Trigger updated")}>
                    {(Object.keys(TRIGGER_LABEL) as AgentTriggerType[]).map((k) => <option key={k} value={k}>{TRIGGER_LABEL[k]}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium text-fg-muted">Allowed tools</p>
              <ul className="divide-y divide-line rounded-lg border border-line">
                {selectedAgent.allowedTools.map((t) => (
                  <li key={t} className="flex items-center justify-between gap-2 px-3 py-2 text-[13px]">
                    <span>{AGENT_TOOL_METADATA[t]?.label ?? t}</span>
                    {AGENT_TOOL_METADATA[t]?.destructive && <Badge tone="warning">Writes</Badge>}
                  </li>
                ))}
              </ul>
            </div>
            <div className="space-y-1.5">
              <p className="text-[12px] font-medium text-fg-muted">Instructions</p>
              <pre className="whitespace-pre-wrap rounded-lg border border-line bg-sidebar p-3 font-mono text-[12px] text-fg">{selectedAgent.systemPrompt}</pre>
            </div>
            <p className="text-[12px] text-fg-subtle">
              {runStats.get(selectedAgent.id)?.count ?? 0} runs · last run {formatRelative(runStats.get(selectedAgent.id)?.last ?? null).toLowerCase()}
            </p>
          </div>
        )}
      </Sheet>

      <Sheet open={!!selectedRun} onClose={() => setSelectedRunId(null)} title={selectedRun?.agentName ?? "Run"} width={520}>
        {selectedRun && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
              <Badge tone={RUN_TONE[selectedRun.status]}>{RUN_LABEL[selectedRun.status]}</Badge>
              <span>{formatDate(selectedRun.createdAt, true)}</span>
              <span>· {selectedRun.steps.length} steps</span>
            </div>
            <p className="text-[13px] text-fg">{selectedRun.goal}</p>
            <ol className="space-y-0">
              {selectedRun.steps.map((step, i) => (
                <li key={step.id} className="relative flex gap-3 pb-4 last:pb-0">
                  <div className="flex flex-col items-center">
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full",
                      step.type === "final_answer" ? "bg-success" : step.type === "approval_gate" ? "bg-warning" : step.type === "tool_call" ? "bg-accent" : "bg-line-strong")} />
                    {i < selectedRun.steps.length - 1 && <span className="mt-1 w-px flex-1 bg-line" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[13px] font-medium text-fg">{step.title}</span>
                      <span className="text-[11px] text-fg-subtle">{STEP_LABEL[step.type]}</span>
                    </div>
                    <p className="mt-0.5 whitespace-pre-wrap text-[12px] leading-relaxed text-fg-muted">{step.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </Sheet>

      <AgentBuilder
        open={builderOpen}
        onClose={() => setBuilderOpen(false)}
        onCreate={(a) => { persistAgents([...agents, a]); setBuilderOpen(false); setSection("agents"); toast(`Created ${a.name}`); }}
      />

      <Dialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title={`Delete ${toDelete?.name ?? "agent"}?`}
        description="The agent definition is removed from this device. Its past runs stay in the run history."
        size="sm"
        footer={
          <>
            <Button onClick={() => setToDelete(null)}>Cancel</Button>
            <Button variant="danger" onClick={() => {
              if (toDelete) { persistAgents(agents.filter((a) => a.id !== toDelete.id)); toast(`Deleted ${toDelete.name}`); }
              setToDelete(null); setSelectedAgentId(null);
            }}>Delete agent</Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">This cannot be undone.</p>
      </Dialog>
    </div>
  );
}

function AgentBuilder({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (a: AgentDefinition) => void }) {
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const [autonomy, setAutonomy] = useState<AgentAutonomyLevel>("require_approval");
  const [tools, setTools] = useState<AgentToolName[]>(["search_workspace_notes"]);
  const [errors, setErrors] = useState<{ name?: string; role?: string; tools?: string }>({});

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!name.trim()) errs.name = "Enter a name.";
    if (!role.trim()) errs.role = "Describe what the agent does.";
    if (tools.length === 0) errs.tools = "Choose at least one tool.";
    setErrors(errs);
    if (Object.keys(errs).length) return;
    onCreate({
      id: `agent-custom-${Date.now()}`,
      name: name.trim(),
      role: role.trim(),
      description: description.trim() || role.trim(),
      icon: "Bot",
      color: "",
      systemPrompt: prompt.trim(),
      autonomyLevel: autonomy,
      trigger: "manual",
      allowedTools: tools,
      isEnabled: true,
      totalRuns: 0,
    });
    setName(""); setRole(""); setDescription(""); setPrompt(""); setTools(["search_workspace_notes"]); setAutonomy("require_approval");
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="New agent"
      width={520}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="agent-form">Create agent</Button></>}
    >
      <form id="agent-form" onSubmit={submit} className="space-y-4">
        <Field label="Name" error={errors.name}>{(p) => <Input {...p} autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />}</Field>
        <Field label="Role" error={errors.role} hint="One line, for example: Reviews contracts for risk.">{(p) => <Input {...p} value={role} onChange={(e) => setRole(e.target.value)} maxLength={120} />}</Field>
        <Field label="Description">{(p) => <Input {...p} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={240} />}</Field>
        <Field label="Instructions">{(p) => <Textarea {...p} rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} className="font-mono text-[12px]" />}</Field>
        <Field label="Autonomy">
          {(p) => (
            <Select {...p} value={autonomy} onChange={(e) => setAutonomy(e.target.value as AgentAutonomyLevel)}>
              <option value="require_approval">Requires approval for writes (recommended)</option>
              <option value="autonomous">Autonomous</option>
              <option value="advisory_only">Advisory only (no writes)</option>
            </Select>
          )}
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-1 text-[12px] font-medium text-fg-muted">Allowed tools</legend>
          {ALL_TOOLS.map((t) => (
            <Checkbox key={t} checked={tools.includes(t)} label={AGENT_TOOL_METADATA[t].label}
              onChange={(v) => setTools((p) => (v ? [...p, t] : p.filter((x) => x !== t)))} className="flex" />
          ))}
          {errors.tools && <p className="text-[12px] text-danger">{errors.tools}</p>}
        </fieldset>
        <p className="text-[12px] text-fg-subtle">Agents are stored on this device.</p>
      </form>
    </Sheet>
  );
}
