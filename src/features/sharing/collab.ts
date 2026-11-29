/**
 * Live co-editing for the TipTap editor (flag `aura-flag-live-collab`).
 *
 * Schema: the note body is the Y.XmlFragment "prosemirror" (src/collab/fragment.ts) bound by
 * @tiptap/extension-collaboration. The server exports it back to Markdown and writes it to the owner's
 * note (server/collab/writeback.ts), so the note stays the source of truth for sync, search and offline.
 *
 * Wiring (editor):
 *   const live = readFlag(FLAG_LIVE_COLLAB);
 *   const { ydoc, provider, status } = useNoteCollab(note.id, { enabled: live });
 *   extensions: [...base (StarterKit with `undoRedo: false`), ...getCollabExtensions(ydoc, provider, user)]
 *   Do NOT pass `content` / call setContent while collaborating; after the first sync call
 *   seedFromMarkdown(ydoc, note.content, baseExtensions) once (no-op if the room already has content).
 */
import { useEffect, useState } from "react";
import type * as Y from "yjs";
import type { Extension, Extensions, JSONContent } from "@tiptap/core";
import { generateJSON, getSchema } from "@tiptap/core";
import type { Schema } from "@tiptap/pm/model";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { FRAGMENT_KEY } from "../../collab/fragment";
import { seedOnce } from "../../collab/markdown";
import type { CollabStatus as ProviderStatus, NoteCollab } from "../../collab/provider";
import { markdownToHtml } from "../../core/markdown";
import { ShareApiError, sharesApi } from "./api";

export const FLAG_LIVE_COLLAB = "aura-flag-live-collab";

export type CollabStatus = "off" | "connecting" | "live" | "offline" | "denied";
/** The provider handed to CollaborationCaret (it only needs `.awareness`). */
export type CollabProvider = NoteCollab;

export interface NoteCollabState {
  ydoc: Y.Doc | null;
  provider: CollabProvider | null;
  status: CollabStatus;
  roomId: string | null;
}

const OFF: NoteCollabState = { ydoc: null, provider: null, status: "off", roomId: null };

/** Provider status -> hook status. Pure. */
export function mapStatus(s: ProviderStatus): CollabStatus {
  switch (s) {
    case "connected": return "live";
    case "connecting": return "connecting";
    case "offline": return "offline";
    case "denied": return "denied";
    default: return "off";
  }
}

/** Status to show when the room id could not be resolved. 404 = note not synced yet (retry later). Pure. */
export function statusForRoomError(e: unknown): CollabStatus {
  const s = e instanceof ShareApiError ? e.status : 0;
  return s === 401 || s === 403 ? "denied" : "offline";
}

/**
 * WebSocket base URL of the collab host. `VITE_COLLAB_URL` (e.g. wss://collab.example.com/collab) wins;
 * otherwise the same origin (the long-lived Node server attaches /collab). Pure.
 */
export function collabServerUrl(envUrl: string | undefined, loc: { protocol: string; host: string } | null): string | null {
  const v = (envUrl ?? "").trim();
  if (v) return /^wss?:\/\//.test(v) ? v.replace(/\/$/, "") : null;
  if (!loc || !loc.host) return null;
  return `${loc.protocol === "https:" ? "wss" : "ws"}://${loc.host}/collab`;
}

