// Jira, the one client: the sprint sync, the team stories, the research, the MCP hub's atlassian server and the
// plugins that read it. Jira Cloud and Jira Server / Data Center, over REST v2 and the agile API; the address, the sign-in and the
// projects come from the atlassian plugin's settings (plugins/atlassian/connection.js), the token from JIRA_TOKEN.
import { request } from "./http.js";
import { atlassianSettings, authHeader, isCloud, listSetting, secretValue, trimUrl } from "../plugins/atlassian/connection.js";

const ISSUE_FIELDS = ["summary", "status", "issuetype", "assignee", "reporter", "priority", "labels", "components", "fixVersions", "created", "updated"];

export const baseUrl = () => trimUrl(atlassianSettings().jiraUrl);
export const projects = () => listSetting(atlassianSettings().projects);

export function isConfigured() {
  const s = atlassianSettings(), url = trimUrl(s.jiraUrl);
  if (!url || !secretValue("JIRA_TOKEN")) return false;
  return !isCloud(url, s) || !!String(s.email ?? "").trim();
}

function connection() {
  const url = baseUrl(), token = secretValue("JIRA_TOKEN");
  if (!url || !token) throw new Error("Jira is not configured: set its address and JIRA_TOKEN (Settings › Plugins › Jira & Confluence)");
  return { url, auth: authHeader(url, token) };
}

export const jiraIsCloud = () => isCloud(connection().url);

// Any Jira REST path (/rest/api/2/…, /rest/agile/1.0/…, /rest/greenhopper/…), answered as JSON.
export function jiraJson(path, { method = "GET", json, timeoutMs } = {}) {
  const { url, auth } = connection();
  return request(`${url}${path}`, { method, json, timeoutMs, headers: { Authorization: auth, Accept: "application/json" } });
}

export const browseUrl = (key) => `${baseUrl()}/browse/${key}`;
const issuePath = (key) => `/rest/api/2/issue/${encodeURIComponent(key)}`;

// ── the fields every Jira site names its own way ──
// The site's ids of story points, sprint, epic link, acceptance criteria and team, found in GET /rest/api/2/field by
// name or type and kept FIELDS_MS, or named in the settings (an id like customfield_10016, or the field's name).
const FIELDS_MS = 6 * 3600_000;
const ROLES = {
  storyPoints: { setting: "storyPointsField", find: [(f) => /^story points$/i.test(f.name), (f) => /^story point estimate$/i.test(f.name)] },
  sprint: { setting: "sprintField", find: [(f) => f.schema?.custom === "com.pyxis.greenhopper.jira:gh-sprint", (f) => /^sprint$/i.test(f.name)] },
  epicLink: { setting: "epicLinkField", find: [(f) => f.schema?.custom === "com.pyxis.greenhopper.jira:gh-epic-link", (f) => /^epic link$/i.test(f.name)] },
  acceptance: { setting: "acceptanceField", find: [(f) => /^acceptance criteria$/i.test(f.name)] },
  team: { setting: "teamField", find: [] }, // only when the owner names it: a board several teams share
};
let fieldCache = null;

export async function fieldIds() {
  const s = atlassianSettings();
  const key = JSON.stringify([baseUrl(), ...Object.values(ROLES).map((r) => s[r.setting] ?? "")]);
  if (fieldCache?.key === key && Date.now() - fieldCache.at < FIELDS_MS) return fieldCache.ids;
  const list = await jiraJson("/rest/api/2/field");
  const ids = {};
  for (const [role, r] of Object.entries(ROLES)) {
    const want = String(s[r.setting] ?? "").trim();
    if (want) {
      const f = list.find((x) => x.id === want || String(x.name).toLowerCase() === want.toLowerCase());
      if (!f) throw new Error(`Jira has no field "${want}" (setting ${r.setting})`);
      ids[role] = f.id;
    } else {
      ids[role] = r.find.reduce((found, test) => found ?? list.find(test)?.id ?? null, null);
    }
  }
  fieldCache = { key, at: Date.now(), ids };
  return ids;
}

