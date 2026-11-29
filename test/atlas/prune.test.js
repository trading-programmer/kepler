// Code the mainline has no file of and nobody changed for half a year stays out of the graph (assistant/atlas/build.js):
// 45 % of the atlas was such code on 2026-11-25 — 3,835 of 8,562 units, 102,516 of 212,870 edges — and it came first in
// lookups. Code deleted since stays. A world of one repo in a temp folder.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "../../assistant/atlas/build.js";

let root;
before(() => {
  root = mkdtempSync(join(tmpdir(), "atlas-prune-"));
  const cwd = join(root, "app");
  mkdirSync(cwd);
  const git = (args, date) => execFileSync("git", ["-C", cwd, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "Alice Example", GIT_AUTHOR_EMAIL: "alice@example.com",
    GIT_COMMITTER_NAME: "Alice Example", GIT_COMMITTER_EMAIL: "alice@example.com", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  git(["init", "-q"]);
  git(["symbolic-ref", "HEAD", "refs/heads/main"]);
  const commit = (date, subject, files, removed = []) => {
    for (const [p, content] of Object.entries(files)) { mkdirSync(dirname(join(cwd, p)), { recursive: true }); writeFileSync(join(cwd, p), content); }
    for (const p of removed) git(["rm", "-q", p], date);
    git(["add", "-A"], date);
    git(["commit", "-q", "-m", subject], date);
  };
  commit("2025-01-10T10:00:00Z", "Start", { "a/x.js": "1", "b/y.js": "1", "c/z.js": "1" });
  commit("2025-01-20T10:00:00Z", "a with b", { "a/x.js": "2", "b/y.js": "2" });
  commit("2025-01-25T10:00:00Z", "a with b again", { "a/x.js": "3", "b/y.js": "3" });
  commit("2025-02-01T10:00:00Z", "Drop b", {}, ["b/y.js"]);
  commit("2026-10-01T10:00:00Z", "a with c", { "a/x.js": "4", "c/z.js": "2" });
  commit("2026-10-08T10:00:00Z", "a with c again", { "a/x.js": "5", "c/z.js": "3" });
  commit("2026-11-01T10:00:00Z", "Drop c", {}, ["c/z.js"]);
  commit("2026-11-10T10:00:00Z", "a alone", { "a/x.js": "6" });
  git(["update-ref", "refs/remotes/origin/main", "main"]);
});
after(() => rmSync(root, { recursive: true, force: true }));

test("code deleted long ago is left out of the graph; code deleted lately stays", async () => {
  const r = await build({ root, repos: ["app"], today: "2026-11-25" });
  const keys = r.nodes.map((n) => n.key).sort();
  assert.deepEqual(keys, ["code:app/a", "code:app/c"]);
  assert.equal(r.stats.pruned, 1);
  assert.deepEqual(r.edges.filter((e) => [e.a, e.b].includes("code:app/b")), []);
  assert.deepEqual(r.changed.filter((c) => c.node === "code:app/b"), []);
  assert.ok(r.edges.some((e) => [e.a, e.b].sort().join("|") === "code:app/a|code:app/c"), "a and c changed together");
  assert.deepEqual(r.files, { app: [["a/x.js", "code:app/a"]] });
});

test("half a year on, the code deleted lately goes too", async () => {
  const r = await build({ root, repos: ["app"], today: "2027-06-01" });
  assert.deepEqual(r.nodes.map((n) => n.key), ["code:app/a"]);
  assert.equal(r.stats.pruned, 2);
});
