/**
 * React hook: hydrates attachment references inside a rendered-Markdown container (images load with auth,
 * file links become download chips). Re-runs when `html` changes.
 *
 *   const ref = useRef<HTMLDivElement>(null);
 *   useAttachmentHydration(ref, html);
 */
import { useEffect, type RefObject } from "react";
import { hydrateAttachments } from "./hydrate";

export function useAttachmentHydration(ref: RefObject<HTMLElement | null>, html: string): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    return hydrateAttachments(el);
  }, [ref, html]);
}
