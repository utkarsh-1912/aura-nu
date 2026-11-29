import { useEffect, useState } from "react";

/**
 * Aura modes: Slack-style color themes layered on top of light/dark.
 * A mode recolors the navigation rail (`--c-nav*`) and the accent; "contrast" also
 * strengthens text and borders for accessibility. Light/dark stays a separate choice.
 * Applied as <html data-aura-mode="...">; CSS lives in src/index.css.
 */
export type AuraModeId = "aura" | "plum" | "ocean" | "forest" | "ember" | "rose" | "graphite" | "sand" | "contrast";

export interface AuraMode {
  id: AuraModeId;
  name: string;
  description: string;
  /** Preview colors for the picker (nav rail, nav text, accent). */
  swatch: { nav: string; navFg: string; accent: string };
}

export const AURA_MODES: AuraMode[] = [
  { id: "aura", name: "Aura", description: "Neutral sidebar, indigo accent", swatch: { nav: "#f7f7f8", navFg: "#16171a", accent: "#5b64d6" } },
  { id: "plum", name: "Plum", description: "Deep plum sidebar", swatch: { nav: "#3f0e40", navFg: "#f4ecf4", accent: "#7d3c80" } },
  { id: "ocean", name: "Ocean", description: "Navy sidebar, sea-blue accent", swatch: { nav: "#0b3550", navFg: "#e8f3f8", accent: "#0a78a0" } },
  { id: "forest", name: "Forest", description: "Pine sidebar, green accent", swatch: { nav: "#12352a", navFg: "#e7f3ed", accent: "#1d7f55" } },
  { id: "ember", name: "Ember", description: "Espresso sidebar, orange accent", swatch: { nav: "#3a1c0f", navFg: "#f8ece5", accent: "#c8541b" } },
  { id: "rose", name: "Rose", description: "Berry sidebar, rose accent", swatch: { nav: "#47132e", navFg: "#f8e9f0", accent: "#bd376a" } },
  { id: "graphite", name: "Graphite", description: "Monochrome, minimal color", swatch: { nav: "#1b1c20", navFg: "#ededf0", accent: "#3d4250" } },
  { id: "sand", name: "Sand", description: "Warm light sidebar, amber accent", swatch: { nav: "#f2ece2", navFg: "#2b2620", accent: "#a16529" } },
  { id: "contrast", name: "High contrast", description: "Maximum legibility (accessibility)", swatch: { nav: "#000000", navFg: "#ffffff", accent: "#0038b8" } },
];

const STORAGE_KEY = "aura-mode";
const EVENT = "aura-mode-change";
const isMode = (v: unknown): v is AuraModeId => AURA_MODES.some((m) => m.id === v);

export function getAuraMode(): AuraModeId {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return isMode(v) ? v : "aura";
  } catch {
    return "aura";
  }
}

export function applyAuraMode(id: AuraModeId): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (id === "aura") root.removeAttribute("data-aura-mode");
  else root.setAttribute("data-aura-mode", id);
}

export function setAuraMode(id: AuraModeId): void {
  try { localStorage.setItem(STORAGE_KEY, id); } catch { /* private mode: still apply for this session */ }
  applyAuraMode(id);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(EVENT, { detail: id }));
}

/** React hook: current mode + setter; stays in sync across components and tabs. */
export function useAuraMode(): [AuraModeId, (id: AuraModeId) => void] {
  const [mode, setMode] = useState<AuraModeId>(getAuraMode);
  useEffect(() => {
    const onLocal = (e: Event) => setMode((e as CustomEvent<AuraModeId>).detail);
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY && isMode(e.newValue)) { applyAuraMode(e.newValue); setMode(e.newValue); }
    };
    window.addEventListener(EVENT, onLocal);
    window.addEventListener("storage", onStorage);
    return () => { window.removeEventListener(EVENT, onLocal); window.removeEventListener("storage", onStorage); };
  }, []);
  return [mode, setAuraMode];
}

// Apply the saved mode as early as possible (this module is imported via src/ui/index.ts).
if (typeof document !== "undefined") applyAuraMode(getAuraMode());

// ── Light/dark preference hook point (account sync) ─────────────────────────────────────────────
// The light/dark choice is stored under localStorage "theme" ("light" | "dark" | "system"). These helpers
// let src/features/account/preferences.ts read, apply and observe it without owning the app's theme state.

export type ThemePreference = "light" | "dark" | "system";
export const THEME_STORAGE_KEY = "theme";
/** Fired on window with `detail: ThemePreference` whenever setThemePreference runs. */
export const THEME_EVENT = "aura-theme-change";
export { EVENT as AURA_MODE_EVENT };
const isThemePref = (v: unknown): v is ThemePreference => v === "light" || v === "dark" || v === "system";

export function isAuraModeId(v: unknown): v is AuraModeId {
  return isMode(v);
}

export function getThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePref(v) ? v : "system";
  } catch {
    return "system";
  }
}

/** Stores the light/dark preference, toggles the `.dark` class and notifies listeners (e.g. App's theme state). */
export function setThemePreference(t: ThemePreference): void {
  if (!isThemePref(t)) return;
  try { localStorage.setItem(THEME_STORAGE_KEY, t); } catch { /* private mode */ }
  if (typeof document !== "undefined") {
    const dark = t === "dark" || (t === "system" && typeof window !== "undefined" && !!window.matchMedia?.("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  }
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: t }));
}

/** Subscribe to Aura-mode and light/dark changes made in this tab (and Aura mode across tabs). Returns unsubscribe. */
export function onAppearanceChange(cb: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onStorage = (e: StorageEvent) => { if (e.key === STORAGE_KEY || e.key === THEME_STORAGE_KEY || e.key === null) cb(); };
  window.addEventListener(EVENT, cb);
  window.addEventListener(THEME_EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener(THEME_EVENT, cb);
    window.removeEventListener("storage", onStorage);
  };
}
