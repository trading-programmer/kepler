// The teams' stories (jira/teamStories.js) and their knowledge (assistant/jiraKnowledge.js): what a run asks Jira, what
// it keeps of a story and of what happened to it, which facts each story owes, and how they are written and settled.
// core/db.js is in memory under node --test; Jira and the writer are stubs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { getMeta, readJiraStoryEventsSince, readOwedJiraStories } from "../../core/db.js";
import { syncTeamStories, storyOf, activeSprint, followJql, storiesByTeam, openStoriesOf, LAST_RUN } from "../../jira/teamStories.js";
import { keepJiraKnowledge, knowledgePrompt, parseFacts } from "../../assistant/jiraKnowledge.js";

const IDS = { storyPoints: "customfield_10016", sprint: "customfield_10020", epicLink: null, acceptance: "customfield_10050", team: "customfield_10001" };
getConfig().plugins.atlassian = { jiraUrl: "https://acme.atlassian.net", email: "alex@example.com", projects: ["PROJ"] };

const SPRINT = { id: 7, name: "Sprint 7", state: "active", boardId: 3 };
const OLD = "com.atlassian.greenhopper.service.sprint.Sprint@1[id=6,rapidViewId=3,state=CLOSED,name=Sprint 6,startDate=x,sequence=6]";
const issue = (key, { team = "Blue", status = "Open", sprint = [SPRINT], created = "2026-11-26T08:00:00.000+0100", resolved = null, resolution = null, history = [], type = "Story" } = {}) => ({
  key,
  fields: {
    summary: `Story ${key}`, status: { name: status }, issuetype: { name: type, hierarchyLevel: type === "Epic" ? 1 : 0 }, customfield_10001: team && { id: "t1", name: team },
    components: [{ name: "Checkout" }], assignee: { displayName: "Sam Rivera" }, creator: { displayName: "Priya Nair" }, description: "Pays with a saved card.",
    customfield_10050: [{ name: "Works offline", checked: true }, { name: "Documented", checked: false }], parent: { key: "PROJ-1", fields: { issuetype: { name: "Epic", hierarchyLevel: 1 } } },
    customfield_10020: sprint, created, updated: "2026-11-26T10:00:00.000+0100", resolutiondate: resolved, resolution: resolution && { name: resolution },
  },
  changelog: { histories: history },
});
const change = (at, field, from, to) => ({ created: at, author: { displayName: "Jonas Weber" }, items: [{ field, fromString: from, toString: to }, { field: "Rank" }] });
const owed = () => Object.fromEntries(readOwedJiraStories(50).map((s) => [s.key, [s.owesNew, s.owesDone]]));

test("a story as kept: its team, acceptance criteria as a checklist, the parent epic, Jira's times in UTC, the running sprint", () => {
  const s = storyOf(issue("PROJ-2", { resolved: "2026-11-26T12:30:00.000+0100", resolution: "Won't Do" }), IDS);
  assert.equal(s.team, "Blue");
  assert.equal(s.acceptance, "- [x] Works offline\n- [ ] Documented");
  assert.equal(s.epicKey, "PROJ-1");
  assert.equal(s.created, "2026-11-26T07:00:00.000Z");
  assert.equal(s.resolved, "2026-11-26T11:30:00.000Z");
  assert.equal(s.sprint, "Sprint 7");
  // Server / Data Center's sprint strings; no team field: no team.
  assert.equal(activeSprint([OLD, OLD.replace("CLOSED", "ACTIVE").replace("Sprint 6", "Sprint 8")]), "Sprint 8");
  assert.equal(activeSprint([OLD]), null);
  assert.equal(storyOf(issue("PROJ-3"), { ...IDS, team: null }).team, null);
});

test("the JQL follows the projects and the owner's filter, without sub-tasks; on a shared board only issues with a team", () => {
  const s = getConfig().plugins.atlassian;
  assert.equal(followJql(IDS), 'project in ("PROJ") AND issuetype in standardIssueTypes() AND cf[10001] is not EMPTY');
  s.jql = "component = Checkout";
  assert.equal(followJql({ ...IDS, team: null }), 'project in ("PROJ") AND (component = Checkout) AND issuetype in standardIssueTypes()');
  delete s.jql;
  s.projects = [];
  assert.throws(() => followJql(IDS), /set the projects to follow/);
  s.projects = ["PROJ"];
});

