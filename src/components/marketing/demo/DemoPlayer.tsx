import React from "react";
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw } from "lucide-react";
import { Badge, Button, IconButton, Kbd, Progress, cn } from "../../../ui";
import { LinkButton } from "../primitives";
import { DEMO_STEPS } from "./script";
import { SCENES } from "./scenes";
import { useDemoPlayer } from "./useDemoPlayer";

/**
 * Self-running, scripted product walkthrough. No account, no network, no storage:
 * all state lives in this component and disappears when the visitor leaves.
 */
export default function DemoPlayer() {
  const p = useDemoPlayer();
  const step = DEMO_STEPS[p.step];
  const Scene = SCENES[p.step];

  const onKeyDown = (e: React.KeyboardEvent) => {
    const onButton = (e.target as HTMLElement).closest("button, a");
    if (e.key === "ArrowRight") { e.preventDefault(); p.next(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); p.back(); }
    else if (e.key === "Home") { e.preventDefault(); p.goTo(0); }
    else if (e.key === "End") { e.preventDefault(); p.goTo(DEMO_STEPS.length - 1); }
    else if ((e.key === " " && !onButton) || e.key === "k") { e.preventDefault(); p.toggle(); }
  };

  return (
    <div
      role="region"
      aria-roledescription="walkthrough"
      aria-label="Aura product walkthrough"
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
    >
      <div className="grid gap-4 lg:grid-cols-[270px_1fr] lg:gap-5">
        {/* Step list */}
        <nav aria-label="Walkthrough steps" className="order-2 self-start rounded-2xl border border-line bg-panel p-2 shadow-panel lg:order-1">
          <ol className="space-y-0.5">
            {DEMO_STEPS.map((s, i) => {
              const current = i === p.step && !p.finished;
              const done = i < p.step || p.finished;
              return (
                <li key={s.id}>
                  <button
                    onClick={() => p.goTo(i)}
                    aria-current={current ? "step" : undefined}
                    className={cn(
                      "flex min-h-11 w-full items-start gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                      "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
                      current ? "bg-accent-soft" : "hover:bg-hover",
                    )}
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium tabular-nums",
                        current ? "border-accent bg-accent text-accent-fg" : done ? "border-line-strong text-fg" : "border-line text-fg-subtle",
                      )}
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className={cn("block text-[13px] font-medium", current ? "text-fg" : "text-fg-muted")}>{s.title}</span>
                      {current && <span className="mt-0.5 block text-[12px] leading-relaxed text-fg-muted">{s.summary}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="mt-2 hidden flex-wrap items-center gap-1.5 border-t border-line px-3 pb-1 pt-3 text-[11.5px] text-fg-muted lg:flex">
            <Kbd>←</Kbd><Kbd>→</Kbd> step <Kbd>Space</Kbd> play or pause
          </p>
        </nav>

        {/* Stage */}
        <div className="order-1 min-w-0 space-y-3 lg:order-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Badge tone="warning">Sample walkthrough</Badge>
              <span className="text-[12.5px] text-fg-muted tabular-nums">
                Step {p.step + 1} of {DEMO_STEPS.length}
              </span>
            </div>
            <div className="flex items-center gap-1">
              <IconButton label="Previous step" onClick={p.back} disabled={p.step === 0 && !p.finished}>
                <ChevronLeft size={16} />
              </IconButton>
              <Button
                variant="secondary"
                onClick={p.toggle}
                leadingIcon={p.playing ? <Pause size={14} /> : p.finished ? <RotateCcw size={14} /> : <Play size={14} />}
                aria-label={p.playing ? "Pause walkthrough" : p.finished ? "Replay walkthrough" : "Play walkthrough"}
              >
                {p.playing ? "Pause" : p.finished ? "Replay" : "Play"}
              </Button>
              <IconButton label="Next step" onClick={p.next} disabled={p.finished}>
                <ChevronRight size={16} />
              </IconButton>
            </div>
          </div>

          <div className="relative">
            <Scene beat={p.shownBeat} />
            {p.finished && (
              <div className="absolute inset-0 flex items-center justify-center rounded-[28px] bg-canvas/95 p-6">
                <div className="max-w-sm rounded-2xl border border-line bg-panel p-6 shadow-panel">
                <div className="max-w-sm space-y-4 text-center">
                  <h3 className="text-[20px] font-semibold tracking-tight text-fg">That is the whole loop</h3>
                  <p className="text-[14px] leading-relaxed text-fg-muted">
                    Notes in, owned and approved work out, in sync on every device. Your workspace starts empty and private.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2">
                    <LinkButton to="/register" variant="primary">Create your workspace</LinkButton>
                    <Button size="lg" variant="ghost" onClick={p.restart} leadingIcon={<RotateCcw size={14} />}>Watch again</Button>
                  </div>
                </div>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Progress
              label={`Progress through step ${p.step + 1}`}
              value={p.finished ? step.beats.length : p.shownBeat + 1}
              max={step.beats.length}
            />
            <p className="min-h-[40px] text-[14px] leading-relaxed text-fg" aria-live="polite">
              {p.finished ? "Walkthrough complete." : step.beats[p.shownBeat]}
            </p>
            {p.reduced && (
              <p className="text-[12.5px] text-fg-muted">Reduced motion is on, so each step is shown complete without animation.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
