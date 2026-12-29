// A session's rounds and what each step changed (assistant/sessionRounds.js over assistant/roundSnapshot.js): real git
// repos in a temp folder, the session a plain object as the host keeps it; then the host itself, from hook to list.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createSnapshots } from "../../assistant/roundSnapshot.js";
import { createRounds, commandPaths } from "../../assistant/sessionRounds.js";
process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
// A folder with these repos in it, each with a README committed.
function fleet(names) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rounds-"))), folder = path.join(dir, "fleet");
  for (const name of names) {
    const repo = path.join(folder, name);
    fs.mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "T");
    git(repo, "config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(repo, "README.md"), `# ${name}\n`);
    git(repo, "add", ".");
    git(repo, "commit", "-q", "-m", "start");
  }
  const saved = [], snap = createSnapshots({ storeDir: path.join(dir, "store.git") });
  const open = (o = {}) => createRounds({ snap, store: { load: () => saved.at(-1) ?? {}, save: (all) => saved.push(JSON.parse(JSON.stringify(all))) }, ...o });
  return { dir, folder, snap, open, at: (...p) => path.join(folder, ...p) };
}
const why = (id) => ({ key: `w-${id}`, words: `why ${id}`, label: id, item: id });
// One call of the session: the hooks around what it does.
async function call(rounds, s, id, tool, input, cwd, does) {
  await rounds.before(s, tool, input, cwd, id);
  does?.();
  const steps = await rounds.after(s, id, why);
  assert.ok(steps.length < 2, "one call at a time: one step");
  return steps[0] ?? null;
}
const short = (step) => step && [step.id, ...step.repos.flatMap((r) => r.files.map((f) => `${path.basename(r.root)}/${f.path} ${f.status} +${f.adds} -${f.dels}`))];

test("each step knows what it changed: an edit, a script's files, a commit; one that changed nothing is none; the rest is nobody's", async () => {
  const { open, at, dir } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  fs.writeFileSync(path.join(repo, "mine.txt"), "before the round\n"); // not the session's
  const objects = git(repo, "count-objects").split(" ")[0], r = rounds.begin(s, { promptId: "p1", prompt: "change things" });
  assert.deepEqual(short(await call(rounds, s, "e1", "Edit", { file_path: "README.md" }, repo, () => fs.writeFileSync(path.join(repo, "README.md"), "# app\none\n"))), ["e1", "app/README.md M +1 -0"]);
  const gen = await call(rounds, s, "b1", "Bash", { command: "python gen.py" }, repo, () => { fs.writeFileSync(path.join(repo, "made.js"), "1\n2\n"); fs.rmSync(path.join(repo, "mine.txt")); });
  assert.deepEqual(short(gen), ["b1", "app/made.js A +2 -0", "app/mine.txt D +0 -1"]);
  assert.deepEqual([gen.why.words, gen.repos[0].root], ["why b1", repo]);
  assert.equal(await call(rounds, s, "b2", "Bash", { command: "npm test" }, repo), null);
  assert.equal(await call(rounds, s, "r1", "Read", { file_path: "README.md" }, repo), null, "a read is no change");
  const commit = await call(rounds, s, "b3", "Bash", { command: "git commit" }, repo, () => { git(repo, "add", "."); git(repo, "commit", "-qm", "Add made.js"); });
  assert.deepEqual([commit.repos[0].files, commit.repos[0].made.map((c) => c.subject)], [[], ["Add made.js"]], "the files were the steps' before it");
  // A file outside any repo, kept as it was.
  const note = path.join(dir, "note.md");
  fs.writeFileSync(note, "old\n");
  const loose = await call(rounds, s, "w1", "Write", { file_path: note }, repo, () => fs.writeFileSync(note, "new\nand more\n"));
  assert.deepEqual(loose.loose.map((f) => [f.path, f.status, f.adds, f.dels]), [[note, "M", 2, 1]]);
  assert.deepEqual(await rounds.text(null, loose.loose[0].a, loose.loose[0].b), { before: "old\n", after: "new\nand more\n" });
  fs.writeFileSync(path.join(repo, "theirs.txt"), "another session\n");
  rounds.end(s);
  await r.closing;
  assert.deepEqual(short(rounds.steps(s).at(-1)), [null, "app/theirs.txt A +1 -0"]);
  assert.equal(git(repo, "count-objects").split(" ")[0] >= objects, true);
  assert.equal(git(repo, "status", "--porcelain").trim(), "?? theirs.txt", "the repo's own index untouched");
  // Kept over a restart, with what the owner has seen.
  rounds.see(s, "2026-12-27T10:00:00.000Z");
  rounds.see(s, "2026-12-27T09:00:00.000Z");
  const again = { ...s, rounds: open().load("sid") };
  assert.deepEqual(rounds.steps(again).map((x) => x.id), ["e1", "b1", "b3", "w1", null]);
  assert.equal(rounds.seen(again), "2026-12-27T10:00:00.000Z");
  assert.equal(rounds.steps(again, rounds.steps(s).at(-1).at).length, 0, "nothing after the last one");
});

