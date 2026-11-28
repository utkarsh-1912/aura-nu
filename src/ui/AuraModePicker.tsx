import React from "react";
import { cn } from "./cn";
import { AURA_MODES, AuraModeId, useAuraMode } from "./theme";

/**
 * Grid of Aura mode cards (radiogroup). Each card previews the nav rail, its text and the accent.
 * Drop into Settings > Appearance; light/dark stays a separate control.
 */
export function AuraModePicker({ className, compact }: { className?: string; compact?: boolean }) {
  const [mode, setMode] = useAuraMode();
  const ids = AURA_MODES.map((m) => m.id);

  const onKey = (e: React.KeyboardEvent) => {
    const i = ids.indexOf(mode);
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = ids[(i + step + ids.length) % ids.length] as AuraModeId;
    setMode(next);
    (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
  };

  return (
    <div role="radiogroup" aria-label="Aura mode" onKeyDown={onKey} className={cn("grid gap-2", compact ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-3", className)}>
      {AURA_MODES.map((m) => {
        const selected = m.id === mode;
        return (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={selected}
            data-mode={m.id}
            tabIndex={selected ? 0 : -1}
            onClick={() => setMode(m.id)}
            className={cn(
              "group flex flex-col overflow-hidden rounded-lg border text-left transition-colors",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
              selected ? "border-accent ring-1 ring-accent" : "border-line hover:border-line-strong",
            )}
          >
            <span className="flex h-14" aria-hidden>
              <span className="flex w-2/5 flex-col justify-center gap-1 px-2" style={{ background: m.swatch.nav }}>
                <span className="h-1.5 w-3/4 rounded-full opacity-90" style={{ background: m.swatch.navFg }} />
                <span className="h-1.5 w-1/2 rounded-full opacity-50" style={{ background: m.swatch.navFg }} />
                <span className="h-1.5 w-2/3 rounded-full" style={{ background: m.swatch.accent }} />
              </span>
              <span className="flex flex-1 flex-col justify-center gap-1 bg-surface px-2">
                <span className="h-1.5 w-4/5 rounded-full bg-line-strong" />
                <span className="h-1.5 w-3/5 rounded-full bg-line" />
                <span className="h-3 w-8 rounded" style={{ background: m.swatch.accent }} />
              </span>
            </span>
            <span className="flex items-center justify-between gap-2 border-t border-line bg-panel px-2.5 py-1.5">
              <span className="min-w-0">
                <span className="block truncate text-[12px] font-medium text-fg">{m.name}</span>
                {!compact && <span className="block truncate text-[11px] text-fg-subtle">{m.description}</span>}
              </span>
              {selected && (
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="shrink-0 text-accent" aria-hidden>
                  <path d="M3 7.5l2.5 2.5L11 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
