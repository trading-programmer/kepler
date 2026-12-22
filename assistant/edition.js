// assistant/edition.js — the morning edition: the briefing as a newspaper of the owner's work. Its front page is the
// briefing's (briefing.js); its desk pages, one per area of work (a desk: its repos, the morning-edition plugin's
// setting), are written here from what moved there since the edition before — the commits, the GitHub runs, the code
// areas the atlas saw move, what the knowledge net learned about its repos — and from the watched Teams groups and the
// owner's teams' Jira stories, which the writer sorts to the desks. With the Jira & Confluence plugin, every other team on
// the board gets a page of its own from what its stories did (jira/teamStories.js: made, started, done). Written in the
// owner's language; a second language (the plugin's setting) is translated from it. The orbit's News station shows it
// (media/news.js, GET /api/briefing/edition).

import path from "node:path";
import { getConfig } from "../core/config.js";
import { wasAway } from "../core/away.js";
import { isPluginActive } from "../core/plugins.js";
import { language, languageName, LANGUAGES, ownerFirstName, timezone, homeLocation } from "../core/identity.js";
import { readGitEventsInRange, readGithubRunsSince, readGroupMessagesSince, readMemoriesByEntity, readBriefingTimes } from "../core/db.js";
import { WEEKDAYS } from "../core/settingsSchema.js";
import { formatLocalDayTime, formatLocalLongDate, formatLocalIsoDate } from "../core/localTime.js";
import { discoverRepos } from "../git/gitActivity.js";
import { listRepos } from "../git/repoRegistry.js";
import { storiesByTeam, openStoriesOf } from "../jira/teamStories.js";
import { editionSettings } from "../plugins/morning-edition/settings.js";

// The paper's own printed words per language (the front page's title, its fallback headline, the weather's heading).
const WORDS = {
  en: { front: "Front page", headline: "Morning briefing", weather: "Weather" },
  de: { front: "Titelseite", headline: "Morgenbriefing", weather: "Wetter" },
};
export const words = (lang) => WORDS[lang] ?? WORDS.en;
const WEATHER_HEADING = new RegExp(`^(${Object.values(WORDS).map((w) => w.weather).join("|")})\\b`, "i");

// ── the languages ──
export const primaryLanguage = () => language();
// The second language, or null: the setting when it names another of the supported languages.
export function secondLanguage() {
  const l = String(editionSettings().secondLanguage ?? "").trim();
  if (!l || l === language()) return null;
  if (!Object.hasOwn(LANGUAGES, l)) throw new Error(`morning edition: unknown second language "${l}" (one of ${Object.keys(LANGUAGES).join(", ")})`);
  return l;
}

// What the News station prints on the masthead: the paper's name (null: the default in the page's language) and the
// owner's home town.
export const paperInfo = () => ({ name: String(editionSettings().paperName ?? "").trim() || null, place: homeLocation()?.name || null });

// ── the desks ──
// A desk: { key, name, repos, prefixes } — a repo belongs to it by name, or by a prefix (an entry ending in "*").
const slug = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "desk";
function withUniqueKeys(desks) {
  const seen = new Map();
  return desks.map((d) => {
    const n = (seen.get(d.key) ?? 0) + 1;
    seen.set(d.key, n);
    return n === 1 ? d : { ...d, key: `${d.key}-${n}` };
  });
}
const desk = (name, list) => ({ key: slug(name), name, repos: list.filter((r) => !r.endsWith("*")), prefixes: list.filter((r) => r.endsWith("*")).map((r) => r.slice(0, -1)) });

// The setting: one desk per line ("Name: repo, repo, web-*"; # starts a comment) — a list of lines, or text — or an
// array of { name, repos } in data/config.json.
export function parseDesks(value) {
  const entries = (Array.isArray(value) ? value : String(value ?? "").split(/\r?\n/))
    .map((e) => (typeof e === "string" ? e.trim() : e)).filter((e) => e && !(typeof e === "string" && e.startsWith("#")));
  return withUniqueKeys(entries.map((e) => {
    if (typeof e !== "string") {
      const name = String(e?.name ?? "").trim();
      if (!name) throw new Error("morning edition: a desk needs a name");
      return desk(name, (e.repos ?? []).map((r) => String(r).trim()).filter(Boolean));
    }
    const m = /^([^:]+):(.*)$/.exec(e);
    if (!m || !m[1].trim()) throw new Error(`morning edition: the desk "${e}" needs the form "Name: repo, repo"`);
    return desk(m[1].trim(), m[2].split(",").map((r) => r.trim()).filter(Boolean));
  }));
}

