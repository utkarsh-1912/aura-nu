/**
 * MeetingNoteView: transcript, generated meeting note (summary, decisions, action items with timestamp citations),
 * transcription controls, "Save as note", "Create tasks" (Meeting -> decisions -> tasks workflow) and delete.
 * Every number and line shown comes from the meetings API; nothing is sample data.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { FileText, ListChecks, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { Alert, Badge, Button, Dialog, EmptyState, IconButton, Skeleton, Tabs, cn } from "../../ui";
import type { FlowTemplate } from "../../flow/templates";
import type { TriggerInput } from "../../flow/types";
import { MeetingsApiError, meetingsApi as defaultApi, type MeetingsApi } from "./api";
import { buildMeetingFlowInput, meetingTasksTemplate } from "./flowTemplate";
import type { Citation, MeetingDetailView, MeetingNote } from "./types";

export interface MeetingNoteViewProps {
  meetingId: string;
  /** Save the meeting note into the workspace. Return the new note's id to enable "Create tasks". */
  onSaveNote?: (note: { title: string; markdown: string; tags: string[]; folder: string }) => Promise<string | void> | string | void;
  /** Start the tasks workflow (e.g. getFlowSession + createFlowRuntime(...).start(template.flow, input)). */
  onRunTasksWorkflow?: (input: TriggerInput, template: FlowTemplate) => Promise<void> | void;
  /** Optional integrations connection id for the approval-gated "share decisions" step. */
  shareConnectionId?: string;
  onDeleted?: () => void;
  onClose?: () => void;
  api?: MeetingsApi;
  className?: string;
}

