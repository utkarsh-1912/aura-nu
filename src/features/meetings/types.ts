/**
 * Shared types for bot-free meeting capture (client src/features/meetings, server server/meetings).
 * Kept dependency-free so both sides can import it.
 */

/** Where a chunk's audio came from. Speaker labels fall back to this when the provider gives none. */
export type AudioSource = "mic" | "system";

export const SOURCE_SPEAKER: Record<AudioSource, string> = { mic: "You", system: "Others" };

export type MeetingStatus = "recording" | "ended";

export interface TranscriptSegment {
  /** Speaker label: from the STT provider when it diarizes, otherwise derived from the audio source. */
  speaker: string;
  /** Offsets in the meeting's recording timeline (paused time excluded), milliseconds. */
  startMs: number;
  endMs: number;
  text: string;
  source: AudioSource;
}

export interface Citation {
  /** Start of the cited transcript segment (ms). Always matches a stored segment. */
  startMs: number;
  endMs: number;
  speaker: string;
  /** Verbatim text of the cited segment (trimmed to 300 chars). */
  quote: string;
}

export interface MeetingDecision {
  text: string;
  citations: Citation[];
}

export interface MeetingActionItem {
  text: string;
  /** Only when stated in the cited transcript (name appears in the cited text or is the speaker). */
  owner: string | null;
  /** ISO date YYYY-MM-DD, only when stated. */
  due: string | null;
  citations: Citation[];
}

export type NoteAiStatus = "generated" | "unavailable" | "blocked" | "failed" | "quota";

export interface MeetingNote {
  title: string;
  /** Markdown body ready to be saved as an Aura note. */
  markdown: string;
  summary: string | null;
  decisions: MeetingDecision[];
  actionItems: MeetingActionItem[];
  ai: { status: NoteAiStatus; message: string; provider?: string; model?: string };
  generatedAt: string;
  /** Items the model proposed but that were dropped because they cited no real transcript segment. */
  droppedUncited: number;
}

export interface MeetingSummaryView {
  id: string;
  title: string;
  status: MeetingStatus;
  createdAt: string;
  updatedAt: string;
  durationMs: number;
  systemAudio: boolean;
  keepAudio: boolean;
  chunks: { total: number; pending: number; transcribed: number; failed: number };
  hasNote: boolean;
}

export interface MeetingDetailView extends MeetingSummaryView {
  consent: { confirmedAt: string; systemAudio: boolean };
  segments: TranscriptSegment[];
  note: MeetingNote | null;
  failures: Array<{ seq: number; error: string }>;
}

export interface SttStatusView {
  /** At least one STT provider is configured on the server. */
  configured: boolean;
  /** At least one configured provider is permitted by the caller's effective AI policy. */
  allowed: boolean;
  policy: "cloud-allowed" | "self-host-only" | "local-only";
  providers: Array<{ id: string; locality: "cloud" | "self-host" | "local" }>;
  limits: { maxChunkBytes: number; maxChunksPerMeeting: number };
}

export interface TranscribeResult {
  processed: number;
  failed: number;
  remaining: number;
  segmentsAdded: number;
}

/** Error codes the meetings API answers with (body: { error, code }). */
export type MeetingsErrorCode =
  | "UNAUTHENTICATED"
  | "LEGAL_HOLD"
  | "INVALID_REQUEST"
  | "CONSENT_REQUIRED"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "TOO_MANY_CHUNKS"
  | "STT_UNAVAILABLE"
  | "POLICY_BLOCKED"
  | "QUOTA_EXCEEDED"
  | "STT_FAILED"
  | "NOTHING_TO_SUMMARIZE"
  | "MEETINGS_FAILED";
