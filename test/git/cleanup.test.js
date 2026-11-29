// Clean up gone branches (git/cleanup.js) on real repos: a branch whose remote is gone goes when everything it changed
// is in a main line — squash-merged into main, merged into dev — and stays when it brings something, or a worktree
// holds it; a branch that moved since it was listed stays too.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { goneBranches, deleteGone } from "../../git/cleanup.js";
import { syncEvents } from "../../core/db/git.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
function commit(dir, file, text, msg) { fs.writeFileSync(path.join(dir, file), text); sh(dir, "add", file); sh(dir, "commit", "-q", "-m", msg ?? `edit ${file}`); return sh(dir, "rev-parse", "HEAD"); }

function world() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gitclean-"));
  const remote = path.join(root, "remote.git"), work = path.join(root, "work");
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  sh(root, "clone", "-q", remote, work);
  sh(work, "config", "user.name", "Test"); sh(work, "config", "user.email", "t@example.com"); sh(work, "config", "core.autocrlf", "false");
  commit(work, "a.txt", "a\n");
  sh(work, "push", "-q", "-u", "origin", "main");
  sh(work, "push", "-q", "origin", "main:dev");
  const branch = (name, from, file) => { sh(work, "switch", "-q", "-c", name, from); const s = commit(work, file, `${name}\n`); sh(work, "push", "-q", "-u", "origin", name); return s; };
  // squashed: its change lands on main as a commit of its own (a squash merge)
  branch("squashed", "main", "s.txt");
  sh(work, "switch", "-q", "main"); commit(work, "s.txt", "squashed\n", "Squash merge of squashed"); sh(work, "push", "-q");
  // to-dev: merged into dev only
  branch("to-dev", "main", "d.txt");
  sh(work, "switch", "-q", "-c", "devlocal", "origin/dev"); sh(work, "merge", "-q", "--no-ff", "-m", "Merge to-dev", "to-dev"); sh(work, "push", "-q", "origin", "devlocal:dev");
  // open: brings something no main line has; held: a worktree has it checked out
  branch("open", "main", "o.txt");
  branch("held", "main", "h.txt");
  sh(work, "switch", "-q", "main"); sh(work, "branch", "-q", "-D", "devlocal");
  sh(work, "worktree", "add", "-q", path.join(root, "wt"), "held");
  for (const b of ["squashed", "to-dev", "open", "held"]) sh(work, "push", "-q", "origin", "--delete", b);
  sh(work, "fetch", "-q", "--prune");
  return { root, work };
}

test("gone and nothing open: squash-merged into main or merged into dev goes; one that brings something, or that a worktree holds, stays", async () => {
  const w = world();
  const r = await goneBranches(w.work);
  assert.deepEqual(r.lines, ["origin/main", "origin/dev"]);
  assert.deepEqual(r.deletable.map((d) => [d.branch, d.into]), [["squashed", "origin/main"], ["to-dev", "origin/dev"]]);
  assert.deepEqual(r.kept.map((k) => k.branch), ["held", "open"]);
  assert.match(r.kept.find((k) => k.branch === "open").why, /has changes that are in none of origin\/main, origin\/dev/);
  assert.match(r.kept.find((k) => k.branch === "held").why, /checked out in/);
});

test("deleting: each checked again — one that moved since the list stays —, the rest gone with their SHA in the log", async () => {
  const w = world();
  const { deletable } = await goneBranches(w.work);
  const squashed = deletable.find((d) => d.branch === "squashed");
  const res = await deleteGone(w.work, [{ branch: "squashed", sha: squashed.sha }, { branch: "to-dev", sha: "0".repeat(40) }, { branch: "open", sha: null }]);
  assert.deepEqual(res.deleted.map((d) => d.branch), ["squashed"]);
  assert.deepEqual(res.skipped.map((s) => s.branch).sort(), ["open", "to-dev"]);
  assert.throws(() => sh(w.work, "rev-parse", "--verify", "refs/heads/squashed"));
  assert.ok(sh(w.work, "rev-parse", "--verify", "refs/heads/to-dev"));
  const ev = syncEvents({ repo: w.work }).find((e) => e.branch === "squashed");
  assert.deepEqual([ev.kind, ev.sha], ["deleted", squashed.sha]);
  assert.match(ev.detail, /its changes are in origin\/main/);
});
