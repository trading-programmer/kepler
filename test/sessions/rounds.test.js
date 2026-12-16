// A session's rounds and what each changed (assistant/sessionRounds.js over assistant/roundSnapshot.js): a real git repo in a
// temp folder, the session a plain object as the host keeps it.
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
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-rounds-"));
  const repo = path.join(dir, "repo"), outside = path.join(dir, "notes");
  fs.mkdirSync(repo);
  fs.mkdirSync(outside);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "T");
  git(repo, "config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\nthree\n");
  fs.writeFileSync(path.join(repo, "gone.txt"), "bye\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "start");
  const saved = [];
  const rounds = createRounds({ snap: createSnapshots({ storeDir: path.join(dir, "store.git") }), store: { load: () => ({}), save: (all) => saved.push(JSON.parse(JSON.stringify(all))) } });
  return { dir, repo, outside, rounds, saved, s: { key: "k", sessionId: "sid", cwd: repo, rounds: [] } };
}

test("a round's diff holds every change since its start: edits, a command's files, deletions, files outside a repo", async () => {
  const { repo, outside, rounds, s } = setup();
  fs.writeFileSync(path.join(repo, "a.txt"), "one\nTWO\nthree\n"); // before the round: not its change
  const countBefore = git(repo, "count-objects").trim().split(" ")[0];
  const r = rounds.begin(s, { promptId: "p1", prompt: "change things" });
  await r.ready;
  const note = path.join(outside, "memory.md");
  fs.writeFileSync(note, "old note\n");
  await rounds.before(s, "Edit", { file_path: "a.txt" }, repo);
  fs.writeFileSync(path.join(repo, "a.txt"), "one\nTWO\nthree\nfour\n");
  await rounds.before(s, "Bash", { command: "gen" }, repo);
  fs.writeFileSync(path.join(repo, "made.txt"), "by a script\n");
  fs.rmSync(path.join(repo, "gone.txt"));
  await rounds.before(s, "Write", { file_path: note }, repo);
  fs.writeFileSync(note, "new note\n");

  const live = await rounds.changes(s, 1, 1);
  assert.equal(live.live, true);
  const by = Object.fromEntries(live.files.map((f) => [path.basename(f.file), f]));
  assert.deepEqual(Object.keys(by).sort(), ["a.txt", "gone.txt", "made.txt", "memory.md"]);
  assert.deepEqual([by["a.txt"].status, by["a.txt"].adds, by["a.txt"].dels], ["M", 1, 0]);
  assert.equal(by["made.txt"].status, "A");
  assert.equal(by["gone.txt"].status, "D");
  assert.equal(by["memory.md"].status, "M");
  assert.equal(by["memory.md"].repo, null);

  const f = await rounds.file(s, 1, 1, path.join(repo, "a.txt"));
  assert.equal(f.before, "one\nTWO\nthree\n");
  assert.equal(f.after, "one\nTWO\nthree\nfour\n");
  const n = await rounds.file(s, 1, 1, note);
  assert.deepEqual([n.before, n.after], ["old note\n", "new note\n"]);

  rounds.end(s);
  await r.closing;
  assert.deepEqual(r.stats, { files: 4, adds: 3, dels: 2, commits: 0 });
  // the owner's repo got no object of it: the states live in Kepler's store.
  assert.equal(git(repo, "count-objects").trim().split(" ")[0], countBefore);
  fs.writeFileSync(path.join(repo, "a.txt"), "later\n"); // after the round: not its change
  const done = await rounds.changes(s, 1, 1);
  assert.equal(done.live, false);
  assert.equal((await rounds.file(s, 1, 1, path.join(repo, "a.txt"))).after, "one\nTWO\nthree\nfour\n");
});

