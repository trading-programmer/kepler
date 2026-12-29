// A walk through a change (assistant/walkTool.js, kepler-view's walkThrough): the places come out of git, never out of the
// session's word for them, and one that is not in the change goes back to it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildWalk, secondsOf, walkAnswer, walkAsked, walkNamed } from "../../assistant/walkTool.js";

const numbered = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);
function repo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-walk-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync("git", ["-C", dir, "-c", "user.name=Sam", "-c", "user.email=sam@example.com", "-c", "core.autocrlf=false", ...a], { encoding: "utf8" });
  const write = (f, lines) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), `${lines.join("\n")}\n`); };
  git("init", "-q", "-b", "main");
  write("src/pay.js", numbered(200)); write("src/old.js", ["gone soon", "with it"]); write("other/pay.js", ["x"]);
  git("add", "-A"); git("commit", "-qm", "Start");
  return { dir, git, write };
}
const SAY = "This is why it is so.", OPEN = "Not tried with a real card.";
const lit = (s) => (s.side === "b" ? s.after.split("\n").slice(s.from - s.atB, s.to - s.atB + 1) : s.before.split("\n").slice(s.from - s.atA, s.to - s.atA + 1));

test("a place is looked up in the change: its lines, the code around it cut out of the whole file, what was not named told apart", async (t) => {
  const { dir, write } = repo(t), now = numbered(200);
  now.splice(100, 1, "const tries = 3;", "retry(tries);", "done();");
  write("src/pay.js", now); write("src/new.js", ["brand new"]); fs.rmSync(path.join(dir, "src/old.js"));
  const w = await buildWalk({ title: " Pay again ", steps: [
    { file: "src/pay.js", find: "const   tries", say: ` ${SAY} ` },            // to the end of what changed there
    { file: "src\\pay.js", find: "tries = 3", until: "retry(", say: SAY },     // to a line named; a Windows path
    { file: "old.js", find: "gone soon", say: SAY },                           // a file that went: its old lines
    { file: "new.js", find: "brand new", say: SAY },                           // not in git yet
  ], open: OPEN }, { cwd: path.join(dir, "src") });
  assert.deepEqual([w.title, w.repo, w.open, w.rest], ["Pay again", path.basename(dir), OPEN, []]);
  assert.deepEqual(w.steps.map((s) => [s.path, s.status, s.side, s.from, s.to, s.adds, s.dels]), [
    ["src/pay.js", "M", "b", 100, 102, 3, 1], ["src/pay.js", "M", "b", 100, 101, 3, 1], ["src/old.js", "D", "a", 0, 1, 0, 2], ["src/new.js", "A", "b", 0, 0, 1, 0],
  ]);
  assert.deepEqual(w.steps.map(lit), [["const tries = 3;", "retry(tries);", "done();"], ["const tries = 3;", "retry(tries);"], ["gone soon", "with it"], ["brand new"]]);
  const [s] = w.steps;
  assert.equal(s.say, SAY);
  assert.deepEqual([s.atA, s.atB, s.after.split("\n").length <= 83, s.before.includes("line 101"), s.after.includes("line 200")], [61, 61, true, true, false], "both sides begin at the same line");
  assert.ok(secondsOf(w) >= 5 && secondsOf(w) < 15);
});

test("a line that was there twice: the one that changed; one only in the old file: there", async (t) => {
  const { dir, git, write } = repo(t);
  write("twice.js", ["check();", "a", "b"]); git("add", "-A"); git("commit", "-qm", "Twice");
  write("twice.js", ["check();", "a", "check();"]);
  const { steps } = await buildWalk({ title: "Twice", steps: [{ file: "twice.js", find: "check()", say: SAY }], open: OPEN }, { cwd: dir });
  assert.deepEqual([steps[0].side, steps[0].from], ["b", 2]);
  write("twice.js", ["check();", "a"]);
  const gone = await buildWalk({ title: "Twice", steps: [{ file: "twice.js", find: "b", say: SAY }], open: OPEN }, { cwd: dir });
  assert.deepEqual([gone.steps[0].side, lit(gone.steps[0])], ["a", ["b"]]);
});

