// jira/teamStories.js — the stories of the teams on the owner's board: every issue of the projects followed (narrowed by
// the optional JQL filter) that Jira changed since the last run, with what happened to it — made, each status change,
// into a sprint — for the morning edition's team pages (assistant/edition.js) and the knowledge net
// (assistant/jiraKnowledge.js). On a board several teams share, the team field (the plugin's setting) tells their
// stories apart; without it every story belongs to no team in particular.
//
// The first run takes the open sprints (their stories owe their facts: the backfill), each later one what Jira changed
// since the last, ten minutes over, at most two weeks back. Epics and sub-tasks stay out: their changes are ranks and
// chores, not news. A story is planned once it is in an active sprint and past New (core/db/work.js isPlanned); closed,
// its resolution tells done from dropped (Won't Do, Duplicate, …).

import db, { upsertJiraStory, insertJiraStoryEvent, getMeta, setMeta, readJiraStoryEventsSince, readJiraTeams } from "../core/db.js";
import { atlassianSettings } from "../plugins/atlassian/connection.js";
import { searchPage, fieldIds, projects, jqlField, fieldText, acceptanceText } from "../work/jira.js";

const FIELDS = ["summary", "status", "issuetype", "components", "assignee", "creator", "description", "parent", "created", "updated", "resolutiondate", "resolution"];
const PAGE = 50, OVERLAP_MIN = 10, MAX_WINDOW_MIN = 14 * 24 * 60;
export const LAST_RUN = "teamStories.lastRunAt";

// Jira's "2026-11-26T09:12:00.000+0100" as UTC ISO.
const iso = (s) => (s ? new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString() : null);
const isEpic = (issue) => issue?.fields?.issuetype?.hierarchyLevel === 1 || /^epic$/i.test(issue?.fields?.issuetype?.name ?? "");