test("a commit inside the round still shows its change, and the commit itself; a range spans rounds", async () => {
  const { repo, rounds, s, saved } = setup();
  const r1 = rounds.begin(s, { promptId: "p1", prompt: "first" });
  await r1.ready;
  fs.writeFileSync(path.join(repo, "a.txt"), "one\ntwo\nthree\nfour\n");
  rounds.end(s);
  await r1.closing;
  const r2 = rounds.begin(s, { promptId: "p2", prompt: "second" });
  await r2.ready;
  fs.writeFileSync(path.join(repo, "b.txt"), "bee\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "Add b and four");
  rounds.end(s);
  await r2.closing;
  const c2 = await rounds.changes(s, 2, 2);
  assert.deepEqual(c2.files.map((f) => f.path), ["b.txt"]); // a.txt's change was round 1's
  assert.deepEqual(c2.commits.map((c) => c.subject), ["Add b and four"]);
  const both = await rounds.changes(s, 1, 2);
  assert.deepEqual(both.files.map((f) => f.path).sort(), ["a.txt", "b.txt"]);
  assert.deepEqual(rounds.list(s).map((r) => [r.n, r.prompt, r.running, r.stats.files]), [[1, "first", false, 1], [2, "second", false, 1]]);

  // Kept by session id; a resumed session reads them back and diffs them as before.
  await new Promise((res) => setTimeout(res, 10));
  const kept = saved.at(-1).sid;
  assert.equal(kept.length, 2);
  const again = createRounds({ snap: createSnapshots({ storeDir: path.join(path.dirname(repo), "store.git") }), store: { load: () => saved.at(-1), save() {} } });
  const s2 = { key: "k2", sessionId: "sid", cwd: repo, rounds: again.load("sid") };
  assert.deepEqual((await again.changes(s2, 2, 2)).files.map((f) => f.path), ["b.txt"]);
  await assert.rejects(again.changes(s2, 5, 5), /no round 5/);
});

test("a repo the round had not met is kept before its first edit", async () => {
  const { dir, repo, rounds, s } = setup();
  const other = path.join(dir, "other");
  fs.mkdirSync(other);
  git(other, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(other, "x.txt"), "x\n");
  git(other, "add", ".");
  git(other, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "x");
  const r = rounds.begin(s, { promptId: "p1", prompt: "touch the other repo" });
  await r.ready;
  await rounds.before(s, "Edit", { file_path: path.join(other, "x.txt") }, repo);
  fs.writeFileSync(path.join(other, "x.txt"), "y\n");
  rounds.end(s);
  await r.closing;
  const c = await rounds.changes(s, 1, 1);
  assert.deepEqual(c.files.map((f) => [f.repo, f.path, f.status]), [["other", "x.txt", "M"]]);
});

// Through the host: a prompt into the idle session starts round 1, the PreToolUse hook keeps the state before the edit,
// the result ends it; the files come in the order Claude edited them, with their words before each edit.
test("the host's round: begun by the prompt, ended by the result, each file told by who changed it", async (t) => {
  const { createSessionHost } = await import("../../assistant/sessionHost.js");
  const { repo, rounds } = setup();
  const queries = [];
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null;
    const q = {
      options, emit(...ms) { out.push(...ms); wake?.(); }, setPermissionMode: async () => {}, supportedModels: async () => [], supportedCommands: async () => [],
      async *[Symbol.asyncIterator]() { for (;;) { if (out.length) { yield out.shift(); continue; } await new Promise((r) => { wake = r; }); } },
    };
    (async () => { for await (const m of prompt) void m; })();
    queries.push(q);
    return q;
  };
  const host = createSessionHost({ query, primer: { prime: async () => null, record() {} }, rounds });
  const meta = await host.start({ cwd: repo });
  const events = [];
  t.after(host.attach(meta.key, { write: (c) => { const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(c); if (m) events.push({ event: m[1], data: JSON.parse(m[2]) }); }, end() {} }));
  host.send(meta.key, "Add a fourth line");
  const q = queries[0], hook = q.options.hooks.PreToolUse[0].hooks[0];
  const a = path.join(repo, "a.txt");
  assert.deepEqual(await hook({ tool_name: "Edit", tool_input: { file_path: a }, cwd: repo }), {});
  fs.writeFileSync(a, "one\ntwo\nthree\nfour\n");
  await hook({ tool_name: "Bash", tool_input: { command: "gen" }, cwd: repo });
  fs.writeFileSync(path.join(repo, "made.txt"), "by a script\n");
  q.emit(
    { type: "system", subtype: "init", session_id: "s-r", model: "m", permissionMode: "default", mcp_servers: [] },
    { type: "assistant", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Looking.\n\nI add a fourth line." }] } },
    { type: "assistant", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "tool_use", id: "e1", name: "Edit", input: { file_path: a, old_string: "three\n", new_string: "three\nfour\n" } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "e1", content: "ok" }] } },
    { type: "assistant", parent_tool_use_id: null, message: { id: "m3", content: [{ type: "tool_use", id: "b1", name: "Bash", input: { command: "gen" } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "" }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 },
  );
  for (let i = 0; i < 200 && !host.roundList(meta.key).rounds[0]?.stats; i++) await new Promise((r) => setTimeout(r, 50));
  const [r1] = host.roundList(meta.key).rounds;
  assert.deepEqual([r1.n, r1.prompt, r1.running, r1.stats.files], [1, "Add a fourth line", false, 2]);
  const told = events.filter((e) => e.event === "round").map((e) => [e.data.n, e.data.running, !!e.data.stats]);
  assert.deepEqual(told, [[1, true, false], [1, false, false], [1, false, true]]);

  const files = await host.roundFiles(meta.key, 1);
  assert.equal(files.commands, 1);
  assert.deepEqual(files.files.map((f) => [f.path, f.by, f.steps.map((s) => [s.step, s.tool, s.why])]), [
    ["a.txt", "edit", [[1, "Edit", "I add a fourth line."]]],
    ["made.txt", "other", []],
  ]);
  const one = await host.roundFile(meta.key, 1, 1, a);
  assert.deepEqual([one.before, one.after, one.steps[0].texts], ["one\ntwo\nthree\n", "one\ntwo\nthree\nfour\n", ["three\nfour\n"]]);

  // A round drawn (assistant/roundSketch.js): any item of it names the round, its story is what it was, its picture is
  // kept with it and told to whoever follows the session.
  const prompt = host.itemsAfter(meta.key, null).find((i) => i.kind === "user");
  assert.deepEqual(host.roundAt(meta.key, "r1"), { n: 1, promptId: prompt.id });
  assert.throws(() => host.roundAt(meta.key, "nope"), { status: 404 });
  const story = await host.roundStory(meta.key, 1);
  assert.deepEqual([story.prompt, story.texts, story.files.map((f) => [f.path, f.status]), story.commits, story.filesError],
    ["Add a fourth line", ["Looking.\n\nI add a fourth line."], [["a.txt", "M"], ["made.txt", "A"]], [], null]);
  const sketch = { path: path.join(repo, "p.png"), caption: "Round 1: Add a fourth line", at: "2026-12-15T10:00:00.000Z" };
  host.setRoundSketch(meta.key, 1, sketch);
  assert.deepEqual(host.roundList(meta.key).rounds[0].sketch, sketch);
  assert.deepEqual(events.at(-1), { event: "round", data: { key: meta.key, n: 1, running: false, stats: r1.stats, sketch } });

  // Its review (assistant/roundReview.js): the script's file, changed without a reason, first; the edit by its words.
  const review = await host.roundReview(meta.key, 1);
  assert.deepEqual(review.intents.map((i) => [i.title, i.by, i.attention, i.files.map((f) => f.path)]), [
    ["made.txt changed without a reason given", "other", true, ["made.txt"]],
    ["I add a fourth line.", "edit", false, ["a.txt"]],
  ]);
  const edit = review.intents[1];
  assert.deepEqual(host.setReviewed(meta.key, 1, edit.id, true), { key: meta.key, n: 1, ok: [edit.id] });
  assert.equal((await host.roundReview(meta.key, 1)).intents[1].approved, true);
  assert.deepEqual(host.setReviewed(meta.key, 1, edit.id, false).ok, []);
  assert.throws(() => host.setReviewed(meta.key, 1, ""), { status: 400 });
});

