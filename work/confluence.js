// Confluence, the one client: the research and the MCP hub's atlassian server. Confluence Cloud (on Atlassian Cloud
// it lives at the Jira site's /wiki and takes the same e-mail and API token) and Server / Data Center (its own address,
// a personal access token: CONFLUENCE_TOKEN, else JIRA_TOKEN). A search stays in the default space (the plugin's
// setting) unless it names one; with none set it searches every space.
import { request } from "./http.js";
import { atlassianSettings, authHeader, isCloud, secretValue, trimUrl } from "../plugins/atlassian/connection.js";

export const defaultSpace = () => String(atlassianSettings().confluenceSpace ?? "").trim() || null;

// Its address: the setting, or on Atlassian Cloud the Jira site's /wiki.
export function confluenceUrl(s = atlassianSettings()) {
  const own = trimUrl(s.confluenceUrl);
  if (own) return own;
  const jira = trimUrl(s.jiraUrl);
  return jira && isCloud(jira, s) ? `${new URL(jira).origin}/wiki` : null;
}

const token = () => secretValue("CONFLUENCE_TOKEN") ?? secretValue("JIRA_TOKEN");

export function isConfigured() {
  const s = atlassianSettings(), url = confluenceUrl(s);
  return !!(url && token() && (!isCloud(url, s) || String(s.email ?? "").trim()));
}

function base() {
  const url = confluenceUrl(), t = token();
  if (!url || !t) throw new Error("Confluence is not configured: set its address and a token (Settings › Plugins › Jira & Confluence)");
  return { url, auth: authHeader(url, t) };
}

function api(path, opts = {}) {
  const { url, auth } = base();
  return request(`${url}/rest/api${path}`, { ...opts, headers: { Authorization: auth, Accept: "application/json" } });
}

const pageUrl = (links) => `${base().url}${links?.webui ?? ""}`;

const looksLikeCql = (q) => /[=~]|\bAND\b|\bOR\b|ORDER BY/i.test(q);

// The space put in front of a CQL that names none, its ORDER BY kept outside the brackets.
function scoped(cql, space) {
  if (!space || /\bspace\s*(=|in\b)/i.test(cql)) return cql;
  const [, where, order = ""] = cql.match(/^([\s\S]*?)(\s+ORDER BY[\s\S]*)?$/i);
  return `space = "${space}" AND (${where})${order}`;
}

// CQL as it is; free text by title first, then in the text while fewer than five pages came back.
export async function searchPages(query, { limit = 15, space = defaultSpace() } = {}) {
  const search = async (cql) => (await api(`/content/search?cql=${encodeURIComponent(scoped(cql, space))}&limit=${limit}&expand=space,version`)).results ?? [];
  let results;
  if (looksLikeCql(query)) {
    results = await search(query);
  } else {
    const q = query.replace(/"/g, '\\"');
    results = await search(`type = page AND title ~ "${q}"`);
    if (results.length < 5) {
      const seen = new Set(results.map((r) => r.id));
      for (const r of await search(`type = page AND text ~ "${q}"`)) if (!seen.has(r.id)) { seen.add(r.id); results.push(r); }
      results = results.slice(0, limit);
    }
  }
  return results.map((r) => ({ id: r.id, type: r.type, title: r.title, spaceKey: r.space?.key ?? null, url: pageUrl(r._links), lastModified: r.version?.when ?? null,
    by: r.version?.by?.displayName ?? r.version?.by?.publicName ?? null, version: r.version?.number ?? null }));
}

export function htmlText(html) {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|li|h[1-6]|tr|ul|ol|table)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// format "text": the rendered page as plain text, cut at maxChars; "storage": its storage XHTML whole, for an edit.
export async function readPage(pageId, { format = "text", maxChars = 20_000 } = {}) {
  const p = await api(`/content/${encodeURIComponent(pageId)}?expand=${format === "storage" ? "body.storage" : "body.view"},version,space,ancestors`);
  let body = format === "storage" ? p.body?.storage?.value ?? "" : htmlText(p.body?.view?.value ?? "");
  if (format !== "storage" && body.length > maxChars) body = `${body.slice(0, maxChars)}\n\n… (cut, ${body.length} chars in all)`;
  return {
    id: p.id,
    title: p.title,
    space: p.space?.key ?? null,
    version: p.version?.number ?? null,
    ancestors: (p.ancestors ?? []).map((a) => a.title),
    url: pageUrl(p._links),
    body,
  };
}

const escapeXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Storage XHTML as it is; plain text as paragraphs.
export function toStorageBody(text) {
  if (/<[a-z!/][\s\S]*>/i.test(text)) return text;
  return text.split(/\n{2,}/).map((p) => `<p>${escapeXml(p).replace(/\n/g, "<br/>")}</p>`).join("");
}

export async function createPage({ title, body, space = defaultSpace(), parentId }) {
  if (!space) throw new Error("Confluence: name the space for the new page (or set a default space in Settings › Plugins › Jira & Confluence)");
  const page = await api("/content", {
    method: "POST",
    json: {
      type: "page",
      title,
      space: { key: space },
      body: { storage: { value: toStorageBody(body), representation: "storage" } },
      ...(parentId && { ancestors: [{ id: String(parentId) }] }),
    },
  });
  return { id: page.id, url: pageUrl(page._links) };
}

// The whole body is replaced; the version is the current one plus one.
export async function updatePage({ pageId, body, title }) {
  const current = await api(`/content/${encodeURIComponent(pageId)}?expand=version`);
  const page = await api(`/content/${encodeURIComponent(pageId)}`, {
    method: "PUT",
    json: {
      id: String(pageId),
      type: "page",
      title: title ?? current.title,
      version: { number: current.version.number + 1 },
      body: { storage: { value: toStorageBody(body), representation: "storage" } },
    },
  });
  return { id: page.id, version: page.version?.number, url: pageUrl(page._links) };
}

export async function addComment(pageId, body) {
  const c = await api("/content", {
    method: "POST",
    json: { type: "comment", container: { id: String(pageId), type: "page" }, body: { storage: { value: toStorageBody(body), representation: "storage" } } },
  });
  return { id: c.id, url: pageUrl(c._links) };
}

// The signed-in account (the connection test).
export const currentUser = () => api("/user/current");