// The repos the git activity follows, each with its folder ({ name, folder, at }): under gitActivity.roots when set
// (the folder is the root), else every repo under the workspace's repo folders (the folder it lies in); without
// excludeRepos and worktrees.
export function followedRepos() {
  const ga = getConfig().gitActivity ?? {};
  const skip = new Set(ga.excludeRepos ?? []);
  const found = ga.roots?.length
    ? ga.roots.flatMap((root) => discoverRepos([root]).map((r) => ({ name: r.name, folder: path.basename(path.resolve(root)), at: path.resolve(root) })))
    : listRepos().filter((r) => !r.worktreeOf).map((r) => ({ name: r.name, folder: path.basename(path.dirname(r.path)), at: path.dirname(r.path) }));
  return found.filter((r) => !skip.has(r.name));
}

// Without the setting: one desk per folder of followedRepos (named after it), or a single "Code" desk when there is one
// folder.
export function defaultDesks() {
  const groups = new Map();
  for (const r of followedRepos()) {
    if (!groups.has(r.at)) groups.set(r.at, { name: r.folder, repos: [] });
    groups.get(r.at).repos.push(r.name);
  }
  if (groups.size === 1) return [desk("Code", [...groups.values()][0].repos)];
  return withUniqueKeys([...groups.values()].map((g) => desk(g.name, g.repos)));
}

export const deskList = () => {
  const own = parseDesks(editionSettings().desks);
  return own.length ? own : defaultDesks();
};
export const inDesk = (d, repo) => (d.repos ?? []).includes(repo) || (d.prefixes ?? []).some((p) => String(repo).startsWith(p));

// The Jira teams whose stories belong on the desks (the writer sorts them there), with the stories of no team; every
// other team gets a page of its own.
const ownTeams = () => [...(editionSettings().deskTeams ?? []), null];
const teamDesk = (team) => ({ key: `team-${slug(team)}`, name: `Team ${team}`, team });

// The plugins whose material the edition reads.
const activeSources = () => ({ jira: isPluginActive("atlassian"), github: isPluginActive("github"), teams: isPluginActive("teams") });

// ── when ──
// The weekdays an edition comes out: morningBriefing.days, Monday to Friday unless set.
export const publishingDays = () => getConfig().morningBriefing?.days ?? WEEKDAYS.slice(0, 5);
const localWeekday = (d) => new Intl.DateTimeFormat("en-US", { timeZone: timezone(), weekday: "short" }).format(d).toLowerCase();
export const publishesOn = (now = new Date()) => publishingDays().includes(localWeekday(now));

// When the next edition comes out: the next publishing day's hour and minute (morningBriefing.hour, .minute) after now;
// null without a publishing day.
export function nextEditionAt(now = new Date()) {
  const cfg = getConfig().morningBriefing ?? {};
  const hour = cfg.hour ?? 8, minute = cfg.minute ?? 30;
  for (let d = 0; d <= 7; d++) {
    const at = new Date(now);
    at.setDate(at.getDate() + d);
    at.setHours(hour, minute, 0, 0);
    if (at > now && publishesOn(at)) return at;
  }
  return null;
}

// The first edition after the owner was away from work (core/away.js) covers all of it, however many came out meanwhile:
// since the last one before it, at most 30 days back (what the chats and mails are kept for). null for any other.
export function awaySince(now = new Date(), times = readBriefingTimes()) {
  const away = wasAway(now), today = formatLocalIsoDate(now);
  if (!away || times.some((t) => formatLocalIsoDate(t) >= away.back && formatLocalIsoDate(t) < today)) return null;
  const before = times.find((t) => formatLocalIsoDate(t) < away.from);
  const oldest = now.getTime() - 30 * 86_400_000;
  return new Date(Math.max(before ? Date.parse(before) : Date.parse(`${away.from}T00:00:00Z`), oldest)).toISOString();
}

