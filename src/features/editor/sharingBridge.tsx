/**
 * Optional hook-up to the sharing feature (src/features/sharing/*, built separately).
 *
 * Both modules are discovered with import.meta.glob, so:
 * - when the files exist they are code-split and loaded on first use;
 * - when they do not exist the glob is empty, the editor still compiles, and the Share button / live
 *   collaboration simply stay hidden (no fake UI).
 *
 * Expected contracts:
 *   ShareDialog.tsx  default or named `ShareDialog`: ({ noteId, noteTitle, open, onClose }) => JSX
 *   collab.ts        useNoteCollab(noteId, { enabled }) => { ydoc, provider, status, roomId }
 *                    getCollabExtensions(ydoc, provider, user) => TipTap extensions
 *                    seedFromMarkdown(ydoc, markdown, extensions) (optional; seeds an empty room once)
 */
import React, { useEffect, useState } from "react";
import type { AnyExtension } from "@tiptap/core";
import { listPeers, makeLocalUser, uniquePeers } from "../../collab/presence";

export const FLAG_LIVE_COLLAB = "aura-flag-live-collab";

export interface ShareDialogProps { noteId: string; noteTitle: string; open: boolean; onClose: () => void }
type ShareDialogComponent = React.ComponentType<ShareDialogProps>;

/* eslint-disable @typescript-eslint/no-explicit-any */
const shareModules = import.meta.glob<any>("../sharing/ShareDialog.tsx");
const collabModules = import.meta.glob<any>("../sharing/collab.ts");

export const hasShareDialog = Object.keys(shareModules).length > 0;
export const hasCollab = Object.keys(collabModules).length > 0;

let shareLoad: Promise<ShareDialogComponent | null> | null = null;
export function loadShareDialog(): Promise<ShareDialogComponent | null> {
  const loader = Object.values(shareModules)[0];
  if (!loader) return Promise.resolve(null);
  shareLoad ??= loader()
    .then((m: any) => (m?.ShareDialog ?? m?.default ?? null) as ShareDialogComponent | null)
    .catch(() => { shareLoad = null; return null; });
  return shareLoad;
}

/** Renders ShareDialog once loaded; nothing while loading or when the module is missing. */
export function ShareDialogHost(props: ShareDialogProps) {
  const [Comp, setComp] = useState<ShareDialogComponent | null>(null);
  useEffect(() => {
    if (!props.open || Comp) return;
    let alive = true;
    void loadShareDialog().then((c) => { if (alive && c) setComp(() => c); });
    return () => { alive = false; };
  }, [props.open, Comp]);
  if (!Comp) return null;
  return <Comp {...props} />;
}

export interface CollabModule {
  useNoteCollab: (noteId: string, opts: { enabled: boolean }) => any;
  getCollabExtensions: (ydoc: any, provider: any, user: CollabUser) => AnyExtension[];
  /** Seeds an empty room from Markdown once (no-op if the room has content). Optional in the contract. */
  seedFromMarkdown?: (ydoc: any, markdown: string, extensions: AnyExtension[]) => boolean;
}
export interface CollabUser { name: string; color: string; email?: string }

let collabLoad: Promise<CollabModule | null> | null = null;
export function loadCollab(): Promise<CollabModule | null> {
  const loader = Object.values(collabModules)[0];
  if (!loader) return Promise.resolve(null);
  collabLoad ??= loader()
    .then((m: any) => (typeof m?.useNoteCollab === "function" && typeof m?.getCollabExtensions === "function" ? (m as CollabModule) : null))
    .catch(() => { collabLoad = null; return null; });
  return collabLoad;
}

export function useCollabModule(enabled: boolean): CollabModule | null {
  const [mod, setMod] = useState<CollabModule | null>(null);
  useEffect(() => {
    if (!enabled || mod) return;
    let alive = true;
    void loadCollab().then((m) => { if (alive) setMod(m); });
    return () => { alive = false; };
  }, [enabled, mod]);
  return enabled ? mod : null;
}

/** Hook status from collab.ts ("off" | "connecting" | "live" | "offline" | "denied"). */
export type CollabStatus = "off" | "connecting" | "live" | "offline" | "denied";
export interface CollabPeer { name: string; color: string; email: string }
export interface CollabSnapshot {
  ydoc: any;
  provider: any;
  status: CollabStatus;
  /** Other people in the note (from awareness, deduplicated by email, excluding this account). */
  peers: CollabPeer[];
  /** True once the provider has synced with the server at least once. */
  synced: boolean;
}

export function normCollabStatus(raw: unknown): CollabStatus {
  const s = String(raw ?? "off");
  if (s === "live" || s === "connected") return "live";
  if (s === "connecting" || s === "offline" || s === "denied") return s;
  return "off";
}

/** Remote peers from awareness (untrusted input: validated by listPeers). Excludes this tab and this account. */
export function peersFromAwareness(awareness: any, selfEmail?: string): CollabPeer[] {
  if (!awareness?.getStates) return [];
  try {
    return uniquePeers(listPeers(awareness))
      .filter((p) => !p.isSelf && (!selfEmail || p.email.toLowerCase() !== selfEmail.toLowerCase()))
      .map((p) => ({ name: p.name, color: p.color, email: p.email }));
  } catch {
    return [];
  }
}

/**
 * Calls the module's hook (always, so hook order is stable) and reports a normalised snapshot.
 * Render it only once the module is loaded; remount it (key) per note.
 */
export function CollabSession({ mod, noteId, enabled, selfEmail, onChange }: { mod: CollabModule; noteId: string; enabled: boolean; selfEmail?: string; onChange: (s: CollabSnapshot | null) => void }) {
  const r = mod.useNoteCollab(noteId, { enabled });
  const ydoc = r?.ydoc ?? null;
  const provider = r?.provider ?? null;
  const status = normCollabStatus(r?.status);
  const [tick, setTick] = useState(0);
  const [synced, setSynced] = useState(false);

  useEffect(() => {
    setSynced(false);
    if (!provider) return;
    let alive = true;
    Promise.resolve(provider.whenSynced).then(() => { if (alive) setSynced(true); }, () => undefined);
    const bump = () => setTick((t) => t + 1);
    try { provider.awareness?.on?.("change", bump); } catch { /* ignore */ }
    return () => {
      alive = false;
      try { provider.awareness?.off?.("change", bump); } catch { /* ignore */ }
    };
  }, [provider]);

  const peers = provider ? peersFromAwareness(provider.awareness, selfEmail) : [];
  const peerKey = peers.map((p) => p.email).join("|");
  const report = React.useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    report.current(enabled && ydoc && provider ? { ydoc, provider, status, peers, synced } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ydoc, provider, status, peerKey, synced, tick]);
  useEffect(() => () => report.current(null), []);
  return null;
}

/** Presence identity for the caret label: the signed-in account (colour derived from the email, as presence.ts does). */
export async function currentCollabUser(): Promise<CollabUser | null> {
  try {
    const { auth } = await import("../../firebase");
    const u = (auth as any)?.currentUser;
    if (!u) return null;
    const email: string = u.email || u.uid || "";
    return { ...makeLocalUser(email, u.displayName), email };
  } catch {
    return null;
  }
}
