/** Notion (internal integration token): export a note as a child page, import a page as markdown. */
import { IntegrationError, field, jsonCall, str, type ConnectorContext, type ConnectorDef, type ResolvedConnection } from "../types";
import { markdownToNotionBlocks, notionBlocksToMarkdown } from "./format";

const NOTION_VERSION = "2022-06-28";
const headers = (conn: ResolvedConnection) => ({ authorization: `Bearer ${conn.secrets.token}`, "notion-version": NOTION_VERSION });

/** Accepts a page id (with or without dashes) or a notion.so URL ending in the id. */
export function notionId(raw: string): string {
  const m = /([0-9a-f]{32})(?:[?#].*)?$/i.exec(raw.replace(/-/g, "").trim());
  if (!m) throw new IntegrationError("invalid_args", "not a Notion page id or link");
  const h = m[1].toLowerCase();
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

async function call(ctx: ConnectorContext, conn: ResolvedConnection, path: string, body?: unknown, method?: string) {
  return jsonCall(ctx, "Notion", { url: `${ctx.endpoints.notion}/v1${path}`, headers: headers(conn), body, method });
}

export const notion: ConnectorDef = {
  id: "notion", name: "Notion", category: "docs", auth: "api_key",
  description: "Export notes to Notion pages and import Notion pages as notes.",
  setup: [
    "Create an internal integration at notion.so/profile/integrations and copy its secret.",
    "In Notion, open the parent page > ••• > Connections and add the integration (it only sees pages shared with it).",
    "Paste the secret and the parent page link or id that exports go under.",
  ],
  docsUrl: "https://developers.notion.com/docs/create-a-notion-integration",
  testOnConnect: true,
  fields: [
    field("token", "Integration secret", { type: "password", secret: true, placeholder: "ntn_...", maxLength: 300 }),
    field("parentPageId", "Parent page (link or id)", { required: false, maxLength: 300 }),
  ],
  prepare: async ({ credentials, config }) => {
    const parent = str({ ...credentials, ...config }, "parentPageId", 300, false).trim();
    return { secrets: { token: str(credentials, "token", 300).trim() }, config: { parentPageId: parent ? notionId(parent) : "" }, account: null };
  },
  test: async (conn, ctx) => {
    const me = await call(ctx, conn, "/users/me");
    let extra = "";
    if (conn.config.parentPageId) {
      await call(ctx, conn, `/pages/${conn.config.parentPageId}`);
      extra = "; parent page is shared with the integration";
    }
    return `Authenticated as ${me?.name ?? me?.bot?.workspace_name ?? "integration"}${extra}`;
  },
  actions: [
    {
      id: "export_note", name: "Export to Notion", description: "Create a Notion page under the parent page.", external: true,
      fields: [field("title", "Title", { maxLength: 300 }), field("content", "Content", { maxLength: 200_000 }), field("parentPageId", "Parent page", { required: false, maxLength: 300 })],
      run: async (a, conn, ctx) => {
        const parentRaw = str(a, "parentPageId", 300, false) || conn.config.parentPageId;
        if (!parentRaw) throw new IntegrationError("invalid_args", "parentPageId is required (or set a parent page)");
        const blocks = markdownToNotionBlocks(str(a, "content", 200_000, false));
        // Notion accepts 100 children per request: create with the first 100, append the rest.
        const page = await call(ctx, conn, "/pages", {
          parent: { page_id: notionId(parentRaw) },
          properties: { title: { title: [{ type: "text", text: { content: str(a, "title", 300).slice(0, 2000) } }] } },
          children: blocks.slice(0, 100),
        });
        for (let i = 100; i < blocks.length && i < 1000; i += 100) await call(ctx, conn, `/blocks/${page.id}/children`, { children: blocks.slice(i, i + 100) }, "PATCH");
        return { id: page.id, url: page.url, blocks: Math.min(blocks.length, 1000) };
      },
    },
    {
      id: "import_note", name: "Import from Notion", description: "Read a page (shared with the integration) as markdown.", external: false,
      fields: [field("pageId", "Page link or id", { maxLength: 300 })],
      run: async (a, conn, ctx) => {
        const id = notionId(str(a, "pageId", 300));
        const page = await call(ctx, conn, `/pages/${id}`);
        const titleProp = Object.values(page?.properties ?? {}).find((p: any) => p?.type === "title") as any;
        const title = (titleProp?.title ?? []).map((t: any) => t.plain_text ?? "").join("") || "Untitled";
        const blocks: any[] = [];
        let cursor: string | undefined;
        for (let pages = 0; pages < 10; pages++) {
          const r = await call(ctx, conn, `/blocks/${id}/children?page_size=100${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ""}`);
          blocks.push(...(r?.results ?? []));
          if (!r?.has_more) break;
          cursor = r.next_cursor;
        }
        return { title, content: notionBlocksToMarkdown(blocks), sourceUrl: page?.url ?? null };
      },
    },
  ],
};
