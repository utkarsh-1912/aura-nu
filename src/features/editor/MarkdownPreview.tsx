/**
 * Read-only rendered preview of a note's Markdown (Preview and Split view modes).
 * Uses the same sanitised pipeline as the editor (markdownToHtml -> sanitizeHtml) and the shared
 * `.markdown-body` styles. [[wikilinks]] open the linked note; external links open in a new tab.
 * Lazy-loaded by EditorArea so the Markdown parser is not part of the workspace chunk.
 */
import React, { useDeferredValue, useMemo, useRef } from "react";
import { useAttachmentHydration } from "../attachments/useAttachmentHydration";
import { markdownToHtml } from "../../core/markdown";

export interface MarkdownPreviewProps {
  markdown: string;
  onOpenLink?: (title: string) => void;
  className?: string;
}

export default function MarkdownPreview({ markdown, onOpenLink, className }: MarkdownPreviewProps) {
  const deferred = useDeferredValue(markdown);
  const html = useMemo(() => markdownToHtml(deferred), [deferred]);
  const empty = !deferred.trim();
  const ref = useRef<HTMLDivElement>(null);
  useAttachmentHydration(ref, html);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest("a") as HTMLAnchorElement | null;
    if (!a) return;
    const wiki = a.getAttribute("data-wikilink");
    if (wiki != null) {
      e.preventDefault();
      onOpenLink?.(wiki);
      return;
    }
    const href = a.getAttribute("href") || "";
    if (/^https?:/i.test(href)) {
      e.preventDefault();
      window.open(href, "_blank", "noopener,noreferrer");
    }
  };

  if (empty) {
    return <p className="text-[13px] text-fg-subtle">Nothing to preview yet.</p>;
  }
  return (
    <div
      ref={ref}
      className={className ?? "markdown-body"}
      aria-label="Rendered preview"
      onClick={onClick}
      // Sanitised by sanitizeHtml (allowlist of tags, attributes and URL schemes) inside markdownToHtml.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