const fmt = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? `${h}:` : "") + `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

const TRANSCRIBE_MESSAGES: Record<string, string> = {
  STT_UNAVAILABLE: "Transcription is not configured on this server. The audio is stored until it can be transcribed, or until you delete it.",
  POLICY_BLOCKED: "Your workspace AI policy does not allow the configured transcription provider.",
  QUOTA_EXCEEDED: "Your AI usage limit is reached.",
  STT_FAILED: "The transcription provider is not responding. The audio is kept; try again shortly.",
};

type Tab = "note" | "transcript";

export function MeetingNoteView({ meetingId, onSaveNote, onRunTasksWorkflow, shareConnectionId, onDeleted, onClose, api = defaultApi, className }: MeetingNoteViewProps) {
  const [m, setM] = useState<MeetingDetailView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("note");
  const [busy, setBusy] = useState<null | "transcribe" | "note" | "save" | "tasks" | "delete">(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [highlight, setHighlight] = useState<number | null>(null);
  const segRefs = useRef(new Map<number, HTMLLIElement>());

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setM(await api.get(meetingId));
    } catch (e) {
      setLoadError(e instanceof MeetingsApiError && e.status === 404 ? "This meeting no longer exists." : e instanceof Error ? e.message : "Could not load the meeting.");
    }
  }, [api, meetingId]);

  useEffect(() => {
    setM(null);
    setSavedNoteId(null);
    void load();
  }, [load]);

  const transcribe = async (retryFailed = false) => {
    setBusy("transcribe");
    setActionError(null);
    try {
      let first = true;
      for (let i = 0; i < 500; i++) {
        const r = await api.transcribe(meetingId, { retryFailed: retryFailed && first });
        first = false;
        if (r.remaining === 0) break;
      }
    } catch (e) {
      const code = e instanceof MeetingsApiError ? e.code : "";
      setActionError(TRANSCRIBE_MESSAGES[code] ?? (e instanceof Error ? e.message : "Transcription failed."));
    } finally {
      setBusy(null);
      await load();
    }
  };

  const generate = async () => {
    setBusy("note");
    setActionError(null);
    try {
      const r = await api.generateNote(meetingId);
      setM((cur) => (cur ? { ...cur, note: r.note, hasNote: true } : cur));
      setTab("note");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not generate the note.");
    } finally {
      setBusy(null);
    }
  };

  const save = async (note: MeetingNote) => {
    if (!onSaveNote) return;
    setBusy("save");
    setActionError(null);
    try {
      const id = await onSaveNote({ title: note.title, markdown: note.markdown, tags: ["meeting"], folder: "Meetings" });
      if (typeof id === "string" && id) setSavedNoteId(id);
      setInfo("Saved to your notes.");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not save the note.");
    } finally {
      setBusy(null);
    }
  };

  const runTasks = async (note: MeetingNote) => {
    if (!onRunTasksWorkflow || !savedNoteId) return;
    setBusy("tasks");
    setActionError(null);
    try {
      await onRunTasksWorkflow(buildMeetingFlowInput(note, { noteId: savedNoteId, connectionId: shareConnectionId }), meetingTasksTemplate());
      setInfo(shareConnectionId
        ? "Tasks workflow started. Sharing decisions outside Aura waits for your approval in Flows."
        : "Tasks workflow started. Reminders and a task checklist are being created.");
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not start the workflow.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("delete");
    try {
      await api.remove(meetingId);
      setConfirmDelete(false);
      onDeleted?.();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "Could not delete the meeting.");
      setConfirmDelete(false);
    } finally {
      setBusy(null);
    }
  };

  const jumpTo = (c: Citation) => {
    setTab("transcript");
    setHighlight(c.startMs);
    requestAnimationFrame(() => segRefs.current.get(c.startMs)?.scrollIntoView({ block: "center", behavior: "smooth" }));
  };

  if (loadError) {
    return (
      <div className={cn("space-y-2 p-4", className)}>
        <p role="alert" className="text-[13px] text-danger">{loadError}</p>
        <Button size="sm" onClick={() => void load()}>Retry</Button>
      </div>
    );
  }
  if (!m) {
    return (
      <div className={cn("space-y-3 p-4", className)} aria-busy="true">
        <Skeleton className="h-6 w-1/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-32 w-full" />
      </div>
    );
  }

  const note = m.note;
  const pending = m.chunks.pending;
  const hasTranscript = m.segments.length > 0;

  return (
    <section className={cn("flex min-h-0 flex-col", className)} aria-label={`Meeting: ${m.title}`}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-[16px] font-semibold text-fg">{m.title}</h2>
          <p className="text-[12px] text-fg-muted">
            {new Date(m.createdAt).toLocaleString()} · {fmt(m.durationMs)} recorded · {m.chunks.transcribed} of {m.chunks.total} audio chunk{m.chunks.total === 1 ? "" : "s"} transcribed
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {m.status === "recording" && <Badge tone="danger">Recording</Badge>}
          {pending > 0 && (
            <Button size="sm" leadingIcon={<RefreshCw size={14} />} loading={busy === "transcribe"} onClick={() => void transcribe()}>
              Transcribe {pending} pending
            </Button>
          )}
          {m.chunks.failed > 0 && pending === 0 && (
            <Button size="sm" leadingIcon={<RefreshCw size={14} />} loading={busy === "transcribe"} onClick={() => void transcribe(true)}>
              Retry failed
            </Button>
          )}
          {hasTranscript && (
            <Button size="sm" variant={note ? "secondary" : "primary"} leadingIcon={<Sparkles size={14} />} loading={busy === "note"} onClick={() => void generate()}>
              {note ? "Regenerate note" : "Generate note"}
            </Button>
          )}
          {note && onSaveNote && (
            <Button size="sm" variant="primary" leadingIcon={<FileText size={14} />} loading={busy === "save"} onClick={() => void save(note)}>
              Save as note
            </Button>
          )}
          {note && onRunTasksWorkflow && note.actionItems.length > 0 && (
            <Button
              size="sm"
              leadingIcon={<ListChecks size={14} />}
              loading={busy === "tasks"}
              disabled={!savedNoteId}
              title={savedNoteId ? undefined : "Save the note first"}
              onClick={() => void runTasks(note)}
            >
              Create tasks
            </Button>
          )}
          <IconButton label="Delete meeting" onClick={() => setConfirmDelete(true)}><Trash2 size={15} /></IconButton>
          {onClose && <Button size="sm" variant="ghost" onClick={onClose}>Close</Button>}
        </div>
      </header>

      <div className="space-y-3 px-4 pt-3">
        {actionError && <p role="alert" className="text-[13px] text-danger">{actionError}</p>}
        {info && <p role="status" className="text-[13px] text-success">{info}</p>}
        {m.failures.length > 0 && (
          <Alert tone="warning" title={`${m.failures.length} audio chunk${m.failures.length === 1 ? "" : "s"} could not be transcribed`}>
            {m.failures.slice(0, 3).map((f) => `Chunk ${f.seq + 1}: ${f.error}`).join(" ")}
          </Alert>
        )}
        <Tabs<Tab> items={[{ id: "note", label: "Note" }, { id: "transcript", label: "Transcript", count: m.segments.length }]} value={tab} onChange={setTab} />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {tab === "note" ? (
          note ? <NoteBody note={note} onCite={jumpTo} /> : (
            <EmptyState
              icon={<Sparkles size={18} />}
              title={hasTranscript ? "No meeting note yet" : pending ? "Waiting for transcription" : "Nothing was transcribed"}
              description={hasTranscript
                ? "Generate a summary with decisions and action items. Each item links to the moment in the transcript it came from."
                : pending
                  ? `${pending} audio chunk${pending === 1 ? " is" : "s are"} waiting for transcription.`
                  : "No speech was found in this recording."}
              action={hasTranscript ? <Button variant="primary" size="sm" loading={busy === "note"} onClick={() => void generate()}>Generate note</Button> : undefined}
            />
          )
        ) : hasTranscript ? (
          <ol className="space-y-1">
            {m.segments.map((s, i) => (
              <li
                key={`${s.startMs}-${s.source}-${i}`}
                ref={(el) => {
                  if (el && !segRefs.current.has(s.startMs)) segRefs.current.set(s.startMs, el);
                }}
                className={cn("grid grid-cols-[56px_1fr] gap-3 rounded-md px-2 py-1.5", highlight === s.startMs && "bg-accent-soft")}
              >
                <span className="pt-0.5 font-mono text-[11px] tabular-nums text-fg-subtle">{fmt(s.startMs)}</span>
                <p className="text-[13px] text-fg"><span className="mr-1.5 font-medium">{s.speaker}</span>{s.text}</p>
              </li>
            ))}
          </ol>
        ) : (
          <EmptyState title="No transcript yet" description={pending ? "Transcribe the pending audio to see the transcript." : "No speech was found in this recording."} />
        )}
      </div>

      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title="Delete meeting?"
        description={`"${m.title}", its stored audio, transcript and generated note are deleted. Notes you already saved to the workspace are kept.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <Button variant="danger" loading={busy === "delete"} onClick={() => void remove()}>Delete meeting</Button>
          </>
        }
      >
        <p className="text-[13px] text-fg-muted">This cannot be undone.</p>
      </Dialog>
    </section>
  );
}