// A field id as JQL names it: customfield_10001 → cf[10001].
export const jqlField = (id) => {
  const m = /^customfield_(\d+)$/.exec(id);
  return m ? `cf[${m[1]}]` : id;
};

// A team or select field's value as text: an Atlassian team, an option ({ name } | { value } | { title }) or text.
export function fieldText(v) {
  if (Array.isArray(v)) v = v[0];
  if (v == null || v === "") return null;
  if (typeof v !== "object") return String(v);
  return v.name ?? v.value ?? v.title ?? null;
}

// The acceptance criteria as text: a checklist's items ticked or not, or the field's text.
export function acceptanceText(v) {
  if (Array.isArray(v)) return v.map((c) => (typeof c === "object" ? `- [${c.checked ? "x" : " "}] ${c.name ?? c.value ?? ""}` : `- ${c}`)).join("\n") || null;
  return v ? String(v) : null;
}

// ── the board ──
// The board whose sprint is the owner's: the setting, else the first Scrum board of the first project followed.
let boardCache = null;
export async function boardId() {
  const own = String(atlassianSettings().boardId ?? "").trim();
  if (own) {
    if (!/^\d+$/.test(own)) throw new Error(`Jira board id must be a number, not "${own}"`);
    return Number(own);
  }
  const project = projects()[0];
  if (!project) throw new Error("Jira: set a project key or a board id (Settings › Plugins › Jira & Confluence)");
  if (boardCache?.project === project && boardCache.url === baseUrl()) return boardCache.id;
  const r = await jiraJson(`/rest/agile/1.0/board?projectKeyOrId=${encodeURIComponent(project)}&type=scrum`);
  const b = r.values?.[0];
  if (!b) throw new Error(`Jira: project ${project} has no Scrum board; set the board id (Settings › Plugins › Jira & Confluence)`);
  boardCache = { project, url: baseUrl(), id: b.id };
  return b.id;
}

export function _resetJiraCaches() {
  fieldCache = null;
  boardCache = null;
}

// ── search ──
// One page of a JQL search. Cloud: the enhanced search (POST /rest/api/2/search/jql, paged by nextPageToken; the old
// /search is retired there). Server / Data Center: POST /rest/api/2/search, paged by startAt. cursor: none for the first
// page, then the page's `next` (null after the last).
export async function searchPage(jql, { fields = ISSUE_FIELDS, expand = [], maxResults = 50, cursor = null, timeoutMs } = {}) {
  if (jiraIsCloud()) {
    const r = await jiraJson("/rest/api/2/search/jql", {
      method: "POST", timeoutMs,
      json: { jql, maxResults, fields, ...(expand.length && { expand: expand.join(",") }), ...(cursor && { nextPageToken: cursor }) },
    });
    return { issues: r.issues ?? [], total: null, next: r.isLast ? null : r.nextPageToken ?? null };
  }
  const startAt = cursor ?? 0;
  const r = await jiraJson("/rest/api/2/search", { method: "POST", timeoutMs, json: { jql, startAt, maxResults, fields, ...(expand.length && { expand }) } });
  const issues = r.issues ?? [];
  const seen = startAt + issues.length;
  return { issues, total: r.total ?? null, next: issues.length && seen < (r.total ?? 0) ? seen : null };
}

function trimIssue(issue, ids) {
  const f = issue.fields ?? {};
  return {
    key: issue.key,
    summary: f.summary,
    type: f.issuetype?.name,
    status: f.status?.name,
    assignee: f.assignee?.displayName ?? null,
    reporter: f.reporter?.displayName,
    priority: f.priority?.name,
    labels: f.labels,
    components: f.components?.map((c) => c.name),
    fixVersions: f.fixVersions?.map((v) => v.name),
    created: f.created,
    updated: f.updated,
    url: browseUrl(issue.key),
    ...("description" in f && { description: f.description ?? null }),
    ...(ids?.acceptance && f[ids.acceptance] != null && { acceptanceCriteria: acceptanceText(f[ids.acceptance]) }),
  };
}