test("the teams to pick: what the sync stored at once; else Jira's stories of 90 days in large pages, kept 10 minutes", async () => {
  const asked = [];
  const pages = [[issue("PROJ-2", { team: "Blue" }), issue("PROJ-3", { team: "Red" })], [issue("PROJ-4", { team: "Red" }), issue("PROJ-5", { team: null })]];
  const search = async (jql, { cursor, fields, maxResults }) => {
    asked.push({ jql, cursor, fields, maxResults });
    const i = cursor ?? 0;
    return { issues: pages[i], next: i + 1 < pages.length ? i + 1 : null };
  };
  const { listTeams } = await import("../../jira/teamStories.js");
  // Stored: no question to Jira.
  const stored = [{ name: "Green", stories: 7 }];
  assert.deepEqual(await listTeams({ search, ids: IDS, stored: () => stored }), stored);
  assert.equal(asked.length, 0);
  // Nothing stored yet: Jira, every page, busiest first.
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.deepEqual(await listTeams({ search, ids: IDS, stored: () => [], now }), [{ name: "Red", stories: 2 }, { name: "Blue", stories: 1 }]);
  assert.match(asked[0].jql, /cf\[10001\] is not EMPTY AND updated >= -90d ORDER BY updated DESC$/);
  assert.deepEqual(asked.map((a) => [a.cursor, a.maxResults]), [[null, 1000], [1, 1000]]);
  assert.deepEqual(asked[0].fields, ["customfield_10001"]);
  // Again within 10 minutes: kept; after them, asked again.
  await listTeams({ search, ids: IDS, stored: () => [], now: now + 9 * 60_000 });
  assert.equal(asked.length, 2);
  await listTeams({ search, ids: IDS, stored: () => [], now: now + 11 * 60_000 });
  assert.equal(asked.length, 4);
  assert.equal(await listTeams({ search, ids: { ...IDS, team: null } }), null);
});

test("the stored teams: of the stories changed since, busiest first, none without a team", async () => {
  const { readJiraTeams } = await import("../../core/db.js");
  const teams = readJiraTeams("2000-01-01T00:00:00Z");
  assert.ok(Array.isArray(teams));
  for (let i = 1; i < teams.length; i++) assert.ok(teams[i - 1].stories >= teams[i].stories, "busiest first");
  assert.ok(teams.every((t) => t.name), "no story without a team counts");
  assert.deepEqual(readJiraTeams("2999-01-01T00:00:00Z"), []);
});