// What an edition covers: everything since the edition of an earlier day — a Monday's since Friday's, the weekend in
// it; a day without one in the next —, at most a week back; with none before, the day before. times: the stored
// editions' generatedAt, newest first (readBriefingTimes).
export function editionSince(now = new Date(), times = readBriefingTimes()) {
  const away = awaySince(now, times);
  if (away) return away;
  const today = formatLocalIsoDate(now);
  const last = times.find((t) => formatLocalIsoDate(t) < today);
  if (!last) return new Date(now.getTime() - 24 * 3600_000).toISOString();
  return new Date(Math.max(Date.parse(last), now.getTime() - 7 * 86_400_000)).toISOString();
}

// ── the material ──
const MAX_COMMITS = 40, MAX_FACTS = 12, MAX_GROUP = 250, MAX_GROUP_LONG = 700, MAX_STORIES = 40, MAX_IN_PROGRESS = 40;
const cut = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function commitLines(commits) {
  const lines = commits.slice(0, MAX_COMMITS).map((c) => `- ${formatLocalDayTime(c.ts)} ${c.repo} · ${c.author}: ${cut(c.subject, 140)}${c.insertions || c.deletions ? ` (+${c.insertions ?? 0} −${c.deletions ?? 0})` : ""}`);
  if (commits.length > MAX_COMMITS) lines.push(`- … and ${commits.length - MAX_COMMITS} more commits`);
  return lines;
}

// One line per workflow and branch: how often it ran, how it ended last, the first failure's cause. Newest first in.
function runLines(runs) {
  const groups = new Map();
  for (const r of runs) {
    const k = `${r.repo} · ${r.name ?? "workflow"} · ${r.branch ?? "?"}`;
    const g = groups.get(k) ?? { n: 0, failed: 0, last: r, cause: null };
    g.n++;
    if (r.conclusion === "failure") { g.failed++; g.cause ??= r.failure_summary; }
    groups.set(k, g);
  }
  return [...groups].map(([k, g]) => `- ${k}: ${g.n} run${g.n === 1 ? "" : "s"}, last ${g.last.conclusion ?? g.last.status ?? "?"} (${formatLocalDayTime(g.last.updated_at)}${g.last.actor ? `, ${g.last.actor}` : ""})`
    + (g.failed ? `; ${g.failed} failed${g.cause ? `: ${cut(String(g.cause).split("\n")[0], 160)}` : ""}` : ""));
}

// A story's events since then as one line: made, taken into a sprint, its status changes, where it stands now (its
// resolution, its sprint or the backlog); what it is about when it was made.
function storyLines(stories) {
  const lines = stories.slice(0, MAX_STORIES).map((st) => {
    const by = (e) => (e.author ? ` (${e.author})` : "");
    const what = st.events.map((e) => (e.kind === "created" ? `made ${formatLocalDayTime(e.at)}${e.author ? ` by ${e.author}` : ""}`
      : e.kind === "sprint" ? `into ${e.toStatus} ${formatLocalDayTime(e.at)}${by(e)}`
      : `${e.fromStatus ?? "?"} → ${e.toStatus ?? "?"} ${formatLocalDayTime(e.at)}${by(e)}`)).join("; ");
    const made = st.events.some((e) => e.kind === "created");
    return `- ${st.key} [${st.type ?? "Story"}${st.components.length ? ` · ${st.components.join(", ")}` : ""}] "${cut(st.title, 140)}" — ${what}; now ${st.status ?? "?"}${st.resolution ? ` (${st.resolution})` : ""}, ${st.sprint ?? "backlog"}${st.assignee ? `, ${st.assignee}` : ""}`
      + (made && st.description ? `\n  About: ${cut(st.description, 220)}` : "");
  });
  if (stories.length > MAX_STORIES) lines.push(`- … and ${stories.length - MAX_STORIES} more stories`);
  return lines;
}

