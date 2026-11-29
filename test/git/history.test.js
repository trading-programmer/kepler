// The Git station's History (git/history.js) on a real repo: pages in date order with their refs, a search through
// messages, authors and SHAs, a commit's files against its first parent (a rename, a binary, a merge), one file's diff.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { log, commit, fileDiff, parseRefs } from "../../git/history.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "githist-"));
  const remote = path.join(root, "remote.git"), work = path.join(root, "work");
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  sh(root, "clone", "-q", remote, work);
  sh(work, "config", "user.name", "Ada Lovelace"); sh(work, "config", "user.email", "ada@example.com"); sh(work, "config", "core.autocrlf", "false");
  const c = (file, text, msg, date) => { fs.writeFileSync(path.join(work, file), text); sh(work, "add", "-A"); execFileSync("git", ["commit", "-q", "-m", msg], { cwd: work, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } }); return sh(work, "rev-parse", "HEAD"); };
  const first = c("a.txt", "one\ntwo\nthree\n", "First commit", "2026-01-01T10:00:00Z");
  sh(work, "push", "-q", "-u", "origin", "main");
  sh(work, "tag", "v1");
  sh(work, "switch", "-q", "-c", "feature");
  const feat = c("b.txt", "feature\n", "Feature: add b", "2026-01-02T10:00:00Z");
  sh(work, "switch", "-q", "main");
  const two = c("a.txt", "one\nTWO\nthree\n", "Change two in a", "2026-01-03T10:00:00Z");
  execFileSync("git", ["merge", "-q", "--no-ff", "-m", "Merge feature", "feature"], { cwd: work, env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-04T10:00:00Z", GIT_COMMITTER_DATE: "2026-01-04T10:00:00Z" } });
  const merge = sh(work, "rev-parse", "HEAD");
  sh(work, "mv", "b.txt", "c.txt");
  fs.writeFileSync(path.join(work, "img.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  sh(work, "add", "-A");
  execFileSync("git", ["commit", "-q", "-m", "Rename b, add a binary"], { cwd: work, env: { ...process.env, GIT_AUTHOR_DATE: "2026-01-05T10:00:00Z", GIT_COMMITTER_DATE: "2026-01-05T10:00:00Z" } });
  const last = sh(work, "rev-parse", "HEAD");
  return { work, first, feat, two, merge, last };
}

test("a page of commits: newest first, parents and refs on each; a second page goes on where the first ended", async () => {
  const w = world();
  const p1 = await log(w.work, { limit: 3 });
  assert.deepEqual(p1.commits.map((c) => c.subject), ["Rename b, add a binary", "Merge feature", "Change two in a"]);
  assert.equal(p1.more, true);
  assert.deepEqual(p1.commits[1].parents, [w.two, w.feat]);
  assert.deepEqual(p1.commits[0].refs, [{ kind: "head", name: "main" }]);
  const p2 = await log(w.work, { limit: 3, skip: 3 });
  assert.deepEqual(p2.commits.map((c) => c.subject), ["Feature: add b", "First commit"]);
  assert.equal(p2.more, false);
  assert.deepEqual(p2.commits[1].refs, [{ kind: "tag", name: "v1" }, { kind: "remote", name: "origin/main" }]); // git's order
  assert.deepEqual((await log(w.work, { firstParent: true })).commits.map((c) => c.subject), ["Rename b, add a binary", "Merge feature", "Change two in a", "First commit"]);
});

test("a search: by message, by author, by a SHA's start — one list", async () => {
  const w = world();
  assert.deepEqual((await log(w.work, { q: "FEATURE" })).commits.map((c) => c.subject), ["Merge feature", "Feature: add b"]);
  assert.equal((await log(w.work, { q: "lovelace" })).commits.length, 5);
  assert.deepEqual((await log(w.work, { q: w.two.slice(0, 7) })).commits.map((c) => c.sha), [w.two]);
});

test("a commit up close: its message, its files against its first parent — a rename, a binary —, a merge as it came in", async () => {
  const w = world();
  const c = await commit(w.work, w.last);
  assert.equal(c.subject, "Rename b, add a binary");
  const byPath = Object.fromEntries(c.files.map((f) => [f.path, f]));
  assert.deepEqual([byPath["c.txt"].status, byPath["c.txt"].oldPath], ["R", "b.txt"]);
  assert.deepEqual([byPath["img.bin"].status, byPath["img.bin"].binary], ["A", true]);
  const m = await commit(w.work, w.merge);
  assert.deepEqual(m.files.map((f) => [f.status, f.path, f.add, f.del]), [["A", "b.txt", 1, 0]]);
  const root = await commit(w.work, w.first);
  assert.deepEqual(root.files.map((f) => [f.status, f.path, f.add]), [["A", "a.txt", 3]]);
});

test("one file's diff as git writes it; a binary says so; names git could read as options are refused", async () => {
  const w = world();
  const d = await fileDiff(w.work, w.two, "a.txt");
  assert.match(d.patch, /@@ -1,3 \+1,3 @@\n one\n-two\n\+TWO\n three/);
  assert.equal((await fileDiff(w.work, w.last, "img.bin")).binary, true);
  await assert.rejects(fileDiff(w.work, w.two, "--output=x"), { status: 400 });
  await assert.rejects(commit(w.work, "--all"), { status: 400 });
});

test("refs read from a decoration", () => {
  assert.deepEqual(parseRefs("HEAD -> master, origin/master, origin/HEAD, tag: v1.24.0, feature/x", ["origin"]), [
    { kind: "head", name: "master" }, { kind: "remote", name: "origin/master" }, { kind: "tag", name: "v1.24.0" }, { kind: "local", name: "feature/x" },
  ]);
});
