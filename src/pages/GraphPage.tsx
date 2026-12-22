/**
 * /graph: the note graph for the active workspace. Notes come from this device's local note store (the same
 * `aura-notes-backup-<email>` copy the workspace keeps in sync), so the page works offline and never invents data.
 * Query params: ?ws=<workspaceId> (defaults to the last active workspace), ?note=<id> opens the local graph around it.
 * Route mount: docs/handoff/local-models-graph.md.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { IconButton, PageHeader, Skeleton } from "../ui";
import { useAuth } from "../features/auth/AuthProvider";
import GraphView from "../features/graph/GraphView";
import { readLocalNotes } from "../features/graph/localNotes";

export default function GraphPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const email = user?.email ?? "";
  const params = new URLSearchParams(location.search);
  const [data, setData] = useState<ReturnType<typeof readLocalNotes> | null>(null);

  useEffect(() => {
    let storage: Storage | null = null;
    try { storage = window.localStorage; } catch { storage = null; }
    setData(readLocalNotes(email, storage));
  }, [email]);

  const wsId = params.get("ws") || data?.activeWorkspaceId || data?.notes[0]?.workspaceId || "";
  const notes = useMemo(() => (data?.notes ?? []).filter((n) => !wsId || n.workspaceId === wsId), [data, wsId]);
  const centerParam = params.get("note");
  const initialCenter = centerParam && notes.some((n) => n.id === centerParam) ? centerParam : null;
  const back = wsId ? `/w/${wsId}/dashboard` : "/app";

  return (
    <div className="flex h-dvh flex-col bg-surface text-fg">
      <PageHeader
        title="Graph"
        description="Notes and the [[links]] between them. Click a note to open it."
        breadcrumbs={<IconButton label="Back to workspace" size="sm" onClick={() => navigate(back)}><ArrowLeft size={14} /></IconButton>}
      />
      <main className="min-h-0 flex-1">
        {data === null ? (
          <div className="space-y-2 p-6" aria-busy="true"><Skeleton className="h-4 w-1/3" /><Skeleton className="h-64 w-full" /></div>
        ) : (
          <GraphView key={wsId} notes={notes} initialCenterId={initialCenter} onOpenNote={(id) => navigate(`/w/${wsId || notes.find((n) => n.id === id)?.workspaceId || "ws-aura-core"}/note/${id}`)} />
        )}
      </main>
    </div>
  );
}
