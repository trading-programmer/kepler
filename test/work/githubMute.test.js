// A muted pipeline (core/db/work.js setPipelineMuted, api/cockpit.js POST /api/github/mute): repo + the run's name, kept
// until heard again. Its runs stay in github_runs as they are, but the red runs the cockpit, the proactive check and the
// morning edition read leave it out, and a sync's fresh failure of it wakes nothing. In-memory database; the GitHub API
// is a local stand-in, the repos and workflows made up.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import db from "../../core/db/connection.js";
import { getConfig } from "../../core/config.js";
import {
  upsertGithubRuns, setPipelineMuted, mutedPipelines,
  readRecentGithubFailures, readUnnotifiedGithubFailures, readGithubRunsSince,
} from "../../core/db.js";
import createCockpitRouter from "../../api/cockpit.js";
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