// 2026-12-29: the second of two equal lines was taken out, and the first, untouched, was lit.
test("one of two equal lines taken out: that one; a line that stands as before only with the change behind it", async (t) => {
  const { dir, git, write } = repo(t), of = (step) => buildWalk({ title: "Twice", steps: [{ file: "twice.js", say: SAY, ...step }], open: OPEN }, { cwd: dir });
  write("twice.js", ["check();", "a", "check();", "end"]); git("add", "-A"); git("commit", "-qm", "Twice");
  write("twice.js", ["check();", "a", "end"]);
  const { steps: [s] } = await of({ find: "check()" });
  assert.deepEqual([s.side, s.from, s.to], ["a", 2, 2]);
  await assert.rejects(of({ find: "end" }), /stands there as before, nothing changed/);
  await assert.rejects(of({ find: "a", until: "a" }), /stands there as before/);
  const { steps: [span] } = await of({ find: "a", until: "end" }); // what went between the two is the change
  assert.deepEqual([span.side, span.from, span.to], ["b", 1, 2]);
});

test("between two commits: neither the files as they are now, nor what else changed since", async (t) => {
  const { dir, git, write } = repo(t);
  write("src/pay.js", ["second"]); git("commit", "-qam", "Second");
  write("src/pay.js", ["third"]); write("loose.js", ["y"]);
  const w = await buildWalk({ title: "Second", from: "HEAD~1", to: "HEAD", steps: [{ file: "src/pay.js", find: "second", say: SAY }], open: OPEN }, { cwd: dir });
  assert.deepEqual([w.steps[0].after, w.rest], ["second", []]);
});

test("against a branch that went on: from where the change parted from it, nobody else's work; a branch by any name", async (t) => {
  const { dir, git, write } = repo(t);
  git("checkout", "-qb", "fix/#12-für-später"); write("mine.js", ["my line"]); git("add", "-A"); git("commit", "-qm", "Mine");
  git("checkout", "-q", "main"); write("theirs.js", ["their line"]); git("add", "-A"); git("commit", "-qm", "Theirs");
  git("checkout", "-q", "fix/#12-für-später");
  const steps = [{ file: "mine.js", find: "my line", say: SAY }];
  assert.deepEqual((await buildWalk({ title: "Mine", from: "main", steps, open: OPEN }, { cwd: dir })).rest, []);
  assert.deepEqual((await buildWalk({ title: "Mine", from: "main", to: "fix/#12-für-später", steps, open: OPEN }, { cwd: dir })).rest, []);
});

test("a link in the repository shows nothing of where it leads, and a program its settings name is not run", async (t) => {
  const { dir, git, write } = repo(t), out = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-walk-out-"));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  fs.writeFileSync(path.join(out, "notes.txt"), "KEY=hush-hush\n");
  fs.symlinkSync(out, path.join(dir, "linked"), "junction");
  write("real.js", ["fine"]);
  const ran = path.join(out, "ran");
  git("config", "core.fsmonitor", `echo x > '${ran.replace(/\\/g, "/")}' #`);
  const r = await walkAnswer({ title: "T", steps: [{ file: "linked/notes.txt", find: "KEY", say: SAY }], open: OPEN }, { cwd: dir });
  assert.equal(r.isError, true); assert.doesNotMatch(r.content[0].text, /hush/);
  assert.equal(fs.existsSync(ran), false);
  try { fs.symlinkSync(path.join(out, "notes.txt"), path.join(dir, "direct.txt"), "file"); } catch (e) { if (e.code === "EPERM") return t.diagnostic("no right to make a file link here"); throw e; }
  const d = await walkAnswer({ title: "T", steps: [{ file: "direct.txt", find: "KEY", say: SAY }], open: OPEN }, { cwd: dir });
  assert.match(d.content[0].text, /is a link to another place/); assert.doesNotMatch(d.content[0].text, /hush/);
});

