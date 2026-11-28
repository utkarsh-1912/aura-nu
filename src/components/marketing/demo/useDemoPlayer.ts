import { useCallback, useEffect, useState } from "react";
import { DEMO_STEPS } from "./script";

export function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setReduced(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduced;
}

export const BEAT_MS = 2000;
/** With reduced motion, autoplay moves a whole (static) step at a time. */
export const STATIC_STEP_MS = 7000;

export interface DemoPlayer {
  step: number;
  beat: number;
  /** The beat to render: the last beat of the step when motion is reduced. */
  shownBeat: number;
  playing: boolean;
  finished: boolean;
  reduced: boolean;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  next: () => void;
  back: () => void;
  goTo: (step: number, fromStart?: boolean) => void;
  restart: () => void;
}

/** State machine for the scripted walkthrough. In-memory only; writes nothing anywhere. */
export function useDemoPlayer(): DemoPlayer {
  const reduced = useReducedMotion();
  const last = DEMO_STEPS.length - 1;
  const [step, setStep] = useState(0);
  const [beat, setBeat] = useState(0);
  const [playing, setPlaying] = useState(() => !(typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches));
  const [finished, setFinished] = useState(false);

  const beats = DEMO_STEPS[step].beats.length;

  useEffect(() => {
    if (!playing) return;
    const id = window.setTimeout(
      () => {
        const lastBeat = reduced || beat >= beats - 1;
        if (!lastBeat) return setBeat((b) => b + 1);
        if (step < last) {
          setStep((s) => s + 1);
          setBeat(0);
        } else {
          setPlaying(false);
          setFinished(true);
        }
      },
      reduced ? STATIC_STEP_MS : BEAT_MS,
    );
    return () => window.clearTimeout(id);
  }, [playing, step, beat, beats, last, reduced]);

  // Pause while the tab is hidden so the visitor does not miss steps.
  useEffect(() => {
    const onVis = () => document.visibilityState === "hidden" && setPlaying(false);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // While playing, a jump restarts the step's animation; while paused, it shows the step's complete state.
  const goTo = useCallback((s: number, fromStart = playing) => {
    const target = Math.max(0, Math.min(last, s));
    setStep(target);
    setBeat(fromStart ? 0 : DEMO_STEPS[target].beats.length - 1);
    setFinished(false);
  }, [last, playing]);

  const next = useCallback(() => {
    if (step < last) goTo(step + 1);
    else {
      setPlaying(false);
      setFinished(true);
    }
  }, [step, last, goTo]);

  const back = useCallback(() => goTo(finished ? last : step - 1), [goTo, finished, step, last]);
  const play = useCallback(() => {
    if (finished) goTo(0, true);
    else if (!reduced && beat >= beats - 1) goTo(step, true); // replay a completed step from its start
    setPlaying(true);
  }, [finished, goTo, beat, beats, step, reduced]);
  const pause = useCallback(() => setPlaying(false), []);
  const toggle = useCallback(() => (playing ? pause() : play()), [playing, pause, play]);
  const restart = useCallback(() => {
    goTo(0, true);
    setPlaying(!reduced);
  }, [goTo, reduced]);

  return {
    step,
    beat,
    shownBeat: reduced ? beats - 1 : beat,
    playing,
    finished,
    reduced,
    play,
    pause,
    toggle,
    next,
    back,
    goTo,
    restart,
  };
}
