import React, { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, Copy, FilePlus2, FileText, Square } from "lucide-react";
import { Alert, Button, EmptyState, IconButton, Skeleton, Textarea, cn } from "../../ui";
import { answerToMarkdown, splitCitations, type AskScope, type AskSource } from "./askClient";
import { useAsk } from "./useAsk";
import type { LocalAskOptions } from "./localAsk";

export interface AskPanelProps {
  /** Opens the note and scrolls to / highlights the quoted span. */
  onOpenCitation: (source: AskSource) => void;
  /** Creates a note from the answer. Hidden when absent. */
  onSaveAsNote?: (draft: { title: string; content: string }) => void | Promise<void>;
  scope?: AskScope;
  /** Prefills and immediately asks (e.g. from the omnibox). */
  initialQuestion?: string;
  /** Opens AI settings / admin policy page from error states. */
  onOpenAiSettings?: () => void;
  /** On-device Ask (local-only policy): pass useLocalAi().route/createAsk and the notes in scope. */
  local?: LocalAskOptions;
  className?: string;
}

const ERROR_COPY: Record<string, { title: string; body: string }> = {
  AI_UNAVAILABLE: { title: "AI is not available", body: "No AI provider is configured or reachable on this server. The matching notes are listed below." },
  POLICY_BLOCKED: { title: "Blocked by your workspace AI policy", body: "Your organization's AI policy does not allow any configured provider to process notes. The matching notes are listed below." },
  QUOTA_EXCEEDED: { title: "AI quota reached", body: "Your workspace has used its AI actions for this period." },
  FEATURE_UNAVAILABLE: { title: "Not included in this plan", body: "AI answers are not part of your current plan." },
  RATE_LIMITED: { title: "Too many questions", body: "Wait a minute, then ask again." },
  UNAUTHENTICATED: { title: "Sign in required", body: "Sign in to ask questions about your notes." },
};

/**
 * "Ask your workspace": question box, streaming answer with numbered citations, Sources list, copy and save.
 * Answers come only from the caller's notes (trashed, locked and encrypted notes are never searched).
 */
