// The Git station's buttons (git/ops.js) and what it reads (git/state.js) on real repos: a remote branch checked out
// as a local one tracking it, a branch made and deleted — an unmerged one only when forced —, names git could read as
// options refused, and a repo read up close.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as ops from "../../git/ops.js";
import { detail, compare, parseStatus, samePath } from "../../git/state.js";
import { restoreBranch } from "../../git/sync.js";
import { syncEvents } from "../../core/db/git.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gitops-"));
  const remote = path.join(root, "remote.git"), work = path.join(root, "work");
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  sh(root, "clone", "-q", remote, work);
  sh(work, "config", "user.name", "Test"); sh(work, "config", "user.email", "t@example.com");
  fs.writeFileSync(path.join(work, "a.txt"), "a\n"); sh(work, "add", "a.txt"); sh(work, "commit", "-q", "-m", "first");
  sh(work, "push", "-q", "-u", "origin", "main");
  sh(work, "switch", "-q", "-c", "feature"); fs.writeFileSync(path.join(work, "b.txt"), "b\n"); sh(work, "add", "b.txt"); sh(work, "commit", "-q", "-m", "feature work");
  sh(work, "push", "-q", "-u", "origin", "feature"); sh(work, "switch", "-q", "main"); sh(work, "branch", "-q", "-D", "feature");
  return { root, work };
}

test("a remote branch checks out as a local one tracking it; a new branch and its deletion — unmerged only when forced", async () => {
  const w = world();
  await ops.checkout(w.work, "origin/feature");
  assert.equal(sh(w.work, "rev-parse", "--abbrev-ref", "HEAD"), "feature");
  assert.equal(sh(w.work, "rev-parse", "--abbrev-ref", "feature@{upstream}"), "origin/feature");
  await ops.checkout(w.work, "main");
  await ops.createBranch(w.work, "topic", "feature");
  await assert.rejects(ops.deleteBranch(w.work, "topic"), (e) => e.status === 409 && e.unmerged === true);
  const r = await ops.deleteBranch(w.work, "topic", { force: true });
  assert.equal(r.sha, sh(w.work, "rev-parse", "origin/feature"));
  const ev = syncEvents({ repo: w.work }).find((e) => e.branch === "topic");
  assert.deepEqual([ev.kind, ev.sha, ev.detail], ["deleted", r.sha, "deleted by hand, unmerged"]);
  await restoreBranch(w.work, ev.id);
  assert.equal(sh(w.work, "rev-parse", "refs/heads/topic"), r.sha, "Restore brings a branch deleted by hand back");
  await ops.createBranch(w.work, "next", null, { checkout: true });
  assert.equal(sh(w.work, "rev-parse", "--abbrev-ref", "HEAD"), "next");
});

test("names git could take for an option, or that are no ref, never reach git", () => {
  for (const bad of ["--upload-pack=x", "-D", "a b", "a..b", "x.lock", "a//b", "", "refs/heads/a~1", "a^", "@{-1}"]) assert.throws(() => ops.refName(bad), { status: 400 }, bad);
  for (const good of ["feature/PROJ-123-billing-export", "origin/release/1.24", "v1.24.0", "main"]) assert.equal(ops.refName(good), good);
});

test("a repo up close: its branches with upstream and distance, remote branches without HEAD, and two refs compared", async () => {
  const w = world();
  await ops.checkout(w.work, "origin/feature");
  fs.writeFileSync(path.join(w.work, "c.txt"), "c\n"); sh(w.work, "add", "c.txt"); sh(w.work, "commit", "-q", "-m", "more");
  fs.writeFileSync(path.join(w.work, "a.txt"), "changed\n"); // tracked: the list counts no untracked files
  fs.writeFileSync(path.join(w.work, "untracked.txt"), "x\n");
  const d = await detail({ path: w.work, name: "work", group: "tmp" });
  const f = d.branches.find((b) => b.name === "feature");
  assert.deepEqual([f.current, f.upstream, f.ahead, f.behind], [true, "origin/feature", 1, 0]);
  assert.deepEqual(d.remotes[0].branches.map((b) => b.name).sort(), ["feature", "main"]);
  assert.deepEqual([d.branch, d.ahead, d.dirty], ["feature", 1, 1]);
  const c = await compare(w.work, "feature", "main");
  assert.deepEqual([c.onlyA.map((x) => x.subject), c.onlyB.length], [["more", "feature work"], 0]);
});

test("status --porcelain=v2 read, and one folder however it is written", () => {
  const s = parseStatus(["# branch.oid 1234", "# branch.head main", "# branch.upstream origin/main", "# branch.ab +2 -5", "1 .M N... 100644 100644 100644 a a a.txt", "u UU N... 1 2 3 4 a b c d.txt", "? new.txt"].join("\n"));
  assert.deepEqual(s, { sha: "1234", branch: "main", upstream: "origin/main", ahead: 2, behind: 5, changed: 1, conflicts: 1, untracked: 1 });
  assert.equal(samePath(os.tmpdir(), os.tmpdir().replace(/\\/g, "/").toUpperCase() + "/"), true);
});