// Each desk's own material since `since`: commits, runs, the atlas's busy areas, the facts learned about its repos; then a
// desk per Jira team not the owner's with its stories — the busiest team first. known: repo names a prefix desk is
// matched against (the atlas's). areasOf(repos): the busy code areas. desks, use ({ jira, github, teams }): the desks and
// the plugins read (the settings and the active plugins unless given).
export function gatherDesks({ since, until = new Date().toISOString(), known = [], areasOf = () => [], desks = deskList(), use = activeSources() } = {}) {
  const events = readGitEventsInRange(since, until);
  const runs = use.github ? readGithubRunsSince(since) : [];
  const own = ownTeams();
  const teamDesks = use.jira
    ? [...storiesByTeam(since)].filter(([team]) => !own.includes(team)).sort((a, b) => b[1].length - a[1].length)
      .map(([team, stories]) => ({ desk: teamDesk(team), repos: [], commits: [], runs: [], facts: [], areas: [], stories }))
    : [];
  return [...desks.map((d) => {
    const commits = events.filter((e) => inDesk(d, e.repo)).sort((a, b) => (a.ts < b.ts ? 1 : -1));
    const deskRuns = runs.filter((r) => inDesk(d, r.repo));
    const repos = [...new Set([...(d.repos ?? []), ...known.filter((r) => inDesk(d, r)), ...commits.map((c) => c.repo), ...deskRuns.map((r) => r.repo)])];
    const seen = new Set();
    const facts = repos.flatMap((r) => readMemoriesByEntity(`repo:${r}`)).filter((m) => m.createdAt >= since && !seen.has(m.id) && seen.add(m.id))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, MAX_FACTS);
    const areas = commits.length ? areasOf(repos) : [];
    return { desk: d, repos, commits, runs: deskRuns, facts, areas, stories: [] };
  }), ...teamDesks];
}

const hasMaterial = (d) => d.commits.length + d.runs.length + d.facts.length + d.stories.length > 0;

function deskBlock(d) {
  const parts = [d.desk.team ? `=== ${d.desk.key} === (${d.desk.name}: the team "${d.desk.team}" on the board, from its Jira stories)`
    : `=== ${d.desk.key} === (${d.desk.name}; repos: ${d.repos.join(", ") || "none"})`];
  if (!hasMaterial(d)) return `${parts[0]}\n(nothing of its own since then)`;
  if (d.stories.length) parts.push(`Its Jira stories that moved (${d.stories.length}):`, ...storyLines(d.stories));
  if (d.commits.length) parts.push(`Commits (${d.commits.length}):`, ...commitLines(d.commits));
  if (d.areas.length) parts.push("Code areas busiest this week (the atlas):", ...d.areas.map((a) => `- ${a.name}: ${a.commits} commits`));
  if (d.runs.length) parts.push("GitHub Actions:", ...runLines(d.runs));
  if (d.facts.length) parts.push("Learned about its repos (the knowledge net):", ...d.facts.map((f) => `- ${formatLocalDayTime(f.createdAt)} ${cut(f.content, 280)}`));
  return parts.join("\n");
}

// What belongs to no desk yet: the watched Teams groups, and the owner's teams' Jira stories — those that moved, and
// those in progress or review.
function sharedBlock({ since, use }) {
  const parts = [];
  const groups = use.teams ? readGroupMessagesSince(since, Date.now() - Date.parse(since) > 7 * 86_400_000 ? MAX_GROUP_LONG : MAX_GROUP) : [];
  if (groups.length) parts.push(`=== Teams groups (${groups.length} messages) ===`, ...groups.map((m) => `- ${formatLocalDayTime(m.ts)} [${m.chatTopic ?? "group"}] ${m.sender ?? "?"}: ${cut(m.message, 300)}`));
  let sprint = 0;
  if (use.jira) {
    const own = ownTeams(), teams = storiesByTeam(since);
    const moved = own.flatMap((t) => teams.get(t) ?? []);
    const open = openStoriesOf(own).filter((st) => !moved.some((m) => m.key === st.key)).slice(0, MAX_IN_PROGRESS);
    sprint = moved.length + open.length;
    if (moved.length) parts.push(`=== Jira, your team's stories that moved (${moved.length}) ===`, ...storyLines(moved));
    if (open.length) parts.push(`=== Jira, your team's stories in progress or review ===`, ...open.map((st) => `- ${st.key} "${cut(st.title, 140)}" — ${st.status}${st.assignee ? ` (${st.assignee})` : ""}`));
  }
  return { text: parts.join("\n"), groups: groups.length, sprint };
}

