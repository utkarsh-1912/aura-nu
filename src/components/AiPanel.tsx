import { apiFetch } from "../lib/apiClient";
import React, { useState, useRef, useEffect } from "react";
import {
  Sparkles, RefreshCw, ListTodo, FileText, Languages, Tags, FolderPlus, Send, MessageSquare, HelpCircle,
  Copy, ChevronRight, BookOpen, ArrowRight, Mic, MicOff, Bot, Play, ExternalLink, FolderTree, CheckSquare, ShieldAlert,
} from "lucide-react";
import { Alert, Button, IconButton, Input, Textarea, Select, Tabs, Badge, Kbd, EmptyState, cn } from "../ui";
import { SectionLabel, LoadingLines, MessageRow, RowAction, RunStatusBadge, RunTimeline } from "./ai/parts";
import { classifyAiFailure, describePolicy, invalidateAiUsage, useAiUsage, formatReset, type AiFailure } from "./ai/usage";
import {
  Note,
  Folder,
  Reminder,
  AgentDefinition,
  AgentRun,
  AgentExecutionStep,
  AgentToolCall,
  AgentToolName,
} from "../types";
import {
  loadEnterpriseAgents,
  loadAgentRuns,
  saveAgentRun,
  buildDeterministicAgentPlan,
  executeSingleToolCall,
  AGENT_TOOL_METADATA,
} from "../lib/agentTools";

interface AiPanelProps {
  note: Note | null;
  onUpdateNote: (updatedNote: Note) => void;
  onClose: () => void;
  theme: "light" | "dark";
  onAddToast: (message: string, type: "success" | "info" | "error") => void;
  currentUserEmail: string;
  notes?: Note[];
  folders?: Folder[];
  reminders?: Reminder[];
  activeWorkspaceId?: string;
  onUpdateNotes?: (updatedNotes: Note[]) => void;
  onUpdateFolders?: (updatedFolders: Folder[]) => void;
  onUpdateReminders?: (updatedReminders: Reminder[]) => void;
  onSelectNote?: (noteId: string) => void;
  onNavigateToAgentStudio?: () => void;
}

async function translateTextBrowser(text: string, sourceLang = "en", targetLang = "es"): Promise<string | null> {
  try {
    if (typeof (window as any).translation !== "undefined" && typeof (window as any).translation.createTranslator === "function") {
      const translator = await (window as any).translation.createTranslator({
        sourceLanguage: sourceLang,
        targetLanguage: targetLang
      });
      return await translator.translate(text);
    }

    if (typeof (window as any).ai !== "undefined" && typeof (window as any).ai.translator !== "undefined" && typeof (window as any).ai.translator.create === "function") {
      const translator = await (window as any).ai.translator.create({
        sourceLanguage: sourceLang,
        targetLanguage: targetLang
      });
      return await translator.translate(text);
    }
  } catch (err) {
    console.warn("Browser native translation failed:", err);
  }
  return null;
}

interface ChatMessage {
  sender: "user" | "ai";
  text: string;
  error?: boolean;
  failure?: AiFailure;
}

/** Agent definitions store a lucide icon name; render the icon, never the raw string. */
const AGENT_ICONS: Record<string, React.ComponentType<{ size?: number }>> = { BookOpen, FolderTree, CheckSquare, ShieldAlert };
function AgentIcon({ name, size = 14 }: { name?: string; size?: number }) {
  const I = (name && AGENT_ICONS[name]) || Bot;
  return <I size={size} />;
}

/** Thrown for any non-success /api/ai response, carrying a typed failure for the UI. */
class AiRequestError extends Error {
  failure: AiFailure;
  constructor(failure: AiFailure) {
    super(failure.message);
    this.failure = failure;
  }
}
async function readAiResult(response: Response): Promise<string> {
  const data = await response.json().catch(() => null);
  if (response.ok && data && typeof data.result === "string") return data.result;
  throw new AiRequestError(classifyAiFailure(response.status, data));
}
function toFailure(err: unknown): AiFailure {
  if (err instanceof AiRequestError) return err.failure;
  return { kind: "unavailable", title: "AI is unavailable", message: "Could not reach the AI service. Check your connection and try again." };
}