test("a command waits for the state after the one before it; a failed one's changes count as well", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  rounds.begin(s, { promptId: "p1", prompt: "two scripts" });
  await rounds.before(s, "Bash", { command: "one" }, repo, "b1");
  fs.writeFileSync(path.join(repo, "one.txt"), "1\n");
  const first = rounds.after(s, "b1", why); // nobody waits for it …
  await rounds.before(s, "Bash", { command: "two" }, repo, "b2"); // … but the next command
  fs.writeFileSync(path.join(repo, "two.txt"), "2\n");
  const second = await rounds.after(s, "b2", why);
  assert.deepEqual([short((await first)[0]), short(second[0])], [["b1", "app/one.txt A +1 -0"], ["b2", "app/two.txt A +1 -0"]]);
});

test("what git brings is no change of the session's: a merge of a branch forward, a switch; its own work in the same command is", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  const past = { cwd: repo, env: { ...process.env, GIT_COMMITTER_DATE: "2026-12-01T10:00:00Z" } };
  git(repo, "switch", "-qc", "topic");
  fs.writeFileSync(path.join(repo, "topic.txt"), "x\n");
  git(repo, "add", ".");
  execFileSync("git", ["commit", "-qm", "Topic"], past);
  git(repo, "switch", "-q", "main");
  rounds.begin(s, { promptId: "p1", prompt: "merge it" });
  assert.equal(await call(rounds, s, "b1", "Bash", { command: "git merge topic" }, repo, () => git(repo, "merge", "-q", "--ff-only", "topic")), null);
  const mixed = await call(rounds, s, "b2", "Bash", { command: "git reset && patch" }, repo, () => { git(repo, "reset", "-q", "--hard", "HEAD~1"); fs.writeFileSync(path.join(repo, "README.md"), "# app\nmine\n"); });
  assert.deepEqual(short(mixed), ["b2", "app/README.md M +1 -0"]);
});

// A checkout with a remote whose main went on: one commit of a colleague's in it.
function behind(at, folder) {
  const repo = at("app"), up = path.join(folder, "up.git"), other = path.join(folder, "other");
  git(folder, "clone", "-q", "--bare", repo, up);
  git(repo, "remote", "add", "origin", up);
  git(folder, "clone", "-q", up, other);
  fs.writeFileSync(path.join(other, "theirs.js"), "1\n2\n");
  git(other, "add", ".");
  git(other, "-c", "user.name=C", "-c", "user.email=c@example.com", "commit", "-qm", "Theirs");
  git(other, "push", "-q", "origin", "main");
  return repo;
}
test("a rebase onto a colleague's work counts the session's own files only, an older commit moved along none; its commit stands once", async () => {
  const { open, at, folder } = fleet(["app"]), repo = behind(at, folder);
  fs.writeFileSync(path.join(repo, "old.js"), "old\n");
  git(repo, "add", ".");
  execFileSync("git", ["commit", "-qm", "Mine, last week"], { cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: "2026-12-01T10:00:00Z" } });
  const rounds = open(), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  await rounds.begin(s, { promptId: "p1", prompt: "rebase" }).ready;
  await new Promise((r) => setTimeout(r, 1100)); // a commit's time is in seconds
  const both = await call(rounds, s, "b1", "Bash", { command: "commit && pull --rebase" }, repo, () => {
    fs.appendFileSync(path.join(repo, "README.md"), "more\n");
    git(repo, "commit", "-qam", "Mine, now");
    git(repo, "pull", "-q", "--rebase", "origin", "main");
  });
  assert.deepEqual([short(both), both.repos[0].made.map((c) => c.subject)], [["b1", "app/README.md M +1 -0"], ["Mine, now"]]);
  const amend = await call(rounds, s, "b2", "Bash", { command: "git commit --amend" }, repo, () => git(repo, "commit", "-q", "--amend", "-m", "Mine, better said"));
  assert.deepEqual([amend.repos[0].files, amend.repos[0].made.map((c) => [c.subject, c.at === both.repos[0].made[0].at])], [[], [["Mine, better said", true]]]);
});