test("the first run takes the open sprints: planned owes its fact, New does not, an epic is left out; later runs what changed", async () => {
  const asked = [];
  const pages = [
    { issues: [issue("PROJ-10"), issue("PROJ-11", { status: "Resolved", resolved: "2026-11-20T10:00:00.000+0100", resolution: "Done" }), issue("PROJ-19", { type: "Epic" })], next: "page-2" },
    { issues: [issue("PROJ-12", { team: "Green", status: "In Progress", history: [change("2026-11-25T09:00:00.000+0100", "status", "Open", "In Progress"), change("2026-11-25T08:00:00.000+0100", "Sprint", "", "Sprint 7")] }),
      issue("PROJ-15", { status: "New" })], next: null },
  ];
  const first = await syncTeamStories({ ids: IDS, now: new Date("2026-11-26T10:00:00Z"), search: async (jql, o) => { asked.push([jql, o.cursor, o.expand]); return pages[asked.length - 1]; } });
  assert.deepEqual(asked.map(([j, c, e]) => [/sprint in openSprints\(\)$/.test(j), c, e]), [[true, null, ["changelog"]], [true, "page-2", ["changelog"]]]);
  assert.deepEqual(first, { backfill: true, stories: 4, fresh: 4, events: 6 });
  assert.equal(getMeta(LAST_RUN), "2026-11-26T10:00:00.000Z");
  assert.deepEqual(owed(), { "PROJ-10": [1, 0], "PROJ-11": [0, 1], "PROJ-12": [1, 0] });
  assert.deepEqual(readJiraStoryEventsSince("2026-11-25T00:00:00Z").filter((e) => e.kind !== "created").map((e) => [e.key, e.kind, e.toStatus]),
    [["PROJ-12", "sprint", "Sprint 7"], ["PROJ-12", "status", "In Progress"]]);

  let jql = "";
  const later = await syncTeamStories({ ids: IDS, now: new Date("2026-11-26T11:00:00Z"), search: async (q) => { jql = q; return { issues: [
    issue("PROJ-10", { status: "Closed", resolved: "2026-11-26T11:50:00.000+0100", resolution: "Won't Do", history: [change("2026-11-26T11:50:00.000+0100", "status", "Open", "Closed")] }),
    issue("PROJ-13", { created: "2026-11-26T11:40:00.000+0100", status: "New", sprint: null }), // filed in the backlog
    issue("PROJ-14", { created: "2025-01-10T09:00:00.000+0100", status: "Closed", sprint: null, resolved: "2025-02-01T09:00:00.000+0100", resolution: "Done" }), // an old one commented on
    issue("PROJ-15", { status: "Open", history: [change("2026-11-26T11:45:00.000+0100", "status", "New", "Open")] }),
  ], next: null }; } });
  assert.match(jql, /AND updated >= -70m$/);
  assert.deepEqual(later, { backfill: false, stories: 4, fresh: 2, events: 3 });
  const now = owed();
  assert.deepEqual(now["PROJ-10"], [1, 1]);
  assert.equal(now["PROJ-13"], undefined);
  assert.equal(now["PROJ-14"], undefined);
  assert.deepEqual(now["PROJ-15"], [1, 0]);
  // For the edition: per team what moved, and a team's open stories in progress.
  assert.deepEqual([...storiesByTeam("2026-11-25T00:00:00Z").keys()].sort(), ["Blue", "Green"]);
  assert.deepEqual(openStoriesOf(["Green"]).map((s) => s.key), ["PROJ-12"]);
  assert.deepEqual(openStoriesOf(["Blue", null]).map((s) => s.key), []);
});

test("knowledge: a few owed stories in one call — planned, done or dropped by the resolution; one without a fact is settled too", async () => {
  const prompts = [], kept = [];
  const r = await keepJiraKnowledge({
    limit: 3,
    write: async (q) => { prompts.push(q); return 'Here: [{"key": "PROJ-11", "fact": "PROJ-11 (Team Blue, Checkout): done on 2026-11-20 — saved cards pay offline.", "repos": []}, {"key": "PROJ-12", "fact": "PROJ-12 (Team Green): billing-service retries payments.", "repos": ["billing-service"]}]'; },
    remember: async (story, f) => kept.push([story.key, story.owesDone, f.fact, f.repos]),
  });
  assert.deepEqual(r, { kept: 2, skipped: 1 });
  assert.match(prompts[0], /### PROJ-10 — DROPPED \(Won't Do, 2026-11-26\)/);
  assert.match(prompts[0], /### PROJ-11 — DONE \(resolved 2026-11-20\)/);
  assert.match(prompts[0], /### PROJ-12 — PLANNED/);
  assert.match(prompts[0], /Team Green · Story · components: Checkout/);
  assert.match(prompts[0], /Acceptance criteria: - \[x\] Works offline/);
  assert.deepEqual(kept.map((k) => k.slice(0, 2)), [["PROJ-11", 1], ["PROJ-12", 0]]);
  const left = readOwedJiraStories(10).map((s) => s.key);
  for (const k of ["PROJ-10", "PROJ-11", "PROJ-12"]) assert.ok(!left.includes(k), k);
});

test("knowledge: an answer without a list or a store that throws leaves the stories owed", async () => {
  const before = readOwedJiraStories(10).map((s) => s.key);
  assert.ok(before.length);
  await assert.rejects(keepJiraKnowledge({ write: async () => "Sorry, no.", remember: async () => {} }), /no JSON list/);
  await assert.rejects(keepJiraKnowledge({ write: async () => JSON.stringify(before.map((key) => ({ key, fact: `${key}: x` }))), remember: async () => { throw new Error("embedding quota"); } }), /embedding quota/);
  assert.deepEqual(readOwedJiraStories(10).map((s) => s.key), before);
  assert.deepEqual(parseFacts('[{"key":"PROJ-1","fact":" "},{"key":"PROJ-2","fact":"ok"}]').map((f) => f.key), ["PROJ-2"]);
  assert.match(knowledgePrompt([]), /Answer only with JSON/);
});
