// The morning edition's desk pages (assistant/edition.js): which desks there are, what each desk's page is written from,
// how the writer's answer becomes pages, the second language, and how the News station reads a stored briefing.
// core/db.js is in memory under node --test; the writer is a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { insertGitEventsTx, upsertGithubRun, insertMemory, insertAudit, upsertJiraStory, insertJiraStoryEvent, insertBriefing } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import {
  parseDesks, defaultDesks, gatherDesks, parsePages, writeDesks, translateEdition, translatePrompt, editionSince, editionOf, editionDays,
  frontHeadline, publishesOn, nextEditionAt, secondLanguage,
} from "../../assistant/edition.js";
import { editionPending } from "../../assistant/briefing.js";

const H = 3_600_000;
const ago = (h) => new Date(Date.now() - h * H).toISOString();
const ALL = { jira: true, github: true, teams: true };
const DESKS = parseDesks("Backend: billing-service, payments-api\nFrontend: web-*\n# not a desk\nInfrastructure: infra");
const find = (desks, key) => desks.find((d) => d.desk.key === key);
let n = 0;
const commit = (repo, subject, h = 2) => ({ ts: ago(h), repo, hash: `h${++n}`, author: "Sam Rivera", subject, insertions: 10, deletions: 2 });

test("the desks: one per line of the setting, a trailing * a prefix; without the setting one per repo folder, or a Code desk", async () => {
  assert.deepEqual(DESKS.map((d) => [d.key, d.name, d.repos, d.prefixes]), [
    ["backend", "Backend", ["billing-service", "payments-api"], []], ["frontend", "Frontend", [], ["web-"]], ["infrastructure", "Infrastructure", ["infra"], []]]);
  assert.deepEqual(parseDesks([{ name: "Ops", repos: ["infra"] }, { name: "Ops", repos: ["deploy"] }]).map((d) => d.key), ["ops", "ops-2"]);
  assert.throws(() => parseDesks("Just a name"), /needs the form "Name: repo, repo"/);
  assert.deepEqual(parseDesks(""), []);
  // The setting as a list of lines (the wizard's picker): comments and blanks left out.
  assert.deepEqual(parseDesks(["Backend: billing-service", "# later", " Frontend: web-* "]).map((d) => [d.key, d.repos, d.prefixes]), [["backend", ["billing-service"], []], ["frontend", [], ["web-"]]]);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "desks-"));
  const repo = (group, name) => fs.mkdirSync(path.join(root, group, name, ".git"), { recursive: true });
  const cfg = getConfig();
  try {
    repo("work", "billing-service"); repo("work", "web-app"); repo("side", "notes");
    cfg.gitActivity = { roots: [path.join(root, "work")] };
    assert.deepEqual(defaultDesks().map((d) => [d.name, d.repos.sort()]), [["Code", ["billing-service", "web-app"]]]);
    cfg.gitActivity = { roots: [path.join(root, "work"), path.join(root, "side")], excludeRepos: ["web-app"] };
    assert.deepEqual(defaultDesks().map((d) => [d.key, d.repos]), [["work", ["billing-service"]], ["side", ["notes"]]]);
    // The wizard's picker: a page per repo, or a folder of several as one page (first in its group).
    cfg.gitActivity = { roots: [path.join(root, "work"), path.join(root, "side")] };
    const { choices } = await import("../../plugins/morning-edition/server.js");
    const picks = await choices("desks");
    assert.deepEqual(picks.filter((c) => c.first).map((c) => [c.value, c.group]), [["work: billing-service, web-app", "work"]]);
    assert.deepEqual(picks.filter((c) => !c.first).map((c) => c.value).sort(), ["billing-service: billing-service", "notes: notes", "web-app: web-app"]);
  } finally {
    delete cfg.gitActivity;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("each desk gets its repos' commits, runs and the facts learned since; a prefix desk every repo so named", () => {
  insertGitEventsTx([commit("billing-service", "Retry failed payments"), commit("web-checkout", "New checkout form"), commit("billing-service", "Too old", 50), commit("side-project", "Not a desk's")]);
  upsertGithubRun({ repo: "billing-service", id: 1, name: "Deploy", status: "completed", conclusion: "failure", branch: "main", event: "push", actor: "srivera", url: null, attempt: 1, relevant: true, createdAt: ago(3), updatedAt: ago(3) });
  insertMemory({ content: "billing-service retries a failed payment three times", embedding: [0.1, 0.2], entities: ["repo:billing-service"] });
  const desks = gatherDesks({ since: ago(24), desks: DESKS, use: ALL, known: ["web-checkout", "web-admin"], areasOf: (repos) => [{ name: `areas of ${repos[0]}`, commits: 3 }] });
  const backend = find(desks, "backend"), frontend = find(desks, "frontend"), infra = find(desks, "infrastructure");
  assert.deepEqual(backend.commits.map((c) => c.subject), ["Retry failed payments"]);
  assert.deepEqual(backend.runs.map((r) => r.name), ["Deploy"]);
  assert.match(backend.facts[0].content, /three times/);
  assert.deepEqual(backend.areas, [{ name: "areas of billing-service", commits: 3 }]);
  assert.deepEqual(frontend.commits.map((c) => c.subject), ["New checkout form"]);
  assert.ok(frontend.repos.includes("web-admin"));
  assert.equal(infra.commits.length + infra.runs.length + infra.facts.length, 0);
  assert.deepEqual(infra.areas, []); // no commits, no atlas read
  assert.ok(!desks.some((d) => d.commits.some((c) => c.repo === "side-project")));
  // Without the GitHub plugin its runs stay out.
  assert.deepEqual(find(gatherDesks({ since: ago(24), desks: DESKS, use: { ...ALL, github: false } }), "backend").runs, []);
});

test("the writer's answer: a page per marker with its headline; Quiet, an empty page or a desk left out is quiet", () => {
  const desks = DESKS.map((d) => ({ desk: d, repos: d.repos }));
  const text = `Here are the pages.
=== backend ===
HEADLINE: Payments retry on their own
### Retries
Sam Rivera finished PROJ-12.
=== Frontend ===
HEADLINE: Quiet
`;
  const { pages, quiet } = parsePages(text, desks);
  assert.deepEqual(pages.map((p) => [p.key, p.title, p.headline]), [["backend", "Backend", "Payments retry on their own"]]);
  assert.match(pages[0].body, /^### Retries\nSam Rivera finished PROJ-12\.$/);
  assert.deepEqual(quiet, ["Frontend", "Infrastructure"]);
  assert.throws(() => parsePages("No pages today.", desks), /no page/);
});

test("without any material nothing is written; with it two calls — the work desks with the shared, then the teams'", async () => {
  getConfig().plugins["morning-edition"] = { deskTeams: ["Blue"] };
  const quietSince = new Date(Date.now() + H).toISOString(); // after everything stored
  let calls = 0;
  const none = await writeDesks({ since: quietSince, desks: DESKS, use: ALL, write: async () => { calls++; return ""; } });
  assert.equal(calls, 0);
  assert.deepEqual(none, { since: quietSince, primary: "en", sides: { en: { desks: [], quiet: ["Backend", "Frontend", "Infrastructure"] } } });

  insertAudit({ ts: ago(1), action: "group-message", chatId: "19:rel", sender: "Jonas Weber", chatTopic: "Releases", message: "web-checkout 2.3.0 ships at 11:00" });
  // The owner's team's stories (Blue) go to the desks, sorted by the writer; Green gets a page of its own.
  const story = (key, team, title, status, extra = {}) => upsertJiraStory({ key, team, title, status, type: "Story", components: ["Checkout"], assignee: "Priya Nair", description: "Pays with a saved card.", acceptance: null, epicKey: null, created: ago(30), updated: ago(1), resolved: null, ...extra }, { since: "" });
  story("PROJ-20", "Blue", "Release checkout 2.3.0", "In Progress");
  story("PROJ-21", "Blue", "Saved cards", "Resolved", { resolved: ago(2), resolution: "Done", sprint: "Sprint 7" });
  story("PROJ-30", "Green", "Invoice export", "In Progress", { created: ago(3), sprint: "Sprint 7" });
  story("PROJ-31", "Green", "Idea: dark mode", "New", { created: ago(2) });
  insertJiraStoryEvent({ key: "PROJ-21", at: ago(2), kind: "status", fromStatus: "In Review", toStatus: "Resolved", author: "Alex Morgan" });
  insertJiraStoryEvent({ key: "PROJ-30", at: ago(3), kind: "created", author: "Dana Lee" });
  insertJiraStoryEvent({ key: "PROJ-30", at: ago(2.5), kind: "sprint", toStatus: "Sprint 7", author: "Priya Nair" });
  insertJiraStoryEvent({ key: "PROJ-30", at: ago(1), kind: "status", fromStatus: "Open", toStatus: "In Progress", author: "Priya Nair" });
  insertJiraStoryEvent({ key: "PROJ-31", at: ago(2), kind: "created", author: "Dana Lee" });
  const prompts = [];
  const out = await writeDesks({ since: ago(24), desks: DESKS, use: ALL, write: async (p) => { prompts.push(p.prompt); return "=== frontend ===\nHEADLINE: Checkout 2.3.0 ships today\n### Release\nIt ships at 11:00 (PROJ-20)."; } });
  assert.equal(prompts.length, 2);
  const [work, teams] = prompts;
  assert.match(work, /about Alex's work/);
  assert.match(work, /=== backend === \(Backend; repos: billing-service, payments-api\)\nCommits \(1\):\n- .* billing-service · Sam Rivera: Retry failed payments \(\+10 −2\)/);
  assert.match(work, /GitHub Actions:\n- billing-service · Deploy · main: 1 run, last failure .*; 1 failed/);
  assert.match(work, /=== infrastructure === \(Infrastructure; repos: infra\)\n\(nothing of its own since then\)/);
  assert.match(work, /Write the headlines and pages in English/);
  assert.match(work, /\[Releases\] Jonas Weber: web-checkout 2\.3\.0 ships at 11:00/);
  assert.match(work, /=== Jira, your team's stories that moved \(1\) ===\n- PROJ-21 \[Story · Checkout\] "Saved cards" — In Review → Resolved .* \(Alex Morgan\); now Resolved \(Done\), Sprint 7, Priya Nair/);
  assert.match(work, /=== Jira, your team's stories in progress or review ===\n- PROJ-20 "Release checkout 2\.3\.0" — In Progress \(Priya Nair\)/);
  assert.doesNotMatch(work, /=== team-/);
  assert.match(teams, /=== team-green === \(Team Green: the team "Green" on the board, from its Jira stories\)\nIts Jira stories that moved \(2\):\n- PROJ-30 \[Story · Checkout\] "Invoice export" — made .* by Dana Lee; into Sprint 7 .* \(Priya Nair\); Open → In Progress .* \(Priya Nair\); now In Progress, Sprint 7, Priya Nair\n  About: Pays with a saved card\.\n- PROJ-31 .*"Idea: dark mode" — made .* by Dana Lee; now New, backlog, Priya Nair/);
  assert.match(teams, /A story only made \(in the backlog, no sprint\) is not worked on/);
  assert.doesNotMatch(teams, /=== backend ===|Teams groups/);
  assert.deepEqual(out.sides.en.desks.map((p) => p.key), ["frontend"]);
  assert.ok(out.sides.en.quiet.includes("Backend"));
  assert.ok(out.sides.en.quiet.includes("Team Green")); // the stub wrote no page for it

  // A team page as parsed: its team kept, for the contents' "From the teams". Without the Jira plugin: no team pages.
  const withTeam = await writeDesks({ since: ago(24), desks: DESKS, use: ALL, write: async () => "=== team-green ===\nHEADLINE: Invoice export started\n### Started\nPriya Nair started PROJ-30." });
  assert.deepEqual(withTeam.sides.en.desks.map((p) => [p.key, p.title, p.team]), [["team-green", "Team Green", "Green"]]);
  const noJira = [];
  await writeDesks({ since: ago(24), desks: DESKS, use: { ...ALL, jira: false }, write: async (p) => { noJira.push(p.prompt); return "=== backend ===\nHEADLINE: Quiet"; } });
  assert.equal(noJira.length, 1);
  assert.doesNotMatch(noJira[0], /Jira, your team/);
  delete getConfig().plugins["morning-edition"];
});

test("the second language is the first translated, page by page; a page the translation lost throws", async () => {
  getConfig().plugins["morning-edition"] = { secondLanguage: "de" };
  assert.equal(secondLanguage(), "de");
  getConfig().plugins["morning-edition"].secondLanguage = "en"; // the owner's own language: none
  assert.equal(secondLanguage(), null);
  delete getConfig().plugins["morning-edition"];

  const pages = { since: "", primary: "en", sides: { en: { desks: [{ key: "frontend", title: "Frontend", headline: "Scan fixed", body: "### Scan\nFixed.", repos: [] },
    { key: "team-green", title: "Team Green", headline: "Offline invoices", body: "### Started\nPriya.", repos: [], team: "Green" }], quiet: ["Infrastructure"] } } };
  const front = "## Weather\nSnow.\n\n## Checkout goes live\nToday.";
  let asked = "";
  await translateEdition(pages, front, { to: "de", write: async ({ prompt }) => { asked = prompt; return "=== front ===\n## Wetter\nSchnee.\n\n## Checkout geht live\nHeute.\n=== frontend ===\nHEADLINE: Scan behoben\n### Scan\nBehoben.\n=== team-green ===\nHEADLINE: Rechnungen offline\n### Begonnen\nPriya."; } });
  assert.equal(asked, translatePrompt(front, pages.sides.en.desks, "en", "de"));
  assert.match(asked, /^Translate this English morning newspaper into German/);
  assert.match(asked, /"## Weather" becomes "## Wetter"/);
  assert.equal(pages.sides.de.front, "## Wetter\nSchnee.\n\n## Checkout geht live\nHeute.");
  assert.deepEqual(pages.sides.de.desks.map((p) => [p.key, p.title, p.headline, p.team]), [["frontend", "Frontend", "Scan behoben", undefined], ["team-green", "Team Green", "Rechnungen offline", "Green"]]);
  assert.deepEqual(pages.sides.de.quiet, ["Infrastructure"]);
  const lost = { ...pages, sides: { en: pages.sides.en } };
  await assert.rejects(translateEdition(lost, front, { to: "de", write: async () => "=== front ===\nx\n=== frontend ===\nHEADLINE: y\nz" }), /lost the page team-green/);
  await assert.rejects(translateEdition(lost, front, { to: "de", write: async () => "Sorry." }), /no front page/);
});

test("today's edition due but not out: waiting for the work network, or at the press; out or not due: nothing", () => {
  const cfg = getConfig();
  try {
    cfg.morningBriefing = { hour: 6, minute: 0, requiresWorkNetwork: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] };
    const at = (h) => { const d = new Date(); d.setHours(h, 30, 0, 0); return d; };
    assert.equal(editionPending({ now: at(5), networkUp: () => false }), null); // not due
    assert.equal(editionPending({ now: at(9), networkUp: () => false }), "network");
    assert.equal(editionPending({ now: at(9), networkUp: () => true }), "press");
    cfg.morningBriefing.requiresWorkNetwork = false;
    assert.equal(editionPending({ now: at(9), networkUp: () => false }), "press");
    insertBriefing({ id: "today", content: "## Weather\nSun.", sources: {}, generatedAt: at(9).toISOString(), pages: { since: "", primary: "en", sides: { en: { desks: [], quiet: [] } } } });
    assert.equal(editionPending({ now: at(9), networkUp: () => false }), null); // out
  } finally {
    delete cfg.morningBriefing;
  }
});

test("an edition covers since the edition of an earlier day — Monday's since Friday's —, at most a week; none before: the day before", () => {
  const mon = new Date("2026-11-30T05:00:00Z");
  // Today's earlier one (a regeneration) does not count; Friday's does.
  assert.equal(editionSince(mon, ["2026-11-30T04:30:00.000Z", "2026-11-27T19:17:48.000Z", "2026-11-27T05:00:00.000Z"]), "2026-11-27T19:17:48.000Z");
  assert.equal(editionSince(mon, []), "2026-11-29T05:00:00.000Z");
  assert.equal(editionSince(mon, ["2026-11-02T05:00:00.000Z"]), "2026-11-23T05:00:00.000Z"); // a month off: a week back
});

test("an edition comes out on its days only, Monday to Friday unless set, in the owner's timezone", () => {
  const cfg = getConfig();
  try {
    assert.equal(publishesOn(new Date("2026-11-27T05:00:00Z")), true);  // Friday
    assert.equal(publishesOn(new Date("2026-11-28T05:00:00Z")), false); // Saturday
    cfg.identity.timezone = "Asia/Tokyo";
    assert.equal(publishesOn(new Date("2026-11-29T23:30:00Z")), true);  // Sunday 23:30 UTC is Monday in Tokyo
    cfg.identity.timezone = "UTC";
    cfg.morningBriefing = { days: ["sat"] };
    assert.equal(publishesOn(new Date("2026-11-28T05:00:00Z")), true);
    assert.equal(publishesOn(new Date("2026-11-27T05:00:00Z")), false);
  } finally {
    cfg.identity.timezone = "UTC";
    delete cfg.morningBriefing;
  }
});

test("the next edition: today's while its time is ahead, else the next publishing day's, at the hour and minute set", () => {
  const at = (d) => [d.getDay(), d.getHours(), d.getMinutes()];
  assert.deepEqual(at(nextEditionAt(new Date(2026, 10, 27, 7, 0))), [5, 8, 30]);  // Friday before 8:30: today
  assert.deepEqual(at(nextEditionAt(new Date(2026, 10, 27, 9, 0))), [1, 8, 30]);  // Friday after it: Monday
  assert.deepEqual(at(nextEditionAt(new Date(2026, 10, 28, 12, 0))), [1, 8, 30]); // Saturday: Monday
  const cfg = getConfig();
  try {
    cfg.morningBriefing = { hour: 6, minute: 5, days: ["sat"] };
    assert.deepEqual(at(nextEditionAt(new Date(2026, 10, 27, 9, 0))), [6, 6, 5]);
  } finally {
    delete cfg.morningBriefing;
  }
});

test("a stored briefing as the station reads it: per language the front page first, its headline not the weather; one edition a day", () => {
  const content = "## Weather\nSnow.\n\n## Checkout 2.3.0 goes live\nToday.";
  const desk = (headline) => ({ key: "frontend", title: "Frontend", headline, body: "### Release", repos: [] });
  const pages = { since: "2026-11-25T05:00:00.000Z", primary: "en", sides: { en: { desks: [desk("2.3.0 live today")], quiet: ["Backend"] },
    de: { front: "## Wetter\nSchnee.\n\n## Checkout 2.3.0 geht live\nHeute.", desks: [desk("2.3.0 heute live")], quiet: ["Backend"] } } };
  const e = editionOf({ id: "b1", content, generatedAt: "2026-11-26T05:00:00.000Z", pages: JSON.stringify(pages) });
  assert.deepEqual([e.date, e.primary, e.langs], ["2026-11-26", "en", ["en", "de"]]);
  assert.deepEqual(e.en.pages.map((p) => [p.key, p.title, p.headline]), [["front", "Front page", "Checkout 2.3.0 goes live"], ["frontend", "Frontend", "2.3.0 live today"]]);
  assert.deepEqual(e.de.pages.map((p) => [p.key, p.title, p.headline]), [["front", "Titelseite", "Checkout 2.3.0 geht live"], ["frontend", "Frontend", "2.3.0 heute live"]]);
  assert.deepEqual(e.en.quiet, ["Backend"]);
  // A front page alone (its desks failed): the owner's language only.
  const alone = editionOf({ id: "b0", content, generatedAt: "2026-11-25T05:00:00.000Z", pages: null });
  assert.deepEqual([alone.langs, alone.en.pages.map((p) => p.key), alone.de], [["en"], ["front"], undefined]);
  assert.equal(frontHeadline("## Weather\nx"), "Morning briefing");
  assert.equal(frontHeadline("## Wetter\nx", "de"), "Morgenbriefing");
  assert.equal(frontHeadline("## Weather\nx\n## Quiet night"), "Quiet night");
  assert.deepEqual(editionDays(["2026-11-26T05:00:00.000Z", "2026-11-25T23:30:00.000Z", "2026-11-25T05:00:00.000Z"]),
    [{ date: "2026-11-26", at: "2026-11-26T05:00:00.000Z" }, { date: "2026-11-25", at: "2026-11-25T23:30:00.000Z" }]);
});