test("a commit dropped again takes its change back; a branch left keeps it", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, file = path.join(repo, "README.md");
  rounds.begin(s, { promptId: "p1", prompt: "try it" });
  await call(rounds, s, "e1", "Edit", { file_path: file }, repo, () => fs.writeFileSync(file, "# app\nx\n"));
  await call(rounds, s, "b1", "Bash", { command: "git switch -c topic && git commit" }, repo, () => { git(repo, "switch", "-qc", "topic"); git(repo, "commit", "-qam", "X"); });
  assert.equal(await call(rounds, s, "b2", "Bash", { command: "git switch main" }, repo, () => git(repo, "switch", "-q", "main")), null);
  assert.equal(await call(rounds, s, "b3", "Bash", { command: "git switch topic" }, repo, () => git(repo, "switch", "-q", "topic")), null);
  assert.deepEqual(short(await call(rounds, s, "b4", "Bash", { command: "git reset --hard HEAD~1" }, repo, () => git(repo, "reset", "-q", "--hard", "HEAD~1"))), ["b4", "app/README.md M +0 -1"]);
});

test("whose a change is: an edit's the file it names, even when two end together; what changed before a command began is nobody's", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, p = (n) => path.join(repo, n);
  await rounds.begin(s, { promptId: "p1", prompt: "go" }).ready;
  for (const [id, n] of [["e1", "a.txt"], ["e2", "b.txt"]]) await rounds.before(s, "Write", { file_path: p(n) }, repo, id);
  for (const n of ["a.txt", "b.txt", "editor.txt"]) fs.writeFileSync(p(n), "1\n");
  const [one, two] = await Promise.all([rounds.after(s, "e1", why), rounds.after(s, "e2", why)]);
  assert.deepEqual([one.map(short), two], [[["e1", "app/a.txt A +1 -0"], ["e2", "app/b.txt A +1 -0"], [null, "app/editor.txt A +1 -0"]], []]);
  fs.appendFileSync(p("editor.txt"), "2\n"); // while the model thinks
  await new Promise((r) => setTimeout(r, 60));
  await rounds.before(s, "Bash", { command: "gen" }, repo, "b1");
  await new Promise((r) => setTimeout(r, 40));
  fs.writeFileSync(p("gen.txt"), "made\n");
  fs.renameSync(p("a.txt"), p("moved.txt")); // its time of writing stays the old one
  assert.deepEqual((await rounds.after(s, "b1", why)).map(short), [[null, "app/editor.txt M +1 -0"], ["b1", "app/gen.txt A +1 -0", "app/moved.txt R +0 -0"]]);
});

test("work goes on after the round: a sub-agent's edit, a command in the background until it ends", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, p = (n) => path.join(repo, n);
  let r = rounds.begin(s, { promptId: "p1", prompt: "build beside" });
  assert.equal(await call(rounds, s, "bg", "Bash", { command: "build", run_in_background: true }, repo), null, "nothing yet");
  rounds.end(s);
  await r.closing;
  assert.deepEqual(short(await call(rounds, s, "a1", "Edit", { file_path: p("README.md") }, repo, () => fs.writeFileSync(p("README.md"), "# App\n"))), ["a1", "app/README.md M +1 -1"]);
  r = rounds.begin(s, { promptId: "p2", prompt: "meanwhile" });
  await rounds.before(s, "Write", { file_path: p("mine.js") }, repo, "e1");
  fs.writeFileSync(p("built.js"), "1\n");
  fs.writeFileSync(p("mine.js"), "1\n");
  assert.deepEqual((await rounds.after(s, "e1", why)).map(short), [[null, "app/built.js A +1 -0"], ["e1", "app/mine.js A +1 -0"]], "while it runs, nothing tells its files from the owner's");
  fs.appendFileSync(p("built.js"), "2\n");
  assert.deepEqual((await rounds.taskEnded(s, "bg", why)).map(short), [["bg", "app/built.js M +1 -0"]]);
  assert.deepEqual(rounds.steps(s).map(short), [["a1", "app/README.md M +1 -1"], [null, "app/built.js A +1 -0"], ["e1", "app/mine.js A +1 -0"], ["bg", "app/built.js M +1 -0"]]);
  assert.deepEqual(await rounds.taskEnded(s, "nope", why), []);
});

test("a dev server left running takes nobody's changes for its own, not between two rounds, not when it is stopped", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, p = (n) => path.join(repo, n);
  const r = rounds.begin(s, { promptId: "p1", prompt: "serve" });
  await call(rounds, s, "dev", "Bash", { command: "npm run dev", run_in_background: true }, repo);
  rounds.end(s);
  await r.closing;
  fs.rmSync(p("README.md")); // the owner, between two rounds: a deletion has no time of its own
  await rounds.begin(s, { promptId: "p2", prompt: "go on" }).ready;
  await rounds.before(s, "Bash", { command: "ls" }, repo, "b1");
  assert.deepEqual(await rounds.after(s, "b1", why), []);
  fs.writeFileSync(p("owner.txt"), "1\n");
  assert.deepEqual(await rounds.taskEnded(s, "dev", why, { stopped: true }), []);
  rounds.end(s);
  await s.rounds.at(-1).closing;
  assert.deepEqual(rounds.steps(s).map(short), [[null, "app/README.md D +0 -1"], [null, "app/owner.txt A +1 -0"]]);
});

