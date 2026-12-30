// A muted pipeline (core/db/work.js setPipelineMuted, api/cockpit.js POST /api/github/mute): repo + the run's name, kept
// until heard again. Its runs stay in github_runs as they are, but the red runs the cockpit, the proactive check and the
// morning edition read leave it out, and a sync's fresh failure of it wakes nothing. In-memory database; the GitHub API
// is a local stand-in, the repos and workflows made up.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import express from "express";
import db from "../../core/db/connection.js";
import { getConfig } from "../../core/config.js";
import {
  upsertGithubRuns, setPipelineMuted, mutedPipelines, acknowledgeGithubRun,
  readRecentGithubFailures, readUnnotifiedGithubFailures, readGithubRunsSince,
} from "../../core/db.js";
import createCockpitRouter, { redPipelines } from "../../api/cockpit.js";
import { mutesByPipeline } from "../../core/db/schema.js";
import { pipelineOf, pipelineSql } from "../../core/pipelines.js";
import { runGithubSync } from "../../work/githubSync.js";

const at = new Date(Date.now() - 30 * 60_000).toISOString();
const run = (repo, id, name, over = {}) => ({ repo, id, name, status: "completed", conclusion: "failure", branch: "main", event: "push", actor: "alex",
  url: `https://example.test/${repo}/runs/${id}`, attempt: 1, relevant: true, createdAt: at, updatedAt: at, ...over });
const since = new Date(Date.now() - 24 * 3600_000).toISOString();
const keys = (rows) => rows.map((r) => `${r.repo}#${r.run_id ?? r.name}`).sort();

test("muted until heard again; muting twice is muting once", () => {
  setPipelineMuted("demo-app", "CI", true);
  setPipelineMuted("demo-app", "CI", true);
  setPipelineMuted("demo-app", ".github/workflows/nightly.yml", true);
  assert.deepEqual(mutedPipelines().map((p) => [p.repo, p.workflow]), [["demo-app", ".github/workflows/nightly.yml"], ["demo-app", "CI"]]);
  assert.ok(mutedPipelines().every((p) => p.mutedAt));
  setPipelineMuted("demo-app", "CI", false);
  setPipelineMuted("demo-app", ".github/workflows/nightly.yml", false);
  assert.deepEqual(mutedPipelines(), []);
});

test("a muted pipeline's red runs leave the cockpit's, the proactive check's and the edition's reads; its rows stay", () => {
  upsertGithubRuns([run("shop-web", 1, "CI"), run("shop-web", 2, "Deploy"), run("shop-web", 3, "CI", { branch: "develop" })]);
  assert.deepEqual(keys(readRecentGithubFailures(since, 10)), ["shop-web#1", "shop-web#2", "shop-web#3"]);
  setPipelineMuted("shop-web", "CI", true);
  assert.deepEqual(keys(readRecentGithubFailures(since, 10)), ["shop-web#2"]);
  assert.deepEqual(keys(readUnnotifiedGithubFailures(since)), ["shop-web#2"]);
  assert.deepEqual(readGithubRunsSince(since).filter((r) => r.repo === "shop-web").map((r) => r.name), ["Deploy"]);
  // the same workflow name in another repo is another pipeline
  upsertGithubRuns([run("shop-api", 4, "CI")]);
  assert.ok(readRecentGithubFailures(since, 10).some((r) => r.repo === "shop-api"));
  const rows = db.prepare("SELECT run_id, conclusion, notified_at, acknowledged_at FROM github_runs WHERE repo = 'shop-web' AND name = 'CI' ORDER BY run_id").all();
  assert.deepEqual(rows, [{ run_id: 1, conclusion: "failure", notified_at: null, acknowledged_at: null }, { run_id: 3, conclusion: "failure", notified_at: null, acknowledged_at: null }]);
  setPipelineMuted("shop-web", "CI", false);
  assert.deepEqual(keys(readRecentGithubFailures(since, 10)).filter((k) => k.startsWith("shop-web")), ["shop-web#1", "shop-web#2", "shop-web#3"]);
});

