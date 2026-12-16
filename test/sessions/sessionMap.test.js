// A round's map (assistant/sessionMap.js): paths kept relative, the steps a read is given, the model's map made safe to
// draw, and the lease — one map per round, read only while the view shows that round; the running round's after a few
// file steps or a turn's end, kept with where it read up to; drawn again from nothing on Redraw. The model, the host and the store are the test's own: no model is asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { relPath, stepsOf, normalizeMap, createSessionMap, mapKey, COLS, MAX_NODES } from "../../assistant/sessionMap.js";
import { sessionMapOf, saveSessionMap, dropSessionMap } from "../../core/db/sessionMaps.js";

const CWD = "C:/Git/portal";

test("a path is kept relative to the session's folder, with forward slashes", () => {
  assert.equal(relPath("C:\\Git\\portal\\src\\ui\\Chips.tsx", CWD), "src/ui/Chips.tsx");
  assert.equal(relPath("c:/git/PORTAL/config/scope.json", CWD), "config/scope.json");
  assert.equal(relPath("./src/a.ts", CWD), "src/a.ts");
  assert.equal(relPath("D:/other/x.ts", CWD), "D:/other/x.ts");
});

test("a read is given the file steps and the words, short, the newest last", () => {
  const steps = stepsOf([
    { kind: "user", text: "Add store icons to the chips" },
    { kind: "tool", name: "Read", input: { file_path: `${CWD}/config/scope.json` } },
    { kind: "tool", name: "Grep", input: { pattern: "chip", path: `${CWD}/src` } },
    { kind: "tool", name: "Bash", input: { command: "npm test" }, state: "error" },
    { kind: "tool", name: "mcp__kepler-view__pageShot", input: { url: "http://localhost:5173/" } },
    { kind: "text", text: "Now the chip gets an icon slot." },
    { kind: "tool", name: "TodoWrite", input: { todos: [] } },
  ], CWD);
  assert.deepEqual(steps, ["Asked: Add store icons to the chips", "Read config/scope.json", "Grep src", "Bash npm test (failed)", "pageShot http://localhost:5173/", "Said: Now the chip gets an icon slot."]);
});

test("the model's map made safe: ids, sizes, places unique, files relative, arrows only between areas", () => {
  const map = normalizeMap({
    nodes: [
      { id: "Scope Config!", name: "Scope config", about: "What the portal syncs", files: [`${CWD}\\config\\scope.json`, "config/scope.json"], col: 0, row: 0 },
      { id: "start", name: "Portal start", files: ["src/portal/"], col: 0, row: 0 },
      { id: "nameless", name: "  ", col: 2 },
      { id: "chips", name: "Chips", files: ["src/ui/*.tsx"], col: 9, row: -3 },
    ],
    edges: [{ from: "Scope Config!", to: "start", label: "read at start" }, { from: "start", to: "start" }, { from: "start", to: "ghost" }, { from: "start", to: "chips" }, { from: "start", to: "chips" }],
  }, CWD);
  assert.deepEqual(map.nodes.map((n) => [n.id, n.col, n.row, n.files]), [
    ["scope-config", 0, 0, ["config/scope.json"]],
    ["start", 1, 0, ["src/portal/"]],
    ["chips", COLS - 1, 0, ["src/ui/*.tsx"]],
  ]);
  assert.deepEqual(map.edges, [{ from: "scope-config", to: "start", label: "read at start" }, { from: "start", to: "chips", label: "" }]);
  assert.equal(normalizeMap({ nodes: Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, name: `N${i}` })) }, CWD).nodes.length, MAX_NODES);
  assert.throws(() => normalizeMap({ nodes: [] }, CWD), /without an area/);
  assert.throws(() => normalizeMap("no", CWD), /unreadable/);
});