test("two sub-agents at once: what the one's long command wrote is its own when the other's short one ends first", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, p = (n) => path.join(repo, n), wait = () => new Promise((r) => setTimeout(r, 60));
  await rounds.begin(s, { promptId: "p1", prompt: "two at once" }).ready;
  await rounds.before(s, "Bash", { command: "long" }, repo, "long");
  fs.writeFileSync(p("long.txt"), "1\n");
  await wait();
  await rounds.before(s, "Bash", { command: "short" }, repo, "short");
  assert.deepEqual((await rounds.after(s, "short", why)).map(short), [["long", "app/long.txt A +1 -0"]]);
  assert.deepEqual(await rounds.after(s, "long", why), []);
});

test("a commit of somebody else's picked over is not the session's, however long that runs; its own put anew is", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  git(repo, "switch", "-qc", "theirs");
  fs.writeFileSync(path.join(repo, "theirs.js"), "1\n");
  git(repo, "add", ".");
  git(repo, "commit", "-qm", "Theirs, a moment ago");
  git(repo, "switch", "-q", "main");
  rounds.begin(s, { promptId: "p1", prompt: "pick" });
  s.rounds[0].startedAt = "2026-12-01T00:00:00.000Z";
  await new Promise((r) => setTimeout(r, 3100)); // a commit's time is in seconds, and two are let pass
  assert.equal(await call(rounds, s, "b1", "Bash", { command: "git cherry-pick theirs" }, repo, () => git(repo, "cherry-pick", "theirs")), null);
  const own = await call(rounds, s, "b2", "Bash", { command: "x > own.js && git commit" }, repo, () => { fs.writeFileSync(path.join(repo, "own.js"), "1\n"); git(repo, "add", "."); git(repo, "commit", "-qm", "Own"); });
  assert.deepEqual([short(own), own.repos[0].made.length], [["b2", "app/own.js A +1 -0"], 1]);
});

test("a call refused or broken off ends with its result: later changes of its file are not its own; told twice, it is one", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, file = path.join(repo, "README.md");
  rounds.begin(s, { promptId: "p1", prompt: "edit" });
  await rounds.before(s, "Edit", { file_path: file }, repo, "no");
  assert.deepEqual(await rounds.after(s, "no", why), []);
  assert.deepEqual(short(await call(rounds, s, "b1", "Bash", { command: "gen" }, repo, () => fs.writeFileSync(file, "# app\nx\n"))), ["b1", "app/README.md M +1 -0"]);
  assert.deepEqual(await rounds.after(s, "b1", why), []);
});

test("a file that holds secrets by its name: that it changed, not what is in it", async () => {
  const { open, at, dir } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] }, file = path.join(repo, ".env");
  rounds.begin(s, { promptId: "p1", prompt: "the key" });
  const step = await call(rounds, s, "w1", "Write", { file_path: file }, repo, () => fs.writeFileSync(file, "KEY=abc\n")), [f] = step.loose;
  assert.deepEqual([step.repos, f.path, f.status, f.adds], [[], file, "A", null]);
  await assert.rejects(rounds.text(null, f.a, f.b), /is gone/);
  assert.equal(fs.existsSync(path.join(dir, "store.git", "objects", f.b.slice(0, 2), f.b.slice(2))), false);
});

test("an edit of a file its repo ignores counts all the same; a round a restart cut off keeps its steps", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  fs.writeFileSync(path.join(repo, ".gitignore"), "data/\n");
  fs.mkdirSync(path.join(repo, "data"));
  rounds.begin(s, { promptId: "p1", prompt: "the plugin in data" });
  const file = path.join(repo, "data", "p.js"), step = await call(rounds, s, "w1", "Write", { file_path: file }, repo, () => fs.writeFileSync(file, "1\n2\n"));
  assert.deepEqual([step.repos, step.loose.map((f) => [f.path, f.status, f.adds, f.dels])], [[], [[file, "A", 2, 0]]]);
  const again = open().load("sid");
  assert.deepEqual([again.length, again[0].steps.map((x) => x.id), again[0].endedAt], [1, ["w1"], step.at]);
});

