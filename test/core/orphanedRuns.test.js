// Runs a stopped Kepler left open (assistant/runs.js reconcileOrphanedRuns): at the next start they end as failed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcileOrphanedRuns } from "../../assistant/runs.js";
import db, { getSessionRun, insertSessionRun, updateSessionRun } from "../../core/db.js";

test("every open run ends as failed, one behind a hundred newer ones too; what ended stays as it is", () => {
  const run = (id, status, createdAt) => { insertSessionRun({ id, kind: "new", input: "x" }); updateSessionRun(id, { status }); db.prepare("UPDATE session_runs SET createdAt = ? WHERE id = ?").run(createdAt, id); };
  run("old", "running", "2026-01-01T00:00:00.000Z");
  for (let i = 0; i < 120; i++) run(`done-${i}`, "done", `2026-02-01T00:00:00.${String(i).padStart(3, "0")}Z`);
  run("new", "queued", "2026-03-01T00:00:00.000Z");
  reconcileOrphanedRuns();
  assert.deepEqual(["old", "new", "done-0", "done-119"].map((id) => getSessionRun(id).status), ["failed", "failed", "done", "done"]);
  assert.match(getSessionRun("old").error, /restart/);
});

test("the runs' texts are not read for it: the start waits for this", () => {
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT id FROM session_runs WHERE status IN ('queued', 'running')").all().map((x) => x.detail).join(" ");
  assert.match(plan, /USING (COVERING )?INDEX idx_session_runs_status/);
});
