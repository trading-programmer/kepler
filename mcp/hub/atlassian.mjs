// atlassian: the owner's Jira and Confluence, over work/jira.js and work/confluence.js — the address, sign-in, projects
// and default space are the atlassian plugin's settings, the tokens JIRA_TOKEN / CONFLUENCE_TOKEN.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import * as jira from "../../work/jira.js";
import * as confluence from "../../work/confluence.js";
import { toolbox } from "./shared/tools.mjs";

const JIRA_WRITE = "I confirm this Jira write";
const CONFLUENCE_WRITE = "I confirm this Confluence write";

export function build({ readOnly = false } = {}) {
  const server = new McpServer({ name: "kepler-atlassian", version: "1.0.0" });
  const tools = toolbox(server, { readOnly });

  // ---------------------------------------------------------------- Jira

  tools.read("jira_search", {
    description: "Search Jira issues by JQL (the owner's own: assignee = currentUser()). Returns trimmed issues; total is null on Jira Cloud.",
    inputSchema: {
      jql: z.string().describe("JQL, e.g. 'project = PROJ AND statusCategory != Done ORDER BY updated DESC'"),
      maxResults: z.number().int().min(1).max(100).optional().describe("Default 20"),
      includeDescription: z.boolean().optional().describe("Include full descriptions (default false to keep output small)"),
    },
  }, ({ jql, maxResults, includeDescription }) => jira.searchIssues(jql, { maxResults, includeDescription }));

  tools.read("jira_get_issue", {
    description: "Get a single Jira issue with description, acceptance criteria, recent comments and the transitions open to it.",
    inputSchema: {
      key: z.string().describe("Issue key, e.g. PROJ-123"),
      maxComments: z.number().int().min(0).max(50).optional().describe("Most recent comments to include (default 10)"),
    },
  }, ({ key, maxComments }) => jira.getIssue(key, { maxComments }));

  tools.write("jira_create_issue", {
    description: "Create a Jira issue. The project defaults to the first one the owner follows.",
    inputSchema: {
      summary: z.string(),
      description: z.string().optional(),
      issueType: z.string().describe('e.g. "Bug", "Story", "Task"'),
      project: z.string().optional().describe("Project key; default: the first project followed"),
      components: z.array(z.string()).optional(),
      labels: z.array(z.string()).optional(),
      extraFields: z.record(z.string(), z.any()).optional().describe("Raw additional fields merged into the create payload"),
    },
    confirm: JIRA_WRITE,
    what: (a) => `create a ${a.issueType} in ${a.project ?? jira.projects()[0] ?? "(no project)"}: "${a.summary}"`,
  }, (a) => jira.createIssue(a));

  tools.write("jira_update_issue", {
    description: "Update fields of a Jira issue (raw fields payload, e.g. { labels: ['backend'] }).",
    inputSchema: { key: z.string(), fields: z.record(z.string(), z.any()) },
    confirm: JIRA_WRITE,
    what: (a) => `update ${a.key}: ${Object.keys(a.fields ?? {}).join(", ")}`,
  }, ({ key, fields }) => jira.updateIssue(key, fields));

  tools.write("jira_comment", {
    description: "Add a comment to a Jira issue.",
    inputSchema: { key: z.string(), body: z.string() },
    confirm: JIRA_WRITE,
    what: (a) => `comment on ${a.key}: "${a.body}"`,
  }, ({ key, body }) => jira.addComment(key, body));

  tools.write("jira_transition", {
    description: "Transition a Jira issue by the transition's name (any case) or id; jira_get_issue lists the open ones.",
    inputSchema: { key: z.string(), transition: z.string() },
    confirm: JIRA_WRITE,
    what: (a) => `move ${a.key} via "${a.transition}"`,
  }, ({ key, transition }) => jira.transitionIssue(key, transition));

  // ---------------------------------------------------------------- Confluence

  tools.read("confluence_search", {
    description: 'Search Confluence by CQL or free text (free text: titles first, then the text). Scoped to the default space, when one is set, unless it names one (space = "X").',
    inputSchema: {
      cql: z.string().describe("CQL, e.g. 'title ~ \"Stage Deployment\"' or 'text ~ \"container app\"', or plain words"),
      limit: z.number().int().min(1).max(50).optional().describe("Default 15"),
    },
  }, ({ cql, limit }) => confluence.searchPages(cql, { limit }));

  tools.read("confluence_get_page", {
    description: "Get a Confluence page by id with its space, version and path. format 'text' (default): the page as plain text, cut at 20k chars; 'storage': its storage XHTML whole, to edit it.",
    inputSchema: { pageId: z.string(), format: z.enum(["text", "storage"]).optional() },
  }, ({ pageId, format }) => confluence.readPage(pageId, { format }));

  tools.write("confluence_create_page", {
    description: "Create a Confluence page.",
    inputSchema: {
      title: z.string(),
      storageBody: z.string().describe("Body in Confluence storage format (XHTML), or plain text (made paragraphs)"),
      space: z.string().optional().describe("Space key; default: the default space"),
      parentPageId: z.string().optional(),
    },
    confirm: CONFLUENCE_WRITE,
    what: (a) => `create page "${a.title}" in ${a.space ?? confluence.defaultSpace() ?? "(no space)"}${a.parentPageId ? ` under ${a.parentPageId}` : ""}`,
  }, ({ title, storageBody, space, parentPageId }) => confluence.createPage({ title, body: storageBody, space, parentId: parentPageId }));

  tools.write("confluence_update_page", {
    description: "Replace a Confluence page's body (storage format; read it first with format 'storage' and keep what should stay). Bumps the version.",
    inputSchema: {
      pageId: z.string(),
      storageBody: z.string(),
      title: z.string().optional().describe("Keep current title if omitted"),
    },
    confirm: CONFLUENCE_WRITE,
    what: (a) => `replace the body of page ${a.pageId}${a.title ? ` and retitle it "${a.title}"` : ""}`,
  }, ({ pageId, storageBody, title }) => confluence.updatePage({ pageId, body: storageBody, title }));

  tools.write("confluence_add_comment", {
    description: "Add a comment to a Confluence page.",
    inputSchema: { pageId: z.string(), body: z.string() },
    confirm: CONFLUENCE_WRITE,
    what: (a) => `comment on page ${a.pageId}: "${a.body}"`,
  }, ({ pageId, body }) => confluence.addComment(pageId, body));

  return server;
}