test("a round's picture is kept with it over a restart", async () => {
  const { repo, rounds, saved, s } = setup();
  rounds.begin(s, { promptId: "p1", prompt: "Draw me" });
  const r = rounds.end(s);
  await r.closing;
  const sketch = { path: path.join(repo, "p.png"), caption: "Round 1: Draw me", at: "2026-12-15T10:00:00.000Z" };
  assert.equal(rounds.setSketch(s, 1, sketch), r);
  assert.deepEqual(saved.at(-1).sid[0].sketch, sketch);
  assert.deepEqual(rounds.list(s)[0].sketch, sketch);
  assert.throws(() => rounds.setSketch(s, 2, sketch), { status: 404 });
  const again = createRounds({ snap: createSnapshots({ storeDir: path.join(path.dirname(repo), "store.git") }), store: { load: () => saved.at(-1), save() {} } });
  assert.deepEqual(again.load("sid")[0].sketch, sketch);
});

// A session whose folder holds repos rather than being one (a folder of repos): it has no state of its own, so a
// round keeps each repo its work touches before that work — an edit's, the ones a command names, else the one it works
// in most.
function fleet(names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-fleet-")), folder = path.join(dir, "fleet");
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
  return { dir, folder, snap: createSnapshots({ storeDir: path.join(dir, "store.git") }) };
}

