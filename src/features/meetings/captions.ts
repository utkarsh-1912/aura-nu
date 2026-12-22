/**
 * Live captions through the Web Speech API (SpeechRecognition / webkitSpeechRecognition), when the browser has it.
 *
 * Privacy: in Chromium-based browsers speech recognition is performed by the browser vendor's cloud service, not on the
 * device. Captions are therefore offered only when the caller's effective AI policy is "cloud-allowed", and the UI says
 * where the audio goes. Captions are a live aid only: the saved transcript always comes from the server-side provider.
 *
 * UNTESTED-IN-BROWSER: real recognition events; the restart/merge logic is unit-tested with a fake recognizer.
 */

export interface RecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onerror: ((e: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

export type RecognitionCtor = new () => RecognitionLike;

export function speechRecognitionCtor(g: any = typeof window !== "undefined" ? window : undefined): RecognitionCtor | null {
  return (g && (g.SpeechRecognition || g.webkitSpeechRecognition)) || null;
}

export interface CaptionLine {
  /** Recording-time offset when the line was finalized (ms). */
  atMs: number;
  text: string;
}

export interface LiveCaptionsOptions {
  lang?: string;
  /** Recording clock, so caption lines line up with the transcript. */
  clock: () => number;
  onUpdate(lines: CaptionLine[], interim: string): void;
  onError?(message: string): void;
  ctor?: RecognitionCtor | null;
  /** Keep at most this many final lines (default 200). */
  maxLines?: number;
}

const ERRORS: Record<string, string> = {
  "not-allowed": "Live captions need microphone permission.",
  "service-not-allowed": "This browser does not allow speech recognition here.",
  network: "Live captions need a network connection. Recording continues.",
  "audio-capture": "No microphone is available for live captions.",
  "language-not-supported": "Live captions do not support this language.",
};

export class LiveCaptions {
  private rec: RecognitionLike | null = null;
  private active = false;
  private paused = false;
  private lines: CaptionLine[] = [];
  private interim = "";
  private restarts = 0;

  constructor(private o: LiveCaptionsOptions) {}

  static supported(ctor: RecognitionCtor | null = speechRecognitionCtor()): boolean {
    return !!ctor;
  }

  start() {
    const Ctor = this.o.ctor === undefined ? speechRecognitionCtor() : this.o.ctor;
    if (!Ctor || this.active) return;
    this.active = true;
    this.paused = false;
    this.open(Ctor);
  }

  private open(Ctor: RecognitionCtor) {
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = this.o.lang ?? (typeof navigator !== "undefined" ? navigator.language : "en-US");
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = (r[0]?.transcript ?? "").trim();
        if (!text) continue;
        if (r.isFinal) this.lines.push({ atMs: this.o.clock(), text });
        else interim += (interim ? " " : "") + text;
      }
      const max = this.o.maxLines ?? 200;
      if (this.lines.length > max) this.lines = this.lines.slice(-max);
      this.interim = interim;
      this.restarts = 0;
      this.o.onUpdate([...this.lines], this.interim);
    };
    rec.onerror = (e) => {
      const code = e?.error ?? "";
      if (code === "no-speech" || code === "aborted") return;
      this.o.onError?.(ERRORS[code] ?? "Live captions stopped.");
      if (code === "not-allowed" || code === "service-not-allowed" || code === "language-not-supported") this.active = false;
    };
    // Recognizers end on silence or after a time limit; keep them going while captions are on.
    rec.onend = () => {
      this.rec = null;
      if (this.active && !this.paused && this.restarts++ < 20) this.open(Ctor);
    };
    this.rec = rec;
    try {
      rec.start();
    } catch {
      this.o.onError?.("Live captions could not start.");
      this.active = false;
    }
  }

  pause() {
    this.paused = true;
    this.rec?.stop();
  }

  resume() {
    if (!this.active || !this.paused) return;
    this.paused = false;
    const Ctor = this.o.ctor === undefined ? speechRecognitionCtor() : this.o.ctor;
    if (Ctor && !this.rec) this.open(Ctor);
  }

  stop() {
    this.active = false;
    this.rec?.stop();
    this.rec = null;
    this.interim = "";
    this.o.onUpdate([...this.lines], "");
  }

  get text(): CaptionLine[] {
    return [...this.lines];
  }
}