// The running sprint's name from the sprint field: Cloud gives objects ({ name, state: "active" }); Server and Data
// Center may give strings like "com.atlassian.greenhopper.service.sprint.Sprint@…[id=12,…,name=Sprint 7,…,state=ACTIVE,…]".
export function activeSprint(v) {
  for (const x of Array.isArray(v) ? v : []) {
    if (x && typeof x === "object") {
      if (/^active$/i.test(x.state ?? "")) return x.name ?? null;
      continue;
    }
    const str = String(x);
    if (!/state=ACTIVE\b/i.test(str)) continue;
    const m = /(?:^|[,[])name=(.*?),\w+=/.exec(str);
    if (m) return m[1];
  }
  return null;
}

// ids: the site's field ids (work/jira.js fieldIds).
export function storyOf(issue, ids) {
  const f = issue.fields;
  return {
    key: issue.key, team: ids.team ? fieldText(f[ids.team]) : null, components: (f.components ?? []).map((c) => c.name),
    type: f.issuetype?.name ?? null, status: f.status?.name ?? null, title: f.summary ?? "",
    description: f.description ? String(f.description).slice(0, 4000) : null,
    acceptance: ids.acceptance ? acceptanceText(f[ids.acceptance]) : null,
    assignee: f.assignee?.displayName ?? null,
    epicKey: (ids.epicLink ? f[ids.epicLink] : null) ?? (isEpic(f.parent) ? f.parent.key : null),
    created: iso(f.created), updated: iso(f.updated), resolved: iso(f.resolutiondate),
    resolution: f.resolution?.name ?? null, sprint: ids.sprint ? activeSprint(f[ids.sprint]) : null,
  };
}

// What happened to it from `since` on: made, each status change and each sprint it was put into (from its changelog).
export function eventsOf(issue, since) {
  const out = [];
  const made = iso(issue.fields.created);
  if (made && made >= since) out.push({ key: issue.key, at: made, kind: "created", author: issue.fields.creator?.displayName ?? null });
  for (const h of issue.changelog?.histories ?? []) {
    const at = iso(h.created);
    if (!at || at < since) continue;
    for (const it of h.items ?? []) {
      if (it.field === "status") out.push({ key: issue.key, at, kind: "status", fromStatus: it.fromString ?? null, toStatus: it.toString ?? null, author: h.author?.displayName ?? null });
      if (it.field === "Sprint" && it.toString) out.push({ key: issue.key, at, kind: "sprint", fromStatus: it.fromString || null, toStatus: it.toString, author: h.author?.displayName ?? null });
    }
  }
  return out;
}

// The JQL of everything followed: the projects, the owner's filter, no sub-tasks; on a shared board only issues with a
// team.
export function followJql(ids) {
  const keys = projects(), extra = String(atlassianSettings().jql ?? "").trim();
  if (!keys.length && !extra) throw new Error("Jira: set the projects to follow (Settings › Plugins › Jira & Confluence)");
  return [
    ...(keys.length ? [`project in (${keys.map((k) => `"${k.replace(/"/g, "")}"`).join(", ")})`] : []),
    ...(extra ? [`(${extra})`] : []),
    "issuetype in standardIssueTypes()",
    ...(ids.team ? [`${jqlField(ids.team)} is not EMPTY`] : []),
  ].join(" AND ");
}

// The teams on the followed board, busiest first ([{ name, stories }]); null without a team field. The morning
// edition's "Your teams" picker. What the team sync stored answers at once (its stories of the last half year); before
// its first run Jira is asked — one large page (Server / Data Center give up to 1000 at once, Cloud 100) of the stories
// changed in the last 90 days, kept 10 minutes. Ten pages of 100 over half a year took 22–30 s on a busy board.
const TEAMS_KEPT_MS = 10 * 60_000;
let teamsAsked = null; // { jql, at, teams }
export async function listTeams({ search = searchPage, ids = null, stored = readJiraTeams, now = Date.now() } = {}) {
  ids ??= await fieldIds();
  if (!ids.team) return null;
  const local = stored(new Date(now - 180 * 86_400_000).toISOString());
  if (local.length) return local;
  const jql = `${followJql(ids)} AND updated >= -90d ORDER BY updated DESC`;
  if (teamsAsked?.jql === jql && now - teamsAsked.at < TEAMS_KEPT_MS) return teamsAsked.teams;
  const counts = new Map();
  let cursor = null;
  for (let page = 0; page < 5; page++) {
    const r = await search(jql, { fields: [ids.team], maxResults: 1000, cursor });
    for (const issue of r.issues) {
      const team = fieldText(issue.fields?.[ids.team]);
      if (team) counts.set(team, (counts.get(team) ?? 0) + 1);
    }
    if (!r.next) break;
    cursor = r.next;
  }
  const teams = [...counts].sort((a, b) => b[1] - a[1]).map(([name, stories]) => ({ name, stories }));
  teamsAsked = { jql, at: now, teams };
  return teams;
}

// One run: { backfill, stories, fresh, events }. search(jql, opts) → one page (work/jira.js searchPage; a test's stub);
// ids: the field ids (fieldIds, read from Jira unless given).
export async function syncTeamStories({ now = new Date(), search = searchPage, ids = null } = {}) {
  ids ??= await fieldIds();
  const base = followJql(ids);
  const fields = [...FIELDS, ...[ids.team, ids.acceptance, ids.epicLink, ids.sprint].filter(Boolean)];
  const last = getMeta(LAST_RUN);
  const minutes = last ? Math.min(MAX_WINDOW_MIN, Math.ceil((now - Date.parse(last)) / 60_000) + OVERLAP_MIN) : null;
  const jql = last ? `${base} AND updated >= -${minutes}m` : `${base} AND sprint in openSprints()`;
  const since = last ? new Date(now - minutes * 60_000).toISOString() : "";
  let cursor = null, stories = 0, fresh = 0, events = 0;
  for (;;) {
    const r = await search(jql, { fields, expand: ["changelog"], maxResults: PAGE, cursor, timeoutMs: 60_000 });
    for (const issue of r.issues ?? []) {
      if (isEpic(issue)) continue;
      if (upsertJiraStory(storyOf(issue, ids), { since })) fresh++;
      for (const e of eventsOf(issue, since)) if (insertJiraStoryEvent(e)) events++;
      stories++;
    }
    if (r.next == null || !r.issues?.length) break;
    cursor = r.next;
  }
  setMeta(LAST_RUN, now.toISOString());
  console.log(`[team-stories] ${last ? `last ${minutes} min` : "open sprints (first run)"}: ${stories} stories (${fresh} new here), ${events} events`);
  return { backfill: !last, stories, fresh, events };
}

// ── for the morning edition ──

// What happened to the stories from `since` on, per story (the busiest first), per team (null: stories without one).
export function storiesByTeam(since) {
  const byKey = new Map();
  for (const e of readJiraStoryEventsSince(since)) {
    if (!byKey.has(e.key)) byKey.set(e.key, { key: e.key, team: e.team ?? null, title: e.title, type: e.type, status: e.status, resolution: e.resolution, sprint: e.sprint, components: e.components, assignee: e.assignee, description: e.description, events: [] });
    byKey.get(e.key).events.push(e);
  }
  const teams = new Map();
  for (const st of byKey.values()) {
    if (!teams.has(st.team)) teams.set(st.team, []);
    teams.get(st.team).push(st);
  }
  for (const list of teams.values()) list.sort((a, b) => b.events.length - a.events.length);
  return teams;
}

// The open stories of these teams (null among them: the stories without a team) whose status matches, newest change first.
export function openStoriesOf(teams, statusRe = /progress|review/i, limit = 40) {
  const named = teams.filter((t) => t != null);
  return db.prepare(`SELECT * FROM jira_stories WHERE resolved IS NULL AND (team IN (SELECT value FROM json_each(?))${teams.includes(null) ? " OR team IS NULL" : ""}) ORDER BY updated DESC`)
    .all(JSON.stringify(named))
    .map((r) => ({ ...r, components: JSON.parse(r.components ?? "[]") }))
    .filter((s) => statusRe.test(s.status ?? ""))
    .slice(0, limit);
}
