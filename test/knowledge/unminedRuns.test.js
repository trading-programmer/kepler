// A run whose owner keeps its findings (a fact check, an on-call round) leaves nothing for the session miner: its
// claims are unjudged, and a fact check mined would feed itself. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertSessionRun, updateSessionRun, isOrchestratedSession, isUnminedSession } from "../../core/db.js";

test("the miner leaves a run alone that says so; every other orchestrated run it mines as before", () => {
  insertSessionRun({ id: "run-reading", kind: "new", input: "x", title: "Fact check: 15 facts", workspace: "none", mine: false });
  updateSessionRun("run-reading", { sessionId: "sess-reading" });
  insertSessionRun({ id: "run-work", kind: "new", input: "x", title: "Delegation run: Fix it", workspace: "worktree" });
  updateSessionRun("run-work", { sessionId: "sess-work" });
  assert.deepEqual([isOrchestratedSession("sess-reading"), isUnminedSession("sess-reading")], [true, true]);
  assert.deepEqual([isOrchestratedSession("sess-work"), isUnminedSession("sess-work")], [true, false]);
  assert.equal(isUnminedSession("an-interactive-session"), false);
});