// 2026-12-28: two of Dependabot's muted, each held for its own run alone, and the next one was red in the middle again.
test("Dependabot's next run of a muted kind is muted, too; another kind, another repo and other workflows are not", () => {
  const bot = { actor: "dependabot[bot]", event: "dynamic" };
  upsertGithubRuns([run("shop-cart", 20, "nuget in /. - Update #3097323", bot)]);
  setPipelineMuted("shop-cart", "nuget in /. - Update #3097323", true);
  upsertGithubRuns([
    run("shop-cart", 21, "nuget in /. - Update #3097751", bot), run("shop-cart", 22, "nuget in /. for Newtonsoft.Json - Update #3098000", bot),
    run("shop-cart", 23, "nuget in /tools - Update #3098001", bot), run("shop-cart", 24, "github_actions in /. - Update #3098002", bot), run("shop-cart", 25, "CI", bot),
    run("shop-pay", 26, "nuget in /. - Update #3098003", bot),
  ]);
  const left = (rows) => keys(rows).filter((k) => /^shop-(cart|pay)/.test(k));
  assert.deepEqual(left(readRecentGithubFailures(since, 50)), ["shop-cart#23", "shop-cart#24", "shop-cart#25", "shop-pay#26"]);
  assert.deepEqual(readGithubRunsSince(since).filter((r) => r.repo === "shop-cart").length, 3);
  assert.deepEqual(mutedPipelines().map((p) => [p.repo, p.workflow]), [["shop-cart", "Dependabot: nuget in /."]]);
  setPipelineMuted("shop-cart", "Dependabot: nuget in /.", false); // as the settings name it
  assert.equal(left(readRecentGithubFailures(since, 50)).length, 7);
});

test("a run's pipeline: the same in SQL; only Dependabot's own shape of a name is cut", () => {
  const names = {
    "nuget in /. - Update #3097751": "Dependabot: nuget in /.",
    "github_actions in /. - Update #1": "Dependabot: github_actions in /.",
    "npm_and_yarn in /web/app for lodash, for-each - Update #12": "Dependabot: npm_and_yarn in /web/app",
  };
  for (const same of ["CI", "Dependabot: nuget in /.", ".github/workflows/nightly.yml", "Deploy web in /eu - Update #7", "nuget in /. - Update #12 again", "nuget in /. - Update #", "Release - Update #5", "dev ➡️ app ✅ Apply 2.11.0-alpha0942"]) names[same] = same;
  const sql = db.prepare(`SELECT ${pipelineSql("n")} AS p FROM (SELECT ? AS n)`);
  for (const [name, pipeline] of Object.entries(names)) assert.deepEqual([pipelineOf(name), sql.get(name).p], [pipeline, pipeline], name);
});

test("mutes kept with a run's number hold for the pipeline after the next start, one for each", () => {
  const put = db.prepare("INSERT INTO github_mute (repo, workflow, mutedAt) VALUES (?, ?, ?)");
  put.run("old-app", "nuget in /. - Update #11", "2026-12-07T10:00:00Z");
  put.run("old-app", "nuget in /. - Update #22", "2026-12-23T10:00:00Z");
  put.run("old-app", "Build App", "2026-12-03T10:00:00Z");
  mutesByPipeline();
  mutesByPipeline(); // every start
  assert.deepEqual(mutedPipelines().filter((p) => p.repo === "old-app"), [
    { repo: "old-app", workflow: "Build App", mutedAt: "2026-12-03T10:00:00Z" }, { repo: "old-app", workflow: "Dependabot: nuget in /.", mutedAt: "2026-12-07T10:00:00Z" }]);
  db.prepare("DELETE FROM github_mute WHERE repo = 'old-app'").run();
});

test("a red pipeline waits while the owner is away from work, and needs them again on the day they are back", (t) => {
  const cfg = getConfig(), before = cfg.away, noon = (day) => new Date(`${day}T12:00:00Z`);
  t.after(() => { if (before === undefined) delete cfg.away; else cfg.away = before; });
  const waits = (day) => { upsertGithubRuns([run("trip-app", 40, "CI", { createdAt: `${day}T11:00:00Z`, updatedAt: `${day}T11:00:00Z` })]); return redPipelines(noon(day)).find((g) => g.repo === "trip-app").waits; };
  delete cfg.away;
  assert.equal(waits("2027-07-01"), false, "at work");
  cfg.away = { from: "2027-07-05", back: "2027-07-19" };
  assert.deepEqual(["2027-07-04", "2027-07-05", "2027-07-18", "2027-07-19"].map(waits), [false, true, true, false]);
  db.prepare("DELETE FROM github_runs WHERE repo = 'trip-app'").run();
});

