/**
 * "Meeting -> decisions -> tasks" workflow template for the flow system (src/flow).
 *
 * Started manually from MeetingNoteView with buildMeetingFlowInput(): the action items come from the generated
 * meeting note (already grounded in transcript citations), so the flow needs no AI call of its own.
 *
 *   1. For each action item with a stated due date -> create_reminder (linked to the meeting note).
 *   2. Create a "Tasks: <meeting>" checklist note (one "- [ ]" line per action item, owner/due/timestamp kept).
 *   3. Only if a connection id was supplied -> integration_send_message with the decisions + tasks. Integration tools
 *      always require approval (src/flow/tools.ts alwaysRequireApproval), so nothing leaves Aura until a human approves.
 *
 * Kept out of FLOW_TEMPLATES (src/flow/templates.ts) so existing template-count tests are untouched; the handoff
 * (docs/handoff/meetings.md) has the one-line registration.
 */
import { DEFAULT_BUDGETS, autoLayout } from "../../flow/schema";
import { FLOW_SCHEMA_VERSION, type FlowEdge, type FlowGraph, type FlowNode, type PortName, type TriggerInput } from "../../flow/types";
import type { FlowTemplate } from "../../flow/templates";
import type { MeetingActionItem, MeetingNote } from "./types";

export const MEETING_TASKS_TEMPLATE_ID = "tpl_meeting_decisions_tasks";

type E = [string, PortName, string];

const nodes: FlowNode[] = [
  { id: "trigger", type: "trigger", kind: "manual", label: "From a meeting note" },
  { id: "each", type: "loop", over: "trigger.payload.actionItems", label: "For each action item" },
  { id: "has_due", type: "branch", when: "len(coalesce(item.due, '')) > 0", label: "Has a due date?" },
  {
    id: "remind", type: "action", tool: "create_reminder", label: "Create reminder",
    args: { text: "{{ item.reminderText }}", date: "{{ item.due }}", noteId: "{{ trigger.payload.noteId }}" },
  },
  {
    id: "tasks", type: "action", tool: "create_note", label: "Create task checklist",
    args: { title: "Tasks: {{ trigger.payload.meetingTitle }}", content: "{{ trigger.payload.checklist }}", folder: "Tasks", tags: ["meeting-tasks"] },
  },
  { id: "has_conn", type: "branch", when: "len(coalesce(trigger.payload.connectionId, '')) > 0", label: "Share outside Aura?" },
  {
    id: "share", type: "action", tool: "integration_send_message", label: "Send decisions and tasks (approval)",
    args: { connectionId: "{{ trigger.payload.connectionId }}", title: "{{ trigger.payload.meetingTitle }}", text: "{{ trigger.payload.shareText }}" },
  },
];

const edges: E[] = [
  ["trigger", "ok", "each"],
  ["each", "true", "has_due"],
  ["has_due", "true", "remind"],
  ["has_due", "false", "each"],
  ["remind", "ok", "each"],
  ["each", "ok", "tasks"],
  ["tasks", "ok", "has_conn"],
  ["has_conn", "true", "share"],
];

export function meetingTasksTemplate(): FlowTemplate {
  const flow: FlowGraph = {
    schemaVersion: FLOW_SCHEMA_VERSION,
    id: MEETING_TASKS_TEMPLATE_ID,
    name: "Meeting to decisions to tasks",
    description: "Turn a meeting note's action items into reminders and a task checklist; share decisions to Slack, Teams or email only after approval.",
    version: 1,
    nodes: nodes.map((n) => ({ ...n })),
    edges: edges.map(([from, port, to], i) => ({ id: `e${i + 1}_${from}_${to}`, from, port, to }) as FlowEdge),
    budgets: { ...DEFAULT_BUDGETS, maxLoopIterations: 80 },
    policy: { allowedTools: ["create_reminder", "create_note", "integration_send_message"], requireApprovalForUntrusted: true },
  };
  return { id: MEETING_TASKS_TEMPLATE_ID, title: flow.name, description: flow.description ?? "", flow: autoLayout(flow, true) };
}

const fmt = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? `${h}:` : "") + `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};
const at = (a: { citations: Array<{ startMs: number }> }) => a.citations.map((c) => `[${fmt(c.startMs)}]`).join(" ");

export function checklistLine(a: MeetingActionItem): string {
  const meta = [a.owner ? `Owner: ${a.owner}` : null, a.due ? `Due: ${a.due}` : null].filter(Boolean).join(", ");
  return `- [ ] ${a.text}${meta ? ` (${meta})` : ""} ${at(a)}`.trim();
}

/**
 * Trigger input for the template. `note` is the saved Aura note of the meeting (marks the run's input as untrusted,
 * so medium/high-risk steps pause for approval). `connectionId` is an integrations connection chosen by the user;
 * omit it to keep everything inside Aura.
 */
export function buildMeetingFlowInput(m: MeetingNote, opts: { noteId: string; noteFolder?: string; noteTags?: string[]; connectionId?: string }): TriggerInput {
  const items = m.actionItems.map((a) => ({
    text: a.text, owner: a.owner, due: a.due, at: at(a),
    reminderText: (a.owner ? `${a.text} (${a.owner})` : a.text).slice(0, 480),
  }));
  const checklist = [
    `Action items from [[${m.title}]].`,
    "",
    ...(m.actionItems.length ? m.actionItems.map(checklistLine) : ["No action items were identified in the meeting."]),
  ].join("\n");
  const decisions = m.decisions.length ? m.decisions.map((d) => `- ${d.text} ${at(d)}`).join("\n") : "- None recorded";
  const shareText = `Decisions\n${decisions}\n\nAction items\n${m.actionItems.length ? m.actionItems.map(checklistLine).join("\n") : "- None recorded"}`;
  return {
    note: { id: opts.noteId, title: m.title, content: m.markdown, tags: opts.noteTags ?? ["meeting"], folder: opts.noteFolder ?? "Meetings" },
    payload: {
      noteId: opts.noteId, meetingTitle: m.title, actionItems: items, checklist, shareText: shareText.slice(0, 39_000),
      connectionId: opts.connectionId ?? "",
    },
  };
}
