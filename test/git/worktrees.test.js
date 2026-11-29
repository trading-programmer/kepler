// A repo's worktrees in the Git station (git/state.js detail, git/worktrees.js) on a real repo: what each is (its
// branch, or that the branch is gone; its folder gone; locked), the ones whose folder is gone pruned (a locked one
// kept), one removed — its uncommitted files only when forced —, a locked one only once unlocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { detail } from "../../git/state.js";
import * as wt from "../../git/worktrees.js";
import { syncEvents } from "../../core/db/git.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function world() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "gitwt-")); // the long path, as git prints it
  const repo = path.join(root, "repo");
  sh(root, "init", "-q", "-b", "main", repo);
  sh(repo, "config", "user.name", "T"); sh(repo, "config", "user.email", "t@e");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n"); sh(repo, "add", "a.txt"); sh(repo, "commit", "-q", "-m", "a");
  const at = (n) => path.join(root, n).replace(/\\/g, "/");
  for (const n of ["clean", "dirty", "gone", "locked", "lost"]) sh(repo, "worktree", "add", "-q", "-b", n, at(n));
  fs.writeFileSync(path.join(at("dirty"), "a.txt"), "changed\n"); fs.writeFileSync(path.join(at("dirty"), "new.txt"), "x\n");
  sh(repo, "worktree", "lock", "--reason", "a backport", at("locked"));
  fs.rmSync(at("lost"), { recursive: true, force: true });                       // its folder gone
  sh(repo, "update-ref", "-d", "refs/heads/gone");                               // its branch gone (as JGit deletes)
  return { repo: repo.replace(/\\/g, "/"), at };
}

test("what each worktree is: its branch or that it is gone, its folder gone, locked", async () => {
  const w = world();
  const d = await detail({ path: w.repo, name: "repo", group: "t" });
  const by = Object.fromEntries(d.worktrees.map((x) => [path.basename(x.path), x]));
  assert.deepEqual(Object.keys(by).sort(), ["clean", "dirty", "gone", "locked", "lost"]);
  assert.deepEqual([by.gone.branch, by.gone.branchGone], ["gone", true]);
  assert.equal(by.locked.locked, "a backport");
  assert.notEqual(by.lost.prunable, null);
  assert.equal(by.clean.prunable, null);
  assert.equal(d.branches.find((b) => b.name === "clean").worktree, w.at("clean"));
});

test("prune drops the ones whose folder is gone; remove takes a clean one, a dirty one only forced, a locked one once unlocked", async () => {
  const w = world();
  assert.deepEqual((await wt.prune(w.repo)).pruned, [w.at("lost")]);
  await wt.remove(w.repo, w.at("clean"));
  assert.equal(fs.existsSync(w.at("clean")), false);
  await assert.rejects(wt.remove(w.repo, w.at("dirty")), (e) => e.status === 409 && e.dirty === 2);
  assert.equal(fs.existsSync(path.join(w.at("dirty"), "new.txt")), true, "nothing lost on the refusal");
  await wt.remove(w.repo, w.at("dirty"), { force: true });
  assert.equal(fs.existsSync(w.at("dirty")), false);
  await assert.rejects(wt.remove(w.repo, w.at("locked")), /locked: a backport/);
  await wt.unlock(w.repo, w.at("locked"));
  await wt.remove(w.repo, w.at("locked"));
  const ev = syncEvents({ repo: w.repo }).map((e) => e.detail);
  assert.ok(ev.some((d) => /pruned worktrees whose folder was gone/.test(d)));
  assert.ok(ev.some((d) => /removed worktree .*dirty.*uncommitted files with it/.test(d)));
  await assert.rejects(wt.remove(w.repo, w.repo), { status: 404 }, "the main checkout is no worktree to remove");
});
