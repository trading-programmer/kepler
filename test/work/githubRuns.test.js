// A GitHub sync's runs into github_runs (core/db/work.js upsertGithubRuns, work/githubSync.js): a repo's runs in one
// transaction, and a run as it was not written again — ~800 rows every 5 min, a commit each, took 1.2–1.7 s per row
// while the PC paged (2026-12-01). In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import { upsertGithubRuns, markGithubRunNotified } from "../../core/db.js";

const run = (id, over = {}) => ({ repo: "billing-api", id, name: "CI", status: "completed", conclusion: "success", branch: "main", event: "push", actor: "srivera",
  url: `https://example.test/runs/${id}`, attempt: 1, relevant: false, createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:05:00Z", ...over });
const row = (id) => db.prepare("SELECT status, conclusion, attempt, notified_at, failure_summary FROM github_runs WHERE repo = 'billing-api' AND run_id = ?").get(id);

test("new runs are written; the same runs read again write nothing and keep what was noted on them", () => {
  assert.equal(upsertGithubRuns([run(1), run(2), run(3, { conclusion: "failure", relevant: true })]), 3);
  markGithubRunNotified("billing-api", 3, "the tests failed");
  assert.equal(upsertGithubRuns([run(1), run(2), run(3, { conclusion: "failure", relevant: true })]), 0);
  assert.deepEqual(row(3), { status: "completed", conclusion: "failure", attempt: 1, notified_at: row(3).notified_at, failure_summary: "the tests failed" });
  assert.ok(row(3).notified_at);
});

test("a run that moved is written: finished, or re-run (and then it may notify again)", () => {
  upsertGithubRuns([run(10, { status: "in_progress", conclusion: null }), run(11, { conclusion: "failure", relevant: true })]);
  markGithubRunNotified("billing-api", 11, "red");
  const moved = upsertGithubRuns([run(10, { updatedAt: "2026-12-01T08:09:00Z" }), run(11, { attempt: 2, conclusion: "failure", relevant: true, updatedAt: "2026-12-01T08:20:00Z" })]);
  assert.equal(moved, 2);
  assert.deepEqual([row(10).status, row(10).conclusion], ["completed", "success"]);
  assert.deepEqual([row(11).attempt, row(11).notified_at, row(11).failure_summary], [2, null, null]);
});

test("one transaction: a run that cannot be written leaves the repo's batch unwritten", () => {
  const broken = run(21);
  delete broken.updatedAt;
  assert.throws(() => upsertGithubRuns([run(20), broken]));
  assert.equal(row(20), undefined);
});
