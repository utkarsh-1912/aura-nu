/**
 * Meetings hub (/meetings): upcoming events from connected calendars (Google Calendar, Microsoft 365), recent
 * recordings with their transcription status, and open action items across meeting notes. Real data only:
 * events come from GET /api/integrations/calendar/upcoming, recordings from /api/meetings, action items
 * from this device's notes backup. "Start notes" creates (or reopens) a meeting note prefilled from the event;
 * "Record" also opens the bot-free recorder. Notes are written to the notes backup, which the workspace loads
 * and syncs when it opens (the same path Workflow Studio uses).
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, CalendarDays, CheckSquare, ExternalLink, Mic, Plug, RefreshCw, Users } from "lucide-react";
import { Alert, Badge, Button, EmptyState, IconButton, LogoMark, PageHeader, Panel, Sheet, Skeleton } from "../ui";
import { WORKSPACE_HOME } from "../components/org/OrgShell";
import { createIntegrationsApi, describeError, type IntegrationsApi } from "../features/integrations/api";
import type { CalendarEvent, UpcomingCalendar } from "../features/integrations/types";
import { MeetingNoteView, MeetingRecorder, meetingsApi as defaultMeetingsApi, type MeetingsApi, type MeetingSummaryView } from "../features/meetings";
import { findNoteForEvent, listOpenActionItems, meetingNoteFromEvent, MEETING_TAG, type OpenActionItem } from "../features/meetings/hub";
import { foldersKey, notesKey, readLocalNotes } from "../features/flows/localBinding";
import type { NoteLike } from "../features/flows/workspaceApi";
import { DEFAULT_FOLDER_ID } from "../features/noteUtils";

const defaultIntegrationsApi = () => createIntegrationsApi((i, init) => import("../lib/apiClient").then((m) => m.apiFetch(i, init)));
const HOURS = 24;

// ── notes backup (same storage the workspace loads on open) ───────────────

type S = Pick<Storage, "getItem" | "setItem">;
function activeWorkspace(s: S, email: string, notes: NoteLike[]): string {
  const saved = s.getItem(`aura-active-workspace-id-${email}`);
  if (saved) return saved;
  const recent = [...notes].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0];
  return (typeof recent?.workspaceId === "string" && recent.workspaceId) || WORKSPACE_HOME.split("/")[2];
}
function meetingsFolder(s: S, email: string, workspaceId: string): string {
  try {
    const folders = JSON.parse(s.getItem(foldersKey(email)) ?? "[]");
    if (Array.isArray(folders)) {
      const f = folders.find((x) => x && typeof x === "object" && typeof x.name === "string" && x.name.toLowerCase() === "meetings" && (!x.workspaceId || x.workspaceId === workspaceId));
      if (f?.id) return String(f.id);
    }
  } catch { /* corrupt folder list: fall back to the default folder */ }
  return DEFAULT_FOLDER_ID;
}
function createLocalNote(s: S, email: string, input: { title: string; content: string; tags: string[]; extra?: Record<string, unknown> }): NoteLike {
  const all = readLocalNotes(s, email);
  const workspaceId = activeWorkspace(s, email, all);
  const ts = new Date().toISOString();
  const words = input.content.trim().split(/\s+/).filter(Boolean).length;
  const note: NoteLike = {
    id: `note-${Date.now()}`, workspaceId, title: input.title, content: input.content, tags: input.tags,
    isPinned: false, isShared: false, isFavorite: false, folder: meetingsFolder(s, email, workspaceId),
    createdAt: ts, updatedAt: ts, wordCount: words, readingTime: Math.max(1, Math.ceil(words / 200)), versionHistory: [],
    ...input.extra,
  };
  s.setItem(notesKey(email), JSON.stringify([note, ...all]));
  return note;
}
function appendToLocalNote(s: S, email: string, id: string, markdown: string): boolean {
  const all = readLocalNotes(s, email);
  const i = all.findIndex((n) => n.id === id && !n.isTrashed);
  if (i < 0) return false;
  const content = `${all[i].content.trimEnd()}\n\n## Recording\n\n${markdown.replace(/^# .*\n+/, "")}`;
  all[i] = { ...all[i], content, updatedAt: new Date().toISOString() };
  s.setItem(notesKey(email), JSON.stringify(all));
  return true;
}

// ── formatting ────────────────────────────────────────────────────────────

