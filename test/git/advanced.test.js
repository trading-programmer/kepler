// The Git station's phase 4 (git/advanced.js) on real repos: a merge that conflicts stays under way and continues once
// resolved (no editor opens), a rebase aborted, a cherry-pick and a revert, a reset kept in the log, stashes pushed,
// shown, popped and dropped, tags made, pushed and deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as adv from "../../git/advanced.js";
import { operationOf } from "../../git/state.js";
import { syncEvents } from "../../core/db/git.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).replace(/\n$/, "");
function world() {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "gitadv-"));
  const remote = path.join(root, "remote.git"), repo = path.join(root, "repo");
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  sh(root, "clone", "-q", remote, repo);
  for (const [k, v] of [["user.name", "T"], ["user.email", "t@e"], ["core.autocrlf", "false"], ["core.editor", "false"]]) sh(repo, "config", k, v); // an editor that fails: none may open
  const c = (file, text, msg) => { fs.writeFileSync(path.join(repo, file), text); sh(repo, "add", file); sh(repo, "commit", "-q", "-m", msg); return sh(repo, "rev-parse", "HEAD"); };
  c("a.txt", "base\n", "base");
  sh(repo, "push", "-q", "-u", "origin", "main");
  sh(repo, "switch", "-q", "-c", "topic");
  const topic = c("a.txt", "topic\n", "topic change");
  c("t.txt", "t\n", "topic file");
  sh(repo, "switch", "-q", "main");
  const mainC = c("a.txt", "main\n", "main change");
  return { repo, remote, c, topic, mainC };
}

test("a merge that conflicts stays under way; continue refuses while a file is in conflict, then makes the merge without an editor", async () => {
  const w = world();
  const r = await adv.merge(w.repo, "topic");
  assert.deepEqual([r.done, r.operation, r.conflicts], [false, "merge", ["a.txt"]]);
  assert.equal(operationOf(w.repo), "merge");
  await assert.rejects(adv.operation(w.repo, "continue"), /1 file is still in conflict/);
  fs.writeFileSync(path.join(w.repo, "a.txt"), "resolved\n"); sh(w.repo, "add", "a.txt");
  const done = await adv.operation(w.repo, "continue");
  assert.deepEqual([done.done, done.operation], [true, null]);
  assert.equal(sh(w.repo, "rev-list", "--parents", "-n1", "HEAD").split(" ").length, 3);
  assert.match(sh(w.repo, "log", "-1", "--format=%s"), /Merge branch 'topic'/);
});

test("a rebase that conflicts is aborted back to where it was; a clean merge is done at once", async () => {
  const w = world();
  sh(w.repo, "switch", "-q", "topic");
  const before = sh(w.repo, "rev-parse", "HEAD");
  const r = await adv.rebase(w.repo, "main");
  assert.equal(r.operation, "rebase");
  await assert.rejects(adv.operation(w.repo, "bogus"), { status: 400 });
  const back = await adv.operation(w.repo, "abort");
  assert.equal(back.operation, null);
  assert.equal(sh(w.repo, "rev-parse", "HEAD"), before);
  sh(w.repo, "switch", "-q", "main");
  sh(w.repo, "switch", "-q", "-c", "side", "main~1"); w.c("s.txt", "s\n", "side file"); sh(w.repo, "switch", "-q", "main");
  assert.deepEqual(await adv.merge(w.repo, "side"), { done: true });
});

test("a cherry-pick and a revert make their commits; a reset keeps the HEAD it left in the log", async () => {
  const w = world();
  const tfile = sh(w.repo, "rev-parse", "topic");
  assert.deepEqual(await adv.cherryPick(w.repo, tfile), { done: true });
  assert.equal(fs.readFileSync(path.join(w.repo, "t.txt"), "utf8"), "t\n");
  assert.deepEqual(await adv.revert(w.repo, sh(w.repo, "rev-parse", "HEAD")), { done: true });
  assert.equal(fs.existsSync(path.join(w.repo, "t.txt")), false);
  const head = sh(w.repo, "rev-parse", "HEAD");
  const r = await adv.reset(w.repo, w.mainC, "hard");
  assert.equal(r.before, head);
  assert.equal(sh(w.repo, "rev-parse", "HEAD"), w.mainC);
  const ev = syncEvents({ repo: w.repo }).find((e) => e.kind === "reset");
  assert.deepEqual([ev.sha, ev.branch], [head, "main"]);
  await assert.rejects(adv.reset(w.repo, w.mainC, "keep"), { status: 400 });
  await assert.rejects(adv.cherryPick(w.repo, "--all"), { status: 400 });
});

test("stashes: pushed (untracked too), listed, shown, popped back; dropped into the log; nothing to stash says so", async () => {
  const w = world();
  fs.writeFileSync(path.join(w.repo, "a.txt"), "wip\n"); fs.writeFileSync(path.join(w.repo, "u.txt"), "untracked\n");
  await adv.stashPush(w.repo, { message: "my wip", untracked: true });
  assert.equal(fs.existsSync(path.join(w.repo, "u.txt")), false);
  const [s] = await adv.stashes(w.repo);
  assert.equal(s.ref, "stash@{0}"); assert.match(s.subject, /my wip/);
  assert.deepEqual((await adv.stashFiles(w.repo, s.ref)).map((f) => [f.status, f.path]).sort(), [["A", "u.txt"], ["M", "a.txt"]]);
  assert.match((await adv.stashDiff(w.repo, s.ref, "a.txt")).patch, /\+wip/);
  assert.match((await adv.stashDiff(w.repo, s.ref, "u.txt")).patch, /\+untracked/, "an untracked file of the stash");
  assert.deepEqual(await adv.stashApply(w.repo, s.ref, { pop: true }), { conflicts: [], kept: false });
  assert.equal(fs.readFileSync(path.join(w.repo, "u.txt"), "utf8"), "untracked\n");
  assert.deepEqual(await adv.stashes(w.repo), []);
  await adv.stashPush(w.repo, {});
  const sha = sh(w.repo, "rev-parse", "stash@{0}");
  assert.equal((await adv.stashDrop(w.repo, "stash@{0}")).sha, sha);
  assert.ok(syncEvents({ repo: w.repo }).some((e) => e.detail === "dropped stash@{0}" && e.sha === sha));
  await assert.rejects(adv.stashPush(w.repo, {}), /nothing to stash/);
  await assert.rejects(adv.stashApply(w.repo, "HEAD"), { status: 400 });
});

test("tags: lightweight and annotated, pushed, deleted on the remote and here", async () => {
  const w = world();
  await adv.tagCreate(w.repo, "v1");
  await adv.tagCreate(w.repo, "v2", { sha: w.topic, message: "Release two" });
  assert.equal(sh(w.repo, "cat-file", "-t", "v2"), "tag");
  assert.equal(sh(w.repo, "rev-parse", "v2^{commit}"), w.topic);
  await adv.tagPush(w.repo, "v1");
  assert.match(sh(w.remote, "tag"), /v1/);
  await adv.tagPush(w.repo, "v1", { del: true });
  assert.doesNotMatch(sh(w.remote, "tag"), /v1/);
  await adv.tagDelete(w.repo, "v1");
  assert.doesNotMatch(sh(w.repo, "tag"), /v1/);
  await assert.rejects(adv.tagCreate(w.repo, "-x"), { status: 400 });
});