test("a folder of repos: an edit's repo and the repos a command names are kept before they change; a command naming none is measured in the repo the session works in most", async () => {
  const { folder, open, at } = fleet(["alpha", "beta", "gamma"]), rounds = open({ fallback: () => at("gamma") }), s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "fix the fleet" });
  assert.equal(await r.ready, null); // the folder is no repo
  assert.deepEqual(short(await call(rounds, s, "e1", "Edit", { file_path: at("alpha", "README.md") }, folder, () => fs.writeFileSync(at("alpha", "README.md"), "# alpha\nedited\n"))), ["e1", "alpha/README.md M +1 -0"]);
  fs.writeFileSync(at("beta", "early.txt"), "before the command named beta\n"); // before its state: not even nobody's
  assert.deepEqual(short(await call(rounds, s, "c1", "PowerShell", { command: "Set-Location beta; Set-Content notes.txt 'new'" }, folder, () => fs.writeFileSync(at("beta", "notes.txt"), "new\n"))), ["c1", "beta/notes.txt A +1 -0"]);
  assert.deepEqual(short(await call(rounds, s, "c2", "Bash", { command: "npm test" }, folder, () => fs.writeFileSync(at("gamma", "out.txt"), "by the tests\n"))), ["c2", "gamma/out.txt A +1 -0"]);
});

test("a folder of repos: a round takes at most four repos for its commands", async () => {
  const names = ["r1", "r2", "r3", "r4", "r5"], { folder, open } = fleet(names), rounds = open(), s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  rounds.begin(s, { promptId: "p1", prompt: "status everywhere" });
  await rounds.before(s, "Bash", { command: names.map((n) => `git -C ${n} status`).join(" && ") }, folder, "b1");
  assert.deepEqual(s.track.repos.map((x) => path.basename(x.root)).sort(), ["r1", "r2", "r3", "r4"]);
});

test("a command's paths: whole ones, the folders it goes into, relative ones with a folder — not a URL, not a flag", () => {
  const cwd = path.join(os.tmpdir(), "fleet"), whole = path.join(os.tmpdir(), "fleet", "beta", "README.md");
  const got = commandPaths(`cd alpha && git -C ../other status; Set-Location -Path "gamma"; cat ${whole} alpha/src/x.js https://example.com/a/b; cd -; cd ~`, cwd);
  assert.deepEqual(got.sort(), [whole, path.join(cwd, "alpha"), path.join(os.tmpdir(), "other"), path.join(cwd, "gamma"), path.join(cwd, "alpha", "src", "x.js")].sort());
});

test("a repo whose folder goes in the round costs its own part, not the others'; its file is gone (410) afterwards", async () => {
  const { folder, open, at } = fleet(["kept", "temp"]), rounds = open(), s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "clone, look, clean up" });
  const step = await call(rounds, s, "b1", "Bash", { command: "git -C kept status && git -C temp log" }, folder, () => { fs.writeFileSync(at("kept", "README.md"), "# kept\nx\n"); fs.writeFileSync(at("temp", "README.md"), "# temp\nx\n"); });
  assert.equal(step.repos.length, 2);
  const { a, b } = step.repos.find((x) => x.root === at("temp")).files[0];
  fs.rmSync(at("temp"), { recursive: true, force: true });
  assert.deepEqual(short(await call(rounds, s, "b2", "Bash", { command: "echo y >> kept/README.md; ls temp/x" }, folder, () => fs.appendFileSync(at("kept", "README.md"), "y\n"))), ["b2", "kept/README.md M +1 -0"]);
  await assert.rejects(rounds.text(at("temp"), a, b), (e) => e.status === 410 && /the folder is gone/.test(e.message));
  rounds.end(s);
  await r.closing;
});