export function AskPanel({ onOpenCitation, onSaveAsNote, scope, initialQuestion, onOpenAiSettings, local, className }: AskPanelProps) {
  const a = useAsk({ scope, local });
  const [draft, setDraft] = useState(initialQuestion ?? "");
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const asked = useRef(false);

  useEffect(() => {
    if (initialQuestion && !asked.current) {
      asked.current = true;
      void a.ask(initialQuestion);
    }
  }, [initialQuestion, a.ask]);

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!draft.trim() || a.busy) return;
    setCopied(false);
    setSaving("idle");
    void a.ask(draft);
  };

  const result = a.result;
  const shownSources = a.sources;
  const markdown = result && result.answer ? answerToMarkdown(a.question, result) : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };
  const save = async () => {
    if (!onSaveAsNote || !markdown) return;
    setSaving("saving");
    try {
      await onSaveAsNote({ title: `Answer: ${a.question.slice(0, 80)}`, content: markdown });
      setSaving("saved");
    } catch {
      setSaving("failed");
    }
  };

  const errCopy = a.error ? ERROR_COPY[a.error.code] ?? { title: "Could not answer", body: a.error.message } : null;

  return (
    <div className={cn("flex h-full min-h-0 flex-col", className)}>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3" aria-live="polite">
        {a.status === "idle" && (
          <EmptyState
            icon={<FileText size={20} aria-hidden />}
            title="Ask your workspace"
            description="Ask a question and get an answer drawn from your notes, with links to the exact passages. Locked, encrypted and trashed notes are never searched."
          />
        )}

        {a.status !== "idle" && (
          <p className="text-[13px] font-medium text-fg">{a.question}</p>
        )}

        {a.status === "searching" && (
          <div className="space-y-2" aria-busy>
            <p className="text-[12px] text-fg-muted">Searching your notes</p>
            <Skeleton className="h-3 w-11/12" />
            <Skeleton className="h-3 w-9/12" />
            <Skeleton className="h-3 w-10/12" />
          </div>
        )}

        {result?.noResults && (
          <Alert tone="info" title="No relevant notes found">
            Nothing in your notes matches this question{result.searched !== undefined ? ` (${result.searched} notes searched)` : ""}. Try different words, or widen the scope.
          </Alert>
        )}

        {a.error && errCopy && (
          <Alert
            tone={a.error.code === "RATE_LIMITED" ? "warning" : "danger"}
            title={errCopy.title}
            action={
              (a.error.code === "POLICY_BLOCKED" || a.error.code === "AI_UNAVAILABLE") && onOpenAiSettings ? (
                <Button size="sm" variant="secondary" onClick={onOpenAiSettings}>AI settings</Button>
              ) : a.error.code !== "QUOTA_EXCEEDED" && a.error.code !== "FEATURE_UNAVAILABLE" ? (
                <Button size="sm" variant="secondary" onClick={() => void a.ask(a.question)}>Retry</Button>
              ) : undefined
            }
          >
            {errCopy.body}
            {a.error.resetsAt && ` Resets ${new Date(a.error.resetsAt).toLocaleDateString()}.`}
          </Alert>
        )}

        {(a.status === "streaming" || (a.status === "done" && a.answer) || (a.status === "error" && a.answer)) && (
          <div className="space-y-2">
            <div className="whitespace-pre-wrap text-[14px] leading-relaxed text-fg">
              {splitCitations(a.answer, shownSources).map((part, i) =>
                "text" in part ? (
                  <React.Fragment key={i}>{part.text}</React.Fragment>
                ) : (
                  <button
                    key={i}
                    type="button"
                    onClick={() => onOpenCitation(part.source)}
                    title={`${part.source.title}: "${part.source.quote}"`}
                    aria-label={`Source ${part.n}: ${part.source.title}`}
                    className="mx-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded bg-accent-soft px-1 align-baseline text-[10px] font-semibold text-accent hover:bg-accent hover:text-accent-fg focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {part.n}
                  </button>
                ),
              )}
              {a.status === "streaming" && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-fg-muted align-middle motion-reduce:animate-none" aria-hidden />}
            </div>
            {a.status === "done" && result && !result.noResults && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" variant="ghost" leadingIcon={copied ? <Check size={13} /> : <Copy size={13} />} onClick={copy}>
                  {copied ? "Copied" : "Copy"}
                </Button>
                {onSaveAsNote && (
                  <Button size="sm" variant="ghost" leadingIcon={<FilePlus2 size={13} />} loading={saving === "saving"} disabled={saving === "saved"} onClick={save}>
                    {saving === "saved" ? "Saved as note" : saving === "failed" ? "Save failed, retry" : "Save as note"}
                  </Button>
                )}
                {result.citations.length === 0 && (
                  <span className="text-[12px] text-warning">The answer cites no source. Check it against the notes below.</span>
                )}
              </div>
            )}
          </div>
        )}

        {shownSources.length > 0 && (
          <section aria-label="Sources" className="space-y-1.5">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-fg-subtle">Sources</h3>
            <ol className="space-y-1">
              {shownSources.map((s) => {
                const cited = !result || result.citations.some((c) => c.n === s.n);
                return (
                  <li key={s.n}>
                    <button
                      type="button"
                      onClick={() => onOpenCitation(s)}
                      className={cn("flex w-full gap-2 rounded-md border border-line px-2.5 py-2 text-left hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent", !cited && "opacity-70")}
                    >
                      <span className="mt-0.5 inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded bg-accent-soft px-1 text-[10px] font-semibold text-accent">{s.n}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[13px] font-medium text-fg">{s.title}{s.heading ? <span className="text-fg-muted"> / {s.heading}</span> : null}</span>
                        <span className="line-clamp-2 block text-[12px] text-fg-muted">"{s.quote}"</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
      </div>

      <form onSubmit={submit} className="border-t border-line p-2">
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="Ask a question about your notes"
            placeholder="Ask about your notes"
            rows={2}
            value={draft}
            maxLength={2000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            className="min-h-[40px] flex-1 resize-none"
          />
          {a.busy ? (
            <IconButton label="Stop" variant="secondary" onClick={a.cancel}>
              <Square size={14} />
            </IconButton>
          ) : (
            <IconButton label="Ask" variant="primary" type="submit" disabled={!draft.trim()}>
              <ArrowUp size={14} />
            </IconButton>
          )}
        </div>
      </form>
    </div>
  );
}