const detailFields = (ids) => ["description", ...(ids.acceptance ? [ids.acceptance] : [])];

// The first page of a search, trimmed. total: null on Cloud (its search counts nothing); more: whether pages follow.
export async function searchIssues(jql, { maxResults = 20, includeDescription = false } = {}) {
  const ids = includeDescription ? await fieldIds() : null;
  const r = await searchPage(jql, { maxResults, fields: includeDescription ? [...ISSUE_FIELDS, ...detailFields(ids)] : ISSUE_FIELDS });
  return { total: r.total, more: r.next != null, issues: r.issues.map((i) => trimIssue(i, ids)) };
}

// One issue with its description, acceptance criteria, its latest comments and the transitions open to it.
export async function getIssue(key, { maxComments = 10 } = {}) {
  const ids = await fieldIds();
  const issue = await jiraJson(`${issuePath(key)}?expand=transitions&fields=${[...ISSUE_FIELDS, ...detailFields(ids), "comment"].join(",")}`);
  const comments = (issue.fields?.comment?.comments ?? [])
    .slice(-maxComments)
    .map((c) => ({ author: c.author?.displayName, created: c.created, body: c.body }));
  return { ...trimIssue(issue, ids), comments, transitions: (issue.transitions ?? []).map((t) => ({ id: t.id, name: t.name, to: t.to?.name })) };
}

// One issue as a card shows it — key, summary, status with its category (new, indeterminate, done), type, assignee —
// in one light read; null when Jira has no such issue (or the sign-in may not see it).
export async function issueBrief(key) {
  try {
    const issue = await jiraJson(`${issuePath(key)}?fields=summary,status,issuetype,assignee`, { timeoutMs: 10_000 });
    const f = issue.fields ?? {};
    return { key: issue.key, summary: f.summary ?? null, status: f.status?.name ?? null, statusCategory: f.status?.statusCategory?.key ?? null,
      type: f.issuetype?.name ?? null, assignee: f.assignee?.displayName ?? null, url: browseUrl(issue.key) };
  } catch (e) {
    if (e.status === 404 || e.response?.status === 404) return null;
    throw e;
  }
}

// project: the first project followed unless named.
export async function createIssue({ summary, description, issueType, project = projects()[0], components, labels, extraFields }) {
  if (!project) throw new Error("Jira: name the project (or set one in Settings › Plugins › Jira & Confluence)");
  const fields = {
    project: { key: project },
    issuetype: { name: issueType },
    summary,
    ...(components?.length && { components: components.map((name) => ({ name })) }),
    ...(description && { description }),
    ...(labels && { labels }),
    ...extraFields,
  };
  const created = await jiraJson("/rest/api/2/issue", { method: "POST", json: { fields } });
  return { key: created.key, url: browseUrl(created.key) };
}

export async function updateIssue(key, fields) {
  await jiraJson(issuePath(key), { method: "PUT", json: { fields } });
  return { updated: key, url: browseUrl(key) };
}

export async function addComment(key, body) {
  const c = await jiraJson(`${issuePath(key)}/comment`, { method: "POST", json: { body } });
  return { id: c.id, created: c.created, url: browseUrl(key) };
}

export async function transitions(key) {
  const r = await jiraJson(`${issuePath(key)}/transitions`);
  return r.transitions.map((t) => ({ id: t.id, name: t.name, to: t.to?.name }));
}

// By the transition's id or its name (any case).
export async function transitionIssue(key, transition) {
  const open = await transitions(key);
  const want = String(transition).toLowerCase();
  const match = open.find((t) => t.id === String(transition) || t.name.toLowerCase() === want);
  if (!match) throw new Error(`No transition '${transition}' for ${key}. Open: ${open.map((t) => t.name).join(", ") || "none"}`);
  await jiraJson(`${issuePath(key)}/transitions`, { method: "POST", json: { transition: { id: match.id } } });
  return { transitioned: key, via: match.name, to: match.to, url: browseUrl(key) };
}

// The signed-in account (the connection test).
export const myself = () => jiraJson("/rest/api/2/myself");