// ── the host: from the hooks around a call to the list the page shows ──
async function hosted(t, rounds, cwd, { history = [], resume = undefined } = {}) {
  const { createSessionHost } = await import("../../assistant/sessionHost.js");
  let q = null;
  const sent = [];
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null;
    (async () => { for await (const m of prompt) sent.push(m.message.content); })();
    return q = {
      options, emit(...ms) { out.push(...ms); wake?.(); }, setPermissionMode: async () => {}, supportedModels: async () => [], supportedCommands: async () => [],
      async *[Symbol.asyncIterator]() { for (;;) { if (out.length) { yield out.shift(); continue; } await new Promise((r) => { wake = r; }); } },
    };
  };
  const host = createSessionHost({ query, primer: { prime: async () => null, record() {} }, rounds, getSessionMessages: async () => history, getSessionInfo: async () => null }), { key } = await host.start({ cwd, resume }), metas = [];
  const events = [];
  t.after(host.attach(key, { write: (c) => { const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(c); if (!m) return; const data = JSON.parse(m[2]); events.push([m[1], data]); if (m[1] === "meta") metas.push(data); }, end() {} }));
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const say = async (...ms) => { q.emit(...ms); await tick(); };
  const says = (id, text) => say({ type: "assistant", parent_tool_use_id: null, message: { id, content: [{ type: "text", text }] } });
  const hook = (event, o) => q.options.hooks[event][0].hooks[0]({ cwd, ...o });
  async function does(id, name, input, work, { result = "ok", failed = false } = {}) {
    await say({ type: "assistant", parent_tool_use_id: null, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] } });
    const o = { tool_name: name, tool_input: input, tool_use_id: id };
    await hook("PreToolUse", o);
    work?.();
    assert.deepEqual(await hook(failed ? "PostToolUseFailure" : "PostToolUse", o), {});
    await say({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: id, content: result, is_error: failed }] } });
  }
  const done = (uuid) => say({ type: "result", uuid, subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  const until = async (fn) => { for (let i = 0; i < 300; i++) { const v = await fn(); if (v) return v; await tick(); } throw new Error("waited in vain"); };
  await say({ type: "system", subtype: "init", session_id: "s-r", model: "m", permissionMode: "default", mcp_servers: [] });
  return { host, key, say, says, does, done, until, metas, events, sent, hook, asks: (...a) => q.options.canUseTool(...a), item: (id) => host.itemsAfter(key, null).find((i) => i.id === id) };
}

test("the host: a call's numbers on its row, the session's on its button, the list by the words before; seen, it is new no more", async (t) => {
  const { open, at } = fleet(["app"]), repo = at("app"), h = await hosted(t, open(), repo), { host, key } = h, readme = path.join(repo, "README.md");
  host.send(key, "Add a line and a script");
  await h.says("t1", "Looking.\n\nThe README lacks a line. I add it:");
  await h.does("e1", "Edit", { file_path: readme, old_string: "# app\n", new_string: "# app\nnew\n" }, () => fs.writeFileSync(readme, "# app\nnew\n"));
  await h.says("t2", "Now the script.");
  await h.does("b1", "Bash", { command: "python gen.py", description: "Make the script" }, () => fs.writeFileSync(path.join(repo, "made.js"), "1\n2\n"));
  await h.does("b2", "Bash", { command: "npm test 2>&1 | tail" }, null, { result: "# pass 4\n# fail 0" });
  await h.until(() => h.item("b1").changed);
  assert.deepEqual([h.item("e1").changed, h.item("b1").changed, h.item("b2").changed], [{ files: 1, adds: 1, dels: 0 }, { files: 1, adds: 2, dels: 0 }, undefined]);
  assert.deepEqual((await h.until(() => h.metas.find((m) => m.changes?.files === 2))).changes, { files: 2, adds: 3, dels: 0, fresh: true });

  const live = await host.changes(key);
  assert.equal(live.live, true);
  assert.deepEqual(live.groups.map((g) => [g.title, g.steps.map((x) => x.label), g.files.map((f) => f.path), g.check?.tests]), [
    ["The README lacks a line. I add it.", ["Edit README.md"], ["README.md"], 4], ["Now the script.", ["Make the script"], ["made.js"], 4],
  ]);
  const f = live.groups[0].files[0];
  assert.deepEqual(await host.changedFile(key, f), { before: "# app\n", after: "# app\nnew\n" });
  await assert.rejects(host.changedFile(key, { root: repo, a: "0".repeat(40), b: null }), { status: 404 });
  await assert.rejects(host.changedFile(key, { root: path.dirname(repo), a: f.a, b: f.b }), { status: 404 });

  await h.done("r1");
  host.changesSeen(key, new Date().toISOString());
  await h.until(() => h.metas.at(-1).changes?.fresh === false);
  await h.until(() => host.list()[0].status === "idle");
  const seen = await host.changes(key);
  assert.deepEqual([seen.range, seen.groups.length, seen.live], ["all", 2, false], "nothing new: all of it");
  host.send(key, "One more");
  await h.does("e2", "Edit", { file_path: readme }, () => fs.writeFileSync(readme, "# app\nnew\nmore\n"));
  await h.until(() => h.item("e2").changed);
  const next = await host.changes(key);
  assert.deepEqual([next.range, next.groups.map((g) => g.title), next.total.adds], ["new", ["Edit README.md"], 1]);
  assert.deepEqual((await host.changes(key, { range: "all" })).total, { files: [{ root: repo, repo: "app", path: "README.md", adds: 2, dels: 0 }, { root: repo, repo: "app", path: "made.js", adds: 2, dels: 0 }], adds: 4, dels: 0 });
  await assert.rejects(host.changes(key, { range: "week" }), { status: 400 });
  await assert.rejects(host.changes(key, { range: "day" }), { status: 400 });
});

test("a turn's result says how many files it changed in repositories, a sub-agent's and late ones too; its button names just that turn", async (t) => {
  const { dir, open, at } = fleet(["app"]), repo = at("app"), h = await hosted(t, open(), repo), { host, key } = h, readme = path.join(repo, "README.md"), note = path.join(dir, "note.md");
  host.send(key, "Add a line");
  await h.does("e1", "Edit", { file_path: readme }, () => fs.writeFileSync(readme, "# app\nnew\n"));
  await h.done("r1");
  assert.equal((await h.until(() => h.item("r1").round)).files, 1);
  const ends = h.events.filter(([e, d]) => d.id === "r1");
  assert.deepEqual(ends.map(([e, d]) => [e, d.round]), [["item", undefined], ["round", { n: 1, files: 1 }]], "the turn ended once: the count is no second end");
  assert.ok(ends[1][1].rev > ends[0][1].rev && h.item("r1").rev === ends[1][1].rev, "a page that was away gets the line with its count");
  host.send(key, "Write yourself a note");
  await h.does("w1", "Write", { file_path: note, content: "x" }, () => fs.writeFileSync(note, "x"));
  await h.done("r2");
  await h.until(() => h.item("w1").changed);
  host.send(key, "Let somebody else do it");
  const inner = { tool_name: "Write", tool_input: { file_path: path.join(repo, "sub.js") }, tool_use_id: "inside" }; // a sub-agent's call: no item of its own
  await h.say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-ag", content: [{ type: "tool_use", id: "ag", name: "Agent", input: { description: "Write the script", prompt: "Write it", subagent_type: "general-purpose" } }] } });
  await h.say({ type: "assistant", parent_tool_use_id: "ag", message: { id: "m-in", content: [{ type: "tool_use", id: "inside", name: "Write", input: inner.tool_input }] } });
  await h.hook("PreToolUse", inner); fs.writeFileSync(inner.tool_input.file_path, "1\n"); await h.hook("PostToolUse", inner);
  await h.done("r3");
  assert.deepEqual(await h.until(() => h.item("r3").round), { n: 3, files: 1 });
  assert.equal(h.item("r2").round, undefined, "a file outside of any repository cannot be walked through");

  const last = () => host.itemsAfter(key, null).findLast((i) => i.kind === "user").text;
  host.askWalk(key, "r3");
  assert.equal(last(), "Walk me through what you changed just now.");
  await h.until(() => h.sent.length === 4);
  assert.match(h.sent[3], /begun by: "Let somebody else do it"\. It changed 1 file: \S+\/app\/sub\.js\. Make it with walkThrough, also when your answer is heard/);
  host.askWalk(key, "r3"); // it is at work on the one asked for: "just now" would be this one
  assert.match(last(), /^Walk me through what you changed at \d\d:\d\d\.$/);
  await h.done("r4");
  host.askWalk(key);
  assert.equal(last(), "Walk me through what you changed.");
  assert.throws(() => host.askWalk(key, "r2"), { status: 404 });
  const n = h.sent.length, answered = h.asks("AskUserQuestion", { questions: [{ question: "Which?", options: [] }] }, { requestId: "q1", toolUseID: "a1", signal: new AbortController().signal });
  await h.until(() => host.list()[0].status === "waiting");
  assert.throws(() => host.askWalk(key, "r1"), { status: 409 }, "their wish is no answer to the question");
  assert.equal(host.list()[0].status, "waiting"); assert.equal(h.sent.length, n);
  host.answer(key, host.itemsAfter(key, null).findLast((i) => i.kind === "ask").id, { answers: { "Which?": "this" } });
  await answered;
});

test("Kepler started again: each turn's end stands in the chat as before, with the files it changed; one that did not come to its end says why", async (t) => {
  const { open, at } = fleet(["app"]), repo = at("app"), rounds = open(), h = await hosted(t, rounds, repo), { host, key } = h, readme = path.join(repo, "README.md"), history = [], now = () => new Date().toISOString();
  const typed = (uuid, text, timestamp = now()) => history.push({ type: "user", uuid, timestamp, message: { role: "user", content: text } });
  const wrote = (id, text, timestamp = now()) => history.push({ type: "assistant", uuid: `u-${id}`, timestamp, message: { id, content: [{ type: "text", text }] } });
  const asks = (text) => typed(host.send(key, text), text), answers = async (id, text) => { await h.says(id, text); wrote(id, text); };
  asks("Add a line"); await h.does("e1", "Edit", { file_path: readme }, () => fs.writeFileSync(readme, "# app\nnew\n")); await answers("t1", "It is there."); await h.done("r1");
  await h.until(() => h.item("r1").round);
  asks("What did you do?"); await answers("t2", "I added a line."); await h.done("r2");
  const later = new Date(Date.now() + 5_000).toISOString();
  typed("elsewhere", "In a terminal", later); wrote("t-t", "Done there.", later); // Claude Code itself went on with the session
  const lines = async (hist = history) => { const b = await hosted(t, open(), repo, { history: hist, resume: "s-r" }); return { ...b, all: b.host.itemsAfter(b.key, null).map((i) => [i.kind, i.kind === "result" ? [i.ok, i.error, i.round?.files ?? 0] : i.text]) }; };
  await new Promise((r) => setTimeout(r, 700)); // the rounds are kept a moment later
  const b = await lines();
  assert.deepEqual(b.all, [
    ["user", "Add a line"], ["text", "It is there."], ["result", [true, null, 1]],
    ["user", "What did you do?"], ["text", "I added a line."], ["result", [true, null, 0]],
    ["user", "In a terminal"], ["text", "Done there."],
  ]);
  assert.deepEqual((await lines(history.slice(1))).all.slice(0, 2), [["text", "It is there."], ["result", [true, null, 1]]], "its first message went with a compaction");
  const first = b.host.itemsAfter(b.key, null).find((i) => i.kind === "result");
  assert.equal(b.host.turnText(b.key, first.id), "It is there.");
  b.host.askWalk(b.key, first.id);
  await b.until(() => b.sent.length === 1);
  assert.match(b.sent[0], /^Walk me through what you changed at .*begun by: "Add a line"\. It changed 1 file: \S+README\.md\./s);
  await b.says("t4", "Here."); await b.done("r4"); // and it goes on after them
  assert.deepEqual(b.host.itemsAfter(b.key, null).slice(-3).map((i) => i.kind), ["user", "text", "result"]);
});

test("a turn a restart cut off before it did anything says so, and the one before it keeps its own end", async (t) => {
  const { open, at } = fleet(["app"]), repo = at("app"), h = await hosted(t, open(), repo), { host, key } = h, history = [];
  const asks = (text) => history.push({ type: "user", uuid: host.send(key, text), timestamp: new Date().toISOString(), message: { role: "user", content: text } });
  const answers = async (id, text) => { await h.says(id, text); history.push({ type: "assistant", uuid: `u-${id}`, timestamp: new Date().toISOString(), message: { id, content: [{ type: "text", text }] } }); };
  asks("What is it?"); await answers("t1", "An app."); await h.done("r1");
  asks("Restart"); await answers("t2", "I do.");
  await new Promise((r) => setTimeout(r, 700));
  for (const again of [1, 2]) { // kept so over a second restart, too
    const b = await hosted(t, open(), repo, { history, resume: "s-r" });
    assert.deepEqual(b.host.itemsAfter(b.key, null).filter((i) => i.kind === "result").map((i) => [i.id, i.ok, i.error]), [["end-1", true, null], ["end-2", false, "cut off by a restart"]], `restart ${again}`);
    assert.deepEqual(b.host.itemsAfter(b.key, null).map((i) => i.kind), ["user", "text", "result", "user", "text", "result"]);
  }
});

test("a turn the session starts on its own is a round of its own: what it changes is known as any other's", async (t) => {
  const { open, at } = fleet(["app"]), repo = at("app"), h = await hosted(t, open(), repo), { host, key } = h, readme = path.join(repo, "README.md");
  host.send(key, "Run the tests in the background");
  await h.does("b1", "Bash", { command: "npm test", run_in_background: true });
  await h.done("r1");
  await h.say({ type: "system", subtype: "task_notification", task_id: "t-b1", tool_use_id: "b1", status: "completed", summary: "Background command \"npm test\" completed (exit code 1)" });
  assert.equal(host.list()[0].status, "idle", "a task's word alone starts nothing");
  await h.says("m-wake", "One test fails: the title is off.");
  assert.equal(host.list()[0].status, "working");
  await h.does("e1", "Edit", { file_path: readme }, () => fs.writeFileSync(readme, "# App\n"));
  await h.done("r2");
  await h.until(() => h.item("e1").changed);
  assert.deepEqual((await host.changes(key)).groups.map((g) => [g.title, g.files.map((f) => f.path)]), [["One test fails: the title is off.", ["README.md"]]]);
});

test("a session without hooks (Copilot): told when a call starts and ends; what is left at the end finds the edit that named it", async () => {
  const { open, at } = fleet(["app"]), rounds = open(), repo = at("app"), s = { key: "k", sessionId: "sid", cwd: repo, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "edit" });
  await r.ready;
  fs.writeFileSync(path.join(repo, "README.md"), "# app\nedited\n");
  fs.writeFileSync(path.join(repo, "other.txt"), "x\n");
  rounds.end(s, (file) => (file === path.join(repo, "README.md") ? why("e1") : null), why);
  await r.closing;
  assert.deepEqual(rounds.steps(s).map((x) => [x.id, x.why?.words ?? null, x.repos[0].files.map((f) => f.path)]), [["e1", "why e1", ["README.md"]], [null, null, ["other.txt"]]]);
});