test("on the orbit's page one that waits is no card in the middle and nobody's need, but stays in the list", () => {
  const src = fs.readFileSync(new URL("../../vscode-extension/media/orbit.js", import.meta.url), "utf8"), line = (name) => new RegExp(`const ${name} = .*`).exec(src)[0];
  const needs = vm.runInNewContext(`let cockpit = null, asks = []; ${line("redNow")}\n${line("keplerNeeds")}\n(c) => { cockpit = c; return redNow().length + ":" + keplerNeeds(); }`);
  assert.deepEqual([needs(null), needs({ github: [{ waits: true }, { waits: true }] }), needs({ github: [{ waits: false }] })], ["0:0", "0:0", "1:1"]);
  assert.match(src, /for \(const g of redNow\(\)\) \{\s+list\.push\(\{ key: `ci:/, "the card in the middle");
  assert.match(src, /function pipelinesHTML\(\) \{\s+const red = cockpit\?\.github \?\? \[\];/, "the list behind Kepler");
});

const app = express();
app.use(express.json());
app.use("/api", createCockpitRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/github/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("POST /api/github/mute: a pipeline muted and heard again; no repo, workflow or yes/no refused", async () => {
  const r = await post({ repo: "docs-site", workflow: ".github/workflows/pages.yml", muted: true });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true, repo: "docs-site", workflow: ".github/workflows/pages.yml", muted: true });
  assert.ok(mutedPipelines().some((p) => p.repo === "docs-site" && p.workflow === ".github/workflows/pages.yml"));
  assert.equal((await post({ repo: "docs-site", workflow: ".github/workflows/pages.yml", muted: false })).status, 200);
  assert.ok(!mutedPipelines().some((p) => p.repo === "docs-site"));
  assert.equal((await post({ workflow: "CI", muted: true })).status, 400);
  assert.equal((await post({ repo: "../etc", workflow: "CI", muted: true })).status, 400);
  assert.equal((await post({ repo: "docs-site", workflow: " ", muted: true })).status, 400);
  assert.equal((await post({ repo: "docs-site", workflow: "CI", muted: "yes" })).status, 400);
});

// GitHub counts a run as failed for which it had no machine: its job is given up without a step. Nobody is told of that.
test("a run that got no machine is no red run; whatever else went wrong is, and so is its next attempt", async (t) => {
  const now = new Date().toISOString(), gh = express(), none = { conclusion: "cancelled", steps: [] }, NOT = "The job was not acquired by Runner of type hosted even after multiple attempts";
  const jobs = {
    601: [{ ...none, id: 1 }, { conclusion: "skipped", steps: [], id: 2 }], // no machine for the only job that was to run
    602: [{ ...none, id: 1 }, { id: 7, name: "Tests", conclusion: "failure", steps: [{ name: "npm test", conclusion: "failure" }] }], // one really failed
    603: [{ id: 1, conclusion: "cancelled", steps: [{ name: "npm test", conclusion: "cancelled" }] }], // stopped halfway
    604: [{ ...none, id: 9 }], // stopped by hand before it began
    605: [{ id: 3, conclusion: "success", steps: [{}] }, { ...none, id: 1 }], // green tests, and the deployment is missing
    606: [{ ...none, id: 1 }], // more jobs than one page shows
  }, attempt = { 601: 1 };
  gh.get("/api/v3/repos/acme/apps/actions/runs", (req, res) => res.json({ workflow_runs: Object.keys(jobs).map((id) => ({ id: Number(id), name: `Run ${id}`, status: "completed", conclusion: "failure", head_branch: "main", event: "schedule", actor: { login: "alex" }, created_at: now, updated_at: now, html_url: `https://example.test/${id}`, run_attempt: attempt[id] ?? 1 })) }));
  gh.get("/api/v3/repos/acme/apps/actions/runs/:id/jobs", (req, res) => res.json({ total_count: req.params.id === "606" ? 101 : jobs[req.params.id].length, jobs: jobs[req.params.id] }));
  gh.get("/api/v3/repos/acme/apps/check-runs/:id/annotations", (req, res) => res.json([{ annotation_level: "notice", message: "Due to capacity constraints, jobs may wait longer." }, { annotation_level: "failure", message: req.params.id === "9" ? "The run was canceled by @alex." : NOT }]));
  gh.use((req, res) => res.status(404).json({ message: "Not Found" }));
  const ghServer = await new Promise((resolve) => { const s = gh.listen(0, "127.0.0.1", () => resolve(s)); });
  const plugins = getConfig().plugins, before = plugins.github, token = process.env.GH_TOKEN;
  plugins.github = { apiUrl: `http://127.0.0.1:${ghServer.address().port}/api/v3`, repos: ["acme/apps"], login: "alex", wakeOnFailure: false };
  process.env.GH_TOKEN = "test-token";
  t.after(() => { ghServer.close(); if (before === undefined) delete plugins.github; else plugins.github = before; if (token === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = token; });
  db.prepare("UPDATE github_runs SET notified_at = ? WHERE notified_at IS NULL").run(now);
  const r = await runGithubSync();
  assert.deepEqual([r.processed, r.newFailures], [6, 5]);
  const red = () => keys(readRecentGithubFailures(since, 50)).filter((k) => k.startsWith("apps#")), rest = ["apps#602", "apps#603", "apps#604", "apps#605", "apps#606"], said = () => readGithubRunsSince(since).find((x) => x.name === "Run 601").conclusion;
  assert.deepEqual(red(), rest); assert.equal(said(), "no machine", "to the wire and the edition, too");
  assert.equal((await runGithubSync()).processed, 0); assert.deepEqual(red(), rest); assert.equal(said(), "no machine", "GitHub goes on calling it failed");

  // run again, on a machine this time, and it breaks; the owner had put another one away before its second attempt
  acknowledgeGithubRun("apps", 602); assert.deepEqual(red(), rest.slice(1));
  attempt[601] = attempt[602] = 2; jobs[601] = jobs[602];
  assert.equal((await runGithubSync()).newFailures, 2); assert.deepEqual(red(), ["apps#601", ...rest]);
});

// The sync against a stand-in GitHub: a fresh red run of a muted pipeline is neither read for its cause nor counted
// as news — the count that wakes the proactive check (work/githubSync.js) — while one of a pipeline not muted is.
test("a sync's fresh failure of a muted pipeline wakes no proactive check", async (t) => {
  const now = new Date().toISOString();
  const gh = express();
  gh.get("/api/v3/repos/acme/data-sync/actions/runs", (req, res) => res.json({ workflow_runs: [
    { id: 501, name: "Nightly import", status: "completed", conclusion: "failure", head_branch: "main", event: "schedule", actor: { login: "alex" }, created_at: now, updated_at: now, html_url: "https://example.test/501", run_attempt: 1 },
    { id: 502, name: "CI", status: "completed", conclusion: "failure", head_branch: "main", event: "push", actor: { login: "alex" }, created_at: now, updated_at: now, html_url: "https://example.test/502", run_attempt: 1 },
  ] }));
  gh.use((req, res) => res.status(404).json({ message: "Not Found" })); // the logs: the cause stays unread
  const ghServer = await new Promise((resolve) => { const s = gh.listen(0, "127.0.0.1", () => resolve(s)); });
  const plugins = getConfig().plugins, before = plugins.github, token = process.env.GH_TOKEN;
  // wakeOnFailure off: the count is what this checks — a real wake would start a check after its debounce
  plugins.github = { apiUrl: `http://127.0.0.1:${ghServer.address().port}/api/v3`, repos: ["acme/data-sync"], login: "alex", wakeOnFailure: false };
  process.env.GH_TOKEN = "test-token";
  t.after(() => {
    ghServer.close();
    if (before === undefined) delete plugins.github; else plugins.github = before;
    if (token === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = token;
  });

  db.prepare("UPDATE github_runs SET notified_at = ? WHERE notified_at IS NULL").run(now); // the tests before: read
  setPipelineMuted("data-sync", "Nightly import", true);
  setPipelineMuted("data-sync", "CI", true);
  const quiet = await runGithubSync();
  assert.deepEqual([quiet.runs, quiet.processed, quiet.newFailures], [2, 0, 0]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM github_runs WHERE repo = 'data-sync' AND notified_at IS NULL").get().n, 2, "kept, unread");

  setPipelineMuted("data-sync", "CI", false);
  const woke = await runGithubSync();
  assert.deepEqual([woke.processed, woke.newFailures], [1, 1]);
  assert.ok(db.prepare("SELECT notified_at FROM github_runs WHERE repo = 'data-sync' AND run_id = 502").get().notified_at);
  assert.equal(db.prepare("SELECT notified_at FROM github_runs WHERE repo = 'data-sync' AND run_id = 501").get().notified_at, null);
});
