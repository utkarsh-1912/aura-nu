import { useEffect } from "react";

/**
 * Tiny per-page head helper (no dependency). Sets <title>, description, canonical and the
 * OpenGraph/Twitter tags each marketing page needs. Tags are created once and then updated in place.
 */
export interface PageMeta {
  title: string;
  description: string;
  /** Path of this page, e.g. "/pricing". Used for canonical and og:url. */
  path: string;
  /** Set for pages that should not be indexed (404). */
  noindex?: boolean;
}

const SITE = "Aura";
const OG_IMAGE = "/og-image.svg";

function upsertMeta(attr: "name" | "property", key: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${key}"]`);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertLink(rel: string, href: string) {
  let el = document.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", rel);
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

export function formatTitle(title: string) {
  return title === SITE ? SITE : `${title} · ${SITE}`;
}

export function usePageMeta({ title, description, path, noindex }: PageMeta) {
  useEffect(() => {
    const full = formatTitle(title);
    const url = `${window.location.origin}${path}`;
    document.title = full;
    upsertMeta("name", "description", description);
    upsertMeta("name", "robots", noindex ? "noindex" : "index,follow");
    upsertMeta("property", "og:title", full);
    upsertMeta("property", "og:description", description);
    upsertMeta("property", "og:type", "website");
    upsertMeta("property", "og:url", url);
    upsertMeta("property", "og:image", `${window.location.origin}${OG_IMAGE}`);
    upsertMeta("name", "twitter:card", "summary_large_image");
    upsertMeta("name", "twitter:title", full);
    upsertMeta("name", "twitter:description", description);
    upsertLink("canonical", url);
  }, [title, description, path, noindex]);
}
