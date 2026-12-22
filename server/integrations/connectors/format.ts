/** Note-content conversions used by connectors. Notes may hold markdown or editor HTML. */
import { marked } from "marked";

const looksLikeHtml = (s: string) => /^\s*<(p|h[1-6]|ul|ol|div|blockquote|pre|table|br)\b/i.test(s);

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES[e]);

/** Editor HTML -> light markdown (headings, lists, tasks, code, paragraphs). Markdown passes through. */
export function toMarkdown(content: string): string {
  if (!looksLikeHtml(content)) return content;
  return decode(
    content
      .replace(/<li[^>]*data-checked="true"[^>]*>/gi, "- [x] ")
      .replace(/<li[^>]*data-checked="false"[^>]*>/gi, "- [ ] ")
      .replace(/<h([1-6])[^>]*>/gi, (_, n) => `\n${"#".repeat(Number(n))} `)
      .replace(/<\/h[1-6]>/gi, "\n")
      .replace(/<li[^>]*>/gi, "- ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<pre[^>]*>\s*<code[^>]*>/gi, "\n```\n")
      .replace(/<\/code>\s*<\/pre>/gi, "\n```\n")
      .replace(/<(strong|b)>/gi, "**").replace(/<\/(strong|b)>/gi, "**")
      .replace(/<(em|i)>/gi, "*").replace(/<\/(em|i)>/gi, "*")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<[^>]+>/g, ""),
  ).replace(/\n{3,}/g, "\n\n").trim();
}

export function toPlainText(content: string): string {
  return toMarkdown(content).replace(/^#{1,6}\s+/gm, "").replace(/\*\*|__/g, "").trim();
}

export function toHtml(content: string): string {
  if (looksLikeHtml(content)) return content;
  return marked.parse(content, { async: false, gfm: true }) as string;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function truncate(s: string, n: number) {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

// ── Notion blocks ─────────────────────────────────────────────────────────

const rich = (text: string) => {
  const out: { type: "text"; text: { content: string } }[] = [];
  for (let i = 0; i < text.length || i === 0; i += 2000) out.push({ type: "text", text: { content: text.slice(i, i + 2000) } });
  return out;
};

/** Markdown -> Notion block objects (headings, bullets, numbers, to-dos, code, quotes, paragraphs). */
export function markdownToNotionBlocks(md: string): any[] {
  const blocks: any[] = [];
  const lines = toMarkdown(md).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      blocks.push({ object: "block", type: "code", code: { rich_text: rich(code.join("\n")), language: "plain text" } });
      continue;
    }
    if (!line.trim()) continue;
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) {
      const t = `heading_${m[1].length}`;
      blocks.push({ object: "block", type: t, [t]: { rich_text: rich(m[2]) } });
    } else if ((m = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line))) {
      blocks.push({ object: "block", type: "to_do", to_do: { rich_text: rich(m[2]), checked: m[1].toLowerCase() === "x" } });
    } else if ((m = /^\s*[-*]\s+(.*)$/.exec(line))) {
      blocks.push({ object: "block", type: "bulleted_list_item", bulleted_list_item: { rich_text: rich(m[1]) } });
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      blocks.push({ object: "block", type: "numbered_list_item", numbered_list_item: { rich_text: rich(m[1]) } });
    } else if ((m = /^>\s?(.*)$/.exec(line))) {
      blocks.push({ object: "block", type: "quote", quote: { rich_text: rich(m[1]) } });
    } else {
      blocks.push({ object: "block", type: "paragraph", paragraph: { rich_text: rich(line) } });
    }
  }
  return blocks;
}

const plain = (rt: any[] | undefined) => (rt ?? []).map((r) => r?.plain_text ?? r?.text?.content ?? "").join("");

/** Notion block objects -> markdown (unsupported block types are skipped). */
export function notionBlocksToMarkdown(blocks: any[]): string {
  const out: string[] = [];
  for (const b of blocks) {
    const v = b?.[b?.type] ?? {};
    switch (b?.type) {
      case "heading_1": out.push(`# ${plain(v.rich_text)}`); break;
      case "heading_2": out.push(`## ${plain(v.rich_text)}`); break;
      case "heading_3": out.push(`### ${plain(v.rich_text)}`); break;
      case "bulleted_list_item": out.push(`- ${plain(v.rich_text)}`); break;
      case "numbered_list_item": out.push(`1. ${plain(v.rich_text)}`); break;
      case "to_do": out.push(`- [${v.checked ? "x" : " "}] ${plain(v.rich_text)}`); break;
      case "quote": out.push(`> ${plain(v.rich_text)}`); break;
      case "code": out.push("```", plain(v.rich_text), "```"); break;
      case "paragraph": out.push(plain(v.rich_text)); break;
      case "divider": out.push("---"); break;
      default: break;
    }
  }
  return out.join("\n");
}

// ── Atlassian Document Format (Jira Cloud v3) ─────────────────────────────

export function textToAdf(text: string) {
  const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(0, 200);
  return {
    type: "doc", version: 1,
    content: (paras.length ? paras : [""]).map((p) => ({ type: "paragraph", content: p ? [{ type: "text", text: p.slice(0, 30_000) }] : [] })),
  };
}
