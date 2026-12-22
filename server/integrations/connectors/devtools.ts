/** Developer trackers: GitHub (personal access token), Linear (API key), Jira Cloud (email + API token). */
import { IntegrationError, field, jsonCall, str, type ConnectorContext, type ConnectorDef, type ResolvedConnection } from "../types";
import { textToAdf, toMarkdown, toPlainText } from "./format";

// ── GitHub ────────────────────────────────────────────────────────────────

const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const gh = (conn: ResolvedConnection) => ({
  authorization: `Bearer ${conn.secrets.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28",
});
function repoOf(a: Record<string, any>, conn: ResolvedConnection) {
  const repo = (str(a, "repo", 140, false) || conn.config.defaultRepo || "").trim();
  if (!REPO_RE.test(repo)) throw new IntegrationError("invalid_args", "repo must be owner/name (or set a default repository)");
  return repo;
}

export const github: ConnectorDef = {
  id: "github", name: "GitHub", category: "developer", auth: "api_key",
  description: "Create issues and comments from notes.",
  setup: [
    "Create a fine-grained personal access token at github.com/settings/personal-access-tokens.",
    "Grant it access to the repositories you want and the \"Issues: Read and write\" permission (and \"Metadata: Read\").",
    "Optionally set a default repository (owner/name).",
  ],
  docsUrl: "https://docs.github.com/en/rest/issues/issues#create-an-issue",
  testOnConnect: true,
  fields: [
    field("token", "Personal access token", { type: "password", secret: true, placeholder: "github_pat_...", maxLength: 300 }),
    field("defaultRepo", "Default repository", { required: false, placeholder: "owner/name", maxLength: 140 }),
  ],
  prepare: async ({ credentials, config }) => {
    const token = str(credentials, "token", 300).trim();
    const defaultRepo = str({ ...credentials, ...config }, "defaultRepo", 140, false).trim();
    if (defaultRepo && !REPO_RE.test(defaultRepo)) throw new IntegrationError("invalid_args", "default repository must be owner/name");
    return { secrets: { token }, config: { defaultRepo }, account: null };
  },
  test: async (conn, ctx) => {
    const me = await jsonCall(ctx, "GitHub", { url: `${ctx.endpoints.github}/user`, headers: gh(conn) });
    return `Authenticated as ${me?.login ?? "unknown"}`;
  },
  actions: [
    {
      id: "create_issue", name: "Create issue", description: "Open an issue in a repository.", external: true,
      fields: [field("title", "Title", { maxLength: 256 }), field("body", "Description", { required: false, maxLength: 60_000 }), field("repo", "Repository", { required: false, placeholder: "owner/name", maxLength: 140 }), field("labels", "Labels", { required: false, maxLength: 500, hint: "Comma separated" })],
      run: async (a, conn, ctx) => {
        const repo = repoOf(a, conn);
        const labels = (Array.isArray(a.labels) ? a.labels : String(a.labels ?? "").split(",")).map((x: string) => String(x).trim()).filter(Boolean).slice(0, 20);
        const r = await jsonCall(ctx, "GitHub", {
          url: `${ctx.endpoints.github}/repos/${repo}/issues`, headers: gh(conn),
          body: { title: str(a, "title", 256), body: toMarkdown(str(a, "body", 60_000, false)), ...(labels.length ? { labels } : {}) },
        });
        return { number: r.number, url: r.html_url, repo };
      },
    },
    {
      id: "add_comment", name: "Comment on issue", description: "Add a comment to an issue or pull request.", external: true,
      fields: [field("issue", "Issue number", { type: "number", maxLength: 10 }), field("body", "Comment", { maxLength: 60_000 }), field("repo", "Repository", { required: false, maxLength: 140 })],
      run: async (a, conn, ctx) => {
        const repo = repoOf(a, conn);
        const n = Number(a.issue);
        if (!Number.isInteger(n) || n < 1) throw new IntegrationError("invalid_args", "issue must be a positive number");
        const r = await jsonCall(ctx, "GitHub", { url: `${ctx.endpoints.github}/repos/${repo}/issues/${n}/comments`, headers: gh(conn), body: { body: toMarkdown(str(a, "body", 60_000)) } });
        return { id: r.id, url: r.html_url };
      },
    },
    {
      id: "list_repos", name: "List repositories", description: "Repositories the token can access (most recently updated first).", external: false, fields: [],
      run: async (_a, conn, ctx) => {
        const r = await jsonCall(ctx, "GitHub", { url: `${ctx.endpoints.github}/user/repos?per_page=50&sort=updated`, headers: gh(conn) });
        return { repos: (Array.isArray(r) ? r : []).map((x: any) => ({ fullName: x.full_name, private: !!x.private, url: x.html_url })) };
      },
    },
  ],
};

// ── Linear ────────────────────────────────────────────────────────────────

async function linearQuery(ctx: ConnectorContext, conn: ResolvedConnection, query: string, variables: Record<string, unknown> = {}) {
  const r = await jsonCall(ctx, "Linear", { url: `${ctx.endpoints.linear}/graphql`, headers: { authorization: conn.secrets.apiKey }, body: { query, variables } });
  if (r?.errors?.length) {
    const msg = String(r.errors[0]?.message ?? "error");
    throw new IntegrationError(/auth/i.test(msg) ? "unauthorized" : "rejected", `Linear: ${msg.slice(0, 200)}`);
  }
  return r?.data;
}

export const linear: ConnectorDef = {
  id: "linear", name: "Linear", category: "developer", auth: "api_key",
  description: "Create Linear issues from notes.",
  setup: ["Create a personal API key in Linear > Settings > Security & access > Personal API keys.", "Paste it and choose the default team key or id."],
  docsUrl: "https://linear.app/developers/graphql",
  testOnConnect: true,
  fields: [
    field("apiKey", "API key", { type: "password", secret: true, placeholder: "lin_api_...", maxLength: 200 }),
    field("teamId", "Default team id", { required: false, maxLength: 100, hint: "Use \"List teams\" after connecting to find it" }),
  ],
  prepare: async ({ credentials, config }) => ({
    secrets: { apiKey: str(credentials, "apiKey", 200).trim() },
    config: { teamId: str({ ...credentials, ...config }, "teamId", 100, false).trim() },
    account: null,
  }),
  test: async (conn, ctx) => {
    const d = await linearQuery(ctx, conn, "query { viewer { id name email } }");
    return `Authenticated as ${d?.viewer?.name ?? "unknown"}`;
  },
  actions: [
    {
      id: "create_issue", name: "Create issue", description: "Create an issue in a team.", external: true,
      fields: [field("title", "Title", { maxLength: 255 }), field("body", "Description", { required: false, maxLength: 60_000 }), field("teamId", "Team id", { required: false, maxLength: 100 })],
      run: async (a, conn, ctx) => {
        const teamId = str(a, "teamId", 100, false) || conn.config.teamId;
        if (!teamId) throw new IntegrationError("invalid_args", "teamId is required (or set a default team)");
        const d = await linearQuery(ctx, conn,
          "mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier url } } }",
          { input: { teamId, title: str(a, "title", 255), description: toMarkdown(str(a, "body", 60_000, false)) } });
        if (!d?.issueCreate?.success) throw new IntegrationError("rejected", "Linear did not create the issue");
        return d.issueCreate.issue;
      },
    },
    {
      id: "list_teams", name: "List teams", description: "Teams this key can create issues in.", external: false, fields: [],
      run: async (_a, conn, ctx) => ({ teams: (await linearQuery(ctx, conn, "query { teams(first: 50) { nodes { id key name } } }"))?.teams?.nodes ?? [] }),
    },
  ],
};

// ── Jira Cloud ────────────────────────────────────────────────────────────

const JIRA_SITE = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;
const jiraBase = (conn: ResolvedConnection, ctx: ConnectorContext) => (ctx.strictHosts ? `https://${conn.config.site}` : conn.config.siteUrl || `https://${conn.config.site}`);
const jiraAuth = (conn: ResolvedConnection) => ({ authorization: `Basic ${Buffer.from(`${conn.config.email}:${conn.secrets.apiToken}`).toString("base64")}`, accept: "application/json" });

export const jira: ConnectorDef = {
  id: "jira", name: "Jira Cloud", category: "developer", auth: "api_key",
  description: "Create Jira issues from notes.",
  setup: [
    "Create an API token at id.atlassian.com/manage-profile/security/api-tokens.",
    "Enter your site (yourcompany.atlassian.net), your Atlassian account email and the token.",
    "Set the default project key (for example OPS) and issue type (Task).",
  ],
  docsUrl: "https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post",
  testOnConnect: true,
  fields: [
    field("site", "Site", { placeholder: "yourcompany.atlassian.net", maxLength: 100 }),
    field("email", "Account email", { type: "email", maxLength: 200 }),
    field("apiToken", "API token", { type: "password", secret: true, maxLength: 500 }),
    field("projectKey", "Default project key", { required: false, placeholder: "OPS", maxLength: 20 }),
    field("issueType", "Default issue type", { required: false, placeholder: "Task", maxLength: 60 }),
  ],
  prepare: async ({ credentials, config }, ctx) => {
    const all = { ...config, ...credentials };
    const site = str(all, "site", 100).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    // Only Atlassian Cloud hosts: the token is sent there, so an arbitrary host would leak it.
    if (ctx.strictHosts && !JIRA_SITE.test(site)) throw new IntegrationError("invalid_args", "site must be <name>.atlassian.net");
    const projectKey = str(all, "projectKey", 20, false).trim().toUpperCase();
    if (projectKey && !/^[A-Z][A-Z0-9_]{0,19}$/.test(projectKey)) throw new IntegrationError("invalid_args", "project key looks invalid");
    return {
      secrets: { apiToken: str(all, "apiToken", 500).trim() },
      config: { site, email: str(all, "email", 200).trim(), projectKey, issueType: str(all, "issueType", 60, false).trim() || "Task", ...(ctx.strictHosts ? {} : { siteUrl: String(all.siteUrl ?? "") }) },
      account: site,
    };
  },
  test: async (conn, ctx) => {
    const me = await jsonCall(ctx, "Jira", { url: `${jiraBase(conn, ctx)}/rest/api/3/myself`, headers: jiraAuth(conn) });
    return `Authenticated as ${me?.displayName ?? me?.emailAddress ?? "unknown"}`;
  },
  actions: [{
    id: "create_issue", name: "Create issue", description: "Create an issue in a project.", external: true,
    fields: [field("title", "Summary", { maxLength: 255 }), field("body", "Description", { required: false, maxLength: 30_000 }), field("projectKey", "Project key", { required: false, maxLength: 20 }), field("issueType", "Issue type", { required: false, maxLength: 60 })],
    run: async (a, conn, ctx) => {
      const projectKey = (str(a, "projectKey", 20, false) || conn.config.projectKey || "").toUpperCase();
      if (!/^[A-Z][A-Z0-9_]{0,19}$/.test(projectKey)) throw new IntegrationError("invalid_args", "projectKey is required (or set a default project)");
      const r = await jsonCall(ctx, "Jira", {
        url: `${jiraBase(conn, ctx)}/rest/api/3/issue`, headers: jiraAuth(conn),
        body: { fields: { project: { key: projectKey }, issuetype: { name: str(a, "issueType", 60, false) || conn.config.issueType || "Task" }, summary: str(a, "title", 255).replace(/[\r\n]+/g, " "), description: textToAdf(toPlainText(str(a, "body", 30_000, false))) } },
      });
      return { key: r.key, id: r.id, url: `https://${conn.config.site}/browse/${r.key}` };
    },
  }],
};
