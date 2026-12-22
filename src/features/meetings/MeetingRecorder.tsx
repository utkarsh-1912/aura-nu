/**
 * MeetingRecorder: bot-free meeting capture. Consent first, visible recording indicator, pause/resume/stop, optional
 * tab/system audio, optional live captions, offline-safe chunk queue, server transcription.
 *
 * Browser capture (getUserMedia, getDisplayMedia, MediaRecorder, SpeechRecognition, IndexedDB) is
 * UNTESTED-IN-BROWSER; the state machines behind it are unit-tested in tests/meetings.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Mic, Pause, Play, Square } from "lucide-react";
import { Alert, Badge, Button, Checkbox, Field, Input, Skeleton, Switch, cn } from "../../ui";
import { MeetingsApiError, meetingsApi as defaultApi, newMeetingId, type MeetingsApi } from "./api";
import { CaptureError, MeetingCapture, captureSupport } from "./capture";
import { LiveCaptions, type CaptionLine } from "./captions";
import { createChunkQueue } from "./chunkStore";
import { PendingCreates } from "./pendingCreates";
import { MeetingUploader, type UploaderStatus } from "./uploader";
import type { SttStatusView } from "./types";

export interface MeetingRecorderProps {
  /** Signed-in user's email: scopes the on-device audio queue and pending creates. */
  userEmail: string;
  defaultTitle?: string;
  /** After Stop, once uploads finished or were queued for later. */
  onFinished?: (meetingId: string) => void;
  onCancel?: () => void;
  /** Tests / embedding. */
  api?: MeetingsApi;
  className?: string;
}

type Phase = "setup" | "starting" | "recording" | "paused" | "finishing" | "finished";

