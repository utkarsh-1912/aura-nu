import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, useReactFlow,
  type Node, type Edge, type NodeChange, type EdgeChange, type Connection,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { LayoutTemplate, Download, Upload, CheckCircle2, AlertTriangle, XCircle, Save, History, Copy, Trash2, MoreHorizontal, Plug, ArrowLeft, Plus, Play, FlaskConical, Workflow as WorkflowIcon } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Badge, Button, Dialog, Field, IconButton, LogoMark, Menu, Select, Spinner, Switch, Textarea, Tooltip, cn } from "../ui";
import { OrgTopBar, WORKSPACE_HOME } from "../components/org/OrgShell";
import McpServersPanel from "../components/flow/McpServersPanel";
import { getFlowSession, type FlowSession } from "../features/flows/session";
import type { SyncStatus } from "../features/flows/flowSync";
import { useResolvedOrgId } from "../components/org/orgApi";
import FlowNodeView, { type FlowNodeData } from "../components/flow/FlowNodeView";
import NodePalette, { newNode } from "../components/flow/NodePalette";
import NodeInspector from "../components/flow/NodeInspector";
import TestRunPanel from "../components/flow/TestRunPanel";
import { MAX_VERSIONS, type StoredFlow } from "../features/flows/flowLibrary";
import { createFlowRuntime } from "../features/flows/services";
import { localBinding, readLocalNotes } from "../features/flows/localBinding";
import { toNoteRef, type NoteLike } from "../features/flows/workspaceApi";
import { lazyAiClient } from "../features/flows/useFlowTriggers";
import { autoLayout, hasErrors, parseFlowJson, validateFlow, NODE_PORTS } from "../flow/schema";
import { FLOW_TEMPLATES, cloneTemplateFlow } from "../flow/templates";
import type { ActionToolName, FlowGraph, FlowNode, NodeType, NoteRef, PortName, RunRecord, StepRecord } from "../flow/types";

interface Props {
  userEmail: string;
  activeTheme: "light" | "dark";
}

const RF: any = ReactFlow;
const nodeTypes: any = { flowNode: FlowNodeView };

/** Maps React Flow's own CSS variables and chrome onto the app tokens so the canvas follows the theme. */
const FLOW_THEME_CSS = `
.aura-flow {
  --xy-background-color: var(--c-surface);
  --xy-background-pattern-dots-color-default: var(--c-line-strong);
  --xy-edge-stroke-default: var(--c-fg-subtle);
  --xy-edge-label-color-default: var(--c-fg-muted);
  --xy-edge-label-background-color-default: var(--c-surface);
  --xy-minimap-background-color-default: var(--c-panel);
  --xy-minimap-mask-background-color-default: rgba(0, 0, 0, 0.08);
  --xy-controls-button-background-color-default: var(--c-panel);
  --xy-controls-button-background-color-hover-default: var(--c-hover);
  --xy-controls-button-color-default: var(--c-fg-muted);
  --xy-controls-button-color-hover-default: var(--c-fg);
  --xy-controls-button-border-color-default: var(--c-line);
  --xy-handle-background-color-default: var(--c-fg-subtle);
  --xy-handle-border-color-default: var(--c-panel);
  --xy-selection-background-color-default: var(--c-accent-soft);
  --xy-selection-border-default: 1px solid var(--c-accent);
  --xy-connectionline-stroke-default: var(--c-accent);
  background: var(--c-surface);
}
.aura-flow .react-flow__node { font-family: inherit; }
.aura-flow .react-flow__handle { width: 10px; height: 10px; }
.aura-flow .react-flow__controls { box-shadow: var(--c-shadow-sm); border: 1px solid var(--c-line); border-radius: 8px; overflow: hidden; }
.aura-flow .react-flow__controls-button { border-bottom: 1px solid var(--c-line); fill: currentColor; }
.aura-flow .react-flow__controls-button svg { fill: currentColor; }
.aura-flow .react-flow__minimap { border: 1px solid var(--c-line); border-radius: 8px; overflow: hidden; }
.aura-flow .react-flow__minimap-node { fill: var(--c-line-strong); stroke: none; }
.aura-flow .react-flow__edge-textbg { fill: var(--c-surface); }
.aura-flow .react-flow__edge-text { fill: var(--c-fg-muted); }
.aura-flow .react-flow__attribution { background: transparent; color: var(--c-fg-subtle); }
.aura-flow .react-flow__attribution a { color: inherit; }
`;