const WRITE_TOOLS = new Set<string>([
  "create_structured_note",
  "update_existing_note",
  "organize_notes_into_folders",
  "create_workspace_reminders",
  "run_compliance_audit",
]);

export default function AiPanel({
  note,
  onUpdateNote,
  onClose,
  theme,
  onAddToast,
  currentUserEmail,
  notes = [],
  folders = [],
  reminders = [],
  activeWorkspaceId = "ws-aura-core",
  onUpdateNotes,
  onUpdateFolders,
  onUpdateReminders,
  onSelectNote,
  onNavigateToAgentStudio,
}: AiPanelProps) {
  const [selectedLanguage, setSelectedLanguage] = useState("Spanish");
  const [isLoading, setIsLoading] = useState(false);
  const [aiResponse, setAiResponse] = useState<string | null>(null);
  const [aiError, setAiError] = useState<AiFailure | null>(null);
  const { state: usage, refresh: refreshUsage } = useAiUsage();
  const usageData = usage.status === "ready" ? usage.data : null;
  const policy = describePolicy(usageData?.aiPolicy);
  const quotaExhausted = !!usageData && usageData.limits.aiActionsPerMonth >= 0 && usageData.usage.actions >= usageData.limits.aiActionsPerMonth;
  const [lastAction, setLastAction] = useState<{ action: string; options: { language?: string } } | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);
  const [currentTab, setCurrentTab] = useState<"agents" | "shortcuts" | "chat">("agents");

  // Agentic state
  const [agents, setAgents] = useState<AgentDefinition[]>(() => loadEnterpriseAgents());
  const [selectedAgentId, setSelectedAgentId] = useState<string>(() => {
    const loaded = loadEnterpriseAgents().filter((a) => a.isEnabled);
    return loaded[0]?.id || "agent-researcher";
  });
  const [agentGoal, setAgentGoal] = useState("");
  const [activeRun, setActiveRun] = useState<AgentRun | null>(null);
  const [recentRuns, setRecentRuns] = useState<AgentRun[]>(() => loadAgentRuns().slice(0, 5));
  const [isAgentRunning, setIsAgentRunning] = useState(false);
  const [createdByRun, setCreatedByRun] = useState<Record<string, string>>({});

  // Chat state
  const [chatQuery, setChatQuery] = useState("");
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [chatHistory, isLoading]);

  useEffect(() => {
    const refreshed = loadEnterpriseAgents();
    setAgents(refreshed);
    setRecentRuns(loadAgentRuns().slice(0, 5));
  }, [currentTab]);

  const selectedAgent = agents.find((a) => a.id === selectedAgentId) || agents[0];

  const persistAndSyncRun = (run: AgentRun) => {
    setActiveRun({ ...run });
    const updated = saveAgentRun(run);
    setRecentRuns(updated.slice(0, 5));
    apiFetch("/api/agents/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ run }),
    }).catch(() => {});
  };

  /** Execute one tool call against the given pools and push results to the parent. */
  const applyToolSideEffects = (
    toolCall: AgentToolCall,
    currentNotes: Note[],
    currentFolders: Folder[],
    currentReminders: Reminder[]
  ): {
    nextNotes: Note[];
    nextFolders: Folder[];
    nextReminders: Reminder[];
    createdId?: string;
    modifiedIds: string[];
    output: string;
  } => {
    const exec = executeSingleToolCall(toolCall, {
      workspaceId: activeWorkspaceId,
      userEmail: currentUserEmail || "",
      notes: currentNotes,
      folders: currentFolders,
      reminders: currentReminders,
      activeNote: note,
    });

    const before = new Map(currentNotes.map((n) => [n.id, n]));
    const modifiedIds: string[] = [];
    exec.updatedNotes.forEach((n) => {
      if (before.has(n.id) && before.get(n.id) !== n && n.id !== exec.createdNoteId) modifiedIds.push(n.id);
    });

    if (exec.updatedNotes !== currentNotes && (exec.createdNoteId || modifiedIds.length > 0)) {
      onUpdateNotes?.(exec.updatedNotes);
      if (note && modifiedIds.includes(note.id)) {
        const updatedActive = exec.updatedNotes.find((n) => n.id === note.id);
        if (updatedActive) onUpdateNote(updatedActive);
      }
    }
    if (exec.updatedFolders.length !== currentFolders.length) onUpdateFolders?.(exec.updatedFolders);
    if (exec.updatedReminders.length !== currentReminders.length) onUpdateReminders?.(exec.updatedReminders);

    return {
      nextNotes: exec.updatedNotes,
      nextFolders: exec.updatedFolders,
      nextReminders: exec.updatedReminders,
      createdId: exec.createdNoteId,
      modifiedIds,
      output: exec.summary,
    };
  };

  const toolLabel = (name: string) => AGENT_TOOL_METADATA[name as AgentToolName]?.label || name;

  const handleRunAgent = async () => {
    if (!selectedAgent) return;
    setIsAgentRunning(true);

    const workspacePool = notes.length > 0 ? notes : note ? [note] : [];
    const effectiveGoal =
      agentGoal.trim() ||
      (selectedAgent.id === "agent-researcher"
        ? `Synthesize executive brief across ${note ? `"${note.title}" and related workspace notes` : "workspace notes"}`
        : selectedAgent.id === "agent-organizer"
        ? "Audit workspace notes and auto-categorize untagged or unorganized notes"
        : selectedAgent.id === "agent-pm"
        ? `Extract action items, sprint deliverables, and reminders from ${note ? `"${note.title}"` : "recent notes"}`
        : "Run enterprise DLP, secret detection, and governance compliance scan");

    const plan = buildDeterministicAgentPlan(selectedAgent, effectiveGoal, {
      workspaceId: activeWorkspaceId,
      userEmail: currentUserEmail || "",
      notes: workspacePool,
      folders,
      reminders,
      activeNote: note,
    });

    const baseRun: AgentRun = {
      id: `run-${Date.now()}`,
      orgId: "org-aura-enterprise",
      workspaceId: activeWorkspaceId,
      agentId: selectedAgent.id,
      agentName: selectedAgent.name,
      userEmail: currentUserEmail || "",
      goal: effectiveGoal,
      status: "running",
      steps: [],
      tokensUsed: 0, // Plans are built deterministically on the client; no model tokens are used.
      createdAt: new Date().toISOString(),
    };
    persistAndSyncRun(baseRun);

    const steps: AgentExecutionStep[] = [...plan.steps];
    persistAndSyncRun({ ...baseRun, steps: [...steps] });

    let workingNotes = [...workspacePool];
    let workingFolders = [...folders];
    let workingReminders = [...reminders];
    const pending: AgentToolCall[] = [];
    let createdId: string | undefined;

    plan.proposedCalls.forEach((call, i) => {
      // Calls needing human approval are never auto-executed.
      if (call.status === "pending_approval") {
        pending.push(call);
        steps.push({
          id: `step-gate-${i}-${Date.now()}`,
          type: "approval_gate",
          title: `Approval required: ${toolLabel(call.toolName)}`,
          detail: `Agent "${selectedAgent.name}" requires approval before write actions run.`,
          timestamp: new Date().toISOString(),
          toolCall: call,
        });
        return;
      }
      if (call.status === "rejected" || call.status === "failed") return;

      if (selectedAgent.autonomyLevel === "advisory_only" && WRITE_TOOLS.has(call.toolName)) {
        steps.push({
          id: `step-advisory-${i}-${Date.now()}`,
          type: "observation",
          title: `Advisory only: ${toolLabel(call.toolName)}`,
          detail: `Recommended "${call.toolName}" was logged without changing workspace data.`,
          timestamp: new Date().toISOString(),
          toolCall: { ...call, status: "rejected" },
        });
        return;
      }

      const res = applyToolSideEffects(call, workingNotes, workingFolders, workingReminders);
      workingNotes = res.nextNotes;
      workingFolders = res.nextFolders;
      workingReminders = res.nextReminders;
      if (res.createdId) createdId = res.createdId;
      steps.push({
        id: `step-tool-${i}-${Date.now()}`,
        type: "tool_call",
        title: `Executed: ${toolLabel(call.toolName)}`,
        detail: res.output,
        timestamp: new Date().toISOString(),
        toolCall: { ...call, status: "executed", resultSummary: res.output },
      });
    });

    if (createdId) {
      const id = createdId;
      setCreatedByRun((prev) => ({ ...prev, [baseRun.id]: id }));
    }

    const awaiting = pending.length > 0;
    steps.push({
      id: `step-final-${Date.now()}`,
      type: "final_answer",
      title: awaiting ? "Run awaiting approval" : "Workflow completed",
      detail: plan.finalSummary,
      timestamp: new Date().toISOString(),
    });

    persistAndSyncRun({
      ...baseRun,
      status: awaiting ? "awaiting_approval" : "completed",
      steps,
      pendingToolCalls: awaiting ? pending : undefined,
      finalSummary: plan.finalSummary,
      tokensUsed: 0,
      completedAt: awaiting ? undefined : new Date().toISOString(),
    });
    setIsAgentRunning(false);
    onAddToast(awaiting ? "Run paused: a write action needs your approval." : `${selectedAgent.name} finished.`, awaiting ? "info" : "success");
  };

  const handleApprovePendingStep = (stepId: string, approve: boolean) => {
    if (!activeRun) return;
    const stepIndex = activeRun.steps.findIndex((s) => s.id === stepId);
    if (stepIndex === -1) return;
    const target = activeRun.steps[stepIndex];
    if (!target.toolCall || target.toolCall.status !== "pending_approval") return;

    const updatedSteps = [...activeRun.steps];
    let executed = false;

    if (approve) {
      const workspacePool = notes.length > 0 ? notes : note ? [note] : [];
      const res = applyToolSideEffects(target.toolCall, workspacePool, folders, reminders);
      executed = true;
      if (res.createdId) {
        const id = res.createdId;
        setCreatedByRun((prev) => ({ ...prev, [activeRun.id]: id }));
      }
      updatedSteps[stepIndex] = {
        ...target,
        type: "tool_call",
        title: `Approved and executed: ${toolLabel(target.toolCall.toolName)}`,
        detail: res.output,
        toolCall: { ...target.toolCall, status: "executed", resultSummary: res.output },
      };
      onAddToast("Approved. The action was run.", "success");
    } else {
      updatedSteps[stepIndex] = {
        ...target,
        title: `Rejected: ${toolLabel(target.toolCall.toolName)}`,
        detail: "The pending write operation was rejected. No changes were made.",
        toolCall: { ...target.toolCall, status: "rejected" },
      };
      onAddToast("Rejected. No changes were made.", "info");
    }

    const stillPending = (activeRun.pendingToolCalls || []).filter((c) => c.id !== target.toolCall!.id);
    const done = stillPending.length === 0;
    const anyExecuted = executed || updatedSteps.some((s) => s.type === "tool_call" && s.toolCall?.status === "executed");

    persistAndSyncRun({
      ...activeRun,
      steps: updatedSteps,
      pendingToolCalls: stillPending.length ? stillPending : undefined,
      status: done ? (anyExecuted ? "completed" : "rejected") : "awaiting_approval",
      completedAt: done ? new Date().toISOString() : undefined,
    });
  };

  const toggleListen = () => {
    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      onAddToast("Speech input is not supported in this browser.", "error");
      return;
    }

    if (isListening) {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (e) {}
      }
      setIsListening(false);
    } else {
      try {
        const rec = new SpeechRecognition();
        rec.continuous = false;
        rec.interimResults = false;
        rec.lang = "en-US";

        rec.onstart = () => {
          setIsListening(true);
          onAddToast("Listening. Speak now.", "info");
        };

        rec.onresult = (event: any) => {
          const result = event.results[0][0].transcript;
          if (result) {
            setChatQuery((prev) => (prev ? prev + " " + result : result));
          }
        };

        rec.onerror = (err: any) => {
          console.error(err);
          setIsListening(false);
          onAddToast("Speech input error.", "error");
        };

        rec.onend = () => {
          setIsListening(false);
        };

        rec.start();
        recognitionRef.current = rec;
      } catch (e) {
        console.error(e);
        setIsListening(false);
      }
    }
  };

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch (e) {}
      }
    };
  }, []);

  const handleAiAction = async (action: string, options: { language?: string } = {}) => {
    if (!note) {
      onAddToast("Open a note to run quick actions.", "error");
      return;
    }

    setIsLoading(true);
    setAiResponse(null);
    setAiError(null);
    setLastAction({ action, options });

    try {
      if (action === "translate") {
        const sourceLang = "en";
        const targetLang = options.language?.toLowerCase() === "spanish" ? "es" :
                           options.language?.toLowerCase() === "french" ? "fr" : "es";

        const browserTranslatedText = await translateTextBrowser(note.content, sourceLang, targetLang);
        if (browserTranslatedText) {
          setAiResponse(browserTranslatedText);
          setIsLoading(false);
          onAddToast("Translated on this device.", "success");
          return;
        }
      }

      const customKey = localStorage.getItem(`aura-gemini-api-key-${currentUserEmail}`) || "";
      const response = await apiFetch("/api/ai/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gemini-API-Key": customKey
        },
        body: JSON.stringify({
          action,
          content: note.content,
          language: options.language,
        }),
      });

      const result = await readAiResult(response);
      invalidateAiUsage();
      {
        setAiResponse(result);

        if (action === "tags") {
          try {
            const parsedTags = JSON.parse(result);
            if (Array.isArray(parsedTags)) {
              onUpdateNote({
                ...note,
                tags: Array.from(new Set([...note.tags, ...parsedTags])),
                updatedAt: new Date().toISOString(),
              });
              onAddToast("Suggested tags applied.", "success");
            }
          } catch (e) {
            console.error("Tags parser error, display as raw:", e);
          }
        } else if (action === "folders") {
          try {
            const parsed = JSON.parse(result);
            if (parsed.suggestedFolder) {
              onUpdateNote({
                ...note,
                folder: parsed.suggestedFolder,
                updatedAt: new Date().toISOString(),
              });
              onAddToast(`Moved to ${parsed.suggestedFolder}.`, "success");
            }
          } catch (e) {
            console.error("Folder parser error:", e);
          }
        }
      }
    } catch (error) {
      const failure = toFailure(error);
      setAiError(failure);
      if (failure.kind === "quota" || failure.kind === "policy") refreshUsage();
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendChat = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!chatQuery.trim()) return;

    const userMsg = chatQuery.trim();
    setChatQuery("");
    setChatHistory((prev) => [...prev, { sender: "user", text: userMsg }]);
    await sendChat(userMsg);
  };

  const retryChat = () => {
    const lastUser = [...chatHistory].reverse().find((m) => m.sender === "user");
    if (!lastUser) return;
    setChatHistory((prev) => prev.filter((m, i) => !(m.error && i === prev.length - 1)));
    void sendChat(lastUser.text);
  };

  const sendChat = async (userMsg: string) => {
    setIsLoading(true);

    try {
      const customKey = localStorage.getItem(`aura-gemini-api-key-${currentUserEmail}`) || "";
      const response = await apiFetch("/api/ai/action", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Gemini-API-Key": customKey
        },
        body: JSON.stringify({
          action: "chat",
          content: note ? note.content : "",
          userQuery: userMsg,
        }),
      });

      const result = await readAiResult(response);
      invalidateAiUsage();
      setChatHistory((prev) => [...prev, { sender: "ai", text: result }]);
    } catch (err) {
      const failure = toFailure(err);
      setChatHistory((prev) => [...prev, { sender: "ai", text: failure.message, error: true, failure }]);
      if (failure.kind === "quota" || failure.kind === "policy") refreshUsage();
    } finally {
      setIsLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    void navigator.clipboard?.writeText(text);
    onAddToast("Copied to clipboard.", "success");
  };

  const appendToCurrentNote = (text: string) => {
    if (!note) return;
    onUpdateNote({
      ...note,
      content: note.content + "\n\n" + text,
      updatedAt: new Date().toISOString(),
    });
    onAddToast("Added to the end of the note.", "success");
  };

  const replaceNoteContent = (text: string) => {
    if (!note) return;
    onUpdateNote({
      ...note,
      content: text,
      updatedAt: new Date().toISOString(),
    });
    onAddToast("Note content replaced.", "success");
  };

  const QUICK_ACTIONS: { id: string; label: string; icon: React.ReactNode }[] = [
    { id: "summarize", label: "Summarize", icon: <FileText size={14} /> },
    { id: "rewrite", label: "Rewrite", icon: <Sparkles size={14} /> },
    { id: "action-items", label: "Action items", icon: <ListTodo size={14} /> },
    { id: "improve", label: "Polish style", icon: <RefreshCw size={14} /> },
    { id: "meeting-summary", label: "Minutes", icon: <BookOpen size={14} /> },
    { id: "tags", label: "Tags", icon: <Tags size={14} /> },
    { id: "folders", label: "Folder", icon: <FolderPlus size={14} /> },
  ];

  const enabledAgents = agents.filter((a) => a.isEnabled);

  return (
    <div id="ai-panel" className="flex h-full w-full flex-shrink-0 flex-col border-l border-line bg-panel text-fg md:w-[380px]">
      {/* Header */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent-soft text-accent" aria-hidden>
            <Bot size={14} />
          </span>
          <h2 className="truncate text-[14px] font-semibold text-fg">Assistant</h2>
          {policy && (
            <Badge tone={usageData?.aiPolicy === "cloud-allowed" ? "neutral" : "warning"} className="hidden sm:inline-flex">
              <span title={policy.detail}>{policy.label}</span>
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1">
          {onNavigateToAgentStudio && (
            <Button size="sm" variant="ghost" onClick={onNavigateToAgentStudio} trailingIcon={<ExternalLink size={11} />} title="Open Agent Studio" className="max-md:!h-10">
              Studio
            </Button>
          )}
          <IconButton id="ai-panel-close-btn" label="Close AI panel" onClick={onClose} className="max-md:!h-10 max-md:!w-10">
            <ChevronRight size={16} />
          </IconButton>
        </div>
      </div>

      <Tabs
        className="shrink-0 px-2"
        value={currentTab}
        onChange={(v: string) => setCurrentTab(v as typeof currentTab)}
        items={[
          { id: "agents", label: "Agents", icon: <Bot size={13} /> },
          { id: "shortcuts", label: "Actions", icon: <Sparkles size={13} /> },
          { id: "chat", label: "Chat", icon: <MessageSquare size={13} /> },
        ]}
      />

      {/* Body */}
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-5 overflow-y-auto p-3">
          {quotaExhausted && usageData && (
            <Alert tone="danger" title="Monthly AI quota reached">
              {`All ${usageData.limits.aiActionsPerMonth.toLocaleString()} AI actions for this month are used.`}
              {formatReset(usageData.resetsAt) && ` Usage resets on ${formatReset(usageData.resetsAt)}.`}
            </Alert>
          )}
          {usageData?.aiPolicy && usageData.aiPolicy !== "cloud-allowed" && policy && (
            <Alert tone="info" title={`AI policy: ${policy.label}`}>{policy.detail}</Alert>
          )}
          {currentTab === "agents" && (
            <>
              <section className="space-y-2">
                <SectionLabel right={`${enabledAgents.length} active`}>Agent</SectionLabel>
                {enabledAgents.length === 0 ? (
                  <EmptyState
                    icon={<Bot size={18} />}
                    title="No agents enabled"
                    description="Enable an agent in Agent Studio to run multi-step workflows."
                    action={onNavigateToAgentStudio && <Button size="sm" onClick={onNavigateToAgentStudio}>Open Agent Studio</Button>}
                  />
                ) : (
                  <div role="radiogroup" aria-label="Select agent" className="space-y-1.5">
                    {enabledAgents.map((ag) => {
                      const isSelected = ag.id === selectedAgent?.id;
                      return (
                        <button
                          key={ag.id}
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => setSelectedAgentId(ag.id)}
                          className={cn(
                            "flex w-full items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors",
                            "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                            isSelected ? "border-accent bg-accent-soft" : "border-line bg-panel hover:bg-hover",
                          )}
                        >
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted" aria-hidden><AgentIcon name={ag.icon} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span className="truncate text-[13px] font-medium text-fg">{ag.name}</span>
                              <Badge tone={ag.autonomyLevel === "autonomous" ? "success" : ag.autonomyLevel === "require_approval" ? "warning" : "neutral"}>
                                {ag.autonomyLevel === "autonomous" ? "Auto" : ag.autonomyLevel === "require_approval" ? "Approval" : "Advisory"}
                              </Badge>
                            </span>
                            <span className="mt-0.5 line-clamp-2 block text-[12px] text-fg-muted">{ag.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {selectedAgent && (
                <section className="space-y-2 rounded-lg border border-line bg-panel p-3">
                  <SectionLabel right={`${selectedAgent.allowedTools.length} tools`}>Goal</SectionLabel>
                  <Textarea
                    rows={2}
                    aria-label="Agent goal"
                    value={agentGoal}
                    onChange={(e) => setAgentGoal(e.target.value)}
                    placeholder={`Optional goal for ${selectedAgent.name}. Leave blank for the default workflow.`}
                    className="min-h-14 resize-none"
                  />
                  <Button variant="primary" className="w-full max-md:!h-10" onClick={handleRunAgent} loading={isAgentRunning} leadingIcon={<Play size={13} />}>
                    {isAgentRunning ? "Running plan..." : `Run ${selectedAgent.name}`}
                  </Button>
                </section>
              )}

              {activeRun && (
                <section className="space-y-3 border-t border-line pt-4">
                  <SectionLabel right={<RunStatusBadge status={activeRun.status} />}>Run timeline</SectionLabel>
                  {activeRun.steps.length === 0 ? <LoadingLines label="Starting agent run" /> : <RunTimeline run={activeRun} onDecide={handleApprovePendingStep} openNoteId={createdByRun[activeRun.id]} onOpenNote={onSelectNote} />}
                </section>
              )}

              {recentRuns.length > 0 && (
                <section className="space-y-2 border-t border-line pt-4">
                  <SectionLabel>Recent runs</SectionLabel>
                  <ul className="space-y-1">
                    {recentRuns.slice(0, 3).map((r) => (
                      <li key={r.id}>
                        <button
                          onClick={() => setActiveRun(r)}
                          aria-pressed={activeRun?.id === r.id}
                          className={cn(
                            "flex min-h-10 w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-hover",
                            "focus-visible:outline-2 focus-visible:outline-accent",
                            activeRun?.id === r.id && "bg-accent-soft hover:bg-accent-soft",
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className="shrink-0 text-fg-muted" aria-hidden><AgentIcon name={agents.find((ag) => ag.id === r.agentId)?.icon} size={13} /></span>
                            <span className="min-w-0">
                              <span className="block truncate text-[13px] font-medium text-fg">{r.agentName}</span>
                              <span className="block truncate text-[12px] text-fg-muted">{r.goal}</span>
                            </span>
                          </span>
                          <Badge tone={r.status === "completed" ? "success" : "warning"}>{r.steps.length} steps</Badge>
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}

          {currentTab === "shortcuts" &&
            (!note ? (
              <EmptyState
                icon={<Sparkles size={18} />}
                title="Open a note to use quick actions"
                description="Or switch to Agents to run workflows across your whole workspace."
                action={<Button size="sm" onClick={() => setCurrentTab("agents")}>Go to Agents</Button>}
              />
            ) : (
              <>
                <section className="space-y-2">
                  <SectionLabel>Quick actions</SectionLabel>
                  <div className="grid grid-cols-2 gap-1.5">
                    {QUICK_ACTIONS.map((qa) => (
                      <Button key={qa.id} variant="secondary" className="justify-start max-md:!h-10" disabled={isLoading} leadingIcon={qa.icon} onClick={() => handleAiAction(qa.id)}>
                        {qa.label}
                      </Button>
                    ))}
                  </div>
                </section>

                <section className="space-y-2">
                  <SectionLabel>Translate</SectionLabel>
                  <div className="flex gap-1.5">
                    <Select aria-label="Target language" className="flex-1 max-md:!h-10" value={selectedLanguage} onChange={(e) => setSelectedLanguage(e.target.value)}>
                      {["Spanish", "French", "Japanese", "German", "Mandarin", "Italian", "Portuguese"].map((lang) => (
                        <option key={lang} value={lang}>{lang}</option>
                      ))}
                    </Select>
                    <Button variant="secondary" disabled={isLoading} className="max-md:!h-10" leadingIcon={<Languages size={13} />} onClick={() => handleAiAction("translate", { language: selectedLanguage })}>
                      Translate
                    </Button>
                  </div>
                </section>

                {(aiError || isLoading || aiResponse) && (
                  <section className="space-y-2 border-t border-line pt-4">
                    <SectionLabel>Result</SectionLabel>
                    {aiError && !isLoading && (
                      <Alert
                        tone={aiError.kind === "unavailable" ? "danger" : "warning"}
                        title={aiError.title}
                        action={
                          aiError.kind === "unavailable" && lastAction ? (
                            <Button size="sm" variant="secondary" onClick={() => handleAiAction(lastAction.action, lastAction.options)}>Retry</Button>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => setAiError(null)}>Dismiss</Button>
                          )
                        }
                      >
                        {aiError.message} Your note was not changed.
                      </Alert>
                    )}
                    {isLoading && <LoadingLines />}
                    {!isLoading && aiResponse && (
                      <div className="rounded-lg border border-line bg-panel">
                        <div className="max-h-[320px] overflow-y-auto p-3">
                          <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-fg">{aiResponse}</p>
                        </div>
                        <div className="flex flex-wrap justify-end gap-1 border-t border-line p-1.5">
                          <RowAction onClick={() => copyToClipboard(aiResponse)} icon={<Copy size={12} />}>Copy</RowAction>
                          <RowAction onClick={() => appendToCurrentNote(aiResponse)}>Append</RowAction>
                          <RowAction onClick={() => replaceNoteContent(aiResponse)}>Replace note</RowAction>
                        </div>
                      </div>
                    )}
                  </section>
                )}
              </>
            ))}

          {currentTab === "chat" &&
            (chatHistory.length === 0 ? (
              <EmptyState
                icon={<HelpCircle size={18} />}
                title="Ask about this note"
                description='Try "Summarize the key points" or "Turn the tasks into a table".'
              />
            ) : (
              <div className="space-y-4" aria-live="polite">
                {chatHistory.map((msg, idx) =>
                  msg.failure && msg.failure.kind !== "unavailable" ? (
                    <Alert key={idx} tone="warning" title={msg.failure.title}>{msg.failure.message}</Alert>
                  ) : (
                  <MessageRow
                    key={idx}
                    sender={msg.sender}
                    userName={currentUserEmail || "You"}
                    text={msg.text}
                    error={msg.error}
                    actions={
                      msg.sender === "ai" && msg.error ? (
                        <RowAction onClick={retryChat} icon={<RefreshCw size={12} />}>Retry</RowAction>
                      ) : msg.sender === "ai" ? (
                        <>
                          <RowAction onClick={() => copyToClipboard(msg.text)} icon={<Copy size={12} />}>Copy</RowAction>
                          {note && <RowAction onClick={() => appendToCurrentNote(msg.text)} icon={<ArrowRight size={12} />}>Append</RowAction>}
                        </>
                      ) : undefined
                    }
                  />
                  ),
                )}
                {isLoading && <LoadingLines />}
                <div ref={chatEndRef} />
              </div>
            ))}
        </div>

        {currentTab === "chat" && (
          <form onSubmit={handleSendChat} className="shrink-0 border-t border-line p-3">
            <div className="flex items-center gap-1.5">
              <div className="flex-1">
                <Input
                  aria-label="Message Aura"
                  value={chatQuery}
                  onChange={(e) => setChatQuery(e.target.value)}
                  placeholder="Ask about this document..."
                  className="max-md:!h-10"
                />
              </div>
              <IconButton type="button" label={isListening ? "Stop dictation" : "Dictate message"} aria-pressed={isListening} onClick={toggleListen} variant={isListening ? "subtle" : "ghost"} className="max-md:!h-10 max-md:!w-10">
                {isListening ? <MicOff size={14} className="text-danger" /> : <Mic size={14} />}
              </IconButton>
              <IconButton type="submit" label="Send message" variant="primary" disabled={!chatQuery.trim() || isLoading} className="max-md:!h-10 max-md:!w-10">
                <Send size={14} />
              </IconButton>
            </div>
            <p className="mt-1.5 hidden items-center gap-1 text-[11px] text-fg-subtle md:flex">
              <Kbd>Enter</Kbd> to send
            </p>
          </form>
        )}
      </div>
    </div>
  );
}
