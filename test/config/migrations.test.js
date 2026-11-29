// The config's in-place migrations (core/config.js applyMigrations) on a plain object: the workers' blocks go, the run
// settings and the ACP agents they held move.
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyMigrations } from "../../core/config.js";

test("the delegation and employee blocks go; their run settings move to runs, their agents to agents", () => {
  const cfg = {
    delegation: { maxParallelRuns: 3, reviewModel: "claude-sonnet-5-5", readingTools: ["mcp__ci__get_*"], defaultAgent: "copilot", targets: { w: { repo: "x" } }, agents: { gemini: { runner: "acp", command: "gemini", unit: "requests" } } },
    employee: { enabled: true },
    runs: { maxParallelRuns: 4 },
  };
  assert.equal(applyMigrations(cfg), true);
  assert.deepEqual(cfg, {
    runs: { maxParallelRuns: 4, reviewModel: "claude-sonnet-5-5", readingTools: ["mcp__ci__get_*"] }, // a runs value already set stays
    agents: { gemini: { runner: "acp", command: "gemini", unit: "requests" } },
  });
  assert.equal(applyMigrations(cfg), false); // once
});
