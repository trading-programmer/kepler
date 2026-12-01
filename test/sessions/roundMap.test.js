// A round as a map (assistant/sessionHost.js roundFiles → roundMap; the diff viewer's Map view and lanes): the steps on a
// lane per hand in the order they came, the files only read, what usually changes with the changed ones (hints) — a
// real git repo in a temp folder, the session's stream a fake, the hints a made-up atlas.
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
function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-roundmap-"));
  const root = path.join(dir, "shop");
  fs.mkdirSync(path.join(root, "src", "cart"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"));
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.email", "t@example.com");
  git(root, "config", "user.name", "T");
  git(root, "config", "core.autocrlf", "false");
  for (const [f, text] of [["src/cart/total.js", "export const total = (xs) => xs.length;\n"], ["src/cart/line.js", "export const line = 1;\n"],
    ["src/cart/tax.js", "export const tax = 0.2;\n"], ["docs/cart.md", "# Cart\n"], ["src/cart/price.js", "export const price = 2;\n"]]) fs.writeFileSync(path.join(root, f), text);
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "start");
  return { root, rounds: createRounds({ snap: createSnapshots({ storeDir: path.join(dir, "store.git") }), store: { load: () => ({}), save() {} } }) };
}
// A folder of repos (no repo itself): alpha and beta, each with a README.
function fleet() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-roundfleet-")), root = path.join(dir, "fleet");
  for (const name of ["alpha", "beta"]) {
    const r = path.join(root, name);
    fs.mkdirSync(r, { recursive: true });
    git(r, "init", "-q", "-b", "main");
    git(r, "config", "user.email", "t@example.com");
    git(r, "config", "user.name", "T");
    git(r, "config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(r, "README.md"), `# ${name}\n`);
    git(r, "add", ".");
    git(r, "commit", "-q", "-m", "start");
  }
  return { root, rounds: createRounds({ snap: createSnapshots({ storeDir: path.join(dir, "store.git") }), store: { load: () => ({}), save() {} } }) };
}

// The SDK's stream as a fake: what a test emits is what the session says. Each say() is taken in before the next comes,
// a few ms later, so each item has a time of its own (the lanes put the steps of all hands in the order they began).
async function session(t, hints, made = repo(), recordHint = async () => {}) {
  const { createSessionHost } = await import("../../assistant/sessionHost.js");
  const { root, rounds } = made;
  let q = null;
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null;
    q = {
      options, emit(...ms) { out.push(...ms); wake?.(); }, setPermissionMode: async () => {}, supportedModels: async () => [], supportedCommands: async () => [],
      async *[Symbol.asyncIterator]() { for (;;) { if (out.length) { yield out.shift(); continue; } await new Promise((r) => { wake = r; }); } },
    };
    (async () => { for await (const m of prompt) void m; })();
    return q;
  };
  const host = createSessionHost({ query, primer: { prime: async () => null, record() {} }, rounds, hints, recordHint });
  const meta = await host.start({ cwd: root });
  const seen = [];
  t.after(host.attach(meta.key, { write: (c) => { const m = /^event: item\ndata: (.*)\n\n$/s.exec(c); if (m) seen.push(JSON.parse(m[1])); }, end() {} }));
  const say = async (...ms) => { q.emit(...ms); await new Promise((r) => setTimeout(r, 5)); };
  return { host, key: meta.key, root, q: () => q, say, seen };
}
const use = (id, name, input, parent = null) => ({ type: "assistant", parent_tool_use_id: parent, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name, input }] } });
const done = (id, parent = null, isError = false) => ({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", is_error: isError }] } });
const until = async (ok) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); };