// The desks' prompt: the work desks' with what belongs to no desk yet (shared), or the teams' alone. lang: the
// language the pages are written in.
export function deskPrompt({ now, since, desks, shared, lang = primaryLanguage() }) {
  const teams = desks.every((d) => d.desk.team);
  return `You write the desk pages of a morning newspaper about ${ownerFirstName()}'s work. Today is ${formatLocalLongDate(now)}; the pages cover ${formatLocalDayTime(since)} until now.

${teams ? "Below, each team's Jira stories that moved: made, started, done. On a team's page tell what the team finished, started and newly planned, by subject — not a list of tickets." : "Below, first each desk's own material (its repos), then the watched Teams groups and the owner's team's Jira stories, which belong to no desk yet: put each of their items on the desk it is about, and leave out what is about none."} A story only made (in the backlog, no sprint) is not worked on — at most a note that it was filed; taken into the running sprint and open it is planned; In Progress it is worked on. A story closed as Won't Do, Duplicate, Cannot Reproduce or Rejected was dropped, not finished — say so.

${desks.map(deskBlock).join("\n\n")}
${teams ? "" : `\n${shared || "(no Teams groups or Jira stories)"}\n`}

Write one page per desk above, in that order, each beginning with its marker line exactly as given ("=== key ===", nothing else on the line), then:
HEADLINE: the desk's biggest story in one line, at most 90 characters
and then the page in markdown: two to five short stories, each a "### " title and one to three sentences — what changed and what it means: who, which ticket, which repo or workflow. A desk with little gets one short story. A desk with nothing of its own and nothing from the groups or the sprint gets "HEADLINE: Quiet" and no page.
Write the headlines and pages in ${LANGUAGES[lang].name}, in the plain register of a daily newspaper; names, ticket keys, repos, workflows and product names stay as they are. The markers and the words HEADLINE and Quiet stay as given.
Only what the material says — never invent. Pure information: no tasks, recommendations, "you should" or priorities. Time words only from the stamps (weekday and date); an event from two days ago is named by its weekday.`;
}

// The writer's answer → the desks' pages and the quiet ones; a desk it left out is quiet. No marker at all: the answer is
// no edition (thrown — the briefing tries again, briefing.js).
export function parsePages(text, desks) {
  const parts = String(text ?? "").split(/^===\s*(.+?)\s*===\s*$/m);
  if (parts.length < 3) throw new Error("the desk writer's answer has no page");
  const byMarker = new Map();
  for (let i = 1; i < parts.length; i += 2) byMarker.set(parts[i].trim().toLowerCase(), parts[i + 1] ?? "");
  const pages = [], quiet = [];
  for (const d of desks) {
    const raw = byMarker.get(d.desk.key.toLowerCase()) ?? byMarker.get(d.desk.name.toLowerCase());
    const m = raw && /^\s*HEADLINE:\s*(.*)$/m.exec(raw);
    const headline = m ? m[1].trim() : "";
    const body = raw ? raw.replace(/^\s*HEADLINE:.*$/m, "").trim() : "";
    if (!raw || !body || /^quiet\.?$/i.test(headline)) { quiet.push(d.desk.name); continue; }
    pages.push({ key: d.desk.key, title: d.desk.name, headline, body, repos: d.repos, ...(d.desk.team && { team: d.desk.team }) });
  }
  return { pages, quiet };
}

// The desk pages since `since`, in the owner's language: { since, primary, sides: { [primary]: { desks: [{ key, title,
// headline, body, repos, team? }], quiet: [names] } } } — translateEdition adds the second language. Two calls: the work
// desks with what belongs to no desk yet, then the teams' (in one long call a writer tends to drop the team pages). A
// part without any material is quiet without a call. write({ prompt }) → the writer's text.
export async function writeDesks({ now = new Date(), since = editionSince(now), write, known, areasOf, desks, use = activeSources() } = {}) {
  const lang = primaryLanguage();
  const all = gatherDesks({ since, until: now.toISOString(), known, areasOf, use, ...(desks && { desks }) });
  const shared = sharedBlock({ since, use });
  const work = all.filter((d) => !d.desk.team), teams = all.filter((d) => d.desk.team);
  const pages = [], quiet = [];
  for (const [part, extra] of [[work, !!(shared.groups || shared.sprint)], [teams, false]]) {
    if (!part.length) continue;
    if (!part.some(hasMaterial) && !extra) { quiet.push(...part.map((d) => d.desk.name)); continue; }
    const r = parsePages(await write({ prompt: deskPrompt({ now, since, desks: part, shared: shared.text, lang }) }), part);
    pages.push(...r.pages);
    quiet.push(...r.quiet);
  }
  return { since, primary: lang, sides: { [lang]: { desks: pages, quiet } } };
}

