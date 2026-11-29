// The Git station's Changes (git/changes.js) on a real repo: what is staged, unstaged, untracked (a folder as one line);
// one hunk of two staged and unstaged again; a hunk refused once the file moved on; a file and an untracked folder
// discarded; a commit, an amend, a message git takes as it is.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as ch from "../../git/changes.js";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).replace(/\n$/, "");
// The file ends on an empty line: the second hunk's diff then ends on a context line of one space, which git apply needs
// (an output trimmed at its end loses it).
const LINES = Array.from({ length: 30 }, (_, i) => (i === 29 ? "" : `line ${i + 1}`));
function world() {
  const repo = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "gitch-"));
  sh(repo, "init", "-q", "-b", "main");
  sh(repo, "config", "user.name", "T"); sh(repo, "config", "user.email", "t@e"); sh(repo, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(repo, "a.txt"), LINES.join("\n") + "\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "b\n");
  sh(repo, "add", "."); sh(repo, "commit", "-q", "-m", "first");
  // a.txt: two hunks far apart (line 2, line 28); b.txt staged; a folder untracked
  const a = [...LINES]; a[1] = "line 2 changed"; a[27] = "line 28 changed";
  fs.writeFileSync(path.join(repo, "a.txt"), a.join("\n") + "\n");
  fs.writeFileSync(path.join(repo, "b.txt"), "b staged\n"); sh(repo, "add", "b.txt");
  fs.mkdirSync(path.join(repo, "stray")); fs.writeFileSync(path.join(repo, "stray", "x.txt"), "x\n"); fs.writeFileSync(path.join(repo, "stray", "y.txt"), "y\n");
  fs.writeFileSync(path.join(repo, "new.txt"), "new\n");
  return repo;
}
const hunks = (patch) => {
  const lines = patch.split("\n"), start = lines.findIndex((l) => l.startsWith("@@")), out = [];
  for (const l of lines.slice(start)) { if (l.startsWith("@@")) out.push([l]); else if (out.length) out[out.length - 1].push(l); }
  for (const h of out) while (h.length > 1 && h[h.length - 1] === "") h.pop();
  return out.map((h) => h.join("\n"));
};

test("what changed: staged, unstaged with counts, untracked files and a folder as one line", async () => {
  const repo = world();
  const c = await ch.changes(repo);
  assert.equal(c.branch, "main");
  assert.deepEqual(c.staged.map((f) => [f.status, f.path, f.add, f.del]), [["M", "b.txt", 1, 1]]);
  assert.deepEqual(c.unstaged.map((f) => [f.status, f.path]).sort(), [["?", "new.txt"], ["?", "stray/"], ["M", "a.txt"]]);
  assert.equal(c.headMessage, "first");
  assert.deepEqual(await ch.changeDiff(repo, "stray/", { untracked: true }), { file: "stray/", folder: true });
  assert.match((await ch.changeDiff(repo, "new.txt", { untracked: true })).patch, /\+new/);
});

test("one hunk of two staged, then unstaged; a hunk the file moved past is refused", async () => {
  const repo = world();
  const d = await ch.changeDiff(repo, "a.txt");
  const hs = hunks(d.patch);
  assert.equal(hs.length, 2);
  assert.ok(hs[1].endsWith("\n "), "the second hunk ends on a context line of one space");
  await ch.applyHunk(repo, "a.txt", { action: "stage", index: 1, text: hs[1] });
  const staged = sh(repo, "diff", "--cached", "--", "a.txt");
  assert.match(staged, /\+line 28 changed/);
  assert.doesNotMatch(staged, /line 2 changed/);
  assert.match(sh(repo, "diff", "--", "a.txt"), /\+line 2 changed/);
  const back = hunks((await ch.changeDiff(repo, "a.txt", { staged: true })).patch);
  await ch.applyHunk(repo, "a.txt", { action: "unstage", index: 0, text: back[0] });
  assert.equal(sh(repo, "diff", "--cached", "--", "a.txt"), "");
  fs.appendFileSync(path.join(repo, "a.txt"), "more\n");
  await assert.rejects(ch.applyHunk(repo, "a.txt", { action: "stage", index: 1, text: hs[1] }), /changed since its diff was shown/);
});

test("a hunk discarded from the working tree; a file and an untracked folder discarded", async () => {
  const repo = world();
  const hs = hunks((await ch.changeDiff(repo, "a.txt")).patch);
  await ch.applyHunk(repo, "a.txt", { action: "discard", index: 0, text: hs[0] });
  const now = fs.readFileSync(path.join(repo, "a.txt"), "utf8");
  assert.match(now, /^line 1\nline 2\n/);
  assert.match(now, /line 28 changed/);
  const r = await ch.discardFiles(repo, ["a.txt", "stray/"]);
  assert.deepEqual(r, { restored: 1, deleted: 1 });
  assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), LINES.join("\n") + "\n");
  assert.equal(fs.existsSync(path.join(repo, "stray")), false);
  assert.equal(fs.existsSync(path.join(repo, "new.txt")), true, "only what was named goes");
});

test("a commit of what is staged, its message as written; an amend rewrites it; files staged and unstaged whole", async () => {
  const repo = world();
  await ch.stageFiles(repo, ["new.txt"]);
  const msg = 'PROJ-1 "quoted" $HOME `tick`\n\nA body line.';
  const { sha } = await ch.commit(repo, msg);
  assert.equal(sh(repo, "log", "-1", "--format=%B").trim(), msg);
  assert.equal(sh(repo, "rev-parse", "HEAD"), sha);
  assert.deepEqual(sh(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort(), ["b.txt", "new.txt"]);
  await ch.commit(repo, "Reworded", { amend: true });
  assert.equal(sh(repo, "log", "-1", "--format=%s"), "Reworded");
  assert.equal(sh(repo, "rev-list", "--count", "HEAD"), "2");
  await ch.stageFiles(repo, [], { all: true });
  assert.match(sh(repo, "diff", "--cached", "--name-only"), /a\.txt/);
  await ch.unstageFiles(repo, [], { all: true });
  assert.equal(sh(repo, "diff", "--cached", "--name-only"), "");
  await assert.rejects(ch.commit(repo, "   "), { status: 400 });
  await assert.rejects(ch.stageFiles(repo, ["--all"]), { status: 400 });
});