test("what is not in the change, or not to be shown, goes back to the session in words it can act on", async (t) => {
  const { dir, write } = repo(t);
  const one = (step, more = {}) => walkAnswer({ title: "T", steps: [{ say: SAY, ...step }], open: OPEN, ...more }, { cwd: dir, keep: async () => "0123456789ab" });
  const said = async (...a) => { const r = await one(...a); assert.equal(r.isError, true); return r.content[0].text; };
  assert.match(await said({ file: "src/pay.js", find: "line 1" }), /Nothing differs between HEAD and the files as they are/);
  write("src/pay.js", ["new line", "end"]); write("other/pay.js", ["z"]); write(".env", ["KEY=hush-hush"]);
  assert.match(await said({ file: "src/old.js", find: "gone" }), /Place 1: src\/old\.js did not change\. Changed: .*src\/pay\.js/);
  assert.match(await said({ file: "pay.js", find: "new line" }), /is 2 files/);
  assert.match(await said({ file: "src/pay.js", find: "no such words" }), /Place 1, src\/pay\.js: "no such words" is in no line of it/);
  assert.match(await said({ file: "src/pay.js", find: "end", until: "new line" }), /does not come after/);
  write("infra/terraform.tfvars", ["pw = hush"]); write("passwords.txt", ["hush"]);
  for (const file of [".env", "infra/terraform.tfvars", "passwords.txt"]) { const secret = await said({ file, find: "hush" }); assert.match(secret, /holds secrets by its name/); assert.doesNotMatch(secret, /hush/); }
  write("long.js", numbered(90));
  assert.match(await said({ file: "long.js", find: "line 1", until: "line 80" }), /are 80 lines, 60 at most/);
  assert.match(await said({ file: "src/pay.js", find: "new line", say: "x".repeat(700) }, { open: "y".repeat(3200) }), /about 26\d s of speech, 240 at most/);
  for (const more of [{ from: "nowhere" }, { to: "nowhere" }]) assert.match(await said({ file: "src/pay.js", find: "new line" }, more), /nowhere: no such commit or branch/);
  assert.match(await said({ file: "src/pay.js", find: "new line" }, { to: "--output=x" }), /no commit or branch/);
  assert.match(await said({ file: "x", find: "xyz" }, { repo: os.tmpdir() }), /no git repository/);
  const ok = await one({ file: "src/pay.js", find: "new line" });
  assert.equal(ok.isError, undefined);
  assert.match(ok.content[0].text, / 1 place, about \d+ s\. Not among them: .*\.env/);
  assert.equal(walkNamed(ok.content[0].text), "0123456789ab");
  assert.equal(walkNamed("[walk 0123456789ab] and more"), null);
});

test("the button's words: the last turn, an older one by its time or its day, all of it; what was committed in it is named", () => {
  const now = new Date(2026, 11, 29, 18, 0), at = (d, h) => new Date(2026, 11, d, h, 5).toISOString();
  const round = (d, h, prompt, made) => ({ startedAt: at(d, h), endedAt: at(d, h), prompt, steps: [{ id: "1", repos: [{ root: "C:/code/app", files: [{ path: "a.js" }, { path: "b.js" }], made }] }, { id: "2", loose: [{ path: "C:/note.md" }] }, { id: "3", repos: [{ root: "C:/code/app", files: [{ path: "a.js" }] }] }, { id: null, repos: [{ root: "C:/code/app", files: [{ path: "nobodys.js" }] }] }] });
  assert.equal(walkAsked(round(29, 13, "x"), { latest: true, now }).text, "Walk me through what you changed just now.");
  assert.equal(walkAsked(round(29, 13, "x"), { now }).text, "Walk me through what you changed at 13:05.");
  assert.equal(walkAsked(round(27, 9, "x"), { now }).text, "Walk me through what you changed on 27 December at 09:05.");
  assert.equal(walkAsked(null).text, "Walk me through what you changed.");
  const { context } = walkAsked(round(29, 13, "", [{ sha: "0123456789abcdef", subject: "Pay again" }]), { now });
  assert.match(context, /begun by yourself\. It changed 2 files: C:\/code\/app\/a\.js, C:\/code\/app\/b\.js\. Committed in it: 0123456789 Pay again\./);
});