// The edition in the second language, translated from the first: the front page and every desk page in one call, by
// the same markers. Sets pages.sides[to] = { front, desks, quiet }; a page the translation lost throws (the edition is
// tried again).
export function translatePrompt(front, desks, from, to) {
  return `Translate this ${LANGUAGES[from].name} morning newspaper into ${LANGUAGES[to].name}, in the plain register of a daily newspaper. Keep every marker line exactly as given ("=== key ===", nothing else on it) and the word HEADLINE; keep names, ticket keys, repos, workflows and product names as they are; "## ${words(from).weather}" becomes "## ${words(to).weather}". Answer with the translation only.

=== front ===
${front}

${desks.map((p) => `=== ${p.key} ===\nHEADLINE: ${p.headline}\n${p.body}`).join("\n\n")}`;
}
export async function translateEdition(pages, front, { write, to = secondLanguage() }) {
  const from = pages.primary, source = pages.sides[from];
  const text = await write({ prompt: translatePrompt(front, source.desks, from, to) });
  const parts = String(text ?? "").split(/^===\s*(.+?)\s*===\s*$/m);
  const byMarker = new Map();
  for (let i = 1; i < parts.length; i += 2) byMarker.set(parts[i].trim().toLowerCase(), (parts[i + 1] ?? "").trim());
  const translatedFront = byMarker.get("front");
  if (!translatedFront) throw new Error("the translation has no front page");
  const desks = source.desks.map((p) => {
    const raw = byMarker.get(p.key.toLowerCase());
    if (!raw) throw new Error(`the translation lost the page ${p.key}`);
    const m = /^\s*HEADLINE:\s*(.*)$/m.exec(raw);
    return { ...p, headline: m ? m[1].trim() : p.headline, body: raw.replace(/^\s*HEADLINE:.*$/m, "").trim() };
  });
  pages.sides[to] = { front: translatedFront, desks, quiet: source.quiet };
  return pages;
}

// The front page's headline: its first "## " heading that is not the weather.
export const frontHeadline = (content, lang = primaryLanguage()) => {
  const h = [...String(content ?? "").matchAll(/^##\s+(.+)$/gm)].map((m) => m[1].trim()).find((t) => !WEATHER_HEADING.test(t));
  return h ?? words(lang).headline;
};

// A stored briefing as the News station reads it: per language (`langs`, the first the one it was written in) the front
// page, then the desks, and the quiet desks; its local day. The primary side's front page is the briefing's content.
export function editionOf(row) {
  if (!row) return null;
  const p = row.pages ? JSON.parse(row.pages) : null;
  const primary = p?.primary ?? primaryLanguage();
  const sides = p?.sides ?? { [primary]: { desks: [], quiet: [] } };
  const out = { id: row.id, date: formatLocalIsoDate(row.generatedAt), generatedAt: row.generatedAt, since: p?.since ?? null, primary, langs: [] };
  for (const lang of [primary, ...Object.keys(sides).filter((l) => l !== primary)]) {
    const side = sides[lang], front = lang === primary ? row.content : side?.front;
    if (!side || front == null) continue;
    out.langs.push(lang);
    out[lang] = { pages: [{ key: "front", title: words(lang).front, headline: frontHeadline(front, lang), body: front }, ...(side.desks ?? [])], quiet: side.quiet ?? [] };
  }
  return out;
}

// The editions' days, newest first: the newest edition of each local day.
export function editionDays(times) {
  const days = new Map();
  for (const at of times) { const d = formatLocalIsoDate(at); if (!days.has(d)) days.set(d, at); }
  return [...days].map(([date, at]) => ({ date, at }));
}
