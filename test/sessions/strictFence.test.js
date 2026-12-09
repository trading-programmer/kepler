// The strict fence's MCP allowlist (assistant/runs.js strictAllows): Kepler's own reading tools always, the instance's
// reading tools by its config patterns, everything else refused — no server is named in the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strictAllows, runFence, runSettings } from "../../assistant/runs.js";

// Fixtures with Windows paths (backslashes, drive letters): a backslash is no separator elsewhere.
const windowsPaths = { skip: process.platform !== "win32" && "its fixtures are Windows paths" };

process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

test("a strictly reading run may call Kepler's reading tools and the ones the instance lists, nothing else", () => {
  const listed = ["mcp__logs__query_*", "mcp__ci__list_builds"];
  for (const ok of ["Read", "Bash", "mcp__kepler-knowledge__knowledge_search", "mcp__kepler-knowledge__atlas_lookup", "mcp__logs__query_errors", "mcp__ci__list_builds"]) {
    assert.ok(strictAllows(ok, listed), ok);
  }
  for (const bad of ["mcp__kepler-knowledge__handoff_card", "mcp__kepler-knowledge__holodeck_build", "mcp__ci__trigger", "mcp__ci__list_builds_and_run", "mcp__other__get"]) {
    assert.ok(!strictAllows(bad, listed), bad);
  }
  assert.ok(!strictAllows("mcp__logs__query_errors", [])); // an instance that lists nothing: only Kepler's own
});

test("every run, reading or not: no MCP tool that writes, no file changed outside its own folder", windowsPaths, () => {
  const cwd = "C:/code/Kepler/data/worktrees/r-1";
  // 2026-10-25: jenkins_trigger, Jira and Confluence writes went through every worker and review.
  for (const t of ["mcp__work-jenkins__jenkins_trigger", "mcp__work-atlassian__jira_comment", "mcp__work-atlassian__confluence_update_page"]) assert.match(runFence(t, {}, cwd), /no writes through MCP/, t);
  for (const t of ["mcp__work-jenkins__jenkins_console", "mcp__work-atlassian__jira_get_issue", "mcp__kepler-knowledge__handoff_card", "Read"]) assert.equal(runFence(t, {}, cwd), null, t);
  assert.equal(runFence("Edit", { file_path: "src/app.ts" }, cwd), null);
  assert.equal(runFence("Write", { file_path: `${cwd}/notes.md` }, cwd), null);
  assert.match(runFence("Write", { file_path: "C:/code/billing-service/x.cs" }, cwd), /only inside the run's folder/);
  assert.match(runFence("Edit", { file_path: "../r-2/app.ts" }, cwd), /only inside the run's folder/);
});

test("a run carries the owner's Claude Code settings and servers, unless sessions.userConfig is off (a demo, a shared screen)", () => {
  assert.deepEqual(runSettings({}), { settingSources: ["user", "project"] });
  assert.deepEqual(runSettings({ sessions: { userConfig: false } }),
    { settingSources: ["project"], strictMcpConfig: true, env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" } });
});
