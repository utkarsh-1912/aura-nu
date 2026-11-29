/**
 * Opens a note someone shared with the caller. Content comes from GET /api/v2/shares/note/:key/content
 * (authorised by the grant store). Viewers and Commenters get a read-only rendering; Editors with the
 * `aura-flag-live-collab` flag edit live in the collab room (never through the caller's own sync store).
 */
import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Badge, Button, Sheet, Skeleton } from "../../ui";
import { markdownToHtml } from "../../core/markdown";
import { useFlag } from "../flags";
import { ShareApiError, roleCanEdit, sharesApi, type SharedItem, type SharedNoteContent } from "./api";
import { FLAG_LIVE_COLLAB, useNoteCollab, type CollabStatus } from "./collab";
import "../editor/editor.css";
import "./sharing.css";

const LiveSharedEditor = lazy(() => import("./LiveSharedEditor"));

const STATUS_LABEL: Record<CollabStatus, string> = {
  off: "Read only",
  connecting: "Connecting",
  live: "Live",
  offline: "Offline, reconnecting",
  denied: "Live editing unavailable",
};

export interface SharedNoteViewProps {
  item: SharedItem | null;
  open: boolean;
  onClose: () => void;
  /** Called after the caller left the share (the list should refresh). */
  onLeft?: () => void;
}

type Load = { s: "loading" } | { s: "ready"; data: SharedNoteContent } | { s: "error"; status: number; message: string };

export default function SharedNoteView({ item, open, onClose, onLeft }: SharedNoteViewProps) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [liveFlag] = useFlag(FLAG_LIVE_COLLAB);
  const [me, setMe] = useState<{ email: string; name: string | null } | null>(null);
  const [leaving, setLeaving] = useState<"idle" | "confirm" | "busy">("idle");
  const [leaveError, setLeaveError] = useState<string | null>(null);

  const fetchContent = useCallback(async () => {
    if (!item) return;
    setLoad({ s: "loading" });
    try {
      setLoad({ s: "ready", data: await sharesApi.sharedContent(item.key) });
    } catch (e) {
      setLoad({ s: "error", status: e instanceof ShareApiError ? e.status : 0, message: e instanceof Error ? e.message : "Could not open this note." });
    }
  }, [item]);

  useEffect(() => {
    if (!open || !item) return;
    setLeaving("idle");
    setLeaveError(null);
    void fetchContent();
  }, [open, item, fetchContent]);

  useEffect(() => {
    let alive = true;
    void import("../../firebase").then(({ auth }) => {
      const u = auth?.currentUser;
      if (alive && u) setMe({ email: u.email ?? u.uid, name: u.displayName });
    });
    return () => { alive = false; };
  }, []);

  const role = load.s === "ready" ? load.data.role : item?.role ?? null;
  const canEdit = roleCanEdit(role);
  const live = open && !!item && load.s === "ready" && canEdit && liveFlag;
  const collab = useNoteCollab(item?.key ?? "", { enabled: live, roomId: item?.roomId ?? null });

  const html = useMemo(() => (load.s === "ready" ? markdownToHtml(load.data.note.content) : ""), [load]);
  const title = (load.s === "ready" ? load.data.note.title : item?.title)?.trim() || "Untitled note";

  const leave = async () => {
    if (!item?.sharedVia) return;
    setLeaving("busy");
    setLeaveError(null);
    try {
      await sharesApi.leave(item.sharedVia);
      onLeft?.();
      onClose();
    } catch (e) {
      setLeaving("confirm");
      setLeaveError(e instanceof Error ? e.message : "Could not leave this note.");
    }
  };

  const status: CollabStatus = live ? collab.status : "off";
  const showLiveEditor = live && collab.ydoc && collab.provider && me && status !== "denied";

  return (
    <Sheet open={open} onClose={onClose} title={title} width={760}
      footer={
        item?.sharedVia ? (
          leaving === "idle" ? (
            <Button variant="ghost" onClick={() => setLeaving("confirm")}>
              {item.sharedVia.type === "folder" ? `Leave folder${item.sharedVia.name ? ` "${item.sharedVia.name}"` : ""}` : "Leave note"}
            </Button>
          ) : (
            <>
              <span className="mr-auto text-[13px] text-fg">Remove your access? Only the owner can share it again.</span>
              <Button variant="ghost" onClick={() => setLeaving("idle")}>Cancel</Button>
              <Button variant="danger" loading={leaving === "busy"} onClick={() => void leave()}>Leave</Button>
            </>
          )
        ) : undefined
      }>
      {item && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-muted">
            <span>Shared by <span className="text-fg">{item.ownerEmail}</span></span>
            <Badge tone={canEdit ? "accent" : "neutral"}>{role ?? item.role}</Badge>
            {canEdit && liveFlag && <Badge tone={status === "live" ? "success" : status === "denied" ? "danger" : "neutral"}>{STATUS_LABEL[status]}</Badge>}
            {load.s === "ready" && load.data.note.updatedAt && (
              <span>Updated {new Date(load.data.note.updatedAt).toLocaleString()}</span>
            )}
          </div>

          {leaveError && <Alert tone="danger" title="Could not leave">{leaveError}</Alert>}

          {load.s === "loading" && (
            <div className="space-y-2" aria-busy="true" aria-label="Loading note">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-5/6" />
            </div>
          )}

          {load.s === "error" && (
            <Alert tone={load.status === 404 ? "warning" : "danger"} title={load.status === 404 ? "This note is no longer available" : "Could not open this note"}
              action={load.status !== 404 ? <Button size="sm" variant="secondary" onClick={() => void fetchContent()}>Retry</Button> : undefined}>
              {load.status === 404 ? "The owner may have deleted it or removed your access." : load.message}
            </Alert>
          )}

          {load.s === "ready" && canEdit && !liveFlag && (
            <Alert title="You can edit this note">Turn on live collaboration (aura-flag-live-collab) to edit it together with the owner. Showing a read-only copy.</Alert>
          )}
          {load.s === "ready" && live && status === "denied" && (
            <Alert tone="warning" title="Live editing is unavailable">The collaboration server refused the connection or is not running. Showing a read-only copy.</Alert>
          )}

          {load.s === "ready" && (
            showLiveEditor ? (
              <Suspense fallback={<Skeleton className="h-40 w-full" />}>
                <LiveSharedEditor ydoc={collab.ydoc!} provider={collab.provider!} initialMarkdown={load.data.note.content} editable user={me!} />
              </Suspense>
            ) : html.trim() ? (
              // markdownToHtml output is sanitised (allow-list) before it reaches the DOM.
              <div className="aura-note-editor aura-shared-readonly" data-readonly="true" dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <p className="text-[13px] text-fg-muted">This note is empty.</p>
            )
          )}
        </div>
      )}
    </Sheet>
  );
}
