// The Git station's sync (git/sync.js) on real repos: a bare "remote", the owner's clone ("work") and a colleague's
// ("other") that pushes. What the sync may do — fast-forward, merge, prune, delete a merged branch whose remote is gone —
// and what it must not: move a branch on a conflict, touch the owner's uncommitted files, delete work that is not merged.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { syncRepo, syncDue, restoreBranch } from "../../git/sync.js";
import { syncEvents, branchMarks, setRepoSync } from "../../core/db/git.js";

const OPTS = { enabled: true, intervalMinutes: 15, prune: true, fastForward: true, mergeDiverged: true, deleteGone: true };
const UP = { hostUp: async () => ({ up: true }) };
const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir, file, text) => fs.writeFileSync(path.join(dir, file), text);
function commit(dir, file, text, msg = `edit ${file}`) { write(dir, file, text); sh(dir, "add", file); sh(dir, "commit", "-q", "-m", msg); return sh(dir, "rev-parse", "HEAD"); }

// remote (bare, main) ← work and other, both with an identity; main has a.txt and d.txt; feature and old exist on the
// remote and in work (tracking), work stays on main.
function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gitsync-"));
  const remote = path.join(root, "remote.git"), work = path.join(root, "work"), other = path.join(root, "other");
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  for (const d of [work, other]) {
    sh(root, "clone", "-q", remote, d);
    sh(d, "config", "user.name", "Test"); sh(d, "config", "user.email", "t@example.com"); sh(d, "config", "core.autocrlf", "false");
  }
  commit(work, "a.txt", "a1\n"); commit(work, "d.txt", "line\n");
  sh(work, "push", "-q", "-u", "origin", "main");
  for (const b of ["feature", "old"]) { sh(work, "branch", b); sh(work, "push", "-q", "-u", "origin", b); }
  sh(other, "fetch", "-q"); sh(other, "checkout", "-q", "-B", "main", "origin/main");
  for (const b of ["feature", "old"]) sh(other, "branch", "-q", "--track", b, `origin/${b}`);
  return { root, remote, work, other };
}
const sha = (dir, ref) => sh(dir, "rev-parse", ref);
const kinds = (repo) => syncEvents({ repo }).map((e) => `${e.kind}:${e.branch ?? ""}`);

test("behind only: the checked-out branch and one that is not are fast-forwarded; the working tree of the other is not touched", async () => {
  const w = world();
  sh(w.other, "checkout", "-q", "feature"); commit(w.other, "f.txt", "f\n"); sh(w.other, "push", "-q");
  sh(w.other, "checkout", "-q", "main"); commit(w.other, "a.txt", "a2\n"); sh(w.other, "push", "-q");
  write(w.work, "notes.txt", "mine\n"); // untracked: not in the way
  const r = await syncRepo(w.work, OPTS, UP);
  assert.equal(r.state, "ok");
  assert.equal(sha(w.work, "feature"), sha(w.work, "origin/feature"));
  assert.equal(sha(w.work, "main"), sha(w.work, "origin/main"));
  assert.equal(fs.readFileSync(path.join(w.work, "a.txt"), "utf8"), "a2\n");
  assert.equal(fs.existsSync(path.join(w.work, "f.txt")), false, "feature's files stay out of main's working tree");
  assert.deepEqual(kinds(w.work).sort(), ["ff:feature", "ff:main"]);
});

test("an uncommitted change in the way: the checked-out branch waits, marked, and says so once", async () => {
  const w = world();
  commit(w.other, "a.txt", "theirs\n"); sh(w.other, "push", "-q");
  write(w.work, "a.txt", "my work in progress\n");
  const before = sha(w.work, "main");
  const r = await syncRepo(w.work, OPTS, UP);
  assert.equal(r.state, "left");
  assert.equal(sha(w.work, "main"), before);
  assert.equal(fs.readFileSync(path.join(w.work, "a.txt"), "utf8"), "my work in progress\n");
  assert.equal(branchMarks(w.work)[0].kind, "dirty");
  await syncRepo(w.work, OPTS, UP);
  assert.deepEqual(kinds(w.work), ["skip:main"], "the same mark goes to the log once");
});

test("diverged: a branch not checked out gets the merge commit git pull would make; a conflict leaves it, marked once", async () => {
  const w = world();
  // feature: the owner's commit and theirs, different files → merges; old: both change d.txt's line → conflicts.
  sh(w.work, "checkout", "-q", "feature"); const mine = commit(w.work, "b.txt", "mine\n");
  sh(w.work, "checkout", "-q", "old"); const oldMine = commit(w.work, "d.txt", "my line\n");
  sh(w.work, "checkout", "-q", "main");
  sh(w.other, "checkout", "-q", "feature"); const theirs = commit(w.other, "c.txt", "theirs\n"); sh(w.other, "push", "-q");
  sh(w.other, "checkout", "-q", "old"); commit(w.other, "d.txt", "their line\n"); sh(w.other, "push", "-q");
  const r = await syncRepo(w.work, OPTS, UP);
  assert.equal(r.state, "left");
  const parents = sh(w.work, "rev-list", "--parents", "-n1", "feature").split(" ").slice(1);
  assert.deepEqual(parents, [mine, theirs]);
  assert.match(sh(w.work, "log", "-1", "--format=%s", "feature"), /Merge remote-tracking branch 'origin\/feature' into feature/);
  assert.deepEqual(sh(w.work, "ls-tree", "--name-only", "feature").split("\n").sort(), ["a.txt", "b.txt", "c.txt", "d.txt"]);
  assert.equal(sha(w.work, "old"), oldMine, "the conflicting branch is not moved");
  assert.match(branchMarks(w.work).find((m) => m.branch === "old").detail, /conflicts in 1 file \(d\.txt\)/);
  await syncRepo(w.work, OPTS, UP);
  assert.deepEqual(kinds(w.work).sort(), ["conflict:old", "merge:feature"]);
});

