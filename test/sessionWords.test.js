// What a session does or wants as a sentence for the orbit (assistant/sessionWords.js): of the tool's own input, by rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { doing, wants } from "../assistant/sessionWords.js";

test("what it does: its own description told of it, else its file, address or command", () => {
  assert.equal(doing("Bash", { command: "npm test", description: "Run the checkout tests" }), "Runs the checkout tests");
  assert.equal(doing("Bash", { description: "Push the branch" }), "Pushes the branch");
  assert.equal(doing("Bash", { description: "Copy the files" }), "Copies the files");
  assert.equal(doing("Bash", { description: "Building the site." }), "Building the site", "no order: as it stands");
  assert.equal(doing("Bash", { command: "npm  test" }), "Runs npm test");
  assert.equal(doing("Read", { file_path: "C:\\code\\api\\retry.ts" }), "Reads retry.ts");
  assert.equal(doing("Edit", { file_path: "/code/api/retry.ts" }), "Changes retry.ts");
  assert.equal(doing("Grep", { pattern: "backoff" }), "Searches for backoff");
  assert.equal(doing("WebFetch", { url: "https://www.example.com/a/b", prompt: "x" }), "Reads example.com");
  assert.equal(doing("Mystery", {}), null);
});

test("what it asks: a sentence; what it cannot say well it names", () => {
  assert.equal(wants("Bash", { command: "npm run db:migrate", description: "Add the attempts column to the charges" }), "It wants to add the attempts column to the charges.");
  assert.equal(wants("Bash", { command: "ls" }), "It wants to run a command.");
  assert.equal(wants("Bash", { description: "SQL dump of the charges" }), "SQL dump of the charges.");
  assert.equal(wants("Write", { file_path: "/x/retry.test.ts", content: "…" }), "It wants to write retry.test.ts.");
  assert.equal(wants("ExitPlanMode", { plan: "…" }), "Its plan is ready. May it begin?");
  assert.equal(wants("mcp__jira__create", {}, "Create an issue"), "Create an issue.");
  assert.equal(wants("mcp__jira__create", {}), "It wants to use mcp__jira__create.");
  assert.equal(wants("WebSearch", { query: "node 26" }), "It wants to search the web for “node 26”.");
});
