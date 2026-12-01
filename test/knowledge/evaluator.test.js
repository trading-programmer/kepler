// The evaluator of the synced notes (brain/modules/memorySync/evaluator.js): a verdict it cannot use is counted and said
// in the log with what is wrong with it: invalid verdicts were only counted, and nobody could tell why.
// core/db.js is in memory under node --test; the LLM is a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertMemory } from "../../core/db.js";
import { runEvaluation } from "../../brain/modules/memorySync/evaluator.js";

test("a verdict it cannot use is counted and logged with its reason; a valid one is applied", async (t) => {
  const warns = t.mock.method(console, "warn", () => {});
  for (const content of ["Note one.", "Note two."]) insertMemory({ content, embedding: new Array(512).fill(0.01), source: "claude-code" });
  const call = async () => ({ text: "", json: { verdicts: [
    { slot: 1, evaluationStatus: "stale", classification: "general", confidence: 0.9 },
    { slot: 2, evaluationStatus: "current", classification: "general", confidence: 0.9 },
    { slot: 7, evaluationStatus: "current", classification: "general", confidence: 0.9 },
  ] } });
  const stats = await runEvaluation({}, { call });
  assert.deepEqual([stats.evaluated, stats.errors], [1, 2]);
  assert.deepEqual(warns.mock.calls.map((c) => c.arguments[0]), [
    '[memorySync] invalid verdict (claude-code): evaluationStatus "stale"',
    "[memorySync] invalid verdict (claude-code): no slot 7 in a batch of 2",
  ]);
});

test("Claude held for the background ends the pass at its first batch: no batch after it is tried, nothing logged", async (t) => {
  const warns = t.mock.method(console, "warn", () => {});
  const { ClaudeReserved } = await import("../../assistant/claudeReserve.js");
  for (const content of ["Held one.", "Held two.", "Held three."]) insertMemory({ content, embedding: new Array(512).fill(0.01), source: "claude-code" });
  let calls = 0;
  const call = async () => { calls++; throw new ClaudeReserved({ reason: "the API's rate limit", until: "15:00" }, "memorySync-eval-claude-code"); };
  await assert.rejects(runEvaluation({ evalBatchSize: 10, evalBatchPerCall: 1 }, { call }), (e) => e.code === "CLAUDE_RESERVE");
  assert.equal(calls, 1);
  assert.equal(warns.mock.calls.length, 0);
});