test("a folder of repos: an edit's repo and the repos a command names are kept before they change; a command naming none is measured in the repo the session works in most", async () => {
  const { folder, snap } = fleet(["alpha", "beta", "gamma"]);
  const rounds = createRounds({ snap, store: { load: () => ({}), save() {} }, fallback: (s) => path.join(s.cwd, "gamma") });
  const s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "fix the fleet" });
  assert.equal(await r.ready, null); // the folder is no repo
  await rounds.before(s, "Edit", { file_path: path.join(folder, "alpha", "README.md") }, folder);
  fs.writeFileSync(path.join(folder, "alpha", "README.md"), "# alpha\nedited\n");
  fs.writeFileSync(path.join(folder, "beta", "early.txt"), "before the command named beta\n"); // not the round's: before its state
  await rounds.before(s, "PowerShell", { command: "Set-Location beta; Set-Content notes.txt 'new'" }, folder);
  fs.writeFileSync(path.join(folder, "beta", "notes.txt"), "new\n");
  await rounds.before(s, "Bash", { command: "npm test" }, folder);
  fs.writeFileSync(path.join(folder, "gamma", "out.txt"), "by the tests\n");
  rounds.end(s);
  await r.closing;
  const c = await rounds.changes(s, 1, 1);
  assert.deepEqual(c.files.map((f) => [f.repo, f.path, f.status]).sort(), [["alpha", "README.md", "M"], ["beta", "notes.txt", "A"], ["gamma", "out.txt", "A"]]);
  assert.equal(r.stats.files, 3);
});

test("a folder of repos: a round takes at most four repos for its commands; a repo it met already costs nothing more", async () => {
  const names = ["r1", "r2", "r3", "r4", "r5"];
  const { folder, snap } = fleet(names);
  let states = 0;
  const counted = { ...snap, state: (...a) => { states++; return snap.state(...a); } };
  const rounds = createRounds({ snap: counted, store: { load: () => ({}), save() {} } });
  const s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "status everywhere" });
  await r.ready;
  await rounds.before(s, "Bash", { command: names.map((n) => `git -C ${n} status`).join(" && ") }, folder);
  await rounds.before(s, "Bash", { command: "git -C r1 status" }, folder);
  assert.deepEqual(r.repos.map((x) => path.basename(x.root)).sort(), ["r1", "r2", "r3", "r4"]); // taken side by side
  assert.equal(states, 4);
  rounds.end(s);
  await r.closing;
});

