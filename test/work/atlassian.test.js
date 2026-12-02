// The Jira and Confluence clients (work/jira.js, work/confluence.js) and the request under them (work/http.js): what
// each asks for, how it signs in on Cloud and on Server / Data Center, and how it reads the answer — against a stubbed
// fetch, nothing leaves the test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import * as jira from "../../work/jira.js";
import * as confluence from "../../work/confluence.js";
import { HttpError, request } from "../../work/http.js";

const CLOUD = { jiraUrl: "https://acme.atlassian.net/", email: "alex@example.com", projects: ["PROJ"] };
const SERVER = { jiraUrl: "https://jira.example.com", confluenceUrl: "https://wiki.example.com/", confluenceSpace: "ENG", projects: ["PROJ"] };

// fetch answered by route (a function of the URL and init → [status, body]); every call kept. settings: the plugin's.
function stub(t, settings, answer, env = { JIRA_TOKEN: "jira-token", CONFLUENCE_TOKEN: undefined }) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? "GET", headers: init.headers, body: init.body });
    const [status, body] = answer(String(url), init);
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  getConfig().plugins.atlassian = structuredClone(settings);
  jira._resetJiraCaches();
  t.after(() => { for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  return calls;
}
const basic = `Basic ${Buffer.from("alex@example.com:jira-token").toString("base64")}`;

test("an HTTP error says its status and body, its URL without the query (a key may ride in it)", async (t) => {
  stub(t, CLOUD, () => [502, "upstream failed"]);
  await assert.rejects(request("https://api.example.com/run?code=secret-key"), (e) => {
    assert.ok(e instanceof HttpError);
    assert.equal(e.status, 502);
    assert.equal(e.message, "HTTP 502 from https://api.example.com/run: upstream failed");
    return true;
  });
});

test("Jira Cloud: Basic auth with the e-mail, the enhanced search paged by token; issues trimmed with their link", async (t) => {
  const calls = stub(t, CLOUD, (url, init) => {
    if (url.endsWith("/rest/api/2/search/jql")) return [200, { issues: [{ key: "PROJ-1", fields: { summary: "S", status: { name: "Open" }, assignee: null, components: [{ name: "Checkout" }] } }], nextPageToken: "p2", isLast: false }];
    if (init.method === "PUT") return [204, ""];
    return [404, "?"];
  });
  const r = await jira.searchIssues("project = PROJ", { maxResults: 5 });
  assert.equal(calls[0].url, "https://acme.atlassian.net/rest/api/2/search/jql");
  assert.equal(calls[0].headers.Authorization, basic);
  assert.deepEqual(JSON.parse(calls[0].body), { jql: "project = PROJ", maxResults: 5, fields: ["summary", "status", "issuetype", "assignee", "reporter", "priority", "labels", "components", "fixVersions", "created", "updated"] });
  assert.deepEqual([r.total, r.more], [null, true]);
  assert.deepEqual([r.issues[0].key, r.issues[0].status, r.issues[0].assignee, r.issues[0].components, r.issues[0].url], ["PROJ-1", "Open", null, ["Checkout"], "https://acme.atlassian.net/browse/PROJ-1"]);
  assert.ok(!("description" in r.issues[0]));
  assert.deepEqual(await jira.updateIssue("PROJ-1", { labels: ["x"] }), { updated: "PROJ-1", url: "https://acme.atlassian.net/browse/PROJ-1" });
  // The next page by its token, the last one ends the paging.
  const second = stub(t, CLOUD, () => [200, { issues: [], isLast: true }]);
  assert.deepEqual(await jira.searchPage("x", { cursor: "p2", expand: ["changelog"] }), { issues: [], total: null, next: null });
  assert.deepEqual(JSON.parse(second[0].body).nextPageToken, "p2");
  assert.equal(JSON.parse(second[0].body).expand, "changelog");
});

test("Jira Server / Data Center: a Bearer token, the classic search paged by startAt", async (t) => {
  const calls = stub(t, SERVER, () => [200, { total: 3, issues: [{ key: "PROJ-1", fields: {} }, { key: "PROJ-2", fields: {} }] }]);
  const page = await jira.searchPage("project = PROJ", { maxResults: 2 });
  assert.equal(calls[0].url, "https://jira.example.com/rest/api/2/search");
  assert.equal(calls[0].headers.Authorization, "Bearer jira-token");
  assert.equal(JSON.parse(calls[0].body).startAt, 0);
  assert.deepEqual([page.total, page.next], [3, 2]);
});

test("Jira: a transition by name in any case or by id; an unknown one names the open ones", async (t) => {
  const calls = stub(t, SERVER, (url, init) => init.method === "POST" ? [204, ""] : [200, { transitions: [{ id: "21", name: "In Progress", to: { name: "In Progress" } }, { id: "31", name: "Done", to: { name: "Done" } }] }]);
  assert.equal((await jira.transitionIssue("PROJ-2", "done")).via, "Done");
  assert.deepEqual(JSON.parse(calls.at(-1).body), { transition: { id: "31" } });
  assert.equal((await jira.transitionIssue("PROJ-2", "21")).via, "In Progress");
  await assert.rejects(jira.transitionIssue("PROJ-2", "Reopen"), /No transition 'Reopen' for PROJ-2\. Open: In Progress, Done/);
});

test("Jira not set up says so before asking anyone; Cloud without the e-mail is not set up", async (t) => {
  const calls = stub(t, SERVER, () => [200, {}], { JIRA_TOKEN: undefined });
  assert.equal(jira.isConfigured(), false);
  await assert.rejects(jira.searchIssues("x"), /Jira is not configured/);
  stub(t, { ...CLOUD, email: "" }, () => [200, {}]);
  assert.equal(jira.isConfigured(), false);
  await assert.rejects(jira.searchIssues("x"), /needs the account's e-mail/);
  assert.equal(calls.length, 0);
});

test("Jira's fields: found by name and type, or named in the settings; a named one that is not there throws", async (t) => {
  const FIELDS = [
    { id: "customfield_10016", name: "Story point estimate" }, { id: "customfield_10020", name: "Sprint", schema: { custom: "com.pyxis.greenhopper.jira:gh-sprint" } },
    { id: "customfield_10014", name: "Epic Link", schema: { custom: "com.pyxis.greenhopper.jira:gh-epic-link" } }, { id: "customfield_10001", name: "Team" },
    { id: "customfield_10099", name: "Squad" },
  ];
  const calls = stub(t, { ...CLOUD, teamField: "team" }, () => [200, FIELDS]);
  assert.deepEqual(await jira.fieldIds(), { storyPoints: "customfield_10016", sprint: "customfield_10020", epicLink: "customfield_10014", acceptance: null, team: "customfield_10001" });
  await jira.fieldIds();
  assert.equal(calls.length, 1, "kept, not asked again");
  stub(t, { ...CLOUD, teamField: "customfield_10099", storyPointsField: "Effort" }, () => [200, FIELDS]);
  await assert.rejects(jira.fieldIds(), /Jira has no field "Effort" \(setting storyPointsField\)/);
  assert.equal(jira.jqlField("customfield_10099"), "cf[10099]");
  assert.equal(jira.fieldText([{ name: "Blue" }]), "Blue");
  assert.equal(jira.fieldText({ value: "Green" }), "Green");
});

test("Jira's board: the setting, else the first Scrum board of the first project", async (t) => {
  const calls = stub(t, CLOUD, () => [200, { values: [{ id: 42, name: "PROJ board" }] }]);
  assert.equal(await jira.boardId(), 42);
  assert.match(calls[0].url, /\/rest\/agile\/1\.0\/board\?projectKeyOrId=PROJ&type=scrum$/);
  stub(t, { ...CLOUD, boardId: "7" }, () => [500, "not asked"]);
  assert.equal(await jira.boardId(), 7);
});

test("Confluence Server: its own address and token, a CQL naming no space stays in the default one, ORDER BY outside the brackets", async (t) => {
  const calls = stub(t, SERVER, () => [200, { results: [{ id: "1", type: "page", title: "T", space: { key: "ENG" }, _links: { webui: "/x/1" }, version: { when: "2026-11-01" } }] }], { JIRA_TOKEN: "jira-token", CONFLUENCE_TOKEN: "wiki-token" });
  const [page] = await confluence.searchPages('title ~ "Deploy" ORDER BY lastmodified DESC');
  const cql = (c) => decodeURIComponent(new URL(c.url).searchParams.get("cql"));
  assert.equal(cql(calls[0]), 'space = "ENG" AND (title ~ "Deploy") ORDER BY lastmodified DESC');
  assert.equal(calls[0].headers.Authorization, "Bearer wiki-token");
  assert.deepEqual(page, { id: "1", type: "page", title: "T", spaceKey: "ENG", url: "https://wiki.example.com/x/1", lastModified: "2026-11-01", by: null, version: null });
  await confluence.searchPages('space = "OPS" AND text ~ "x"');
  assert.equal(cql(calls[1]), 'space = "OPS" AND text ~ "x"');
});

test("Confluence Cloud: the Jira site's /wiki with the same e-mail and token; no default space searches all", async (t) => {
  const calls = stub(t, CLOUD, (url) => {
    const cql = decodeURIComponent(new URL(url).searchParams.get("cql"));
    const ids = cql.includes("title ~") ? ["1", "2"] : ["2", "3"];
    return [200, { results: ids.map((id) => ({ id, title: `p${id}` })) }];
  });
  assert.equal(confluence.confluenceUrl(), "https://acme.atlassian.net/wiki");
  const pages = await confluence.searchPages("container app");
  assert.deepEqual(pages.map((p) => p.id), ["1", "2", "3"]);
  assert.equal(calls[0].headers.Authorization, basic);
  assert.ok(calls[0].url.startsWith("https://acme.atlassian.net/wiki/rest/api/content/search?"));
  assert.deepEqual(calls.map((c) => decodeURIComponent(new URL(c.url).searchParams.get("cql"))), [
    'type = page AND title ~ "container app"',
    'type = page AND text ~ "container app"',
  ]);
  await assert.rejects(confluence.createPage({ title: "x", body: "y" }), /name the space/);
});

test("Confluence: a page as text from its rendered body, as storage whole; plain text written as paragraphs", async (t) => {
  stub(t, SERVER, () => [200, { id: "9", title: "P", space: { key: "ENG" }, version: { number: 4 }, ancestors: [{ title: "Root" }], _links: { webui: "/p/9" }, body: { view: { value: "<h1>A &amp; B</h1><ul><li>one</li><li>two</li></ul>" }, storage: { value: "<p>raw</p>" } } }]);
  const text = await confluence.readPage("9");
  assert.equal(text.body, "A & B\n\n- one\n\n- two");
  assert.deepEqual([text.version, text.ancestors, text.space], [4, ["Root"], "ENG"]);
  assert.equal((await confluence.readPage("9", { format: "storage" })).body, "<p>raw</p>");
  assert.equal(confluence.toStorageBody("a <b\n\nc"), "<p>a &lt;b</p><p>c</p>");
  assert.equal(confluence.toStorageBody("<p>kept</p>"), "<p>kept</p>");
});
