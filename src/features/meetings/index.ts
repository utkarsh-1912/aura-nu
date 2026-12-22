/** Bot-free meeting capture: recorder, note view, client API and the Meeting -> decisions -> tasks workflow. */
export { MeetingRecorder, type MeetingRecorderProps } from "./MeetingRecorder";
export { MeetingNoteView, type MeetingNoteViewProps } from "./MeetingNoteView";
export { meetingsApi, MeetingsApiError, newMeetingId, setMeetingsFetch, type MeetingsApi, type MeetingCreateInput } from "./api";
export { MeetingCapture, CaptureError, captureSupport, type CapturedChunk, type CaptureEnv, type CaptureState } from "./capture";
export { LiveCaptions, speechRecognitionCtor, type CaptionLine } from "./captions";
export { MemoryChunkQueue, IndexedDbChunkQueue, createChunkQueue, chunkKey, type ChunkQueue, type QueuedChunk } from "./chunkStore";
export { MeetingUploader, type UploaderStatus, type TranscriptionState } from "./uploader";
export { PendingCreates } from "./pendingCreates";
export { meetingTasksTemplate, buildMeetingFlowInput, checklistLine, MEETING_TASKS_TEMPLATE_ID } from "./flowTemplate";
export {
  listOpenActionItems, readOpenActionItems, parseTasks, isMeetingNote, meetingNoteFromEvent, findNoteForEvent, MEETING_TAG,
  type OpenActionItem, type ParsedTask,
} from "./hub";
export * from "./types";