// Round 1 finished (an old topic), round 2 runs.
function rig({ answer } = {}) {
  let t = 1_000_000, timers = [];
  const byRound = new Map([[1, []], [2, []]]), saved = new Map(), asked = [];
  const meta = { key: "k1", sessionId: "s1", title: "Portal", cwd: CWD, status: "working" };
  const rounds = [{ n: 1, prompt: "Fix the login", running: false }, { n: 2, prompt: "Add store icons to the chips", running: true }];
  const listeners = [];
  const map = createSessionMap({
    llm: async (args) => { asked.push(args); return { json: answer ?? { nodes: [{ id: "chips", name: "Chips", files: ["src/ui/Chips.tsx"], col: 1, row: 1 }], edges: [] } }; },
    host: {
      list: () => [meta], roundList: () => ({ rounds }), onChange: (fn) => { listeners.push(fn); return () => {}; },
      roundItemsOf: (key, from, to) => [...byRound.entries()].filter(([n]) => n >= from && n <= to).flatMap(([, xs]) => xs),
    },
    store: { of: (id) => saved.get(id) ?? null, save: (id, v) => saved.set(id, { ...v, updatedAt: "now" }), drop: (id) => saved.delete(id) },
    model: () => "claude-haiku-5-5",
    later: (fn, ms) => timers.push({ fn, at: t + ms }),
    now: () => t,
  });
  const run = async (ms = 0) => { t += ms; const due = timers.filter((x) => x.at <= t); timers = timers.filter((x) => x.at > t); for (const x of due) x.fn(); await new Promise((r) => setImmediate(r)); };
  const push = (n, it) => { byRound.get(n).push(it); for (const l of listeners) l("k1", "item", it); return it; };
  const step = (id, file, n = 2) => push(n, { id, kind: "tool", name: "Edit", input: { file_path: `${CWD}/${file}` }, at: new Date(t).toISOString() });
  const cmd = (id, command, n = 2) => push(n, { id, kind: "tool", name: "Bash", input: { command }, at: new Date(t).toISOString() });
  return { map, saved, asked, run, step, cmd, advance: (ms) => { t += ms; } };
}

test("a map is kept per round: a key of the session and its round or range", () => {
  assert.equal(mapKey("s1", { from: 2, to: 2 }), "s1:2");
  assert.equal(mapKey("s1", { from: 1, to: 4 }), "s1:1-4");
});

test("nobody looks: no read, whatever the session does", async () => {
  const r = rig();
  r.map.watch();
  for (let i = 0; i < 6; i++) r.step(`e${i}`, "src/ui/Chips.tsx");
  await r.run(60_000);
  assert.equal(r.asked.length, 0);
});

test("opened on a round: its own steps read at once into its own map, its prompt along, in the owner's language", async () => {
  const r = rig();
  r.step("old", "src/auth/login.ts", 1);
  r.step("e1", "src/ui/Chips.tsx");
  const first = r.map.state("k1", { from: 2 });
  assert.deepEqual([first.from, first.to, first.map, first.pending], [2, 2, null, true]);
  await r.run(0);
  assert.equal(r.asked.length, 1);
  assert.equal(r.asked[0].caller, "session-map");
  assert.equal(r.asked[0].model, "claude-haiku-5-5");
  assert.match(r.asked[0].systemInstruction, /one round of a coding session[\s\S]*in English/);
  assert.match(r.asked[0].question, /Round 2, asked: Add store icons to the chips[\s\S]*no map yet[\s\S]*- Edit src\/ui\/Chips\.tsx/);
  assert.doesNotMatch(r.asked[0].question, /login/, "another round's steps are not this map's");
  const s = r.map.state("k1", { from: 2 });
  assert.deepEqual([s.map.nodes[0].id, s.pending, s.error, r.saved.get("s1:2").cursor.id], ["chips", false, null, "e1"]);
});

test("the round before lends its areas' names, so an area that goes on keeps its name", async () => {
  const r = rig();
  r.saved.set("s1:1", { map: { nodes: [{ id: "auth", name: "Login" }, { id: "chips", name: "Chips" }], edges: [] }, cursor: null, updatedAt: "then" });
  r.step("e1", "src/ui/Chips.tsx");
  r.map.state("k1", { from: 2 });
  await r.run(0);
  assert.match(r.asked[0].question, /The areas of the round before \(reuse a name where the same area comes up\): Login, Chips\./);
});

