// A brain call that reads files (brain/llm.js readGuard, the ✦ question about a session): Read, Grep and Glob only below
// the session's folder, and never a file that holds secrets — 2026-12-10 it could read Kepler's data and ~/.ssh.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readGuard } from "../../brain/llm.js";

test("a read stays in the session's folder, away from secrets", (t) => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-readguard-"));
  t.after(() => fs.rmSync(top, { recursive: true, force: true }));
  const repo = path.join(top, "repo");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "retry.js"), "x");
  fs.writeFileSync(path.join(top, "msal_cache.json"), "{}");
  const why = readGuard(repo);
  for (const [tool, input] of [["Read", { file_path: path.join(repo, "src", "retry.js") }], ["Read", { file_path: "src/retry.js" }],
    ["Grep", { pattern: "retry" }], ["Grep", { pattern: "x", path: path.join(repo, "src") }], ["Glob", { pattern: "**/*.js" }],
    ["Glob", { pattern: `${repo.replace(/\\/g, "/")}/src/*.js` }]]) {
    assert.equal(why(tool, input), null, `${tool} ${JSON.stringify(input)}`);
  }
  for (const [tool, input] of [["Read", { file_path: path.join(repo, "..", "msal_cache.json") }], ["Read", { file_path: path.join(top, "msal_cache.json") }],
    ["Read", { file_path: path.join(os.homedir(), ".ssh", "id_rsa") }], ["Read", { file_path: path.join(repo, ".env") }],
    ["Read", { file_path: path.join(repo, "config", "secrets.env") }], ["Grep", { pattern: "key", path: top }],
    // an absolute pattern on this system (C:/Users/… is one only on Windows; CI runs Linux and macOS too)
    ["Glob", { pattern: "../**/*.json" }], ["Glob", { pattern: `${os.homedir().replace(/\\/g, "/")}/**/.ssh/*` }], ["Grep", { pattern: "x", glob: "../*" }],
    ["Bash", { command: "cat x" }]]) {
    assert.ok(why(tool, input), `${tool} ${JSON.stringify(input)}`);
  }
});

test("a call given the web tools (webResearch) may use them: they read no folder", () => {
  const why = readGuard(os.tmpdir());
  assert.equal(why("WebSearch", { query: "opening hours" }), null);
  assert.equal(why("WebFetch", { url: "https://example.com", prompt: "hours?" }), null);
});
