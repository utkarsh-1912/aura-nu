/**
 * Script for the /demo walkthrough. Pure data: the player replays it; nothing is fetched or stored.
 * Everything here is sample content for a demo and is labelled as such in the UI.
 */
export interface DemoStep {
  id: "capture" | "extract" | "workflow" | "share" | "sync";
  title: string;
  summary: string;
  /** One caption per beat. The scene reveals more state at each beat. */
  beats: string[];
}

export const DEMO_STEPS: DemoStep[] = [
  {
    id: "capture",
    title: "Capture meeting notes",
    summary: "Write notes in Markdown during the meeting. Every keystroke is saved on the device first.",
    beats: [
      "A new note in the Meetings folder.",
      "Title and attendees go in as plain Markdown.",
      "Decisions and follow-ups are written as you talk.",
      "Tagging the note #meeting is all it takes to hand it to a workflow.",
    ],
  },
  {
    id: "extract",
    title: "AI extracts action items",
    summary: "The workspace's chosen model finds action items, owners and due dates, with a link back to the source line.",
    beats: [
      "Run Extract action items on the note.",
      "The request goes to the model your workspace policy allows.",
      "Each item comes back with an owner, a due date and the line it came from.",
      "Nothing is written yet. You review the result first.",
    ],
  },
  {
    id: "workflow",
    title: "A workflow assigns and approves",
    summary: "The meeting-notes workflow assigns each item to its owner and pauses for an approval before creating reminders.",
    beats: [
      "The #meeting tag triggers the workflow.",
      "The AI step's structured output feeds a loop over each item.",
      "Each item is assigned to the owner named in the note.",
      "An approval step pauses the run until an editor approves.",
      "Approved: reminders are created and the note is tagged as processed.",
    ],
  },
  {
    id: "share",
    title: "Share and edit together",
    summary: "Share the note with a teammate as an editor and see their changes and cursor live.",
    beats: [
      "Invite a teammate with the Editor role.",
      "They open the note and appear in the presence bar.",
      "Their edits stream in live, with their cursor labelled.",
      "Both of you see the same document. Every change is attributed.",
    ],
  },
  {
    id: "sync",
    title: "Offline, then back in sync",
    summary: "Lose the connection and keep working. Changes queue on the device and sync when you are back.",
    beats: [
      "The connection drops. Editing continues as normal.",
      "Changes queue on the device, with a visible count.",
      "Back online: queued changes sync in the background.",
      "Synced. If two people changed the same line offline, Aura keeps both as a conflict copy.",
    ],
  },
];

export const SAMPLE = {
  workspace: "Sample workspace",
  noteTitle: "Weekly product sync",
  you: "Alex",
  teammate: "Sam",
  teammateEmail: "sam@example.com",
  items: [
    { text: "Draft the release notes", owner: "Alex", due: "Thu", line: 1 },
    { text: "Review the security questionnaire", owner: "Sam", due: "Fri", line: 2 },
    { text: "Schedule three customer interviews", owner: "Jordan", due: "Next Tue", line: 3 },
  ],
} as const;