const TEST_INPUT: NoteRef = {
  id: "sample-1",
  title: "Weekly product sync",
  content: "Attendees: Ana, Raj\n- [ ] Send the roadmap deck\n- [ ] Book the demo room\nTODO: follow up with finance about invoice #42",
  tags: ["meeting"],
  folder: "Inbox",
};

const LEGACY_KEY = "aura.flow.current.v1";

/** Seeds a starter flow only after the account copy was checked, so a new device does not add duplicates. */
function seedIfEmpty(session: FlowSession) {
  const lib = session.library;
  if (lib.list().length > 0) return;
  let g: FlowGraph | null = null;
  try { const p = parseFlowJson(localStorage.getItem(LEGACY_KEY) ?? ""); g = p.flow ?? null; } catch { /* none */ }
  lib.create(g ?? autoLayout(cloneTemplateFlow(FLOW_TEMPLATES[0].id, `flow_${Date.now().toString(36)}`), true));
}

type Modal = null | "templates" | "json" | "versions" | "delete" | "live" | "mcp";

/** Header for users without an organisation: workflows run in their personal scope. */
function PersonalTopBar() {
  const navigate = useNavigate();
  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
      <IconButton label="Back to workspace" onClick={() => navigate(WORKSPACE_HOME)} className="h-10 w-10 sm:h-8 sm:w-8">
        <ArrowLeft size={16} />
      </IconButton>
      <LogoMark size={20} />
      <span className="text-[13px] font-medium text-fg">Workflows</span>
      <Badge>Personal</Badge>
    </header>
  );
}

function SyncBadge({ status }: { status: SyncStatus }) {
  const label = status.state === "syncing" ? "Saving to account"
    : status.state === "offline" ? `Offline: ${status.pending ? "changes kept on this device" : "using this device's copy"}`
    : status.state === "error" ? "Not saved to account"
    : status.pending ? "Changes pending" : "Saved to account";
  const tone = status.state === "error" ? "danger" : status.state === "offline" || status.pending ? "warning" : "neutral";
  return <span title={status.error ?? undefined}><Badge tone={tone}>{label}</Badge></span>;
}

