// The repo a mined session worked in comes from the files its tools touched, not the folder it ran in (a session may run
// in the folder above all repos).
import { test } from "node:test";
import assert from "node:assert/strict";
import { repoOfTouchedFiles } from "../../brain/modules/sessionMiner/index.js";
import { repoOfSlug } from "../../assistant/memoryStore.js";

const repos = [
  { path: "C:/Git/Projects/Kepler", name: "Kepler" },
  { path: "C:/Git/Projects/Kepler/data/worktrees/w1", name: "w1", worktreeOf: "Kepler" },
  { path: "C:/Git/Projects/Billing", name: "Billing" },
  { path: "C:/Git/Projects/Billing-worker", name: "Billing-worker", worktreeOf: "Billing" },
];
const tool = (name, input) => JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const chunk = (...lines) => lines.join("\n");

test("the repo most file tool calls lie in, case- and separator-blind", () => {
  const c = chunk(
    tool("Read", { file_path: "c:\\Git\\Projects\\Billing\\api\\a.ts" }),
    tool("Edit", { file_path: "C:/Git/Projects/Kepler/assistant/deck.js" }),
    tool("Grep", { pattern: "x", path: "C:\\Git\\Projects\\Kepler" }),
    JSON.stringify({ type: "user", message: { content: "Read C:/Git/Projects/Billing/b.ts" } }), // prose names no tool call
  );
  assert.equal(repoOfTouchedFiles(c, repos), "Kepler");
});

test("a worktree counts for its repo; a sibling folder sharing the prefix is not the repo", () => {
  const c = chunk(
    tool("Write", { file_path: "C:/Git/Projects/Kepler/data/worktrees/w1/x.js" }),
    tool("Read", { file_path: "C:/Git/Projects/Billing-worker/y.ts" }),
    tool("Read", { file_path: "C:/Git/Projects/Billing-worker/z.ts" }),
  );
  assert.equal(repoOfTouchedFiles(c, repos), "Billing");
});

test("no file under a registered repo: null, so the miner falls back to the folder", () => {
  const c = chunk(
    tool("Bash", { command: "ls C:/Git/Projects/Kepler" }),
    tool("Read", { file_path: "C:/Users/owner/.claude/CLAUDE.md" }),
    tool("Read", { file_path: "C:/Git/Projects/CLAUDE.md" }),
    "not json",
  );
  assert.equal(repoOfTouchedFiles(c, repos), null);
});

test("the folder is a repo only when a registered repo lies there: the one above them all is none", () => {
  // The last segment of the folder above the repos is no repo.
  assert.equal(repoOfSlug("c--Git-Projects-Kepler", repos), "Kepler");
  assert.equal(repoOfSlug("C--Git-Projects-Kepler-data-worktrees-w1", repos), "Kepler");
  assert.equal(repoOfSlug("C--Git-Projects", repos), null);
  assert.equal(repoOfSlug("C--Git-Projects-Tools-Reports-Analysis", repos), null);
});

test("every character but a letter or digit is a '-', as Claude Code names the folder: a home with a dot, a repo with an underscore", () => {
  const mac = [{ path: "/Users/alex.doe/code/web_app", name: "web_app" }, { path: "/Users/alex.doe/code/api.v2", name: "api.v2" }, { path: "/Users/alex.doe/code/api-v2-docs", name: "api-v2-docs" }];
  assert.equal(repoOfSlug("-Users-alex-doe-code-web-app", mac), "web_app");
  assert.equal(repoOfSlug("-Users-alex-doe-code-api-v2", mac), "api.v2");
  assert.equal(repoOfSlug("-Users-alex-doe-code", mac), null);
  assert.equal(repoOfSlug("C--Git-Projects-Billing-worker", repos), "Billing", "Windows' names as before");
});
