/**
 * Conversation rendering for the AI panel: user prompts as right-aligned bubbles whose copy/edit icons
 * show on hover, assistant replies as plain Markdown with one compact action row (copy, create a doc,
 * and a "More" menu for the note actions).
 */
import React, { useMemo } from "react";
import { Copy, Pencil, FileText, FilePlus2, RefreshCw, ArrowRight, Replace, Sparkles, MoreHorizontal, File as FileIcon } from "lucide-react";
import { Alert, Menu, Skeleton, cn, type MenuEntry } from "../../ui";
import { markdownToHtml } from "../../core/markdown";
import { segmentMentions, type ChatTurn } from "./chatModel";

/** Smaller type ramp for Markdown inside the panel (headings 17px semibold per the reference). */
const ANSWER_MD =
  "markdown-body text-[14px] [&_p]:!text-[14px] [&_p]:!mb-2 [&_p]:!leading-relaxed [&_li]:!text-[14px] " +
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

function TinyIcon({ label, onClick, children, ...rest }: { label: string; onClick?: React.MouseEventHandler<HTMLElement>; children: React.ReactNode } & Omit<React.HTMLAttributes<HTMLElement>, "onClick">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      {...rest}
      className="inline-flex h-6 w-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10 max-md:w-10"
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
    <div className="group/turn flex flex-col items-end">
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
      <div className="max-w-[85%] rounded-xl bg-hover px-3 py-1.5 text-[14px] leading-relaxed text-fg whitespace-pre-wrap break-words">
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
      {/* Copy/edit appear on hover or keyboard focus (always visible on touch screens). */}
      <div className="mt-0.5 flex items-center gap-0.5 transition-opacity md:opacity-0 md:group-hover/turn:opacity-100 md:focus-within:opacity-100">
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
  // "Replace note" overwrites the note, so it sits behind a menu next to "Append to note".
  const more: MenuEntry[] = onReplace ? [{ id: "replace", label: "Replace note", icon: <Replace size={13} />, danger: true, onSelect: onReplace }] : [];
  return (
    <div className="group/turn">
      <AnswerMarkdown markdown={turn.text} onOpenWikiLink={onOpenWikiLink} />
      <div className="mt-1 flex items-center gap-0.5 text-fg-subtle">
        <TinyIcon label="Copy to clipboard" onClick={onCopy}><Copy size={13} /></TinyIcon>
        {onCreateDoc && <TinyIcon label="Create a doc" onClick={onCreateDoc}><FilePlus2 size={13} /></TinyIcon>}
        {onAppend && (
          <button
            type="button"
            onClick={onAppend}
            className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[12px] font-medium text-fg-muted transition-colors hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent max-md:h-10"
          >
            <ArrowRight size={12} aria-hidden /> Append to note
          </button>
        )}
        {onAppend && more.length > 0 && (
          <Menu
            items={more}
            trigger={({ props }) => (
              <TinyIcon label="More answer actions" {...props}><MoreHorizontal size={14} /></TinyIcon>
            )}
          />
        )}
        {!onAppend && onReplace && <TinyIcon label="Replace note" onClick={onReplace}><Replace size={13} /></TinyIcon>}
        {turn.model && <span className="ml-1 min-w-0 truncate text-[11px]" title={`Answered by ${turn.model}`}>{turn.model}</span>}
      </div>
    </div>
  );
}

export function AnswerSkeleton({ label = "Thinking" }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className={cn("space-y-2")}>
      <span className="sr-only">{label}</span>
      <p className="flex items-center gap-1.5 text-[12px] text-fg-subtle"><Sparkles size={12} aria-hidden className="text-accent motion-safe:animate-pulse" /> {label}...</p>
      <Skeleton className="h-4 w-2/3" />
      <Skeleton className="h-3 w-full" />
      <Skeleton className="h-3 w-11/12" />
      <Skeleton className="h-3 w-4/5" />
    </div>
  );
}