function envCollabUrl(): string | undefined {
  try {
    return (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_COLLAB_URL;
  } catch {
    return undefined;
  }
}

/**
 * Joins the live room of a note. `noteId` is the caller's own note id; for a note shared with the
 * caller pass the server-issued `roomId` (from /with-me) and it is used directly.
 * The room id always comes from the server (rooms are owner-qualified); nothing connects when disabled.
 */
export function useNoteCollab(noteId: string, opts: { enabled: boolean; roomId?: string | null }): NoteCollabState {
  const [state, setState] = useState<NoteCollabState>(OFF);
  const { enabled } = opts;
  const givenRoom = opts.roomId ?? null;

  useEffect(() => {
    if (!enabled || (!noteId && !givenRoom)) {
      setState(OFF);
      return;
    }
    let cancelled = false;
    let collab: NoteCollab | null = null;
    setState({ ...OFF, status: "connecting" });
    (async () => {
      let roomId = givenRoom;
      if (!roomId) {
        try {
          roomId = (await sharesApi.roomFor(noteId)).roomId;
        } catch (e) {
          if (!cancelled) setState({ ...OFF, status: statusForRoomError(e) });
          return;
        }
      }
      const url = collabServerUrl(envCollabUrl(), typeof location !== "undefined" ? location : null);
      const [{ auth }, { createNoteCollab }] = await Promise.all([import("../../firebase"), import("../../collab/provider")]);
      const user = auth?.currentUser;
      if (cancelled) return;
      if (!url || !user) return void setState({ ...OFF, status: user ? "offline" : "denied", roomId });
      try {
        collab = createNoteCollab({
          roomId,
          serverUrl: url,
          getToken: () => user.getIdToken(),
          user: { email: user.email ?? user.uid, name: user.displayName },
          onStatus: (s) => {
            if (!cancelled) setState((p) => (p.provider === collab ? { ...p, status: mapStatus(s) } : p));
          },
        });
      } catch {
        return void setState({ ...OFF, status: "denied", roomId });
      }
      setState({ ydoc: collab.doc, provider: collab, status: mapStatus(collab.status), roomId });
    })();
    return () => {
      cancelled = true;
      collab?.destroy();
    };
  }, [noteId, enabled, givenRoom]);

  return state;
}

/** Converts "hsl(h s% l%)" (src/collab/presence.ts colours) to "#rrggbb" (CollaborationCaret only accepts hex). Pure. */
export function toHexColor(color: string): string {
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color.toLowerCase();
  const m = /^hsl\((\d{1,3}) (\d{1,3})% (\d{1,3})%\)$/.exec(color);
  if (!m) return "#6b7280";
  const h = Number(m[1]) % 360, s = Math.min(100, Number(m[2])) / 100, l = Math.min(100, Number(m[3])) / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x: number) => Math.round(x * 255).toString(16).padStart(2, "0");
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
}

/**
 * Collaboration + CollaborationCaret bound to the note's shared fragment. The base extensions must not
 * include their own undo/redo history (StarterKit: `undoRedo: false`); Collaboration brings its own.
 */
export function getCollabExtensions(ydoc: Y.Doc, provider: CollabProvider, user: { name: string; color: string }): Extension[] {
  // Keep fields other code reads from awareness (email, used by presence lists) when the caret sets `user`.
  const prev = (provider.awareness.getLocalState() as { user?: Record<string, unknown> } | null)?.user ?? {};
  return [
    Collaboration.configure({ document: ydoc, field: FRAGMENT_KEY }),
    CollaborationCaret.configure({ provider, user: { ...prev, name: user.name.slice(0, 40), color: toHexColor(user.color) } }),
  ];
}

/** Seeds an empty room from ProseMirror JSON exactly once (deterministic across clients). Pure apart from `ydoc`. */
export function seedFromProsemirrorJSON(ydoc: Y.Doc, json: JSONContent, schema: Schema, seedKey: string): boolean {
  return seedOnce(ydoc, seedKey, (fragment) => {
    prosemirrorJSONToYXmlFragment(schema, json, fragment);
  });
}

/**
 * Seeds an empty room from the note's Markdown (browser only: HTML parsing needs the DOM). Call after the
 * provider's first sync and only for roles that can edit. `extensions` = the editor's base extensions.
 */
export function seedFromMarkdown(ydoc: Y.Doc, markdown: string, extensions: Extensions): boolean {
  if (!markdown || !markdown.trim()) return false;
  const json = generateJSON(markdownToHtml(markdown), extensions) as JSONContent;
  return seedFromProsemirrorJSON(ydoc, json, getSchema(extensions), markdown);
}
