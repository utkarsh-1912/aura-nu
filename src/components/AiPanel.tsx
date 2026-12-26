import { apiFetch } from "../lib/apiClient";
import React, { useState, useRef, useEffect, useMemo, useCallback } from "react";
import {
  Sparkles, RefreshCw, ListTodo, FileText, Languages, Tags, FolderPlus, BookOpen, Bot, Play, ExternalLink, FolderTree,
  CheckSquare, ShieldAlert, History, PanelRightClose, PanelRight, ChevronDown, MessageSquare, Plus, Trash2, Search,
  SquarePen, MoreHorizontal, ArrowLeft,
} from "lucide-react";
import { AskPanel } from "../features/ask";
import { useLocalAi } from "../features/models/useLocalAi";
import type { ChatMessage } from "../ai/types";
import type { QuickActionId } from "../ai/localClient";
import type { AiPolicy } from "../ai/types";
import { Alert, Button, IconButton, Textarea, Badge, EmptyState, Menu, cn, type MenuEntry } from "../ui";
import { SectionLabel, LoadingLines, RunStatusBadge, RunTimeline } from "./ai/parts";
import { classifyAiFailure, describePolicy, invalidateAiUsage, useAiUsage, formatReset, type AiFailure } from "./ai/usage";
import { AssistantAnswer, UserBubble, AnswerSkeleton } from "./ai/ChatThread";
import { Composer, type SlashItem } from "./ai/Composer";
import {
  addAttachment, buildActionChatBody, buildChatMessages, capText, classifyChatFailure, consumeSse, conversationTitle,
  deriveDocTitle, historyKey, loadConversations, makeTurnId, newConversation, parseModels, saveConversations,
  upsertConversation, validateLocalFile, MAX_ATTACHMENT_CHARS,
  type ChatAttachment, type ChatTurn, type Conversation, type ModelOption,
} from "./ai/chatModel";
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
  /** When `nonce` changes, the text is put in the chat and sent (e.g. from the workspace omnibox). */
  initialPrompt?: { text: string; nonce: number };
  /** "Create a doc" on an answer: creates a new note with this title and Markdown body. */
  onCreateDoc?: (title: string, markdown: string) => void;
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

const QUICK_ACTIONS: { id: string; label: string; icon: React.ReactNode }[] = [
  { id: "summarize", label: "Summarize", icon: <FileText size={14} /> },
  { id: "rewrite", label: "Rewrite", icon: <Sparkles size={14} /> },
  { id: "action-items", label: "Action items", icon: <ListTodo size={14} /> },
  { id: "improve", label: "Polish style", icon: <RefreshCw size={14} /> },
  { id: "meeting-summary", label: "Minutes", icon: <BookOpen size={14} /> },
  { id: "tags", label: "Suggest tags", icon: <Tags size={14} /> },
  { id: "folders", label: "Suggest folder", icon: <FolderPlus size={14} /> },
];
const LANGUAGES = ["Spanish", "French", "Japanese", "German", "Mandarin", "Italian", "Portuguese"];
/** Actions whose answer is note content that can be appended to / replace the note. */
const CONTENT_ACTIONS = new Set(["summarize", "rewrite", "action-items", "improve", "meeting-summary", "translate"]);

function safeStorage(): Storage | undefined {
  try {
    return typeof window !== "undefined" ? window.localStorage : undefined;
  } catch {
    return undefined;
  }
}

