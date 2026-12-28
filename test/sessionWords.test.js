// What a session does or wants as a sentence for the orbit (assistant/sessionWords.js): of the tool's own input, by rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import { doing, exactly, wants } from "../assistant/sessionWords.js";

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
  assert.equal(wants("create_issue", {}, "Create an issue"), "Create an issue.");
  assert.equal(wants("mcp__jira__create", {}), "It wants to use “create” of jira.", "the tool's name, not what its server calls it");
  assert.equal(wants("WebSearch", { query: "node 26" }), "It wants to search the web for “node 26”.");
});

test("another tool's input is not taken for what it is elsewhere", () => {
  assert.equal(wants("mcp__db__execute", { query: "DROP TABLE users" }), "It wants to use “execute” of db.");
  assert.equal(wants("mcp__api__delete", { url: "https://api.example.com/users/5", description: "Read the docs" }, "Read the docs"), "It wants to use “delete” of api.");
  assert.equal(doing("mcp__jira__create", { description: "As a user I want to pay" }), "Uses jira");
});

test("what it would run, as it is and whole", () => {
  assert.equal(exactly("Bash", { command: "cd api\r\nrm -rf build", description: "Tidy up" }), "cd api\nrm -rf build");
  assert.equal(exactly("Edit", { file_path: "/x/a.ts", old_string: "a", new_string: "b" }), "/x/a.ts\n- a\n+ b", "what changes, not only where");
  assert.equal(exactly("Bash", { command: "npm test", description: "Run the tests", dangerouslyDisableSandbox: true }), "npm test\ndangerouslyDisableSandbox: true");
  assert.match(exactly("Agent", { description: "Look around", prompt: "Delete the old files" }), /prompt: Delete the old files/);
  assert.equal(exactly("Bash", { command: "echo a\u202eb" }), "echo a[U+202E]b", "a sign that turns the reading round is named");
  assert.equal(exactly("mcp__db__execute", { query: "DROP TABLE users", limit: 5 }), "query: DROP TABLE users\nlimit: 5");
  assert.equal(exactly("WebSearch", { query: "node 26" }), null, "the sentence has it");
  assert.match(exactly("Bash", { command: `${"x".repeat(8100)}` }), /… and more than shows here: read it in its chat first$/);
});