test("while it shows the running round: a read after a few file steps, not sooner than the gap, its map so far given along", async () => {
  const r = rig();
  r.map.watch();
  r.step("e1", "a.ts");
  r.map.state("k1", { from: 2 });
  await r.run(0);
  r.advance(1_000);
  r.step("e2", "b.ts");
  r.advance(1_000);
  r.step("e3", "c.ts");
  await r.run(8_000);
  assert.equal(r.asked.length, 1, "two steps: not yet");
  r.step("e4", "d.ts");
  r.map.state("k1", { from: 2 });
  await r.run(10_000);
  assert.equal(r.asked.length, 1, "three steps, but within the gap");
  r.advance(20_000);
  r.map.state("k1", { from: 2 }); // the view's heartbeat: it still looks
  await r.run(10_000);
  assert.equal(r.asked.length, 2);
  assert.match(r.asked[1].question, /Its map so far:\n\{"nodes"[\s\S]*What it did since:\n- Edit b\.ts\n- Edit c\.ts\n- Edit d\.ts/);
});

test("while it shows a finished round: the running round's steps make no read; that round is drawn once", async () => {
  const r = rig();
  r.map.watch();
  r.step("old", "src/auth/login.ts", 1);
  r.map.state("k1", { from: 1 });
  await r.run(0);
  assert.equal(r.asked.length, 1);
  assert.match(r.asked[0].question, /Round 1, asked: Fix the login/);
  for (let i = 0; i < 5; i++) r.step(`e${i}`, "src/ui/Chips.tsx");
  r.map.state("k1", { from: 1 });
  await r.run(60_000);
  assert.equal(r.asked.length, 1);
  assert.ok(r.saved.has("s1:1") && !r.saved.has("s1:2"));
});

test("a session that edits by script: commands naming files count as file steps, ones naming none do not", async () => {
  const none = rig();
  none.cmd("b1", "npm test");
  assert.equal(none.map.state("k1", { from: 2 }).pending, false, "nothing that touches a file: no read");
  const named = rig();
  named.cmd("b1", "npm test");
  named.cmd("b2", "node --check vscode-extension/media/sessionMap.js");
  assert.equal(named.map.state("k1", { from: 2 }).pending, true);
  await named.run(0);
  assert.equal(named.asked.length, 1);
  assert.match(named.asked[0].question, /- Bash node --check vscode-extension\/media\/sessionMap\.js/);
});

test("a map that comes back unreadable is said, the old one kept; Redraw draws the round again from nothing", async () => {
  const r = rig({ answer: { nodes: [] } });
  r.saved.set("s1:2", { map: { nodes: [{ id: "old", name: "Old" }], edges: [] }, cursor: null, updatedAt: "then" });
  r.step("e1", "a.ts");
  r.map.state("k1", { from: 2 });
  await r.run(0);
  const s = r.map.state("k1", { from: 2 });
  assert.equal(s.map.nodes[0].id, "old");
  assert.match(s.error, /without an area/);
  const again = rig();
  again.saved.set("s1:2", { map: { nodes: [{ id: "old", name: "Old" }], edges: [] }, cursor: { id: "e1" }, updatedAt: "then" });
  again.step("e1", "a.ts");
  const redrawn = again.map.redraw("k1", { from: 2 });
  assert.deepEqual([redrawn.map, redrawn.pending], [null, true], "dropped, a read on its way");
  await again.run(0);
  assert.match(again.asked[0].question, /no map yet[\s\S]*- Edit a\.ts/);
  assert.equal(again.map.state("k1", { from: 2 }).map.nodes[0].id, "chips");
});

test("asked without a round, or a wrong one: refused", () => {
  const r = rig();
  assert.throws(() => r.map.state("k1", {}), { status: 400 });
  assert.throws(() => r.map.state("k1", { from: 3, to: 1 }), { status: 400 });
});

test("the maps are kept by their key, and dropped", () => {
  saveSessionMap("sid-map:3", { map: { nodes: [{ id: "a", name: "A" }], edges: [] }, cursor: { id: "i9", at: "2026-12-15T10:00:00.000Z" } });
  const kept = sessionMapOf("sid-map:3");
  assert.deepEqual([kept.map.nodes[0].id, kept.cursor], ["a", { id: "i9", at: "2026-12-15T10:00:00.000Z" }]);
  dropSessionMap("sid-map:3");
  assert.equal(sessionMapOf("sid-map:3"), null);
});
