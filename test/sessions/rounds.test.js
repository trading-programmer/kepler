// A session's rounds and what each changed (assistant/sessionRounds.js over assistant/roundSnapshot.js): a real git repo in a
// temp folder, the session a plain object as the host keeps it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createSnapshots } from "../../assistant/roundSnapshot.js";
import { createRounds } from "../../assistant/sessionRounds.js";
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
});
