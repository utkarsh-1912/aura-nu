import React, { useEffect, useMemo, useState } from "react";
import {
  FileText, Pin, CheckCircle2, Calendar as CalendarIcon, Plus, Trash2, Share2, Copy, Move, MoreHorizontal,
  Upload, Workflow, Sparkles, RefreshCw, Activity as ActivityIcon, Cloud, CloudOff,
} from "lucide-react";
import { Button, IconButton, Input, Field, Select, Dialog, Menu, Badge, EmptyState, PageHeader, Stat, DataTable, cn } from "../ui";
import type { Column, MenuEntry } from "../ui";
import { Card, InlineEmpty, timeAgo } from "./dashboard/parts";
import { UsageSummary } from "./ai/UsageSummary";
import { useAiUsage } from "./ai/usage";
import { auth } from "../firebase";
import type { Note, Reminder, Activity, Workspace } from "../types";

type SyncState = "idle" | "syncing" | "offline" | "error";

interface DashboardProps {
  notes: Note[];
  setActiveNoteId: (id: string | null) => void;
  onNewNoteWithContent: (title: string, content: string, folder: string, tags: string[]) => void;
  reminders: Reminder[];
  onAddReminder: (text: string, date: string) => void;
  onToggleReminder: (id: string) => void;
  onDeleteReminder: (id: string) => void;
  activities: Activity[];
  theme: "light" | "dark";
  workspaces: Workspace[];
  activeWorkspaceId: string;
  onSelectWorkspace: (id: string) => void;
  onUpdateWorkspace: (updated: Workspace) => void;
  onCopyNote: (noteId: string, targetWorkspaceId: string) => void;
  onMoveNote: (noteId: string, targetWorkspaceId: string) => void;
  onDuplicateNote: (noteId: string) => void;
  onDeleteNote: (noteId: string) => void;
  currentUserEmail?: string;
  /** Signed-in user's display name; falls back to the Firebase profile, then the email. */
  currentUserName?: string;
  /** Live note sync state (useNoteSync().status / .pending). Omitted: the tile shows connectivity only. */
  syncStatus?: SyncState;
  pendingChanges?: number;
  /** Quick actions; each button is hidden when its handler is not provided. */
  onOpenImport?: () => void;
  onStartWorkflow?: () => void;
}

const PERMS: Record<string, string[]> = {
  Owner: ["create", "edit", "delete"],
  Admin: ["create", "edit", "delete"],
  Manager: ["create", "edit", "delete"],
  Editor: ["create", "edit", "delete"],
  Contributor: ["create", "edit"],
};

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  return online;
}