function relativeTime(iso: string) {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

type View = "chat" | "ask" | "agents";
const VIEW_LABEL: Record<View, string> = { chat: "Chat", ask: "Ask your workspace", agents: "Agents" };
type Streaming = { convId: string; text: string; model?: string } | null;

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
  initialPrompt,
  onCreateDoc,
}: AiPanelProps) {
  const [isLoading, setIsLoading] = useState(false);
  const { state: usage, refresh: refreshUsage } = useAiUsage();
  const usageData = usage.status === "ready" ? usage.data : null;
  const policy = describePolicy(usageData?.aiPolicy);
  // Local-only policy (or a locked note) keeps quick actions on the user's own runtime; never falls back to the server.
  const AI_POLICIES: readonly AiPolicy[] = ["cloud-allowed", "self-host-only", "local-only"];
  const localAi = useLocalAi(AI_POLICIES.find((p) => p === usageData?.aiPolicy));
  // Notes the on-device Ask may search (stable identity so its index is reused between questions).
  const localAskNotes = useMemo(
    () => notes.filter((n) => !activeWorkspaceId || n.workspaceId === activeWorkspaceId).map((n) => ({ id: n.id, title: n.title, content: n.content, isLocked: n.isLocked, isTrashed: n.isTrashed })),
    [notes, activeWorkspaceId],
  );
  const quotaExhausted = !!usageData && usageData.limits.aiActionsPerMonth >= 0 && usageData.usage.actions >= usageData.limits.aiActionsPerMonth;
  const chatEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState<View>("chat");
  const [showHistory, setShowHistory] = useState(false);

  // ── Conversations (per user + workspace, localStorage, capped) ──
  const storageKey = historyKey(currentUserEmail, activeWorkspaceId);
  const [convs, setConvs] = useState<Conversation[]>(() => loadConversations(safeStorage(), storageKey));
  const [draft, setDraft] = useState<Conversation>(() => newConversation(note));
  const [currentId, setCurrentId] = useState<string>(() => draft.id);
  const loadedKeyRef = useRef(storageKey);
  useEffect(() => {
    if (loadedKeyRef.current === storageKey) return;
    loadedKeyRef.current = storageKey;
    const fresh = newConversation(note);
    setConvs(loadConversations(safeStorage(), storageKey));
    setDraft(fresh);
    setCurrentId(fresh.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);
  const skipSaveRef = useRef(true);
  useEffect(() => {
    if (skipSaveRef.current) { skipSaveRef.current = false; return; }
    saveConversations(safeStorage(), loadedKeyRef.current, convs);
  }, [convs]);

  const current = convs.find((c) => c.id === currentId) ?? draft;
  const turns = current.turns;

  const appendTurns = useCallback((convId: string, add: ChatTurn[]) => {
    setConvs((prev) => {
      const base = prev.find((c) => c.id === convId) ?? (draft.id === convId ? draft : { ...newConversation(), id: convId });
      const nextTurns = [...base.turns, ...add];
      return upsertConversation(prev, { ...base, turns: nextTurns, title: conversationTitle(nextTurns), updatedAt: new Date().toISOString() });
    });
  }, [draft]);
  const removeTurn = useCallback((convId: string, turnId: string) => {
    setConvs((prev) => {
      const base = prev.find((c) => c.id === convId);
      if (!base) return prev;
      return upsertConversation(prev, { ...base, turns: base.turns.filter((t) => t.id !== turnId) });
    });
  }, []);

  const startNewChat = () => {
    const fresh = newConversation(note);
    setDraft(fresh);
    setCurrentId(fresh.id);
    setShowHistory(false);
    setView("chat");
  };
  const deleteConversation = (id: string) => {
    setConvs((prev) => prev.filter((c) => c.id !== id));
    if (id === currentId) startNewChat();
  };

  // ── Composer state ──
  const [chatQuery, setChatQuery] = useState("");
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [streaming, setStreaming] = useState<Streaming>(null);

  // ── Models from the server (never invented) ──
  const [models, setModels] = useState<ModelOption[]>([]);
  const [modelsStatus, setModelsStatus] = useState<"loading" | "ready" | "unavailable">("loading");
  const modelKey = `aura-ai-model-${currentUserEmail || "anon"}`;
  const [model, setModel] = useState<string | null>(() => safeStorage()?.getItem(modelKey) || null);
  useEffect(() => {
    let alive = true;
    apiFetch(`/api/ai/models?workspaceId=${encodeURIComponent(activeWorkspaceId)}`)
      .then(async (res) => {
        const body = res.ok ? await res.json().catch(() => null) : null;
        if (!alive) return;
        const list = parseModels(body);
        setModels(list);
        setModelsStatus(res.ok ? "ready" : "unavailable");
        setModel((m) => (m && list.some((x) => x.id === m) ? m : null));
      })
      .catch(() => { if (alive) { setModels([]); setModelsStatus("unavailable"); } });
    return () => { alive = false; };
  }, [activeWorkspaceId]);
  const chooseModel = (id: string | null) => {
    setModel(id);
    try {
      if (id) safeStorage()?.setItem(modelKey, id);
      else safeStorage()?.removeItem(modelKey);
    } catch { /* storage unavailable: selection lasts for this session */ }
  };

  const visibleNotes = useMemo(() => notes.filter((n) => !n.isTrashed), [notes]);
  const noteRefs = useMemo(() => visibleNotes.map((n) => ({ id: n.id, title: n.title, folder: n.folder })), [visibleNotes]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView?.({ block: "end" });
  }, [turns.length, isLoading, streaming?.text, currentId]);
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

  const [isListening, setIsListening] = useState(false);
  const recognitionRef = useRef<any>(null);

  useEffect(() => {
    const refreshed = loadEnterpriseAgents();
    setAgents(refreshed);
    setRecentRuns(loadAgentRuns().slice(0, 5));
  }, [view]);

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

  const customKey = () => safeStorage()?.getItem(`aura-gemini-api-key-${currentUserEmail}`) || "";

  // ── Quick actions on the active note: the result lands in the chat as an answer ──
  const runQuickAction = async (action: string, options: { language?: string } = {}) => {
    if (!note) {
      onAddToast("Open a note to run quick actions.", "error");
      return;
    }
    if (isLoading) return;
    const convId = currentId;
    const label = action === "translate" ? `Translate to ${options.language ?? "Spanish"}` : QUICK_ACTIONS.find((q) => q.id === action)?.label ?? action;
    setView("chat");
    setShowHistory(false);
    appendTurns(convId, [{ id: makeTurnId(), sender: "user", text: `${label}: ${note.title || "Untitled"}`, at: new Date().toISOString() }]);
    setIsLoading(true);
    const answer = (text: string, extra: Partial<ChatTurn> = {}) =>
      appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text, at: new Date().toISOString(), actionNoteId: CONTENT_ACTIONS.has(action) ? note.id : undefined, ...extra }]);

    try {
      if (action === "translate") {
        const targetLang = options.language?.toLowerCase() === "spanish" ? "es" : options.language?.toLowerCase() === "french" ? "fr" : "es";
        const browserTranslatedText = await translateTextBrowser(note.content, "en", targetLang);
        if (browserTranslatedText) {
          answer(browserTranslatedText, { model: "on this device" });
          onAddToast("Translated on this device.", "success");
          return;
        }
      }

      const route = localAi.route(note.isLocked ? "locked" : "normal");
      if (route.target === "blocked") {
        appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: route.reason, error: true, at: new Date().toISOString() }]);
        return;
      }
      let result: string;
      if (route.target === "local") {
        result = (await localAi.runQuickAction(action as QuickActionId, note.content, { language: options.language })).result;
      } else {
        const response = await apiFetch("/api/ai/action", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Gemini-API-Key": customKey() },
          body: JSON.stringify({ action, content: note.content, language: options.language }),
        });
        result = await readAiResult(response);
        invalidateAiUsage();
      }

      if (action === "tags") {
        try {
          const parsedTags = JSON.parse(result);
          if (Array.isArray(parsedTags)) {
            onUpdateNote({ ...note, tags: Array.from(new Set([...note.tags, ...parsedTags])), updatedAt: new Date().toISOString() });
            onAddToast("Suggested tags applied.", "success");
            answer(`Applied tags to **${note.title || "Untitled"}**: ${parsedTags.map((t: unknown) => `\`${String(t)}\``).join(", ")}`);
            return;
          }
        } catch (e) {
          console.error("Tags parser error, display as raw:", e);
        }
      } else if (action === "folders") {
        try {
          const parsed = JSON.parse(result);
          if (parsed.suggestedFolder) {
            onUpdateNote({ ...note, folder: parsed.suggestedFolder, updatedAt: new Date().toISOString() });
            onAddToast(`Moved to ${parsed.suggestedFolder}.`, "success");
            answer(`Moved **${note.title || "Untitled"}** to the folder \`${parsed.suggestedFolder}\`.`);
            return;
          }
        } catch (e) {
          console.error("Folder parser error:", e);
        }
      }
      answer(result);
    } catch (error) {
      const failure = toFailure(error);
      appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: failure.message, error: true, failure, at: new Date().toISOString() }]);
      if (failure.kind === "quota" || failure.kind === "policy") refreshUsage();
    } finally {
      setIsLoading(false);
    }
  };

  // ── Chat ──
  /** Sends a prompt. Default model: legacy /api/ai/action chat. Selected model: /api/ai/chat (streamed). */
  const sendChat = async (prompt: string, sentAttachments: ChatAttachment[], history: ChatTurn[], convId: string) => {
    setIsLoading(true);
    const noteCtx = note ? { title: note.title, content: note.content } : null;
    const fail = (failure: AiFailure) => {
      appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: failure.message, error: true, failure, at: new Date().toISOString() }]);
      if (failure.kind === "quota" || failure.kind === "policy") refreshUsage();
    };
    try {
      // Local-only policy (or a locked note): the request stays on this device, or is refused with the reason.
      const route = localAi.route(note?.isLocked ? "locked" : "normal");
      if (route.target === "blocked") {
        fail({ kind: "policy", title: "Blocked by your organization's AI policy", message: route.reason });
        return;
      }
      if (route.target === "local") {
        const out = await localAi.chat(buildChatMessages({ note: noteCtx, attachments: sentAttachments, history, prompt }) as ChatMessage[]);
        if (!out.text.trim()) fail({ kind: "unavailable", title: "AI is unavailable", message: "The model on this device returned an empty answer. Try again." });
        else appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: out.text, model: `${out.model} (this device)`, at: new Date().toISOString() }]);
        return;
      }
      if (!model) {
        const response = await apiFetch("/api/ai/action", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Gemini-API-Key": customKey() },
          body: JSON.stringify(buildActionChatBody({ note: noteCtx, attachments: sentAttachments, history, prompt })),
        });
        const result = await readAiResult(response);
        invalidateAiUsage();
        appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: result, at: new Date().toISOString() }]);
        return;
      }

      const response = await apiFetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: buildChatMessages({ note: noteCtx, attachments: sentAttachments, history, prompt }), model, stream: true }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        fail(classifyChatFailure(response.status, body));
        return;
      }
      const isStream = (response.headers.get("content-type") || "").includes("text/event-stream");
      if (!isStream || !response.body) {
        const body = await response.json().catch(() => null);
        if (body && typeof body.text === "string") {
          invalidateAiUsage();
          appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text: body.text, model: body.model || model, at: new Date().toISOString() }]);
        } else fail(classifyChatFailure(502, body));
        return;
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let text = "";
      let streamError: string | null = null;
      setStreaming({ convId, text: "", model });
      outer: while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { events, rest } = consumeSse(buffer);
        buffer = rest;
        for (const ev of events) {
          if (ev.event === "error") {
            try { streamError = JSON.parse(ev.data)?.code ?? "AI_UNAVAILABLE"; } catch { streamError = "AI_UNAVAILABLE"; }
            break outer;
          }
          if (ev.data === "[DONE]") break outer;
          try {
            const chunk = JSON.parse(ev.data);
            if (typeof chunk.delta === "string") {
              text += chunk.delta;
              setStreaming({ convId, text, model });
            }
          } catch { /* ignore malformed chunk */ }
        }
      }
      invalidateAiUsage();
      if (streamError) {
        fail(streamError === "POLICY_BLOCKED"
          ? classifyChatFailure(403, { code: streamError, error: "Blocked by your organization's AI policy." })
          : { kind: "unavailable", title: "AI is unavailable", message: text ? "The answer was interrupted. Try again." : "The AI provider did not respond. Try again shortly." });
      } else if (!text.trim()) {
        fail({ kind: "unavailable", title: "AI is unavailable", message: "The model returned an empty answer. Try again." });
      } else {
        appendTurns(convId, [{ id: makeTurnId(), sender: "ai", text, model, at: new Date().toISOString() }]);
      }
    } catch (err) {
      fail(toFailure(err));
    } finally {
      setStreaming(null);
      setIsLoading(false);
    }
  };

  const submitPrompt = (raw: string) => {
    const prompt = raw.trim();
    if (!prompt || isLoading) return;
    const convId = currentId;
    const history = turns;
    const sent = attachments;
    setChatQuery("");
    setAttachments([]);
    setShowHistory(false);
    appendTurns(convId, [{
      id: makeTurnId(), sender: "user", text: prompt, at: new Date().toISOString(),
      attachments: sent.length ? sent.map((a) => ({ kind: a.kind, name: a.name, noteId: a.noteId })) : undefined,
    }]);
    void sendChat(prompt, sent, history, convId);
  };

  const retryChat = (errorTurnId: string) => {
    const idx = turns.findIndex((t) => t.id === errorTurnId);
    const lastUser = [...turns.slice(0, idx)].reverse().find((m) => m.sender === "user");
    if (!lastUser || isLoading) return;
    removeTurn(currentId, errorTurnId);
    // Attachment text is not kept in history; a retry re-sends the prompt with the active note only.
    void sendChat(lastUser.text, [], turns.slice(0, turns.indexOf(lastUser)), currentId);
  };

  // Prompt handed over by the workspace (omnibox): send once per nonce.
  const handledNonceRef = useRef<number | null>(null);
  const submitRef = useRef(submitPrompt);
  submitRef.current = submitPrompt;
  useEffect(() => {
    if (!initialPrompt || handledNonceRef.current === initialPrompt.nonce) return;
    handledNonceRef.current = initialPrompt.nonce;
    setView("chat");
    setShowHistory(false);
    if (initialPrompt.text.trim()) submitRef.current(initialPrompt.text);
  }, [initialPrompt?.nonce, initialPrompt?.text]);

  const copyToClipboard = (text: string) => {
    if (!navigator.clipboard?.writeText) {
      onAddToast("Clipboard is not available in this browser.", "error");
      return;
    }
    navigator.clipboard.writeText(text).then(
      () => onAddToast("Copied to clipboard.", "success"),
      () => onAddToast("Could not copy to the clipboard.", "error"),
    );
  };

  const appendToCurrentNote = (text: string) => {
    if (!note) return;
    onUpdateNote({ ...note, content: note.content + "\n\n" + text, updatedAt: new Date().toISOString() });
    onAddToast("Added to the end of the note.", "success");
  };

  const replaceNoteContent = (text: string) => {
    if (!note) return;
    onUpdateNote({ ...note, content: text, updatedAt: new Date().toISOString() });
    onAddToast("Note content replaced.", "success");
  };

  const editPrompt = (text: string) => {
    setChatQuery(text);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) { el.focus(); el.setSelectionRange(text.length, text.length); }
    });
  };

  const openNoteByTitle = (title: string) => {
    const t = title.trim().toLowerCase();
    const hit = visibleNotes.find((n) => n.title.trim().toLowerCase() === t);
    if (hit && onSelectNote) onSelectNote(hit.id);
    else onAddToast(`No note named "${title}" in this workspace.`, "info");
  };

  // ── Attachments ──
  const attachNote = (id: string) => {
    const n = visibleNotes.find((x) => x.id === id);
    if (!n) return;
    const { text, truncated } = capText(n.content || "", MAX_ATTACHMENT_CHARS);
    const res = addAttachment(attachments, { id: `att-note-${n.id}`, kind: "note", name: n.title || "Untitled", noteId: n.id, text, truncated });
    if (res.error) onAddToast(res.error, "error");
    setAttachments(res.list);
  };
  const attachFiles = async (files: FileList) => {
    let list = attachments;
    for (const file of Array.from(files)) {
      const invalid = validateLocalFile(file);
      if (invalid) { onAddToast(invalid, "error"); continue; }
      try {
        const raw = await file.text();
        const { text, truncated } = capText(raw, MAX_ATTACHMENT_CHARS);
        const res = addAttachment(list, { id: `att-file-${Date.now()}-${file.name}`, kind: "file", name: file.name, text, truncated });
        if (res.error) { onAddToast(res.error, "error"); break; }
        list = res.list;
      } catch {
        onAddToast(`Could not read ${file.name}.`, "error");
      }
    }
    setAttachments(list);
  };

  const enabledAgents = agents.filter((a) => a.isEnabled);

  const slashItems: SlashItem[] = [
    ...QUICK_ACTIONS.map((qa) => ({
      id: qa.id, label: qa.label, icon: qa.icon, disabled: !note,
      hint: note ? note.title || "Untitled" : "Open a note first",
      onSelect: () => void runQuickAction(qa.id),
    })),
    ...LANGUAGES.map((lang) => ({
      id: `translate-${lang.toLowerCase()}`, label: `Translate to ${lang}`, icon: <Languages size={14} />, disabled: !note,
      hint: note ? undefined : "Open a note first",
      onSelect: () => void runQuickAction("translate", { language: lang }),
    })),
    { id: "agents", label: "Run an agent", icon: <Bot size={14} />, hint: `${enabledAgents.length} enabled`, onSelect: () => setView("agents") },
    ...(onNavigateToAgentStudio ? [{ id: "studio", label: "Open Agent Studio", icon: <ExternalLink size={14} />, onSelect: onNavigateToAgentStudio }] : []),
  ];

  const savedCurrent = convs.some((c) => c.id === currentId);
  const headerMenu: MenuEntry[] = [
    { id: "history", label: showHistory && view === "chat" ? "Hide chat history" : "Chat history", icon: <History size={14} />, onSelect: () => { setView("chat"); setShowHistory((s) => !(s && view === "chat")); } },
    { id: "delete-chat", label: "Delete this chat", icon: <Trash2 size={14} />, danger: true, disabled: !savedCurrent || isLoading, onSelect: () => deleteConversation(currentId) },
    ...(onNavigateToAgentStudio ? ["separator" as const, { id: "studio", label: "Open Agent Studio", icon: <ExternalLink size={14} />, onSelect: onNavigateToAgentStudio }] : []),
  ];
  const quickMore: MenuEntry[] = [
    ...QUICK_ACTIONS.slice(3).map((qa) => ({ id: qa.id, label: qa.label, icon: qa.icon, onSelect: () => void runQuickAction(qa.id) })),
    "separator" as const,
    ...LANGUAGES.map((lang) => ({ id: `translate-${lang.toLowerCase()}`, label: `Translate to ${lang}`, icon: <Languages size={14} />, onSelect: () => void runQuickAction("translate", { language: lang }) })),
  ];

  const lastTurnIsError = turns.length > 0 && turns[turns.length - 1].error;
  const streamingHere = streaming && streaming.convId === currentId ? streaming : null;
  const loadingHere = isLoading && !streamingHere?.text;

  return (
    <div id="ai-panel" className="flex h-full w-full flex-shrink-0 flex-col overflow-hidden bg-panel text-fg md:w-[380px] md:rounded-2xl md:border md:border-line md:shadow-panel">
      {/* Top bar: view menu left; New chat, a menu for the rest, and collapse right. */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-line px-2">
        <div className="flex min-w-0 items-center gap-1">
          <Menu
            items={[
              { id: "chat", label: "Chat", icon: <MessageSquare size={14} />, onSelect: () => { setView("chat"); setShowHistory(false); } },
              { id: "ask", label: "Ask your workspace", icon: <Search size={14} />, onSelect: () => setView("ask") },
              { id: "agents", label: "Agents", icon: <Bot size={14} />, onSelect: () => setView("agents") },
            ]}
            trigger={({ props }) => (
              <button
                {...props}
                type="button"
                aria-label={`Assistant view: ${VIEW_LABEL[view]}`}
                className="inline-flex h-8 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10"
              >
                <PanelRight size={15} aria-hidden className="shrink-0" />
                <span className="truncate text-fg">{view === "chat" && showHistory ? "History" : VIEW_LABEL[view]}</span>
                <ChevronDown size={12} aria-hidden className="shrink-0" />
              </button>
            )}
          />
          {policy && (
            <Badge tone={usageData?.aiPolicy === "cloud-allowed" ? "neutral" : "warning"} className="hidden sm:inline-flex">
              <span title={policy.detail}>{policy.label}</span>
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-0.5">
          <IconButton
            size="sm"
            label="New chat"
            title="New chat. This conversation stays in history."
            onClick={startNewChat}
            disabled={view === "chat" && !showHistory && (turns.length === 0 || isLoading)}
            className="max-md:!h-10 max-md:!w-10"
          >
            <SquarePen size={15} />
          </IconButton>
          <Menu
            align="end"
            items={headerMenu}
            trigger={({ props }) => (
              <IconButton {...props} size="sm" label="More assistant options" className="max-md:!h-10 max-md:!w-10">
                <MoreHorizontal size={16} />
              </IconButton>
            )}
          />
          <IconButton id="ai-panel-close-btn" size="sm" label="Close AI panel" onClick={onClose} className="max-md:!h-10 max-md:!w-10">
            <PanelRightClose size={16} />
          </IconButton>
        </div>
      </div>

      {/* Body */}
      {view === "ask" ? (
        <AskPanel
          className="min-h-0 flex-1"
          scope={activeWorkspaceId ? { workspaceIds: [activeWorkspaceId] } : undefined}
          onOpenCitation={(src) => onSelectNote?.(src.noteId)}
          onSaveAsNote={onCreateDoc ? ({ title, content }) => onCreateDoc(title, content) : undefined}
          local={{ route: () => localAi.route("normal"), createAsk: localAi.createAsk, notes: localAskNotes }}
        />
      ) : (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 space-y-4 overflow-y-auto px-3 py-3">
          {quotaExhausted && usageData && (
            <Alert tone="danger" title="Monthly AI quota reached">
              {`All ${usageData.limits.aiActionsPerMonth.toLocaleString()} AI actions for this month are used.`}
              {formatReset(usageData.resetsAt) && ` Usage resets on ${formatReset(usageData.resetsAt)}.`}
            </Alert>
          )}
          {usageData?.aiPolicy && usageData.aiPolicy !== "cloud-allowed" && policy && (
            <p role="status" className="flex items-start gap-1.5 rounded-md bg-hover px-2 py-1.5 text-[12px] leading-snug text-fg-muted">
              <ShieldAlert size={13} className="mt-px shrink-0 text-warning" aria-hidden />
              <span><span className="font-medium text-fg">AI policy: {policy.label}.</span> {policy.detail}</span>
            </p>
          )}

          {view === "chat" && showHistory && (
            <section className="space-y-2" aria-label="Chat history">
              <div className="flex items-center justify-between">
                <button type="button" onClick={() => setShowHistory(false)} className="-ml-1 inline-flex h-7 items-center gap-1 rounded-md px-1 text-[12px] font-medium text-fg-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10">
                  <ArrowLeft size={13} aria-hidden /> Back to chat
                </button>
                <button type="button" onClick={startNewChat} className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-accent hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent max-md:h-10"><Plus size={12} aria-hidden /> New chat</button>
              </div>
              {convs.length === 0 ? (
                <EmptyState icon={<History size={18} />} title="No saved conversations yet" description="Chats in this workspace are kept on this device." />
              ) : (
                <ul className="space-y-0.5">
                  {convs.map((c) => (
                    <li key={c.id} className="group flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => { setCurrentId(c.id); setShowHistory(false); }}
                        aria-current={c.id === currentId || undefined}
                        className={cn(
                          "flex min-h-9 min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1 text-left max-md:min-h-11 transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent",
                          c.id === currentId && "bg-accent-soft hover:bg-accent-soft",
                        )}
                      >
                        <span className="w-full truncate text-[13px] font-medium text-fg">{c.title}</span>
                        <span className="w-full truncate text-[12px] text-fg-muted">
                          {relativeTime(c.updatedAt)} · {c.turns.length} messages{c.noteTitle ? ` · ${c.noteTitle}` : ""}
                        </span>
                      </button>
                      <IconButton size="sm" label={`Delete conversation ${c.title}`} onClick={() => deleteConversation(c.id)} className="md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100 max-md:!h-10 max-md:!w-10">
                        <Trash2 size={13} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] text-fg-subtle">Up to 20 recent conversations are stored in this browser only.</p>
            </section>
          )}

          {view === "chat" && !showHistory && (
            turns.length === 0 && !isLoading ? (
              <div className="flex min-h-[50%] flex-col justify-end gap-2.5 pb-1">
                <div>
                  <p className="text-[14px] font-medium text-fg">{note ? <>Ask about <span className="text-accent">{note.title || "Untitled"}</span></> : "Ask about your workspace"}</p>
                  <p className="mt-0.5 text-[12px] text-fg-muted">{note ? "Or attach other notes and files with +." : "Attach notes or text files with + for context."} Type / for actions and agents.</p>
                </div>
                {note && (
                  <div className="flex flex-wrap items-center gap-1" aria-label="Quick actions">
                    {QUICK_ACTIONS.slice(0, 3).map((qa) => (
                      <Button key={qa.id} size="sm" variant="secondary" leadingIcon={qa.icon} className="!rounded-full max-md:!h-10" onClick={() => void runQuickAction(qa.id)}>
                        {qa.label}
                      </Button>
                    ))}
                    <Menu
                      items={quickMore}
                      trigger={({ props }) => (
                        <Button {...props} size="sm" variant="ghost" trailingIcon={<ChevronDown size={12} />} className="!rounded-full max-md:!h-10">
                          More
                        </Button>
                      )}
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4" aria-live="polite">
                {turns.map((t, idx) =>
                  t.sender === "user" ? (
                    <UserBubble key={t.id} turn={t} notes={noteRefs} onOpenNote={onSelectNote} onCopy={() => copyToClipboard(t.text)} onEdit={() => editPrompt(t.text)} />
                  ) : (
                    <AssistantAnswer
                      key={t.id}
                      turn={t}
                      onRetry={t.error && idx === turns.length - 1 && lastTurnIsError ? () => retryChat(t.id) : undefined}
                      onCopy={() => copyToClipboard(t.text)}
                      onCreateDoc={onCreateDoc ? () => { const title = deriveDocTitle(t.text); onCreateDoc(title, t.text); onAddToast(`Created "${title}".`, "success"); } : undefined}
                      onAppend={note && t.actionNoteId === note.id ? () => appendToCurrentNote(t.text) : undefined}
                      onReplace={note && t.actionNoteId === note.id ? () => replaceNoteContent(t.text) : undefined}
                      onOpenWikiLink={openNoteByTitle}
                    />
                  ),
                )}
                {streamingHere?.text && (
                  <div aria-busy="true">
                    <AssistantAnswer turn={{ id: "streaming", sender: "ai", text: streamingHere.text, model: streamingHere.model, at: "" }} onCopy={() => copyToClipboard(streamingHere.text)} />
                  </div>
                )}
                {loadingHere && <AnswerSkeleton />}
                <div ref={chatEndRef} />
              </div>
            )
          )}

          {view === "agents" && (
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
                  <div role="radiogroup" aria-label="Select agent" className="space-y-1">
                    {enabledAgents.map((ag) => {
                      const isSelected = ag.id === selectedAgent?.id;
                      return (
                        <button
                          key={ag.id}
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => setSelectedAgentId(ag.id)}
                          className={cn(
                            "flex w-full items-start gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors",
                            "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent",
                            isSelected ? "border-accent bg-accent-soft" : "border-transparent hover:bg-hover",
                          )}
                        >
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted" aria-hidden><AgentIcon name={ag.icon} /></span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-center justify-between gap-2">
                              <span className="truncate text-[13px] font-medium text-fg">{ag.name}</span>
                              <Badge tone={ag.autonomyLevel === "autonomous" ? "success" : ag.autonomyLevel === "require_approval" ? "warning" : "neutral"}>
                                {ag.autonomyLevel === "autonomous" ? "Auto" : ag.autonomyLevel === "require_approval" ? "Approval" : "Advisory"}
                              </Badge>
                            </span>
                            <span className="line-clamp-2 block text-[12px] leading-snug text-fg-muted">{ag.description}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>

              {selectedAgent && (
                <section className="space-y-2">
                  <SectionLabel right={`${selectedAgent.allowedTools.length} tools`}>Goal</SectionLabel>
                  <Textarea
                    rows={2}
                    aria-label="Agent goal"
                    value={agentGoal}
                    onChange={(e) => setAgentGoal(e.target.value)}
                    placeholder={`Optional goal for ${selectedAgent.name}. Leave blank for the default workflow.`}
                    className="min-h-14 resize-none"
                  />
                  <Button variant="primary" size="sm" className="w-full max-md:!h-10" onClick={handleRunAgent} loading={isAgentRunning} leadingIcon={<Play size={13} />}>
                    {isAgentRunning ? "Running plan..." : `Run ${selectedAgent.name}`}
                  </Button>
                </section>
              )}

              {activeRun && (
                <section className="space-y-2.5 border-t border-line pt-3">
                  <SectionLabel right={<RunStatusBadge status={activeRun.status} />}>Run timeline</SectionLabel>
                  {activeRun.steps.length === 0 ? <LoadingLines label="Starting agent run" /> : <RunTimeline run={activeRun} onDecide={handleApprovePendingStep} openNoteId={createdByRun[activeRun.id]} onOpenNote={onSelectNote} />}
                </section>
              )}

              {recentRuns.length > 0 && (
                <section className="space-y-1.5 border-t border-line pt-3">
                  <SectionLabel>Recent runs</SectionLabel>
                  <ul className="space-y-1">
                    {recentRuns.slice(0, 3).map((r) => (
                      <li key={r.id}>
                        <button
                          onClick={() => setActiveRun(r)}
                          aria-pressed={activeRun?.id === r.id}
                          className={cn(
                            "flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors hover:bg-hover max-md:min-h-11",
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
        </div>

        {view === "chat" && (
          <Composer
            value={chatQuery}
            onChange={setChatQuery}
            onSubmit={() => submitPrompt(chatQuery)}
            busy={isLoading}
            attachments={attachments}
            onRemoveAttachment={(id) => setAttachments((prev) => prev.filter((a) => a.id !== id))}
            notes={noteRefs}
            onAttachNote={attachNote}
            onAttachFiles={(files) => void attachFiles(files)}
            models={models}
            modelsStatus={modelsStatus}
            model={model}
            onModelChange={chooseModel}
            slashItems={slashItems}
            listening={isListening}
            onToggleDictation={toggleListen}
            textareaRef={textareaRef}
            placeholder={note ? `Ask about "${note.title || "Untitled"}"...` : "Ask Aura anything..."}
          />
        )}
      </div>
      )}
    </div>
  );
}
