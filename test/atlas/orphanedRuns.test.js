// An atlas run a restart cut off (core/db/atlas.js closeOrphanedAtlasRuns): ended as such at the next start, not open
// for good (three were). In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { startAtlasRun, closeOrphanedAtlasRuns } from "../../core/db.js";

test("a run left open by a restart is ended as cut off; a finished one is left alone", () => {
  const open = startAtlasRun();
  const done = startAtlasRun();
  db.prepare("UPDATE atlas_runs SET finishedAt = ? WHERE id = ?").run(new Date().toISOString(), done);
  assert.equal(closeOrphanedAtlasRuns(), 1);
  assert.equal(db.prepare("SELECT error FROM atlas_runs WHERE id = ?").get(open).error, "cut off by a restart");
  assert.equal(db.prepare("SELECT error FROM atlas_runs WHERE id = ?").get(done).error, null);
});