export default function Dashboard({
  notes,
  setActiveNoteId,
  onNewNoteWithContent,
  reminders,
  onAddReminder,
  onToggleReminder,
  onDeleteReminder,
  activities,
  workspaces,
  activeWorkspaceId,
  onCopyNote,
  onMoveNote,
  onDuplicateNote,
  onDeleteNote,
  currentUserEmail,
  currentUserName,
  syncStatus,
  pendingChanges,
  onOpenImport,
  onStartWorkflow,
}: DashboardProps) {
  const [newReminderText, setNewReminderText] = useState("");
  const [actionNote, setActionNote] = useState<Note | null>(null);
  const [actionType, setActionType] = useState<"copy" | "move" | "delete" | null>(null);
  const [targetWorkspaceId, setTargetWorkspaceId] = useState("");
  const online = useOnline();
  const { state: usage, refresh: refreshUsage } = useAiUsage();

  const activeWorkspace = useMemo(
    () => workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0] || null,
    [workspaces, activeWorkspaceId],
  );
  const can = (p: string) => (PERMS[activeWorkspace?.role || ""] || []).includes(p);

  const workspaceNotes = useMemo(
    () => notes.filter((n) => n.workspaceId === activeWorkspaceId && !n.isArchived && !n.isTrashed),
    [notes, activeWorkspaceId],
  );
  const recentNotes = useMemo(
    () => [...workspaceNotes].sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0)).slice(0, 8),
    [workspaceNotes],
  );
  const workspaceReminders = useMemo(() => reminders.filter((r) => r.workspaceId === activeWorkspaceId), [reminders, activeWorkspaceId]);
  const openTasks = useMemo(
    () => workspaceReminders.filter((r) => !r.completed).sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0)),
    [workspaceReminders],
  );
  const recentActivities = useMemo(
    () =>
      activities
        .filter((a) => a.workspaceId === activeWorkspaceId)
        .sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0))
        .slice(0, 6),
    [activities, activeWorkspaceId],
  );
  const pinnedCount = useMemo(() => workspaceNotes.filter((n) => n.isPinned).length, [workspaceNotes]);
  const sharedCount = useMemo(() => workspaceNotes.filter((n) => n.isShared).length, [workspaceNotes]);
  const defaultFolder = recentNotes[0]?.folder || "General";

  const displayName = currentUserName || auth?.currentUser?.displayName || currentUserEmail || "";
  const otherWorkspaces = workspaces.filter((w) => w.id !== activeWorkspaceId);

  const newNote = () => onNewNoteWithContent("Untitled note", "", defaultFolder, []);

  const submitReminder = (e: React.FormEvent) => {
    e.preventDefault();
    const text = newReminderText.trim();
    if (!text) return;
    onAddReminder(text, new Date().toISOString());
    setNewReminderText("");
  };

  const closeAction = () => {
    setActionNote(null);
    setActionType(null);
  };
  const runAction = () => {
    if (!actionNote || !actionType) return;
    if (actionType === "delete") onDeleteNote(actionNote.id);
    else if (targetWorkspaceId) (actionType === "copy" ? onCopyNote : onMoveNote)(actionNote.id, targetWorkspaceId);
    closeAction();
  };
  const openAction = (note: Note, type: "copy" | "move" | "delete") => {
    setActionNote(note);
    setActionType(type);
    setTargetWorkspaceId(otherWorkspaces[0]?.id || "");
  };

  const noteMenu = (note: Note): MenuEntry[] => {
    const items: MenuEntry[] = [];
    if (can("edit")) {
      if (otherWorkspaces.length > 0) {
        items.push(
          { id: "copy", label: "Copy to workspace", icon: <Copy size={13} />, onSelect: () => openAction(note, "copy") },
          { id: "move", label: "Move to workspace", icon: <Move size={13} />, onSelect: () => openAction(note, "move") },
        );
      }
      items.push({ id: "dup", label: "Duplicate", icon: <Plus size={13} />, onSelect: () => onDuplicateNote(note.id) });
    }
    if (can("delete")) {
      if (items.length) items.push("separator");
      items.push({ id: "trash", label: "Move to trash", icon: <Trash2 size={13} />, danger: true, onSelect: () => openAction(note, "delete") });
    }
    return items;
  };

  const noteColumns: Column<Note>[] = [
    {
      key: "title",
      header: "Title",
      render: (n) => (
        <span className="flex min-w-0 items-center gap-2">
          <FileText size={14} className="shrink-0 text-fg-subtle" aria-hidden />
          <span className="truncate font-medium">{n.title || "Untitled"}</span>
          {n.isPinned && <Pin size={11} className="shrink-0 text-fg-subtle" aria-label="Pinned" />}
          {n.isShared && <Share2 size={11} className="shrink-0 text-fg-subtle" aria-label="Shared" />}
        </span>
      ),
      className: "max-w-0 w-full",
    },
    { key: "folder", header: "Folder", render: (n) => <span className="text-fg-muted">{n.folder || "-"}</span>, hideOnMobile: true, className: "whitespace-nowrap" },
    { key: "updated", header: "Updated", render: (n) => <span className="text-fg-muted">{timeAgo(n.updatedAt)}</span>, align: "right", className: "whitespace-nowrap" },
    {
      key: "actions",
      header: "",
      className: "w-10 px-1",
      render: (n) => {
        const menu = noteMenu(n);
        if (!menu.length) return null;
        return (
          <span onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <Menu
              align="end"
              items={menu}
              trigger={({ props }) => (
                <IconButton label={`Actions for ${n.title || "note"}`} size="sm" {...props} className="max-md:!h-10 max-md:!w-10">
                  <MoreHorizontal size={15} />
                </IconButton>
              )}
            />
          </span>
        );
      },
    },
  ];

  const syncLabel = !online
    ? { tone: "warning" as const, text: "Offline", detail: "Edits are saved on this device and will sync when you reconnect." }
    : syncStatus === "syncing"
      ? { tone: "accent" as const, text: "Syncing", detail: "Uploading recent changes." }
      : syncStatus === "error"
        ? { tone: "danger" as const, text: "Sync error", detail: "The last sync attempt failed. Changes are kept locally and will be retried." }
        : syncStatus === "offline"
          ? { tone: "warning" as const, text: "Server unreachable", detail: "Changes are kept locally and will be retried." }
          : syncStatus === "idle"
            ? { tone: "success" as const, text: pendingChanges ? "Pending" : "Up to date", detail: pendingChanges ? "Changes are queued for upload." : "All changes are saved to the server." }
            : { tone: "neutral" as const, text: "Online", detail: "Connected to the network." };

  return (
    <div id="dashboard-view-panel" className="h-full flex-grow overflow-y-auto bg-surface text-fg">
      <PageHeader
        title={activeWorkspace?.name || "Home"}
        description={displayName ? `Signed in as ${displayName}${activeWorkspace?.role ? ` · ${activeWorkspace.role}` : ""}` : undefined}
        actions={
          <>
            {onOpenImport && (
              <Button variant="secondary" leadingIcon={<Upload size={14} />} onClick={onOpenImport} className="max-md:!h-10">
                Import
              </Button>
            )}
            {onStartWorkflow && (
              <Button variant="secondary" leadingIcon={<Workflow size={14} />} onClick={onStartWorkflow} className="max-md:!h-10">
                Start a workflow
              </Button>
            )}
            <Button variant="primary" leadingIcon={<Plus size={14} />} disabled={!can("create")} onClick={newNote} className="max-md:!h-10">
              New note
            </Button>
          </>
        }
      />

      <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 md:px-6">
        <section aria-label="Workspace summary" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Notes" value={workspaceNotes.length.toLocaleString()} />
          <Stat label="Open tasks" value={openTasks.length.toLocaleString()} />
          <Stat label="Pinned" value={pinnedCount.toLocaleString()} />
          <Stat label="Shared" value={sharedCount.toLocaleString()} />
        </section>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
            <section aria-labelledby="dash-recent" className="space-y-2">
              <div className="flex items-center justify-between">
                <h2 id="dash-recent" className="text-[14px] font-semibold text-fg">Recent notes</h2>
                {recentNotes[0] && (
                  <Button size="sm" variant="ghost" onClick={() => setActiveNoteId(recentNotes[0].id)}>
                    Continue last note
                  </Button>
                )}
              </div>
              <DataTable
                caption="Recently updated notes"
                columns={noteColumns}
                rows={recentNotes}
                rowKey={(n) => n.id}
                onRowClick={(n) => setActiveNoteId(n.id)}
                empty={
                  <EmptyState
                    icon={<FileText size={18} />}
                    title="No notes in this workspace"
                    description="Create a note or import existing documents to get started."
                    action={
                      <div className="flex gap-2">
                        <Button variant="primary" size="sm" disabled={!can("create")} onClick={newNote}>New note</Button>
                        {onOpenImport && <Button size="sm" onClick={onOpenImport}>Import</Button>}
                      </div>
                    }
                  />
                }
              />
            </section>

            <Card title="Recent activity" icon={<ActivityIcon size={14} />}>
              {recentActivities.length === 0 ? (
                <InlineEmpty>Edits, shares and AI runs in this workspace appear here.</InlineEmpty>
              ) : (
                <ul className="divide-y divide-line">
                  {recentActivities.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <p className="min-w-0 break-words text-[13px] text-fg">{a.text}</p>
                      <span className="shrink-0 text-[12px] text-fg-subtle">{timeAgo(a.timestamp)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <div className="flex min-w-0 flex-col gap-6">
            <Card title="Open tasks" icon={<CheckCircle2 size={14} />} right={openTasks.length ? `${openTasks.length} open` : undefined}>
              {workspaceReminders.length === 0 ? (
                <InlineEmpty icon={<CalendarIcon size={16} />}>No tasks yet. Add one below.</InlineEmpty>
              ) : (
                <ul className="max-h-72 space-y-0.5 overflow-y-auto">
                  {[...openTasks, ...workspaceReminders.filter((r) => r.completed)].map((rem) => (
                    <li key={rem.id} className="flex items-center justify-between gap-2 rounded-md px-1 hover:bg-hover">
                      <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 max-md:min-h-10">
                        <input
                          type="checkbox"
                          checked={rem.completed}
                          onChange={() => onToggleReminder(rem.id)}
                          className="h-4 w-4 shrink-0 rounded border-line-strong accent-[var(--c-accent)]"
                        />
                        <span className={cn("break-words text-[13px]", rem.completed ? "text-fg-subtle line-through" : "text-fg")}>{rem.text}</span>
                      </label>
                      <IconButton label={`Delete task ${rem.text}`} size="sm" onClick={() => onDeleteReminder(rem.id)} className="max-md:!h-10 max-md:!w-10 hover:!text-danger">
                        <Trash2 size={13} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
              <form onSubmit={submitReminder} className="mt-3 flex gap-2 border-t border-line pt-3">
                <div className="flex-1">
                  <Input aria-label="New task" placeholder="Add a task" value={newReminderText} onChange={(e) => setNewReminderText(e.target.value)} />
                </div>
                <IconButton type="submit" label="Add task" variant="primary" disabled={!newReminderText.trim()} className="max-md:!h-10 max-md:!w-10">
                  <Plus size={14} />
                </IconButton>
              </form>
            </Card>

            <Card
              title="AI usage"
              icon={<Sparkles size={14} />}
              right={
                <IconButton label="Refresh AI usage" size="sm" onClick={refreshUsage}>
                  <RefreshCw size={13} />
                </IconButton>
              }
            >
              <UsageSummary state={usage} onRetry={refreshUsage} />
            </Card>

            <Card title="Sync" icon={online ? <Cloud size={14} /> : <CloudOff size={14} />} right={<Badge tone={syncLabel.tone}>{syncLabel.text}</Badge>}>
              <p className="text-[13px] text-fg-muted">{syncLabel.detail}</p>
              {typeof pendingChanges === "number" && pendingChanges > 0 && (
                <p className="mt-1 text-[12px] text-fg-subtle tabular-nums">{pendingChanges.toLocaleString()} change{pendingChanges === 1 ? "" : "s"} waiting to upload</p>
              )}
            </Card>
          </div>
        </div>
      </div>

      <Dialog
        open={!!(actionNote && actionType)}
        onClose={closeAction}
        size="sm"
        title={actionType === "delete" ? "Move note to trash?" : actionType === "move" ? "Move note to another workspace?" : "Copy note to another workspace?"}
        description={actionNote ? `"${actionNote.title || "Untitled"}"` : undefined}
        footer={
          <>
            <Button variant="ghost" onClick={closeAction}>Cancel</Button>
            <Button variant={actionType === "delete" ? "danger" : "primary"} onClick={runAction} disabled={actionType !== "delete" && !targetWorkspaceId}>
              {actionType === "delete" ? "Move to trash" : actionType === "move" ? "Move note" : "Copy note"}
            </Button>
          </>
        }
      >
        {actionType === "delete" ? (
          <p className="text-[13px] text-fg-muted">You can restore it from Trash.</p>
        ) : (
          <Field label="Destination workspace">
            {(p) => (
              <Select {...p} value={targetWorkspaceId} onChange={(e) => setTargetWorkspaceId(e.target.value)}>
                {otherWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>{w.name}</option>
                ))}
              </Select>
            )}
          </Field>
        )}
      </Dialog>
    </div>
  );
}