const startMs = (e: CalendarEvent) => Date.parse(e.allDay ? `${e.start}T00:00:00` : e.start);
const endMs = (e: CalendarEvent) => Date.parse(e.allDay ? `${e.end}T00:00:00` : e.end);
function timeLabel(e: CalendarEvent, now: number): string {
  if (e.allDay) return "All day";
  const s = new Date(e.start), en = new Date(e.end);
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const diffDays = Math.round((new Date(s).setHours(0, 0, 0, 0) - day.getTime()) / 86_400_000);
  const dayLabel = diffDays === 0 ? "Today" : diffDays === 1 ? "Tomorrow" : s.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const t = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return `${dayLabel}, ${t(s)} to ${t(en)}`;
}
function relative(e: CalendarEvent, now: number): { text: string; tone: "accent" | "success" | "neutral" } | null {
  if (e.allDay) return null;
  const s = startMs(e), en = endMs(e);
  if (now >= s && now < en) return { text: "In progress", tone: "success" };
  const min = Math.round((s - now) / 60_000);
  if (min >= 0 && min <= 60) return { text: min <= 1 ? "Starting now" : `In ${min} min`, tone: "accent" };
  return null;
}
const fmtDuration = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "under 1 min" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};
function recordingBadge(m: MeetingSummaryView) {
  if (m.status === "recording") return <Badge tone="warning">Recording</Badge>;
  if (m.chunks.failed > 0) return <Badge tone="danger">{m.chunks.failed} failed</Badge>;
  if (m.chunks.pending > 0) return <Badge tone="accent">Transcribing ({m.chunks.pending} left)</Badge>;
  if (m.hasNote) return <Badge tone="success">Note ready</Badge>;
  if (m.chunks.total === 0) return <Badge tone="neutral">No audio</Badge>;
  return <Badge tone="neutral">Transcribed</Badge>;
}