test("diverged and checked out: merged with git merge when clean", async () => {
  const w = world();
  const mine = commit(w.work, "b.txt", "mine\n");
  const theirs = commit(w.other, "c.txt", "theirs\n"); sh(w.other, "push", "-q");
  await syncRepo(w.work, OPTS, UP);
  assert.deepEqual(sh(w.work, "rev-list", "--parents", "-n1", "HEAD").split(" ").slice(1), [mine, theirs]);
  assert.equal(fs.readFileSync(path.join(w.work, "c.txt"), "utf8"), "theirs\n");
  assert.equal(sh(w.work, "status", "--porcelain"), "");
});

test("a remote branch gone: pruned; the local one deleted when merged (Restore brings it back), kept when not", async () => {
  const w = world();
  // old: merged into main, then deleted on the remote; feature: a commit of its own, deleted on the remote.
  sh(w.work, "checkout", "-q", "feature"); commit(w.work, "b.txt", "unmerged\n"); sh(w.work, "checkout", "-q", "main");
  const oldSha = sha(w.work, "old");
  sh(w.other, "push", "-q", "origin", "--delete", "old");
  sh(w.other, "push", "-q", "origin", "--delete", "feature");
  const r = await syncRepo(w.work, OPTS, UP);
  assert.equal(r.state, "ok", "a kept gone branch is no branch left behind");
  assert.throws(() => sha(w.work, "refs/heads/old"));
  assert.ok(sha(w.work, "refs/heads/feature"));
  assert.throws(() => sha(w.work, "refs/remotes/origin/old"), "pruned");
  const ev = syncEvents({ repo: w.work });
  assert.match(ev.find((e) => e.kind === "prune").detail, /origin\/feature.*origin\/old|origin\/old.*origin\/feature/);
  const del = ev.find((e) => e.kind === "deleted");
  assert.deepEqual([del.branch, del.sha], ["old", oldSha]);
  assert.match(ev.find((e) => e.kind === "kept").detail, /1 commit not in origin\/main: kept/);
  await restoreBranch(w.work, del.id);
  assert.equal(sha(w.work, "refs/heads/old"), oldSha);
});

test("left alone: a repo mid-merge, a host that does not answer (once in the log), a branch another worktree holds", async () => {
  const w = world();
  // Another worktree holds feature, which is behind: not moved.
  sh(w.other, "checkout", "-q", "feature"); commit(w.other, "f.txt", "f\n"); sh(w.other, "push", "-q"); sh(w.other, "checkout", "-q", "main");
  sh(w.work, "worktree", "add", "-q", path.join(w.root, "wt"), "feature");
  const held = sha(w.work, "feature");
  await syncRepo(w.work, OPTS, UP);
  assert.equal(sha(w.work, "feature"), held);
  const down = { hostUp: async () => ({ up: false, host: "git.example.com", why: "no answer in 20 s" }) };
  await syncRepo(w.work, OPTS, down);
  await syncRepo(w.work, OPTS, down);
  assert.deepEqual(kinds(w.work), ["skip:"]);
  fs.writeFileSync(path.join(w.work, ".git", "MERGE_HEAD"), held + "\n");
  const r = await syncRepo(w.work, OPTS, UP);
  assert.deepEqual([r.state, r.note], ["skipped", "a merge is under way"]);
});

test("the schedule: a repo whose interval has passed, not one that ran just now or is switched off; Run now takes all", async () => {
  const repos = [{ path: "C:/x/a" }, { path: "C:/x/b" }, { path: "C:/x/c" }];
  const now = Date.parse("2026-11-19T10:00:00Z");
  setRepoSync("C:/x/a", { lastRunAt: "2026-11-19T09:20:00Z" }); // 40 min ago: past the 30 min default
  setRepoSync("C:/x/b", { lastRunAt: "2026-11-19T09:55:00Z" });
  setRepoSync("C:/x/c", { enabled: false });
  const ran = [];
  await syncDue({ now, repos, run: async (p) => ran.push(p) });
  assert.deepEqual(ran, ["C:/x/a"]);
  ran.length = 0;
  await syncDue({ now, repos, force: true, run: async (p) => ran.push(p) });
  assert.deepEqual(ran.sort(), ["C:/x/a", "C:/x/b"]);
});