test("a command's paths: whole ones, the folders it goes into, relative ones with a folder — not a URL, not a flag", () => {
  const cwd = path.join(os.tmpdir(), "fleet"), whole = path.join(os.tmpdir(), "fleet", "beta", "README.md");
  const got = commandPaths(`cd alpha && git -C ../other status; Set-Location -Path "gamma"; cat ${whole} alpha/src/x.js https://example.com/a/b; cd -; cd ~`, cwd);
  assert.deepEqual(got.sort(), [whole, path.join(cwd, "alpha"), path.join(os.tmpdir(), "other"), path.join(cwd, "gamma"), path.join(cwd, "alpha", "src", "x.js")].sort());
});

test("a session in a repo of its own: another repo its commands name is kept before they change it, its commit shown", async () => {
  const { folder, snap } = fleet(["home", "other"]);
  const rounds = createRounds({ snap, store: { load: () => ({}), save() {} }, fallback: () => assert.fail("a session with a repo of its own needs no fallback") });
  const home = path.join(folder, "home"), other = path.join(folder, "other");
  const s = { key: "k", sessionId: "sid", cwd: home, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "fix the other repo" });
  assert.ok(await r.ready, "the session's own repo");
  await rounds.before(s, "Bash", { command: "npm test" }, home); // names nothing: its own repo only
  await rounds.before(s, "Bash", { command: `cd ${other} && node fix.mjs && git commit -qam fix` }, home);
  fs.writeFileSync(path.join(other, "README.md"), "# other\nfixed\n");
  git(other, "commit", "-qam", "fix");
  rounds.end(s);
  await r.closing;
  const c = await rounds.changes(s, 1, 1);
  assert.deepEqual(c.files.map((f) => [f.repo, f.path, f.status]), [["other", "README.md", "M"]]);
  assert.deepEqual(r.repos.map((x) => path.basename(x.root)).sort(), ["home", "other"]);
});

test("a repo whose folder is gone in the round is said, the others' changes still shown", async () => {
  const { folder, snap } = fleet(["kept", "temp"]);
  const rounds = createRounds({ snap, store: { load: () => ({}), save() {} } });
  const s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "clone, look, clean up" });
  await r.ready;
  await rounds.before(s, "Bash", { command: `git -C kept status && git -C temp log` }, folder);
  fs.writeFileSync(path.join(folder, "kept", "README.md"), "# kept\nedited\n");
  fs.rmSync(path.join(folder, "temp"), { recursive: true, force: true }); // the temporary clone removed
  const live = await rounds.changes(s, 1, 1);
  assert.deepEqual(live.files.map((f) => [f.repo, f.path, f.status]), [["kept", "README.md", "M"]]);
  assert.equal(live.errors.length, 1);
  assert.match(live.errors[0], /^temp: git status: the folder is gone/);
  rounds.end(s);
  await r.closing;
});

test("a file of a repo whose folder went after its round is gone (410), no server fault", async () => {
  const { folder, snap } = fleet(["temp"]);
  const rounds = createRounds({ snap, store: { load: () => ({}), save() {} } });
  const s = { key: "k", sessionId: "sid", cwd: folder, rounds: [] };
  const r = rounds.begin(s, { promptId: "p1", prompt: "clone and edit" });
  await r.ready;
  await rounds.before(s, "Bash", { command: "git -C temp status" }, folder);
  const readme = path.join(folder, "temp", "README.md");
  fs.writeFileSync(readme, "# temp\nedited\n");
  rounds.end(s);
  await r.closing;
  assert.deepEqual((await rounds.changes(s, 1, 1)).files.map((f) => f.path), ["README.md"]); // listed while it was there
  fs.rmSync(path.join(folder, "temp"), { recursive: true, force: true });
  await assert.rejects(rounds.file(s, 1, 1, readme), (e) => e.status === 410 && /the folder is gone/.test(e.message));
});
