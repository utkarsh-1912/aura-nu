import React from "react";
import UseCasePage, { type UseCaseGuide } from "./UseCasePage";
import { MeetingIllustration } from "./illustrations";

export const MEETINGS_USE_CASE: UseCaseGuide = {
  slug: "meetings",
  name: "Meetings",
  metaTitle: "Meeting notes without a bot",
  metaDescription:
    "Record meetings from your own device with no bot in the call, get a meeting note whose decisions and action items cite the transcript, and turn them into tasks after approval.",
  heroTitle: "Meeting notes without a bot in the call",
  heroDescription:
    "Record from your own device after everyone agrees. Aura transcribes with your workspace's speech-to-text provider, writes a note where each decision and action item links to the transcript, and turns action items into tasks.",
  illustration: <MeetingIllustration />,
  steps: [
    { title: "Start from the calendar or a blank note", body: "The Meetings page lists the next 24 hours from a connected Google or Microsoft 365 calendar. Start notes creates a meeting note from the event; Record opens the recorder." },
    { title: "Confirm consent, then record", body: "Recording starts only after you confirm everyone knows and agrees. Aura records your microphone and, where the browser allows it, a shared tab's audio." },
    { title: "Get a grounded note", body: "The transcript becomes a summary, decisions and action items. Items without a valid transcript citation are dropped, and owners and dates are kept only when the transcript states them." },
    { title: "Turn action items into tasks", body: "The meeting-to-tasks workflow creates reminders and a checklist note. Posting to Slack or another tool waits for a person to approve it." },
  ],
  featureIds: ["meetings", "workflows", "inbox", "integrations", "ai"],
  limits: [
    "Meeting capture is in beta and has not been verified in every browser. Safari records a format some speech-to-text servers reject.",
    "A speech-to-text provider must be configured on the server. Without one, audio is kept until it can be transcribed or you delete it.",
    "Speakers are labelled You and Others unless the provider returns its own labels. Self-hosted Whisper-compatible servers do not separate speakers.",
    "Recording does not start automatically when a calendar event begins.",
    "Live captions use the browser's speech service and are offered only when the workspace policy allows cloud AI.",
  ],
  related: [
    { to: "/use-cases/regulated", label: "Keeping audio and AI on your own servers" },
    { to: "/compare/notion", label: "Aura vs Notion" },
  ],
};

export default function UseCaseMeetingsPage() {
  return <UseCasePage guide={MEETINGS_USE_CASE} />;
}
