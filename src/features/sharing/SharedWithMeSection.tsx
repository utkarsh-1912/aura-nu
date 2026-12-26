/**
 * Sidebar "Shared with me" section (navigation surface: nav tokens only, so Aura modes apply).
 * Lists GET /api/v2/shares/with-me and opens a note in SharedNoteView (read-only or live per role).
 * Also redeems a share link opened as `#share=<token>` (see api.ts#shareLinkUrl) once signed in.
 * Refreshes on focus and on the `aura-shares-changed` window event.
 */
import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { FileText, RotateCw, Users } from "lucide-react";
import { NAV_ROW, RailButton, SectionLabel } from "../sidebar/parts";
import { ShareApiError, sharesApi, type SharedItem } from "./api";

const SharedNoteView = lazy(() => import("./SharedNoteView"));

export const SHARES_CHANGED_EVENT = "aura-shares-changed";

/** Reads a share token from a URL hash like `#share=<token>`. Pure. */
export function readShareToken(hash: string): string | null {
  const m = /(?:^#|&)share=([^&]+)/.exec(hash || "");
  if (!m) return null;
  try {
    const t = decodeURIComponent(m[1]);
    return /^[A-Za-z0-9._~+/=-]{8,2048}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}

type Load = { s: "loading" } | { s: "ready"; items: SharedItem[] } | { s: "error"; message: string };

const ROW = NAV_ROW;

export default function SharedWithMeSection({ collapsed = false }: { collapsed?: boolean }) {
  const [load, setLoad] = useState<Load>({ s: "loading" });
  const [open, setOpen] = useState(true);
  const [active, setActive] = useState<SharedItem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const r = await sharesApi.sharedWithMe();
      setLoad({ s: "ready", items: r.items ?? [] });
    } catch (e) {
      // Not signed in yet / offline: keep the last good list if we have one.
      setLoad((l) => (l.s === "ready" ? l : { s: "error", message: e instanceof ShareApiError && e.status === 401 ? "Sign in to see shared notes." : "Could not load shared notes." }));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onChange = () => void refresh();
    const onVisible = () => { if (document.visibilityState === "visible") void refresh(); };
    window.addEventListener(SHARES_CHANGED_EVENT, onChange);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(SHARES_CHANGED_EVENT, onChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Share-link redemption.
  useEffect(() => {
    const token = readShareToken(window.location.hash);
    if (!token) return;
    history.replaceState(null, "", window.location.pathname + window.location.search); // never keep the token in the URL
    void sharesApi.redeemLink(token).then(
      async (r) => {
        setNotice(`You now have ${r.role} access to a note from ${r.ownerEmail}.`);
        const list = await sharesApi.sharedWithMe().catch(() => null);
        if (list) {
          setLoad({ s: "ready", items: list.items });
          const hit = list.items.find((i) => i.roomId === r.roomId);
          if (hit) setActive(hit);
        }
      },
      (e) => setNotice(e instanceof Error ? e.message : "This share link could not be used."),
    );
  }, []);

  const items = load.s === "ready" ? load.items : [];
  // Hidden entirely in the collapsed rail when there is nothing shared.
  if (collapsed) {
    if (!items.length) return null;
    return (
      <div className="flex flex-col items-center gap-1">
        <RailButton label={`Shared with me (${items.length})`} onClick={() => setActive(items[0])}>
          <Users size={16} aria-hidden />
        </RailButton>
        {active && (
          <Suspense fallback={null}>
            <SharedNoteView item={active} open={!!active} onClose={() => setActive(null)} onLeft={() => void refresh()} />
          </Suspense>
        )}
      </div>
    );
  }

  return (
    <div id="shared-with-me-section" className="mt-2.5">
      <SectionLabel label="Shared with me" open={open} onToggle={() => setOpen(!open)} count={load.s === "ready" ? items.length : undefined} />
      {open && (
        <div className="flex flex-col gap-px">
          {notice && (
            <p role="status" className="px-2.5 py-1 text-[13px] text-nav-fg">
              {notice}{" "}
              <button type="button" onClick={() => setNotice(null)} className="text-nav-muted underline outline-none hover:text-nav-fg focus-visible:outline-2 focus-visible:outline-accent">Dismiss</button>
            </p>
          )}
          {load.s === "loading" && (
            <div className="space-y-1.5 px-2.5 py-1.5" aria-busy="true" aria-label="Loading shared notes">
              <div className="h-3 w-3/4 animate-pulse rounded bg-nav-hover" />
              <div className="h-3 w-1/2 animate-pulse rounded bg-nav-hover" />
            </div>
          )}
          {load.s === "error" && (
            <div className="flex items-center gap-2 px-2.5 py-1 text-[13px] text-nav-muted">
              <span className="min-w-0 flex-1">{load.message}</span>
              <button type="button" aria-label="Retry loading shared notes" onClick={() => { setLoad({ s: "loading" }); void refresh(); }}
                className="flex h-6 w-6 items-center justify-center rounded text-nav-muted outline-none hover:bg-nav-hover hover:text-nav-fg focus-visible:outline-2 focus-visible:outline-accent">
                <RotateCw size={12} aria-hidden />
              </button>
            </div>
          )}
          {load.s === "ready" && items.length === 0 && (
            <p className="px-2.5 py-1 text-[13px] text-nav-muted">Notes others share with you appear here.</p>
          )}
          {items.map((it) => {
            const selected = active?.key === it.key;
            return (
              <button key={it.key} type="button" onClick={() => setActive(it)} aria-current={selected ? "true" : undefined}
                title={`${it.title?.trim() || "Untitled note"} - ${it.ownerEmail} (${it.role})`}
                className={`${ROW} ${selected ? "bg-nav-selected text-nav-selected-fg" : "text-nav-fg hover:bg-nav-hover"}`}>
                <FileText size={16} className={`shrink-0 ${selected ? "" : "text-nav-muted"}`} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{it.title?.trim() || "Untitled note"}</span>
                <span className="shrink-0 text-[12px] text-nav-muted">{it.role === "Editor" ? "Edit" : it.role === "Commenter" ? "Comment" : "View"}</span>
              </button>
            );
          })}
        </div>
      )}
      {active && (
        <Suspense fallback={null}>
          <SharedNoteView item={active} open={!!active} onClose={() => setActive(null)} onLeft={() => void refresh()} />
        </Suspense>
      )}
    </div>
  );
}