test("the map: a lane per hand in the order the steps began, the files only read, a sub-agent's files by its lane, the hints", async (t) => {
  let asked = null;
  const { host, key, root, q, say, seen } = await session(t, async (files) => {
    asked = files;
    const of = files.find((f) => f.path === "src/cart/total.js");
    return [
      { file: path.join(root, "src/cart/price.js"), path: "src/cart/price.js", repo: "shop", kind: "file", name: "price.js", share: 0.6412, support: 14, of },
      { file: path.join(root, "src/cart/tax.js"), path: "src/cart/tax.js", repo: "shop", kind: "file", name: "tax.js", share: 0.5, support: 12, of }, // read: no hint
      { file: path.join(root, "src/cart/line.js"), path: "src/cart/line.js", repo: "shop", kind: "file", name: "line.js", share: 0.4, support: 13, of }, // changed: none
    ];
  });
  host.send(key, "Round each cart line");
  const hook = q().options.hooks.PreToolUse[0].hooks[0];
  const total = path.join(root, "src/cart/total.js"), line = path.join(root, "src/cart/line.js"), made = path.join(root, "src/cart/round.js");
  await say({ type: "system", subtype: "init", session_id: "s-map", model: "m", permissionMode: "default", mcp_servers: [] });
  // The session reads two files, searches one file and a folder, edits one, and starts a sub-agent; while that reads,
  // the session runs the tests; then the sub-agent edits one file and makes another.
  await say(use("r1", "Read", { file_path: total }), done("r1"));
  await say(use("r2", "Read", { file_path: "src/cart/tax.js" }), done("r2"));
  await say(use("g1", "Grep", { pattern: "price", path: path.join(root, "docs/cart.md") }), done("g1"));
  await say(use("g2", "Grep", { pattern: "price", path: path.join(root, "src") }), done("g2"));
  await hook({ tool_name: "Edit", tool_input: { file_path: total }, cwd: root });
  fs.writeFileSync(total, "export const total = (xs) => xs.reduce((a, x) => a + x, 0);\n");
  await say(use("e1", "Edit", { file_path: total, old_string: "xs.length", new_string: "xs.reduce((a, x) => a + x, 0)" }), done("e1"));
  await say(use("a1", "Agent", { description: "write the rounding", subagent_type: "general-purpose", prompt: "Round each line.", run_in_background: true }));
  await say(use("sr1", "Read", { file_path: line }, "a1"), done("sr1", "a1"));
  await say(use("b1", "Bash", { command: "npm test", description: "run the tests" }), done("b1", null, true));
  await hook({ tool_name: "Edit", tool_input: { file_path: line }, cwd: root });
  fs.writeFileSync(line, "export const line = 2;\n");
  await hook({ tool_name: "Write", tool_input: { file_path: made }, cwd: root });
  fs.writeFileSync(made, "export const round = Math.round;\n");
  await say(use("se1", "Edit", { file_path: line, old_string: "1", new_string: "2" }, "a1"), done("se1", "a1"));
  await say(use("sw1", "Write", { file_path: made, content: "export const round = Math.round;\n" }, "a1"), done("sw1", "a1"));
  await until(() => seen.some((i) => i.id === "a1" && i.agent?.calls.length === 3));

  // Live: the sub-agent still at work, the session too.
  const live = await host.roundFiles(key, 1);
  const [mainLane, agentLane] = live.lanes;
  assert.deepEqual([mainLane.id, mainLane.name, mainLane.state], ["main", "Main session", "working"]);
  assert.deepEqual([agentLane.id, agentLane.name, agentLane.type, agentLane.state, agentLane.earlier], ["a1", "write the rounding", "general-purpose", "working", 0]);
  // One axis for every lane: the sub-agent's calls between the session's own, by when each began.
  const order = live.lanes.flatMap((l) => l.steps.map((s) => [s.i, `${l.id}:${s.id}:${s.kind}`])).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  assert.deepEqual(order, ["main:r1:read", "main:r2:read", "main:g1:search", "main:g2:search", "main:e1:edit", "main:a1:agent", "a1:sr1:read", "main:b1:bash", "a1:se1:edit", "a1:sw1:new"]);
  const step = Object.fromEntries(live.lanes.flatMap((l) => l.steps).map((s) => [s.id, s]));
  const files = Object.fromEntries(live.files.map((f) => [f.path, f]));
  assert.equal(step.e1.step, 1); // the edit's number, as the files' steps count them
  assert.equal(step.e1.file, files["src/cart/total.js"].file); // in the spelling of its tile
  assert.equal(step.se1.file, files["src/cart/line.js"].file);
  assert.equal(step.sr1.jump, "a1"); // a sub-agent's call goes to its Agent call in the chat
  assert.equal(step.b1.error, true);
  assert.equal(step.g2.file, path.join(root, "src"));

  // Changed: by whom; the sub-agent's files carry its lane.
  assert.deepEqual([files["src/cart/total.js"].by, files["src/cart/line.js"].by, files["src/cart/line.js"].agent, files["src/cart/round.js"].agent], ["edit", "agent", "a1", "a1"]);
  // Only read: the session's Read, a search of one file (not of a folder), never a file that changed.
  assert.deepEqual(live.reads.map((r) => [r.repo, r.path, r.lanes]), [["shop", "src/cart/tax.js", ["main"]], ["shop", "docs/cart.md", ["main"]]]);
  // What usually changes along: asked with the changed files in their repo, given back neither changed nor read.
  assert.deepEqual(asked.map((f) => f.path).sort(), ["src/cart/line.js", "src/cart/round.js", "src/cart/total.js"]);
  assert.ok(asked.every((f) => f.repo === "shop" && f.root && f.file));
  assert.deepEqual(live.hints, [{ file: path.join(root, "src/cart/price.js"), path: "src/cart/price.js", repo: "shop", kind: "file", name: "price.js", share: 0.64, support: 14, with: "src/cart/total.js" }]);

  // The sub-agent ends, then the turn: every hand is done.
  await say({ type: "system", subtype: "task_notification", task_id: "t1", tool_use_id: "a1", status: "completed", summary: "Rounded." },
    { type: "result", uuid: "res1", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[0]?.stats);
  const ended = await host.roundFiles(key, 1);
  assert.deepEqual(ended.lanes.map((l) => [l.id, l.state]), [["main", "done"], ["a1", "done"]]);
});

test("the map: a question open while the round runs is the session's lane waiting; a sub-agent's steps before those kept are counted", async (t) => {
  const { host, key, root, q, say, seen } = await session(t, async () => { throw new Error("no hints without a change"); });
  host.send(key, "Look around");
  await say({ type: "system", subtype: "init", session_id: "s-wait", model: "m", permissionMode: "default", mcp_servers: [] },
    use("a1", "Agent", { description: "look around", subagent_type: "Explore", prompt: "Look." }));
  // 45 reads: its item keeps the last 40 calls; the 5 before them are counted.
  for (let i = 0; i < 45; i++) q().emit(use(`x${i}`, "Read", { file_path: path.join(root, "src/cart/tax.js") }, "a1"), done(`x${i}`, "a1"));
  await until(() => seen.some((i) => i.id === "a1" && i.agent?.count === 45));
  q().options.canUseTool("Bash", { command: "rm -rf build" }, { signal: new AbortController().signal, toolUseID: "bq", suggestions: [] });
  await until(() => host.list().find((x) => x.key === key)?.status === "waiting");
  const c = await host.roundFiles(key, 1);
  const [mainLane, agentLane] = c.lanes;
  assert.equal(mainLane.state, "waits");
  assert.deepEqual([agentLane.name, agentLane.steps.length, agentLane.earlier], ["look around", 40, 5]);
  assert.deepEqual(c.reads.map((r) => [r.path, r.lanes]), [["src/cart/tax.js", ["a1"]]]);
  assert.deepEqual(c.hints, []); // nothing changed: the atlas is not asked
});

// The CLI wakes the model when a background task it ran has ended: a turn no prompt of the owner's started. It is a
// round of its own, named by the task's notification, from its first item to its result.
test("a turn the session starts on its own is a round of its own, named by the task that woke it", async (t) => {
  const { host, key, root, q, say } = await session(t, async () => []);
  host.send(key, "Run the tests in the background");
  const hook = q().options.hooks.PreToolUse[0].hooks[0];
  await say({ type: "system", subtype: "init", session_id: "s-self", model: "m", permissionMode: "default", mcp_servers: [] });
  await hook({ tool_name: "Bash", tool_input: { command: "npm test", run_in_background: true }, cwd: root });
  await say(use("b1", "Bash", { command: "npm test", run_in_background: true }), done("b1"),
    { type: "result", uuid: "res1", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[0]?.stats);
  assert.equal(host.list().find((x) => x.key === key).status, "idle");

  // The task ends; the model wakes and fixes what the tests found.
  const price = path.join(root, "src/cart/price.js");
  await say({ type: "system", subtype: "task_notification", task_id: "t-b1", tool_use_id: "b1", status: "completed", summary: "Background command \"npm test\" completed (exit code 1)" });
  assert.equal(host.roundList(key).rounds.length, 1); // a task's word alone starts nothing
  await say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-wake", content: [{ type: "text", text: "One test fails: the price is off." }] } });
  const [, r2] = host.roundList(key).rounds;
  assert.deepEqual([r2.n, r2.prompt, r2.running], [2, "On its own: Background command \"npm test\" completed (exit code 1)", true]);
  assert.equal(host.list().find((x) => x.key === key).status, "working");
  await hook({ tool_name: "Edit", tool_input: { file_path: price }, cwd: root });
  fs.writeFileSync(price, "export const price = 3;\n");
  await say(use("e1", "Edit", { file_path: price, old_string: "2", new_string: "3" }), done("e1"),
    { type: "result", uuid: "res2", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[1]?.stats);
  assert.equal(host.list().find((x) => x.key === key).status, "idle");
  const c = await host.roundFiles(key, 2);
  assert.deepEqual(c.files.map((f) => [f.path, f.by]), [["src/cart/price.js", "edit"]]);
  assert.equal(c.attributed, true); // anchored on the turn's first item
  assert.deepEqual(c.lanes[0].steps.map((s) => [s.id, s.kind]), [["e1", "edit"]]);
  assert.deepEqual((await host.roundFiles(key, 1)).files, []); // the first round's command changed nothing

  // Woken without a word from a task: it says so.
  await say({ type: "assistant", parent_tool_use_id: null, message: { id: "m-wake2", content: [{ type: "text", text: "Checking once more." }] } },
    { type: "result", uuid: "res3", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  assert.equal(host.roundList(key).rounds[2].prompt, "On its own (no prompt from you)");
});

// A session in a folder of repos: its commands' repos are kept before they run, and the files a reading command names
// are reads on the map, in their repo.
test("a session in a folder of repos: a command's repo is measured, a file it reads is a read in its repo", async (t) => {
  const { host, key, root, q, say } = await session(t, async () => [], fleet());
  host.send(key, "Add a note to alpha");
  const hook = q().options.hooks.PreToolUse[0].hooks[0];
  const readme = path.join(root, "beta", "README.md"), command = `Get-Content ${readme}; Set-Location alpha; Add-Content notes.txt 'checked'`;
  await say({ type: "system", subtype: "init", session_id: "s-fleet", model: "m", permissionMode: "default", mcp_servers: [] });
  await hook({ tool_name: "PowerShell", tool_input: { command }, cwd: root });
  fs.writeFileSync(path.join(root, "alpha", "notes.txt"), "checked\n");
  await say(use("p1", "PowerShell", { command }), done("p1"), { type: "result", uuid: "res1", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[0]?.stats);
  const c = await host.roundFiles(key, 1);
  assert.deepEqual(c.files.map((f) => [f.repo, f.path, f.status, f.by]), [["alpha", "notes.txt", "A", "other"]]);
  assert.deepEqual(c.reads.map((r) => [r.repo, r.path, r.lanes]), [["beta", "README.md", ["main"]]]);
  assert.deepEqual(c.lanes[0].steps.map((s) => [s.id, s.kind]), [["p1", "bash"]]);
});

// What the map showed is a hint the atlas scores later (atlas_hints, assistant/atlas/index.js scoreHints): kept once per
// round when it ended — the viewer reads a round's map again and again, a running round may still change what it shows,
// and a range of rounds is no round of its own.
test("an ended round's hints are kept for the atlas once; a running round's and a range's are not", async (t) => {
  const kept = [];
  const { host, key, root, q, say } = await session(t, async (files) => [
    { key: "code:shop/src/cart/price.js", file: path.join(root, "src/cart/price.js"), path: "src/cart/price.js", repo: "shop", kind: "file", name: "price.js", share: 0.6, support: 14, of: files[0] },
  ], repo(), async (h) => { kept.push(h); });
  host.send(key, "Sum the cart");
  const hook = q().options.hooks.PreToolUse[0].hooks[0];
  const total = path.join(root, "src/cart/total.js");
  await say({ type: "system", subtype: "init", session_id: "s-keep", model: "m", permissionMode: "default", mcp_servers: [] });
  await hook({ tool_name: "Edit", tool_input: { file_path: total }, cwd: root });
  fs.writeFileSync(total, "export const total = (xs) => xs.reduce((a, x) => a + x, 0);\n");
  await say(use("e1", "Edit", { file_path: total, old_string: "xs.length", new_string: "xs.reduce((a, x) => a + x, 0)" }), done("e1"));
  assert.equal((await host.roundFiles(key, 1)).hints.length, 1);
  assert.deepEqual(kept, [], "running: not yet");

  await say({ type: "result", uuid: "res1", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[0]?.stats);
  await host.roundFiles(key, 1);
  await host.roundFiles(key, 1);
  assert.deepEqual(kept, [{ round: "s-keep:1", files: [{ repo: "shop", path: "src/cart/total.js" }], predicted: ["code:shop/src/cart/price.js"] }]);

  host.send(key, "Anything else?");
  await say({ type: "result", uuid: "res2", subtype: "success", is_error: false, duration_ms: 5, total_cost_usd: 0 });
  await until(() => host.roundList(key).rounds[1]?.stats);
  assert.equal((await host.roundFiles(key, 1, 2)).hints.length, 1);
  assert.equal(kept.length, 1, "a range is no round of its own");
});