const fmt = (ms: number) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return (h ? `${h}:` : "") + `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

function sttAlert(st: SttStatusView | null, error: string | null) {
  if (error) {
    return <Alert tone="info" title="Cannot reach the server">You can still record. Audio stays on this device and uploads when you reconnect.</Alert>;
  }
  if (!st) return <Skeleton className="h-14 w-full" />;
  if (!st.configured) {
    return (
      <Alert tone="warning" title="Transcription is not configured">
        This server has no speech-to-text provider. You can record; audio is stored until an administrator configures one, or until you delete it.
      </Alert>
    );
  }
  if (!st.allowed) {
    return (
      <Alert tone="warning" title="Transcription blocked by your AI policy">
        Your workspace policy ({st.policy}) does not allow the configured provider. Audio is stored but will not be transcribed.
      </Alert>
    );
  }
  const loc = st.providers.find((p) => st.policy === "cloud-allowed" || p.locality !== "cloud")?.locality;
  return (
    <Alert tone="info" title="Ready to transcribe">
      Audio is sent to your workspace's {loc === "cloud" ? "cloud" : loc === "local" ? "local" : "self-hosted"} transcription provider and deleted after transcription.
    </Alert>
  );
}

export function MeetingRecorder({ userEmail, defaultTitle, onFinished, onCancel, api = defaultApi, className }: MeetingRecorderProps) {
  const [phase, setPhase] = useState<Phase>("setup");
  const [title, setTitle] = useState(defaultTitle ?? "");
  const [consent, setConsent] = useState(false);
  const [systemAudio, setSystemAudio] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const [keepAudio, setKeepAudio] = useState(false);
  const [stt, setStt] = useState<SttStatusView | null>(null);
  const [sttError, setSttError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [sources, setSources] = useState<string[]>([]);
  const [lines, setLines] = useState<CaptionLine[]>([]);
  const [interim, setInterim] = useState("");
  const [upload, setUpload] = useState<UploaderStatus | null>(null);
  const [meetingId, setMeetingId] = useState<string | null>(null);
  const [captionsActive, setCaptionsActive] = useState(false);

  const support = useMemo(() => captureSupport(), []);
  const captionsSupported = useMemo(() => LiveCaptions.supported(), []);
  const captionsAllowed = stt?.policy === "cloud-allowed";

  const queueRef = useRef(createChunkQueue(userEmail));
  const pending = useMemo(() => new PendingCreates(userEmail), [userEmail]);
  const uploaderRef = useRef<MeetingUploader | null>(null);
  const captureRef = useRef<MeetingCapture | null>(null);
  const captionsRef = useRef<LiveCaptions | null>(null);

  // Uploader lives as long as the component; it also uploads chunks left over from an earlier session or crash.
  useEffect(() => {
    const u = new MeetingUploader({ queue: queueRef.current.queue, api, onStatus: setUpload, ensureMeeting: pending.ensureWith(api) });
    uploaderRef.current = u;
    void u.drain();
    return () => {
      u.dispose();
      uploaderRef.current = null;
    };
  }, [api, pending]);

  useEffect(() => {
    let live = true;
    api.sttStatus().then((s) => live && setStt(s), (e) => live && setSttError(e instanceof Error ? e.message : "unavailable"));
    return () => {
      live = false;
    };
  }, [api]);

  // Elapsed clock + leave-page guard while recording.
  useEffect(() => {
    if (phase !== "recording" && phase !== "paused") return;
    const t = setInterval(() => setElapsed(captureRef.current?.elapsedMs ?? 0), 500);
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => {
      clearInterval(t);
      window.removeEventListener("beforeunload", guard);
    };
  }, [phase]);

  // Stop everything if the component unmounts mid-recording (chunks recorded so far are kept).
  useEffect(() => () => {
    captionsRef.current?.stop();
    void captureRef.current?.stop();
  }, []);

  const start = useCallback(async () => {
    if (!consent) return;
    setError(null);
    setNotice(null);
    setPhase("starting");
    const id = newMeetingId();
    const input = { id, title: title.trim() || undefined, systemAudio, keepAudio };
    try {
      await api.create(input);
    } catch (e) {
      if (e instanceof MeetingsApiError && e.status === 0) {
        pending.add(input); // offline: create on reconnect, before the first upload
        setNotice("Offline. Recording is saved on this device and uploads when you reconnect.");
      } else {
        setError(e instanceof Error ? e.message : "Could not start the meeting.");
        setPhase("setup");
        return;
      }
    }
    const cap = new MeetingCapture({
      systemAudio,
      onChunk: (c) => uploaderRef.current?.enqueue({ ...c, meetingId: id }) ?? queueRef.current.queue.put({
        ...c, meetingId: id, key: `${id}:${String(c.seq).padStart(5, "0")}`, attempts: 0, rejected: null, createdAt: Date.now(),
      }),
      onState: (s) => {
        if (s === "recording") setPhase("recording");
        if (s === "paused") setPhase("paused");
        setSources(captureRef.current?.activeSources ?? []);
      },
      onSourceEnded: (s) => {
        setSources(captureRef.current?.activeSources ?? []);
        if (s === "system") setNotice("Tab or system audio sharing ended. The microphone is still recording.");
        else void finish();
      },
      onError: (e) => setError(e.message),
    });
    captureRef.current = cap;
    try {
      await cap.start();
    } catch (e) {
      captureRef.current = null;
      setError(e instanceof CaptureError ? e.message : "Recording could not start.");
      setPhase("setup");
      void api.remove(id).catch(() => pending.clear(id)); // nothing was recorded: do not leave an empty meeting behind
      return;
    }
    setMeetingId(id);
    setSources(cap.activeSources);
    if (captionsOn && captionsSupported && captionsAllowed) {
      const cc = new LiveCaptions({
        clock: () => captureRef.current?.elapsedMs ?? 0,
        onUpdate: (l, i) => {
          setLines(l);
          setInterim(i);
        },
        onError: (m) => setNotice(m),
      });
      captionsRef.current = cc;
      cc.start();
      setCaptionsActive(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, consent, title, systemAudio, keepAudio, captionsOn, captionsSupported, captionsAllowed, pending]);

  const togglePause = () => {
    const cap = captureRef.current;
    if (!cap) return;
    if (cap.state === "recording") {
      cap.pause();
      captionsRef.current?.pause();
    } else if (cap.state === "paused") {
      cap.resume();
      captionsRef.current?.resume();
    }
    setElapsed(cap.elapsedMs);
  };

  const meetingIdRef = useRef<string | null>(null);
  meetingIdRef.current = meetingId;
  const finishing = useRef(false);
  const finish = useCallback(async () => {
    const cap = captureRef.current;
    if (!cap || finishing.current) return;
    finishing.current = true;
    setPhase("finishing");
    captionsRef.current?.stop();
    await cap.stop();
    const id = meetingIdRef.current;
    const duration = cap.elapsedMs;
    setElapsed(duration);
    if (id) await api.update(id, { status: "ended", durationMs: Math.round(duration) }).catch(() => undefined);
    await uploaderRef.current?.flush();
    setPhase("finished");
    finishing.current = false;
  }, [api]);

  const recording = phase === "recording" || phase === "paused";

  if (phase === "setup" || phase === "starting") {
    return (
      <section className={cn("space-y-4 rounded-lg border border-line bg-panel p-4", className)} aria-labelledby="meeting-rec-title">
        <div>
          <h2 id="meeting-rec-title" className="text-[16px] font-semibold text-fg">Record a meeting</h2>
          <p className="mt-0.5 text-[13px] text-fg-muted">No bot joins the call. Aura records audio on this device and transcribes it on the server.</p>
        </div>
        {!support.mic && <Alert tone="danger" title="Recording is not supported">This browser cannot record audio. Try a current version of Chrome, Edge, Firefox or Safari.</Alert>}
        {sttAlert(stt, sttError)}
        {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
        <Field label="Title">
          {(f) => <Input {...f} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Meeting title" maxLength={200} />}
        </Field>
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[13px] font-medium text-fg">Include tab or system audio</p>
              <p className="text-[12px] text-fg-muted">
                {support.systemAudio
                  ? "Your browser asks what to share. Pick the meeting tab and turn on tab audio."
                  : "Not available in this browser. Only the microphone is recorded."}
              </p>
            </div>
            <Switch checked={systemAudio && support.systemAudio} onChange={setSystemAudio} label="Include tab or system audio" disabled={!support.systemAudio} />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[13px] font-medium text-fg">Live captions</p>
              <p className="text-[12px] text-fg-muted">
                {!captionsSupported
                  ? "Not available in this browser."
                  : !captionsAllowed
                    ? "Off: your workspace AI policy keeps audio away from third-party cloud services."
                    : "Produced by your browser's speech service, which may send audio to the browser vendor. The saved transcript does not use them."}
              </p>
            </div>
            <Switch checked={captionsOn && captionsSupported && captionsAllowed} onChange={setCaptionsOn} label="Live captions" disabled={!captionsSupported || !captionsAllowed} />
          </div>
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-[13px] font-medium text-fg">Keep audio after transcription</p>
              <p className="text-[12px] text-fg-muted">Off by default: audio is deleted from the server once it is transcribed.</p>
            </div>
            <Switch checked={keepAudio} onChange={setKeepAudio} label="Keep audio after transcription" />
          </div>
        </div>
        <div className="rounded-md border border-line bg-sidebar p-3">
          <Checkbox
            checked={consent}
            onChange={setConsent}
            label="Everyone in this meeting knows it is being recorded and transcribed, and agrees."
          />
          <p className="mt-1.5 pl-6 text-[12px] text-fg-muted">Recording laws differ by country and state; some require consent from every participant.</p>
        </div>
        <div className="flex justify-end gap-2">
          {onCancel && <Button variant="ghost" onClick={onCancel}>Cancel</Button>}
          <Button variant="primary" leadingIcon={<Mic size={14} />} disabled={!consent || !support.mic} loading={phase === "starting"} onClick={() => void start()}>
            Start recording
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section className={cn("space-y-3 rounded-lg border border-line bg-panel p-4", className)} aria-label="Meeting recording">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5" role="status" aria-live="polite">
          {recording && (
            <span
              aria-hidden
              className={cn("h-2.5 w-2.5 rounded-full", phase === "recording" ? "bg-danger motion-safe:animate-pulse" : "bg-warning")}
            />
          )}
          <span className="text-[14px] font-medium text-fg">
            {phase === "recording" ? "Recording" : phase === "paused" ? "Paused" : phase === "finishing" ? "Finishing" : "Recording saved"}
          </span>
          <span className="font-mono text-[13px] tabular-nums text-fg-muted">{fmt(elapsed)}</span>
          {sources.includes("mic") && recording && <Badge>Microphone</Badge>}
          {sources.includes("system") && recording && <Badge>Tab audio</Badge>}
        </div>
        {recording && (
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" leadingIcon={phase === "paused" ? <Play size={14} /> : <Pause size={14} />} onClick={togglePause}>
              {phase === "paused" ? "Resume" : "Pause"}
            </Button>
            <Button variant="danger" size="sm" leadingIcon={<Square size={12} />} onClick={() => void finish()}>
              Stop
            </Button>
          </div>
        )}
      </div>

      {notice && <Alert tone="info" title={notice} />}
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}

      {captionsActive && (
        <div className="max-h-48 overflow-y-auto rounded-md border border-line bg-surface p-3 text-[13px]" aria-label="Live captions" aria-live="off">
          {lines.length === 0 && !interim && <p className="text-fg-subtle">Captions appear here as people speak.</p>}
          {lines.slice(-30).map((l, i) => (
            <p key={i} className="text-fg"><span className="mr-2 font-mono text-[11px] text-fg-subtle">{fmt(l.atMs)}</span>{l.text}</p>
          ))}
          {interim && <p className="text-fg-muted">{interim}</p>}
        </div>
      )}

      <UploadLine status={upload} durable={queueRef.current.durable} />

      {phase === "finished" && meetingId && (
        <div className="flex justify-end gap-2">
          {onCancel && <Button variant="ghost" onClick={onCancel}>Close</Button>}
          {onFinished && <Button variant="primary" onClick={() => onFinished(meetingId)}>Open meeting</Button>}
        </div>
      )}
    </section>
  );
}

function UploadLine({ status, durable }: { status: UploaderStatus | null; durable: boolean }) {
  if (!status) return null;
  const parts: string[] = [];
  if (status.queued) parts.push(`${status.queued} audio chunk${status.queued === 1 ? "" : "s"} waiting to upload${durable ? " (saved on this device)" : ""}`);
  if (status.uploading) parts.push("Uploading");
  if (status.transcription === "running") parts.push("Transcribing");
  if (status.transcription === "done" && !status.queued) parts.push("All audio transcribed");
  return (
    <div className="space-y-2">
      {parts.length > 0 && <p className="text-[12px] text-fg-muted">{parts.join(" · ")}</p>}
      {status.rejected > 0 && (
        <p className="text-[12px] text-danger">{status.rejected} chunk{status.rejected === 1 ? " was" : "s were"} rejected by the server and will not be transcribed.</p>
      )}
      {status.message && (status.offline || ["unavailable", "blocked", "quota", "failed"].includes(status.transcription)) && (
        <Alert tone={status.offline ? "info" : "warning"} title={status.offline ? "Waiting for connection" : "Transcription paused"}>
          {status.message}
        </Alert>
      )}
      {!durable && status.queued > 0 && (
        <p className="text-[12px] text-warning">This browser has no on-device storage; unsent audio is lost if you close the page.</p>
      )}
    </div>
  );
}