function Section({ title, icon, children, action }: { title: string; icon: React.ReactNode; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Panel className="overflow-hidden p-0">
      <div className="flex h-11 items-center justify-between gap-2 border-b border-line px-4">
        <h2 className="flex items-center gap-2 text-[14px] font-medium text-fg"><span className="text-fg-muted" aria-hidden>{icon}</span>{title}</h2>
        {action}
      </div>
      {children}
    </Panel>
  );
}
const rows = (n: number) => (
  <div className="flex flex-col gap-2 p-4">{Array.from({ length: n }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
);

type HubPanel =
  | { mode: "record"; title?: string; noteId?: string }
  | { mode: "view"; id: string; noteId?: string };

export default function MeetingsPage({ userEmail, integrationsApi, meetingsApi = defaultMeetingsApi, storage }: {
  userEmail: string;
  /** Tests / embedding. */
  integrationsApi?: IntegrationsApi;
  meetingsApi?: MeetingsApi;
  storage?: S;
}) {
  const navigate = useNavigate();
  const store: S = storage ?? localStorage;
  const iapi = useMemo(() => integrationsApi ?? defaultIntegrationsApi(), [integrationsApi]);
  const [cal, setCal] = useState<UpcomingCalendar | null>(null);
  const [calError, setCalError] = useState<string | null>(null);
  const [recs, setRecs] = useState<MeetingSummaryView[] | null>(null);
  const [recError, setRecError] = useState<string | null>(null);
  const [notes, setNotes] = useState<NoteLike[]>(() => readLocalNotes(store, userEmail));
  const [panel, setPanel] = useState<HubPanel | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const loadCalendar = useCallback(async () => {
    setCalError(null);
    try { setCal(await iapi.upcomingCalendar(HOURS)); } catch (e) { setCalError(describeError(e)); }
  }, [iapi]);
  const loadRecordings = useCallback(async () => {
    setRecError(null);
    try { setRecs(await meetingsApi.list()); } catch (e) { setRecError((e as Error).message); }
  }, [meetingsApi]);
  const refreshNotes = useCallback(() => setNotes(readLocalNotes(store, userEmail)), [store, userEmail]);
  const refreshAll = useCallback(() => { setNow(Date.now()); refreshNotes(); void loadCalendar(); void loadRecordings(); }, [refreshNotes, loadCalendar, loadRecordings]);

  useEffect(() => { void loadCalendar(); void loadRecordings(); }, [loadCalendar, loadRecordings]);
  useEffect(() => {
    const onFocus = () => { setNow(Date.now()); refreshNotes(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onFocus);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    // Events are cached on the server for 60 s; refresh them every 2 minutes while the page is visible.
    const poll = setInterval(() => { if (document.visibilityState === "visible") void loadCalendar(); }, 120_000);
    return () => { window.removeEventListener("focus", onFocus); window.removeEventListener("storage", onFocus); clearInterval(tick); clearInterval(poll); };
  }, [refreshNotes, loadCalendar]);

  const actionItems = useMemo(() => listOpenActionItems(notes), [notes]);
  const openNote = (n: { id: string; workspaceId?: unknown }) => {
    const ws = typeof n.workspaceId === "string" && n.workspaceId ? n.workspaceId : activeWorkspace(store, userEmail, notes);
    navigate(`/w/${encodeURIComponent(ws)}/note/${encodeURIComponent(n.id)}`);
  };

  /** Reopens the event's note when it exists, otherwise creates it from the template. */
  const notesFor = (e: CalendarEvent): NoteLike => {
    const all = readLocalNotes(store, userEmail);
    const existing = findNoteForEvent(all, e.id);
    if (existing) return existing;
    const t = meetingNoteFromEvent(e);
    const note = createLocalNote(store, userEmail, { title: t.title, content: t.content, tags: t.tags, extra: { meetingEventId: t.meetingEventId } });
    refreshNotes();
    return note;
  };
  const startNotes = (e: CalendarEvent) => openNote(notesFor(e));
  const startRecording = (e: CalendarEvent) => {
    const note = notesFor(e);
    setToast(`Meeting note "${note.title}" is ready. The recording is added to it when you save the note.`);
    setPanel({ mode: "record", title: e.title, noteId: note.id });
  };

  const saveRecordingNote = (n: { title: string; markdown: string; tags: string[] }, targetId?: string): string => {
    if (targetId && appendToLocalNote(store, userEmail, targetId, n.markdown)) { refreshNotes(); return targetId; }
    const tags = n.tags.includes(MEETING_TAG) ? n.tags : [...n.tags, MEETING_TAG];
    const created = createLocalNote(store, userEmail, { title: n.title, content: n.markdown, tags });
    refreshNotes();
    return created.id;
  };

  // ── upcoming ──────────────────────────────────────────────────────────
  const failedSources = cal?.sources.filter((s) => !s.ok) ?? [];
  const goIntegrations = <Button size="sm" variant="secondary" leadingIcon={<Plug size={13} />} onClick={() => navigate("/integrations")}>Open Integrations</Button>;
  let upcoming: React.ReactNode;
  if (calError) upcoming = <div className="p-4"><Alert tone="danger" title="Could not load your calendar" action={<Button size="sm" onClick={() => void loadCalendar()}>Retry</Button>}>{calError}</Alert></div>;
  else if (!cal) upcoming = rows(3);
  else if (cal.status === "requires_setup") {
    const missing = [...new Set(cal.connectors.flatMap((c) => c.missingEnv))];
    upcoming = (
      <EmptyState icon={<CalendarDays size={18} />} title="Calendars are not set up on this server"
        description={`An administrator needs to configure Google Calendar or Microsoft 365. Missing: ${missing.join(", ")}.`} action={goIntegrations} />
    );
  } else if (cal.status === "not_connected") {
    const names = cal.connectors.filter((c) => c.available).map((c) => c.name).join(" or ");
    upcoming = <EmptyState icon={<CalendarDays size={18} />} title="Connect a calendar" description={`Connect ${names} to see your upcoming meetings here and start notes from them.`} action={goIntegrations} />;
  } else {
    const visible = cal.events.filter((e) => endMs(e) > now);
    upcoming = (
      <>
        {failedSources.length > 0 && (
          <div className="flex flex-col gap-2 p-4 pb-0">
            {failedSources.map((s) => (
              <Alert key={s.connectionId} tone={s.code === "needs_reauth" || s.code === "insufficient_scope" ? "warning" : "danger"} title={`${s.label}${s.account ? ` (${s.account})` : ""} could not be read`} action={goIntegrations}>
                {s.message ?? s.code}
              </Alert>
            ))}
          </div>
        )}
        {visible.length === 0 ? (
          cal.status === "error" ? null : <EmptyState icon={<CalendarDays size={18} />} title={`No meetings in the next ${HOURS} hours`} description={`Checked ${cal.sources.filter((s) => s.ok).map((s) => s.label).join(", ")}.`} />
        ) : (
          <ul className="divide-y divide-line">
            {visible.map((e) => {
              const rel = relative(e, now);
              const people = e.attendees.filter((a) => a.response !== "declined");
              const existing = findNoteForEvent(notes, e.id);
              return (
                <li key={e.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-[13px] font-medium text-fg">{e.title}</span>
                      {rel && <Badge tone={rel.tone}>{rel.text}</Badge>}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-fg-muted">
                      <span>{timeLabel(e, now)}</span>
                      {people.length > 0 && (
                        <span className="inline-flex items-center gap-1" title={people.map((a) => a.name ?? a.email ?? "").join(", ")}>
                          <Users size={12} aria-hidden />
                          {people.slice(0, 3).map((a) => a.name ?? a.email ?? "Guest").join(", ")}{people.length > 3 ? ` +${people.length - 3}` : ""}
                        </span>
                      )}
                      {e.conferenceUrl && (
                        <a href={e.conferenceUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
                          Join <ExternalLink size={11} aria-hidden /><span className="sr-only">(opens in a new tab)</span>
                        </a>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" variant="secondary" onClick={() => startNotes(e)}>{existing ? "Open notes" : "Start notes"}</Button>
                    <Button size="sm" variant="ghost" leadingIcon={<Mic size={13} />} onClick={() => startRecording(e)}>Record</Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </>
    );
  }

  // ── recordings ────────────────────────────────────────────────────────
  let recordings: React.ReactNode;
  if (recError) recordings = <div className="p-4"><Alert tone="danger" title="Could not load recordings" action={<Button size="sm" onClick={() => void loadRecordings()}>Retry</Button>}>{recError}</Alert></div>;
  else if (!recs) recordings = rows(2);
  else if (!recs.length) recordings = <EmptyState icon={<Mic size={18} />} title="No recordings yet" description="Record a meeting from this device. No bot joins the call." action={<Button size="sm" onClick={() => setPanel({ mode: "record" })}>Record meeting</Button>} />;
  else {
    const recent = [...recs].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 20);
    recordings = (
      <ul className="divide-y divide-line">
        {recent.map((m) => (
          <li key={m.id}>
            <button type="button" onClick={() => setPanel({ mode: "view", id: m.id })}
              className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-medium text-fg">{m.title || "Untitled meeting"}</div>
                <div className="text-[12px] text-fg-muted">{new Date(m.createdAt).toLocaleString()} · {fmtDuration(m.durationMs)}</div>
              </div>
              {recordingBadge(m)}
            </button>
          </li>
        ))}
      </ul>
    );
  }

  // ── action items ──────────────────────────────────────────────────────
  const today = new Date(now).toISOString().slice(0, 10);
  const items: React.ReactNode = actionItems.length === 0 ? (
    <EmptyState icon={<CheckSquare size={18} />} title="No open action items" description='Unchecked items under "Action items" in notes tagged #meeting show up here.' />
  ) : (
    <ul className="divide-y divide-line">
      {actionItems.slice(0, 100).map((a: OpenActionItem) => (
        <li key={a.id}>
          <button type="button" onClick={() => openNote({ id: a.noteId, workspaceId: a.workspaceId })}
            className="flex w-full items-start gap-3 px-4 py-2.5 text-left hover:bg-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
            <span className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-sm border border-line-strong" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] text-fg">{a.text}</span>
              <span className="block truncate text-[12px] text-fg-muted">{a.noteTitle}{a.owner ? ` · ${a.owner}` : ""}</span>
            </span>
            {a.due && <Badge tone={a.due < today ? "danger" : a.due === today ? "warning" : "neutral"}>{a.due < today ? `Overdue ${a.due}` : `Due ${a.due}`}</Badge>}
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-3 sm:px-4">
        <IconButton label="Back to workspace" onClick={() => navigate(WORKSPACE_HOME)} className="h-10 w-10 sm:h-8 sm:w-8"><ArrowLeft size={16} /></IconButton>
        <LogoMark size={20} />
        <span className="text-[13px] font-medium text-fg">Meetings</span>
      </header>
      <PageHeader
        title="Meetings"
        description="Upcoming meetings from your calendars, your recordings, and the action items still open."
        actions={<>
          <Button variant="ghost" size="sm" leadingIcon={<RefreshCw size={13} />} onClick={refreshAll}>Refresh</Button>
          <Button size="sm" leadingIcon={<Mic size={13} />} onClick={() => setPanel({ mode: "record" })}>Record meeting</Button>
        </>}
      />
      <div className="flex flex-col gap-4 px-4 py-5 sm:px-6">
        {toast && <Alert tone="info" title="Notes started" action={<Button size="sm" variant="ghost" onClick={() => setToast(null)}>Dismiss</Button>}>{toast}</Alert>}
        <Section title={`Upcoming (next ${HOURS} hours)`} icon={<CalendarDays size={15} />}>{upcoming}</Section>
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="Recent recordings" icon={<Mic size={15} />}>{recordings}</Section>
          <Section title="Open action items" icon={<CheckSquare size={15} />} action={actionItems.length ? <Badge tone="neutral">{actionItems.length}</Badge> : undefined}>{items}</Section>
        </div>
      </div>

      <Sheet open={!!panel} onClose={() => { setPanel(null); void loadRecordings(); }} title={panel?.mode === "view" ? "Meeting" : "Record meeting"} width={560}>
        {panel?.mode === "record" && (
          <MeetingRecorder
            userEmail={userEmail}
            defaultTitle={panel.title}
            api={meetingsApi}
            onCancel={() => setPanel(null)}
            onFinished={(id) => { setPanel({ mode: "view", id, noteId: panel.noteId }); void loadRecordings(); }}
          />
        )}
        {panel?.mode === "view" && (
          <MeetingNoteView
            meetingId={panel.id}
            api={meetingsApi}
            onClose={() => setPanel(null)}
            onDeleted={() => { setPanel(null); void loadRecordings(); }}
            onSaveNote={(n) => saveRecordingNote(n, panel.noteId)}
          />
        )}
      </Sheet>
    </div>
  );
}
