/**
 * Conversation rendering for the AI panel (reference layout): user prompts as right-aligned bordered
 * bubbles with copy/edit icons, assistant replies with an "Answer" label, rendered Markdown and action chips.
 */
import React, { useMemo } from "react";
import { Copy, Pencil, FileText, FilePlus2, ClipboardCopy, RefreshCw, ArrowRight, Replace, Sparkles, File as FileIcon } from "lucide-react";
import { Alert, Skeleton, cn } from "../../ui";
import { markdownToHtml } from "../../core/markdown";
import { segmentMentions, type ChatTurn } from "./chatModel";

/** Smaller type ramp for Markdown inside the panel (headings 17px semibold per the reference). */
const ANSWER_MD =
  "markdown-body text-[14px] [&_p]:!text-[14px] [&_p]:!mb-2.5 [&_p]:!leading-relaxed [&_li]:!text-[14px] " +
  "[&_h1]:!text-[17px] [&_h1]:!mt-3 [&_h1]:!mb-2 [&_h2]:!text-[17px] [&_h2]:!mt-3 [&_h2]:!mb-2 [&_h3]:!text-[15px] [&_h3]:!mt-3 [&_h3]:!mb-1.5 " +
  "[&>*:first-child]:!mt-0 [&_pre]:!text-[12.5px] [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto break-words";

export function AnswerMarkdown({ markdown, onOpenWikiLink }: { markdown: string; onOpenWikiLink?: (title: string) => void }) {
  const html = useMemo(() => markdownToHtml(markdown), [markdown]);
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
    if (!a) return;
    const wiki = a.getAttribute("data-wikilink");
    if (wiki != null) {
      e.preventDefault();
      onOpenWikiLink?.(wiki);
      return;
    }
    const href = a.getAttribute("href") || "";
    if (/^https?:/i.test(href)) {
      e.preventDefault();
      window.open(href, "_blank", "noopener,noreferrer");
    }
  };
  // Sanitised by sanitizeHtml (allowlist) inside markdownToHtml.
  return <div className={ANSWER_MD} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />;
}

function TinyIcon({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10 max-md:w-10"
    >
      {children}
    </button>
  );
}

export function ActionChip({ onClick, icon, children }: { onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 text-[12px] font-medium text-accent shadow-soft transition-colors hover:border-line-strong hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent max-md:h-10"
    >
      {icon}
      {children}
    </button>
  );
}

export function UserBubble({
  turn,
  notes,
  onOpenNote,
  onCopy,
  onEdit,
}: {
  turn: ChatTurn;
  notes: { id: string; title: string }[];
  onOpenNote?: (id: string) => void;
  onCopy: () => void;
  onEdit: () => void;
}) {
  const segments = useMemo(() => segmentMentions(turn.text, notes), [turn.text, notes]);
  return (
    <div className="flex flex-col items-end">
      {turn.attachments && turn.attachments.length > 0 && (
        <ul className="mb-1.5 flex max-w-[85%] flex-wrap justify-end gap-1" aria-label="Attachments sent">
          {turn.attachments.map((a, i) => (
            <li key={i} className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-panel px-1.5 py-0.5 text-[11.5px] text-fg-muted">
              {a.kind === "note" ? <FileText size={11} aria-hidden /> : <FileIcon size={11} aria-hidden />}
              {a.kind === "note" && a.noteId && onOpenNote ? (
                <button type="button" className="truncate text-accent hover:underline" onClick={() => onOpenNote(a.noteId!)}>{a.name}</button>
              ) : (
                <span className="truncate">{a.name}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="max-w-[85%] rounded-xl border border-line bg-panel px-3 py-2 text-[14px] leading-relaxed text-fg shadow-soft whitespace-pre-wrap break-words">
        {segments.map((s, i) =>
          s.kind === "mention" && onOpenNote ? (
            <button key={i} type="button" onClick={() => onOpenNote(s.noteId)} className="text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent rounded-sm">
              {s.text}
            </button>
          ) : s.kind === "mention" ? (
            <span key={i} className="text-accent">{s.text}</span>
          ) : (
            <React.Fragment key={i}>{s.text}</React.Fragment>
          ),
        )}
      </div>
      <div className="mt-0.5 flex items-center gap-0.5">
        <TinyIcon label="Copy prompt" onClick={onCopy}><Copy size={13} /></TinyIcon>
        <TinyIcon label="Edit prompt" onClick={onEdit}><Pencil size={13} /></TinyIcon>
      </div>
    </div>
  );
}

export function AssistantAnswer({
  turn,
  onRetry,
  onCopy,
  onCreateDoc,
  onAppend,
  onReplace,
  onOpenWikiLink,
}: {
  turn: ChatTurn;
  onRetry?: () => void;
  onCopy: () => void;
  onCreateDoc?: () => void;
  onAppend?: () => void;
  onReplace?: () => void;
  onOpenWikiLink?: (title: string) => void;
}) {
  if (turn.failure && turn.failure.kind !== "unavailable") {
    return <Alert tone="warning" title={turn.failure.title}>{turn.failure.message}</Alert>;
  }
  if (turn.error) {
    return (
      <Alert
        tone="danger"
        title={turn.failure?.title ?? "AI is unavailable"}
        action={onRetry && <button type="button" onClick={onRetry} className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-fg hover:bg-hover"><RefreshCw size={12} /> Retry</button>}
      >
        {turn.text} Nothing was changed.
      </Alert>
    );
  }
  return (
    <div>
      <p className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-accent">
        <Sparkles size={13} aria-hidden /> Answer
        {turn.model && <span className="truncate text-[11px] font-normal text-fg-subtle">· {turn.model}</span>}
      </p>
      <AnswerMarkdown markdown={turn.text} onOpenWikiLink={onOpenWikiLink} />
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {onCreateDoc && <ActionChip onClick={onCreateDoc} icon={<FilePlus2 size={13} />}>Create a doc</ActionChip>}
        <ActionChip onClick={onCopy} icon={<ClipboardCopy size={13} />}>Copy to clipboard</ActionChip>
        {onAppend && <ActionChip onClick={onAppend} icon={<ArrowRight size={13} />}>Append to note</ActionChip>}
        {onReplace && <ActionChip onClick={onReplace} icon={<Replace size={13} />}>Replace note</ActionChip>}
      </div>
    </div>
  );
}

export function AnswerSkeleton({ label = "Thinking" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn("space-y-2")}>
      <span className="sr-only">{label}</span>
      <p className="flex items-center gap-1.5 text-[13px] font-medium text-accent"><Sparkles size={13} aria-hidden className="motion-safe:animate-pulse" /> Answer</p>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-11/12" />
      <Skeleton className="h-3 w-4/5" />
    </div>
  );
}