function Designer({ userEmail, activeTheme, session }: Props & { session: FlowSession }) {
  const dark = activeTheme === "dark";
  const orgRes = useResolvedOrgId();
  const orgId = orgRes.state === "resolved" ? orgRes.orgId : null;
  const personal = orgRes.state === "none" || orgRes.state === "error";
  const rf = useReactFlow();
  const wrapper = useRef<HTMLDivElement>(null);
  const library = session.library;
  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => session.sync.getStatus());
  useEffect(() => session.sync.onStatus(setSyncStatus), [session]);
  const [mcpTools, setMcpTools] = useState(() => session.mcp.toolRefs());
  useEffect(() => session.mcp.subscribe(() => setMcpTools(session.mcp.toolRefs())), [session]);
  const [stored, setStored] = useState<StoredFlow[]>(() => library.list());
  const [activeId, setActiveId] = useState<string>(() => {
    const q = new URLSearchParams(window.location.search).get("flow");
    const list = library.list();
    return list.find((f) => f.id === q)?.id ?? list[0].id;
  });
  const [killed, setKilled] = useState(() => library.isKilled());
  const [selected, setSelected] = useState<string | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [jsonText, setJsonText] = useState("");
  const [jsonErr, setJsonErr] = useState<string[]>([]);
  const [run, setRun] = useState<RunRecord | null>(null);
  const [steps, setSteps] = useState<StepRecord[]>([]);
  const [history, setHistory] = useState<RunRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const [sample, setSample] = useState<NoteRef>(TEST_INPUT);
  const [sourceId, setSourceId] = useState<string>("sample");
  const [realNotes, setRealNotes] = useState<NoteRef[]>(() => readLocalNotes(localStorage, userEmail).filter((n) => !n.isTrashed).map(toNoteRef));
  const runModes = useRef(new Map<string, "real" | "sandbox">());

  useEffect(() => library.subscribe(() => { setStored(library.list()); setKilled(library.isKilled()); }), [library]);
  useEffect(() => {
    const refreshNotes = () => setRealNotes(readLocalNotes(localStorage, userEmail).filter((n) => !n.isTrashed).map(toNoteRef));
    window.addEventListener("storage", refreshNotes);
    window.addEventListener("focus", refreshNotes);
    return () => { window.removeEventListener("storage", refreshNotes); window.removeEventListener("focus", refreshNotes); };
  }, [userEmail]);

  // The active flow can disappear (deleted on another device and removed by sync): fall back to the first.
  const entry = stored.find((f) => f.id === activeId) ?? stored[0];
  const flow = entry.graph;
  useEffect(() => { if (entry.id !== activeId) setActiveId(entry.id); }, [entry.id, activeId]);

  // Two runtimes: the user's real notes (localStorage backup, picked up by sync on next load) and an in-memory sandbox.
  const runtimes = useMemo(() => {
    const ai = lazyAiClient();
    const mcp = session.mcp.registry;
    const real = createFlowRuntime({ email: userEmail, storage: localStorage, library, ai, store: session.runs, mcp, binding: localBinding(localStorage, userEmail) });
    let box: NoteLike[] = [{ ...TEST_INPUT }];
    const sandbox = createFlowRuntime({
      email: `${userEmail}:sandbox`, storage: localStorage, library, ai, store: real.store, mcp,
      binding: { getNotes: () => box, updateNotes: (n) => { box = n; }, getReminders: () => [], updateReminders: () => undefined },
    });
    return { real, sandbox, resetSandbox: (n: NoteRef) => { box = [{ ...n }]; } };
  }, [userEmail, library, session]);

  const setFlow = useCallback((f: FlowGraph | ((p: FlowGraph) => FlowGraph)) => {
    const cur = library.get(activeId)?.graph;
    if (!cur) return;
    library.saveDraft(activeId, typeof f === "function" ? f(cur) : f);
  }, [library, activeId]);

  const issues = useMemo(() => validateFlow(flow), [flow]);
  const errorCount = issues.filter((i) => i.severity === "error").length;
  const stepStatus = useMemo(() => {
    const m = new Map<string, FlowNodeData["status"]>();
    for (const s of steps) if (s.nodeType !== "gate") m.set(s.nodeId, s.status === "approved" ? "completed" : (s.status as FlowNodeData["status"]));
    return m;
  }, [steps]);

  const issueNode = (path: string) => {
    const m = /^nodes\[(\d+)\]/.exec(path);
    return m ? flow.nodes[Number(m[1])]?.id : undefined;
  };

  const rfNodes: Node<FlowNodeData>[] = useMemo(() => flow.nodes.map((n) => {
    const mine = issues.filter((i) => issueNode(i.path) === n.id);
    return {
      id: n.id, type: "flowNode", position: n.position ?? { x: 0, y: 0 }, selected: n.id === selected,
      deletable: n.type !== "trigger",
      data: { node: n, errors: mine.filter((i) => i.severity === "error").length, warnings: mine.filter((i) => i.severity === "warning").length, status: stepStatus.get(n.id), dark },
    };
  }), [flow, issues, selected, stepStatus, dark]); // eslint-disable-line react-hooks/exhaustive-deps

  const rfEdges: Edge[] = useMemo(() => flow.edges.map((e) => ({
    id: e.id, source: e.from, target: e.to, sourceHandle: e.port, label: e.port, animated: e.port === "error" ? false : undefined,
    style: { stroke: e.port === "error" ? "var(--c-danger)" : e.port === "false" ? "var(--c-warning)" : "var(--c-success)" },
    labelStyle: { fontSize: 10 },
  })), [flow.edges]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setFlow((f) => {
      let next = f;
      for (const c of changes) {
        if (c.type === "position" && c.position) next = { ...next, nodes: next.nodes.map((n) => (n.id === c.id ? { ...n, position: c.position } : n)) };
        else if (c.type === "remove") {
          const n = next.nodes.find((x) => x.id === c.id);
          if (n && n.type !== "trigger") next = { ...next, nodes: next.nodes.filter((x) => x.id !== c.id), edges: next.edges.filter((e) => e.from !== c.id && e.to !== c.id) };
        } else if (c.type === "select" && c.selected) setSelected(c.id);
      }
      return next;
    });
  }, [setFlow]);

  const onEdgesChange = useCallback((changes: EdgeChange[]) => {
    const removed = new Set(changes.filter((c) => c.type === "remove").map((c) => c.id));
    if (removed.size) setFlow((f) => ({ ...f, edges: f.edges.filter((e) => !removed.has(e.id)) }));
  }, [setFlow]);

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return;
    const port = (c.sourceHandle ?? "ok") as PortName;
    setFlow((f) => {
      if (f.edges.some((e) => e.from === c.source && e.to === c.target && e.port === port)) return f;
      return { ...f, edges: [...f.edges, { id: `e_${Date.now().toString(36)}_${f.edges.length}`, from: c.source!, port, to: c.target! }] };
    });
  }, [setFlow]);

  const uniqueId = (type: string) => {
    let i = 1;
    while (flow.nodes.some((n) => n.id === `${type}${i}`)) i++;
    return `${type}${i}`;
  };

  const addNode = (type: NodeType, position?: { x: number; y: number }) => {
    const pos = position ?? { x: 120 + flow.nodes.length * 30, y: 120 + flow.nodes.length * 30 };
    const node = newNode(type, uniqueId(type), pos);
    setFlow((f) => ({ ...f, nodes: [...f.nodes, node] }));
    setSelected(node.id);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const t = e.dataTransfer.getData("application/aura-flow-node") as NodeType;
    if (t && NODE_PORTS[t]) addNode(t, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const updateNode = (n: FlowNode) => setFlow((f) => ({ ...f, nodes: f.nodes.map((x) => (x.id === n.id ? n : x)) }));
  const deleteNode = (id: string) => { setFlow((f) => ({ ...f, nodes: f.nodes.filter((n) => n.id !== id), edges: f.edges.filter((e) => e.from !== id && e.to !== id) })); setSelected(null); };

  const fit = () => setTimeout(() => rf.fitView({ padding: 0.2 }), 50);
  const switchTo = (id: string) => { setActiveId(id); setSelected(null); setRun(null); setSteps([]); setHistory([]); fit(); };

  /** New empty workflow: starts from a template's shape so every required field stays valid. */
  const createBlank = () => {
    const base = cloneTemplateFlow(FLOW_TEMPLATES[0].id, `flow_${Date.now().toString(36)}`);
    const trigger = base.nodes.find((n) => n.type === "trigger");
    const nodes = trigger ? [{ ...trigger, kind: "manual" } as FlowNode] : base.nodes.slice(0, 1);
    const created = library.create(autoLayout({ ...base, name: "Untitled workflow", nodes, edges: [] }, true));
    switchTo(created.id);
  };

  const loadTemplate = (id: string) => {
    const created = library.create(autoLayout(cloneTemplateFlow(id, `flow_${Date.now().toString(36)}`), true));
    setModal(null); switchTo(created.id);
  };

  const openJson = () => { setJsonText(JSON.stringify(flow, null, 2)); setJsonErr([]); setModal("json"); };
  const importJson = () => {
    const p = parseFlowJson(jsonText);
    if (!p.flow) { setJsonErr(p.issues.filter((i) => i.severity === "error").map((i) => `${i.path}: ${i.message}`)); return; }
    setFlow(autoLayout({ ...p.flow, id: activeId }));
    setModal(null); setSelected(null); fit();
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(flow, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${flow.name.replace(/\W+/g, "-").toLowerCase() || "flow"}.json`; a.click();
    URL.revokeObjectURL(url);
  };

  const refreshHistory = async () => setHistory(await runtimes.real.store.listRuns(activeId));
  useEffect(() => {
    void refreshHistory();
    // Runs from other devices (and trigger fires) come from the server.
    void session.runs.pull(activeId).then((ok) => { if (ok) void refreshHistory(); });
  }, [activeId]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleMcpTool = (ref: string, on: boolean) => setFlow((f) => {
    const has = f.policy.allowedTools.includes(ref as ActionToolName);
    if (on === has) return f;
    const allowedTools = on ? [...f.policy.allowedTools, ref as ActionToolName] : f.policy.allowedTools.filter((t) => t !== ref);
    return { ...f, policy: { ...f.policy, allowedTools } };
  });

  const refresh = async (r: RunRecord) => {
    setRun(r);
    setSteps(await runtimes.real.store.getSteps(r.id));
    await refreshHistory();
  };

  const usingReal = sourceId !== "sample" && realNotes.some((n) => n.id === sourceId);
  const runNote: NoteRef = usingReal ? realNotes.find((n) => n.id === sourceId)! : sample;
  const rtFor = (m: "real" | "sandbox") => (m === "real" ? runtimes.real : runtimes.sandbox);

  const startRun = async (dryRun: boolean) => {
    setModal(null);
    setBusy(true);
    try {
      const mode = usingReal ? "real" : "sandbox";
      if (mode === "sandbox") runtimes.resetSandbox(sample);
      const r = await rtFor(mode).start(flow, { note: runNote, payload: {} }, { dryRun, startedBy: userEmail });
      runModes.current.set(r.id, mode);
      await refresh(r);
    } catch (e) {
      setRun(null); setSteps([]);
      setRunError((e as Error).message);
    } finally { setBusy(false); }
  };
  const doRun = (dryRun: boolean) => { if (!dryRun && usingReal) setModal("live"); else void startRun(dryRun); };

  const doDecide = async (key: string, approved: boolean) => {
    if (!run) return;
    setBusy(true);
    try { await refresh(await rtFor(runModes.current.get(run.id) ?? "real").executorFor(run.flowId).resolveApproval(run.id, key, { approved, by: userEmail })); }
    catch (e) { setRunError((e as Error).message); } finally { setBusy(false); }
  };
  const doCancel = async () => { if (run) await refresh(await rtFor(runModes.current.get(run.id) ?? "real").executorFor(run.flowId).cancel(run.id)); };
  const openRun = async (id: string) => { const r = await runtimes.real.store.getRun(id); if (r) await refresh(r); };
  const sel = flow.nodes.find((n) => n.id === selected) ?? null;
  const trigger = flow.nodes.find((n) => n.type === "trigger");
  const automatic = trigger && trigger.type === "trigger" && trigger.kind !== "manual" && trigger.kind !== "webhook" && trigger.kind !== "note.published";

  return (
    <div className="flex h-screen w-full flex-col bg-surface text-fg">
      <style>{FLOW_THEME_CSS}</style>
      {personal ? <PersonalTopBar /> : <OrgTopBar orgId={orgId} />}
      <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-1.5 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {/* Below md the workflow rail is hidden, so keep a switcher here */}
          <Select aria-label="Workflow" className="h-8 w-36 md:hidden" value={entry.id} onChange={(e) => switchTo(e.target.value)}>
            {stored.map((f) => <option key={f.id} value={f.id}>{f.graph.name}</option>)}
          </Select>
          <input
            value={flow.name}
            onChange={(e) => setFlow((f) => ({ ...f, name: e.target.value }))}
            className="h-8 min-w-0 max-w-64 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[15px] font-semibold text-fg hover:border-line focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
            aria-label="Workflow name"
          />
          <Badge tone={errorCount ? "danger" : "success"}>
            {errorCount ? <XCircle size={12} aria-hidden /> : <CheckCircle2 size={12} aria-hidden />}
            {errorCount ? `${errorCount} error${errorCount > 1 ? "s" : ""}` : "Valid"}
          </Badge>
          <span className="hidden whitespace-nowrap text-[12px] text-fg-muted xl:inline">v{flow.version} · {flow.nodes.length} nodes</span>
          <span className="hidden md:inline"><SyncBadge status={syncStatus} /></span>
        </div>

        {/* Primary actions: always visible */}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="primary" className="h-10 sm:h-8" leadingIcon={<FlaskConical size={14} />} loading={busy} disabled={busy || errorCount > 0} onClick={() => doRun(true)}>
            Test run
          </Button>
          <Tooltip text={usingReal ? "Runs on the selected note and writes changes" : "Pick one of your notes under Run on to run live"}>
            <Button className="h-10 sm:h-8" leadingIcon={<Play size={14} />} disabled={busy || errorCount > 0 || !usingReal} onClick={() => doRun(false)}>
              Run live
            </Button>
          </Tooltip>
          <Button className="h-10 sm:h-8" leadingIcon={<Save size={14} />} onClick={() => library.commitVersion(activeId)} disabled={errorCount > 0}>Save version</Button>
          <Button className="hidden h-8 lg:inline-flex" leadingIcon={<History size={14} />} onClick={() => setModal("versions")}>Versions</Button>
          <Button className="hidden h-8 lg:inline-flex" leadingIcon={<LayoutTemplate size={14} />} onClick={() => setModal("templates")}>Templates</Button>

          {/* Secondary actions: labelled icon buttons on wide screens, folded into the menu below lg */}
          <div className="hidden items-center gap-0.5 border-l border-line pl-2 lg:flex">
            <IconButton label="MCP servers" size="sm" onClick={() => setModal("mcp")}><Plug size={15} /></IconButton>
            <IconButton label="Import or edit JSON" size="sm" onClick={openJson}><Upload size={15} /></IconButton>
            <IconButton label="Export JSON" size="sm" onClick={download}><Download size={15} /></IconButton>
            <IconButton label="Duplicate workflow" size="sm" onClick={() => { const d = library.duplicate(activeId); if (d) switchTo(d.id); }}><Copy size={15} /></IconButton>
            <IconButton label={stored.length < 2 ? "Delete workflow (keep at least one)" : "Delete workflow"} size="sm" disabled={stored.length < 2} onClick={() => setModal("delete")} className="hover:text-danger"><Trash2 size={15} /></IconButton>
          </div>
          <div className="lg:hidden">
            <Menu
              align="end"
              trigger={({ toggle, props }) => (
                <IconButton label="More workflow actions" className="h-10 w-10 sm:h-8 sm:w-8" onClick={toggle} {...(props as any)}>
                  <MoreHorizontal size={16} />
                </IconButton>
              )}
              items={[
                { id: "new", label: "New workflow", icon: <Plus size={14} />, onSelect: createBlank },
                { id: "templates", label: "Templates", icon: <LayoutTemplate size={14} />, onSelect: () => setModal("templates") },
                { id: "versions", label: "Version history", icon: <History size={14} />, onSelect: () => setModal("versions") },
                { id: "mcp", label: "MCP servers", icon: <Plug size={14} />, onSelect: () => setModal("mcp") },
                { id: "dup", label: "Duplicate", icon: <Copy size={14} />, onSelect: () => { const d = library.duplicate(activeId); if (d) switchTo(d.id); } },
                { id: "json", label: "Import / edit JSON", icon: <Upload size={14} />, onSelect: openJson },
                { id: "export", label: "Export JSON", icon: <Download size={14} />, onSelect: download },
                "separator",
                { id: "delete", label: "Delete workflow", icon: <Trash2 size={14} />, danger: true, disabled: stored.length < 2, onSelect: () => setModal("delete") },
              ]}
            />
          </div>
        </div>

        {/* Automation switches get their own line so they are never squeezed out */}
        <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-1 text-[12px] text-fg-muted">
          <label className="flex items-center gap-2">
            <Switch checked={entry.enabled} onChange={(on) => library.setEnabled(activeId, on)} label={automatic ? "Run automatically" : "Enabled"} disabled={!automatic} />
            <span>{automatic ? "Run automatically when the trigger fires" : "Manual trigger: runs only when you start it"}</span>
          </label>
          <label className="flex items-center gap-2">
            <Switch checked={killed} onChange={(on) => library.setKilled(on)} label="Pause all automation" />
            <span>Pause all automation</span>
          </label>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside aria-label="Workflows and nodes" className="flex shrink-0 flex-col border-line md:w-56 md:border-r">
          <div className="hidden min-h-0 flex-col md:flex md:max-h-[45%]">
            <div className="flex items-center justify-between px-3 pb-1 pt-3">
              <span className="text-[12px] font-medium text-fg-muted">Workflows</span>
              <span className="flex items-center gap-0.5">
                <IconButton label="Templates" size="sm" onClick={() => setModal("templates")}><LayoutTemplate size={14} /></IconButton>
                <IconButton label="New workflow" size="sm" onClick={createBlank}><Plus size={15} /></IconButton>
              </span>
            </div>
            <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-label="Your workflows">
              {stored.map((f) => {
                const on = f.id === entry.id;
                return (
                  <li key={f.id}>
                    <button
                      type="button"
                      aria-current={on ? "page" : undefined}
                      onClick={() => switchTo(f.id)}
                      className={cn(
                        "flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-accent",
                        on ? "bg-accent-soft font-medium text-accent" : "text-fg hover:bg-hover",
                      )}
                    >
                      <WorkflowIcon size={14} aria-hidden className={on ? "text-accent" : "text-fg-subtle"} />
                      <span className="min-w-0 flex-1 truncate">{f.graph.name || "Untitled workflow"}</span>
                      {f.enabled && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-label="Runs automatically" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          <div className="hidden border-t border-line md:block" />
          <NodePalette onAdd={(t) => addNode(t)} />
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={wrapper} className="relative min-h-[320px] flex-1" onDrop={onDrop} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; }}>
            <RF
              key={activeId}
              className="aura-flow"
              nodes={rfNodes} edges={rfEdges} nodeTypes={nodeTypes}
              onNodesChange={onNodesChange as any} onEdgesChange={onEdgesChange as any} onConnect={onConnect}
              onNodeClick={(_: unknown, n: Node) => setSelected(n.id)} onPaneClick={() => setSelected(null)}
              fitView fitViewOptions={{ padding: 0.2 }} deleteKeyCode={["Backspace", "Delete"]}
            >
              <Background gap={20} />
              <Controls />
              <MiniMap pannable zoomable className="hidden sm:block" />
            </RF>
            {issues.length > 0 && (
              <div className="absolute bottom-3 left-3 right-3 max-h-40 max-w-md overflow-y-auto rounded-lg border border-line bg-raised p-1.5 text-[12px] shadow-pop sm:right-auto">
                {issues.map((i, k) => (
                  <button
                    key={k}
                    type="button"
                    className="flex min-h-8 w-full items-start gap-1.5 rounded px-1.5 py-1 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                    onClick={() => { const id = issueNode(i.path); if (id) setSelected(id); }}
                  >
                    {i.severity === "error" ? <XCircle size={13} className="mt-0.5 shrink-0 text-danger" aria-label="Error" /> : <AlertTriangle size={13} className="mt-0.5 shrink-0 text-warning" aria-label="Warning" />}
                    <span className="text-fg-muted"><span className="font-mono text-fg-subtle">{i.path}</span> {i.message}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <TestRunPanel run={run} steps={steps} history={history} busy={busy || hasErrors(issues)} sampleNote={usingReal ? runNote : sample}
            aiMode="live" notes={realNotes} sourceId={usingReal ? sourceId : "sample"} onSource={setSourceId}
            onSampleChange={setSample} onRun={doRun} onCancel={doCancel} onDecide={doDecide} onOpenRun={openRun} />
        </div>
        {sel && (
          <NodeInspector node={sel} allowedTools={flow.policy.allowedTools}
            mcpTools={mcpTools.map((t) => ({ ref: t.ref, label: `${t.server.label}: ${t.tool.name}` }))}
            issues={issues.filter((i) => issueNode(i.path) === sel.id)} onChange={updateNode} onDelete={() => deleteNode(sel.id)} />
        )}
      </div>

      <Dialog open={modal === "templates"} onClose={() => setModal(null)} title="Template gallery" description="A template is added as a new workflow." size="lg">
        <div className="grid gap-3 sm:grid-cols-2">
          {FLOW_TEMPLATES.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => loadTemplate(t.id)}
              className="rounded-lg border border-line bg-panel p-4 text-left transition-colors hover:border-accent hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <div className="text-[14px] font-medium text-fg">{t.title}</div>
              <p className="mt-1 text-[12px] text-fg-muted">{t.description}</p>
              <div className="mt-2 font-mono text-[11px] text-fg-subtle">{t.flow.nodes.length} nodes</div>
            </button>
          ))}
        </div>
      </Dialog>

      <Dialog
        open={modal === "json"}
        onClose={() => setModal(null)}
        title="Workflow JSON"
        size="lg"
        footer={<Button variant="primary" onClick={importJson}>Validate and import</Button>}
      >
        <Field label="Flow definition" error={jsonErr.length ? jsonErr.slice(0, 10).join("\n") : undefined}>
          {(p) => <Textarea {...p} value={jsonText} onChange={(e) => setJsonText(e.target.value)} rows={16} spellCheck={false} className="font-mono text-[12px]" />}
        </Field>
      </Dialog>

      <Dialog open={modal === "versions"} onClose={() => setModal(null)} title="Version history" description={`Current working copy is v${flow.version}. The last ${MAX_VERSIONS} saved versions are kept. Restoring creates a new version.`} size="md">
        {entry.versions.length === 0 ? (
          <p className="text-[13px] text-fg-muted">No saved versions yet. Use "Save version" to snapshot this workflow.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {[...entry.versions].reverse().map((v) => (
              <li key={`${v.version}-${v.savedAt}`} className="flex items-center gap-3 rounded-md border border-line bg-panel px-3 py-2 text-[13px]">
                <span className="font-mono text-fg">v{v.version}</span>
                <span className="min-w-0 flex-1 truncate text-fg-muted">{v.label ?? v.graph.name} · {new Date(v.savedAt).toLocaleString()} · {v.graph.nodes.length} nodes</span>
                <Button size="sm" onClick={() => { library.restore(activeId, v.version); setModal(null); fit(); }}>Restore</Button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>

      <Dialog
        open={modal === "delete"}
        onClose={() => setModal(null)}
        title="Delete workflow?"
        description={`"${flow.name}" and its saved versions will be removed from your account on every device. Run history is kept.`}
        size="sm"
        footer={<Button variant="danger" onClick={() => { const rest = stored.filter((f) => f.id !== activeId); library.remove(activeId); setModal(null); switchTo(rest[0].id); }}>Delete workflow</Button>}
      >
        <p className="text-[13px] text-fg-muted">This cannot be undone.</p>
      </Dialog>

      <Dialog
        open={modal === "live"}
        onClose={() => setModal(null)}
        title="Run on your real note?"
        description={`This run can edit, tag, move or create notes and reminders in your workspace. Use a dry run first to preview the changes.`}
        size="sm"
        footer={<Button variant="primary" onClick={() => void startRun(false)}>Run and write changes</Button>}
      >
        <p className="text-[13px] text-fg-muted">Note: {runNote.title || "Untitled"}. AI steps call the Aura AI API.</p>
      </Dialog>

      <Dialog open={modal === "mcp"} onClose={() => setModal(null)} title="MCP servers" description="External tools for action nodes. Calls need approval unless you change the policy." size="lg">
        <McpServersPanel manager={session.mcp} allowedTools={flow.policy.allowedTools} onToggleTool={toggleMcpTool} />
      </Dialog>

      <Dialog
        open={!!runError}
        onClose={() => setRunError(null)}
        title="Run could not start"
        size="sm"
        footer={<Button variant="primary" onClick={() => setRunError(null)}>OK</Button>}
      >
        <p role="alert" className="text-[13px] text-danger">{runError}</p>
      </Dialog>
    </div>
  );
}

/** Loads the account copy of the user's flows (or the local cache when offline) before showing the designer. */
function StudioGate(props: Props) {
  const session = useMemo(() => getFlowSession(props.userEmail), [props.userEmail]);
  const [ready, setReady] = useState(() => session.library.list().length > 0);
  useEffect(() => {
    session.ensureStarted();
    if (ready) return;
    let live = true;
    void session.sync.syncNow().finally(() => { if (!live) return; seedIfEmpty(session); setReady(true); });
    return () => { live = false; };
  }, [session]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ready) {
    return (
      <div className="flex h-screen w-full items-center justify-center gap-2 bg-surface text-[13px] text-fg-muted" role="status">
        <Spinner /> Loading workflows
      </div>
    );
  }
  return <Designer {...props} session={session} />;
}

export default function WorkflowStudioPage(props: Props) {
  return (
    <ReactFlowProvider>
      <StudioGate {...props} />
    </ReactFlowProvider>
  );
}