function CiteChips({ citations, onCite }: { citations: Citation[]; onCite: (c: Citation) => void }) {
  return (
    <span className="ml-1 inline-flex flex-wrap gap-1 align-middle">
      {citations.map((c) => (
        <button
          key={c.startMs}
          type="button"
          onClick={() => onCite(c)}
          title={`${c.speaker}: ${c.quote}`}
          aria-label={`Jump to ${fmt(c.startMs)} in the transcript`}
          className="rounded bg-hover px-1 font-mono text-[11px] text-fg-muted hover:bg-active hover:text-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {fmt(c.startMs)}
        </button>
      ))}
    </span>
  );
}

function NoteBody({ note, onCite }: { note: MeetingNote; onCite: (c: Citation) => void }) {
  return (
    <div className="space-y-5">
      {note.ai.status !== "generated" && <Alert tone="warning" title="Transcript only">{note.ai.message}</Alert>}
      {note.ai.status === "generated" && note.summary && (
        <section>
          <h3 className="mb-1.5 text-[14px] font-semibold text-fg">Summary</h3>
          <p className="text-[14px] leading-relaxed text-fg">{note.summary}</p>
        </section>
      )}
      {note.ai.status === "generated" && (
        <>
          <section>
            <h3 className="mb-1.5 text-[14px] font-semibold text-fg">Decisions</h3>
            {note.decisions.length ? (
              <ul className="list-disc space-y-1 pl-5 text-[14px] text-fg">
                {note.decisions.map((d, i) => <li key={i}>{d.text}<CiteChips citations={d.citations} onCite={onCite} /></li>)}
              </ul>
            ) : <p className="text-[13px] text-fg-muted">No decisions were identified in the transcript.</p>}
          </section>
          <section>
            <h3 className="mb-1.5 text-[14px] font-semibold text-fg">Action items</h3>
            {note.actionItems.length ? (
              <ul className="space-y-1.5">
                {note.actionItems.map((a, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-1.5 text-[14px] text-fg">
                    <span aria-hidden className="h-3.5 w-3.5 rounded-sm border border-line-strong" />
                    <span>{a.text}</span>
                    {a.owner && <Badge>{a.owner}</Badge>}
                    {a.due && <Badge tone="accent">Due {a.due}</Badge>}
                    <CiteChips citations={a.citations} onCite={onCite} />
                  </li>
                ))}
              </ul>
            ) : <p className="text-[13px] text-fg-muted">No action items were identified in the transcript.</p>}
          </section>
          {note.droppedUncited > 0 && (
            <p className="text-[12px] text-fg-subtle">
              {note.droppedUncited} suggested item{note.droppedUncited === 1 ? " was" : "s were"} left out because {note.droppedUncited === 1 ? "it" : "they"} did not cite the transcript.
            </p>
          )}
          <p className="text-[12px] text-fg-subtle">{note.ai.message}{note.ai.provider ? ` Provider: ${note.ai.provider}.` : ""}</p>
        </>
      )}
    </div>
  );
}
