// The own-time plugin (plugins/own-time): when an evening begins and the morning comes, what lies in its room and what
// not, what it may do there, what counts as its word to the owner, and the course of an evening — on a click it speaks
// up at once, after an evening in the morning, with nothing on its mind not at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { eveningDue, nextAt, minutesOf } from "../../plugins/own-time/lib/when.js";
import { pressesOf } from "../../plugins/own-time/lib/store.js";
import { guard, spend, stepOf, wordOf, promptOf, LOOK } from "../../plugins/own-time/lib/evening.js";
import { viewOf, createLook } from "../../plugins/own-time/lib/eyes.js";
import { gather } from "../../plugins/own-time/lib/gather.mjs";
import activate from "../../plugins/own-time/server.js";
import db from "../../core/db.js";
import { migrate } from "../../core/pluginDb.js";

const tmp = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `kepler-ot-${name}-`)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const at = (iso) => Date.parse(iso);
const KEY = ["sk", "ant", "api03", "x1Y2".repeat(12)].join("-"); // made up, put together here so no scanner takes it for one

test("an evening begins at its hour, once, also a while late; the morning is the next time its clock shows", () => {
  const due = (now, last = null) => eveningDue({ time: "21:30", now: at(now), tz: "Europe/Berlin", last });
  assert.equal(due("2026-12-22T20:29:00Z"), false, "21:29 there");
  assert.equal(due("2026-12-22T20:30:00Z"), true);
  assert.equal(due("2026-12-22T20:31:00Z", "2026-12-22T20:30:00Z"), false, "had it tonight");
  assert.equal(due("2026-12-22T20:30:00Z", "2026-12-21T20:30:00Z"), true, "yesterday's was another");
  assert.equal(due("2026-12-23T01:00:00Z"), true, "Kepler was off: past midnight still tonight");
  assert.equal(due("2026-12-23T01:00:00Z", "2026-12-22T20:30:00Z"), false);
  assert.equal(due("2026-12-23T03:31:00Z"), false, "over six hours late: not in the morning");
  assert.equal(eveningDue({ time: "later", now: 0, tz: "UTC", last: null }), false);
  assert.equal(new Date(nextAt({ time: "08:30", from: at("2026-12-22T20:40:00Z"), tz: "Europe/Berlin" })).toISOString(), "2026-12-23T07:30:00.000Z");
  assert.deepEqual([minutesOf("7:05"), minutesOf("24:00"), minutesOf("")], [425, null, null]);
});

test("what it may do: read its room, write in its notebook, look — and nothing else", async () => {
  const room = path.resolve("/rooms/own"), may = guard(room);
  const ok = async (name, input) => (await may(name, input)).behavior === "allow";
  assert.equal(await ok("Read", { file_path: path.join(room, "traces", "logs", "a.log") }), true);
  assert.equal(await ok("Grep", { pattern: "x" }), true, "the room itself");
  assert.equal(await ok("Grep", { pattern: "\\.\\./" }), true, "text to search for is no path");
  assert.equal(await ok("Glob", { pattern: "conversations/**/*.md" }), true);
  assert.equal(await ok("Write", { file_path: path.join(room, "notebook", "today.md") }), true);
  assert.equal(await ok(LOOK, { view: "orbit" }), true);
  for (const [name, input] of [["Read", { file_path: path.resolve("/rooms/secrets.env") }], ["Grep", { pattern: "x", path: ".." }], ["Glob", { pattern: "*", path: path.resolve("/") }],
    ["Read", { file_path: path.resolve("/rooms/own-other/a") }], ["Write", { file_path: path.join(room, "kepler", "server.js") }], ["Edit", { file_path: path.join(room, "notebook", "..", "traces", "x") }],
    ["Glob", { pattern: path.join(path.resolve("/"), "Users", "*") }], ["Glob", { pattern: "notebook/../../*" }], ["Bash", { command: "ls" }], ["WebFetch", { url: "https://x.example" }], ["mcp__mail__send", {}],
    // the CLI makes ~ the home folder, for a Grep's and a Glob's too, after this was asked (2026-12-23)
    ["Grep", { pattern: "token", path: "~/.claude" }], ["Grep", { pattern: "x", path: "~" }], ["Glob", { pattern: "*", path: "~" }], ["Glob", { pattern: "~/.ssh/*" }], ["Read", { file_path: "~/.claude.json" }]]) assert.equal(await ok(name, input), false, `${name} ${JSON.stringify(input)}`);
});

test("a refused look at the home folder is no step of the evening", () => {
  assert.equal(stepOf(path.resolve("/rooms/own"), "Grep", { pattern: "token", path: "~/.claude" }), null);
  assert.equal(stepOf(path.resolve("/rooms/own"), "Glob", { pattern: "~/.ssh/*" }), null);
});

test("its word is what it says last; on the way to somewhere it says nothing, and a dash is nothing", async () => {
  assert.deepEqual([wordOf("–"), wordOf(" - "), wordOf(""), wordOf(" Morgen! ")], [null, null, null, "Morgen!"]);
  const room = path.resolve("/rooms/own"), say = (...content) => ({ type: "assistant", message: { content } }), text = (t) => ({ type: "text", text: t });
  const use = (name, input) => ({ type: "tool_use", name, input });
  const run = (msgs) => spend({ room, model: "m", system: "s", env: {}, query: ({ options }) => (async function* () { run.options = options; yield* msgs; })() });
  const done = { type: "result", subtype: "success" };
  const r = await run([say(text("Let me see."), use("Read", { file_path: path.join(room, "notebook", "a.md") })), say(use(LOOK, { view: "Git", phone: true })), say(text("Mir ist etwas aufgefallen.")), done]);
  assert.equal(r.said, "Mir ist etwas aufgefallen.");
  assert.deepEqual(r.steps.map(({ act, what }) => [act, what]), [["read", "notebook/a.md"], ["looked at", "Git (phone)"]]);
  assert.deepEqual([run.options.settingSources, run.options.strictMcpConfig, run.options.permissionMode, run.options.persistSession], [[], true, "default", false]);
  const glob = run.options.hooks.PreToolUse[0];
  assert.equal(glob.matcher, "Glob");
  assert.equal((await glob.hooks[0]({ tool_name: "Glob", tool_input: { pattern: path.resolve("/*") } })).hookSpecificOutput.permissionDecision, "deny", "the CLI does not ask about a pattern");
  assert.equal((await run([say(text("Schreibe noch."), use("Write", { file_path: path.join(room, "notebook", "a.md") })), done])).said, null);
  await assert.rejects(run([say(text("x")), { type: "result", subtype: "error_max_turns" }]), /still at it after/);
  await assert.rejects(run([{ type: "result", subtype: "success", is_error: true, result: "You've hit your limit" }]), /hit your limit/);
  assert.equal(stepOf(room, "Read", { file_path: path.resolve("/elsewhere/tool-results/1.txt") }), null);
  const p = promptOf({ assistant: "Nova", owner: "Sam", language: "German", when: "Tuesday", first: true, files: ["a"], eyes: false });
  assert.match(p, /You are Nova, Sam's assistant/);
  assert.match(p, /in German/);
  assert.doesNotMatch(p, /- look/);
});

test("its eyes open views and press nothing else", async () => {
  const sessions = [{ key: "k 1", title: "Billing API / retry" }, { key: "k2", title: "Web" }];
  assert.deepEqual(viewOf("orbit"), { path: "/orbit?look=1", open: null });
  assert.deepEqual(viewOf("Git"), { path: "/orbit?look=1", open: { station: "Git" } });
  assert.deepEqual(viewOf("session: web", sessions), { path: "/session?key=k2&look=1", open: null });
  assert.deepEqual(viewOf("changes: Web", sessions), { path: "/session?key=k2&look=1", open: { changes: true } });
  assert.deepEqual(viewOf("changes: Billing API / retry", sessions).open, { changes: true }, "a slash in a title is the title's");
  assert.throws(() => viewOf("session: Mobile", sessions), /no open session "Mobile"; open: Billing API/);
  const shots = [], pressed = [];
  const look = createLook({ base: "http://127.0.0.1:1", sessions: () => sessions, shoot: async (o) => {
    shots.push(o);
    const found = await o.prepare({ sleep: async () => {}, value: async (js) => { if (!js.includes("click()")) return ["Repositories", "Backlog", "Settings"]; pressed.push(js); return js.includes("#oAllWay") || js.includes('"repositories"'); } });
    return { data: Buffer.from("png"), mime: "image/png", found };
  } });
  const a = await look({ view: "Repositories", phone: true });
  assert.equal(a.content[0].type, "image");
  assert.match(a.content[1].text, /Views: orbit, Repositories, Backlog, Settings\. Open sessions: Billing API/);
  assert.equal(shots[0].width, 412);
  assert.match(pressed[0], /#oAllWay/);
  assert.match(pressed[1], /al-i:not\(\[data-does\]\)/, "a place that does something is not pressed");
  const none = await look({ view: "Delete everything" });
  assert.equal(none.isError, true);
  assert.match(none.content[0].text, /has no view "Delete everything"; there are: orbit, Repositories/);
});

test("its room: the owner's words with the secrets out, nothing of the harness, the days asked for, no data or keys", async (t) => {
  const base = tmp(t, "room"), room = path.join(base, "room"), projects = path.join(base, "projects"), code = path.join(base, "code");
  const line = (type, ts, text, extra = {}) => JSON.stringify({ type, timestamp: ts, message: { content: typeof text === "string" ? [{ type: "text", text }] : text }, ...extra });
  fs.mkdirSync(path.join(projects, "C--Git-web"), { recursive: true });
  fs.writeFileSync(path.join(projects, "C--Git-web", "abcdef12.jsonl"), [
    line("user", "2026-12-01T10:00:00.000Z", "long ago"),
    line("user", "2026-12-20T22:30:00.000Z", "das nervt <system-reminder>hidden</system-reminder>mich"),
    line("assistant", "2026-12-20T22:31:00.000Z", `The key is ${KEY} and password=${"hunter2".repeat(2)}`),
    line("user", "2026-12-20T22:32:00.000Z", [{ type: "tool_result", content: "output" }]),
    line("user", "2026-12-20T22:33:00.000Z", "a summary", { isCompactSummary: true }),
    line("assistant", "2026-12-20T22:34:00.000Z", "from a helper", { isSidechain: true }),
    line("user", "2026-12-21T09:00:00.000Z", "weiter"), "{broken",
  ].join("\n"));
  fs.writeFileSync(path.join(projects, "C--Git-web", "one.jsonl"), line("user", "2026-12-21T03:00:00.000Z", "Check this fact"));
  for (const [f, text] of [["server.js", "x"], [".env", "KEY=1"], ["data/secrets.env", "KEY=1"], ["docs/a.md", "hi"], ["logs/server-2026-12-20.log", "2026-12-20 token=abcdefabcdef1234"], ["logs/server-2026-12-01.log", "old"]]) {
    fs.mkdirSync(path.dirname(path.join(code, f)), { recursive: true });
    fs.writeFileSync(path.join(code, f), text);
  }
  const dbFile = path.join(base, "k.db"), d = new Database(dbFile);
  d.exec("CREATE TABLE own_time_presses (at TEXT, area TEXT, label TEXT); INSERT INTO own_time_presses VALUES ('2026-12-20T10:00:00.000Z', 'git', 'Refresh'), ('2026-11-01T10:00:00.000Z', null, 'Old')");
  d.close();
  fs.mkdirSync(path.join(room, "notebook"), { recursive: true });
  fs.writeFileSync(path.join(room, "notebook", "p.md"), "mine");
  fs.mkdirSync(path.join(room, "conversations", "2026-01-01"), { recursive: true });
  const r = await gather({ room, from: "2026-12-15T00:00:00.000Z", to: "2026-12-21T20:00:00.000Z", tz: "Europe/Berlin", owner: "Sam", assistant: "Nova", projectsDir: projects, projects: ["C--Git-web"],
    dbFile, logsDir: path.join(code, "logs"), codeRoot: code, chat: [{ ts: "2026-12-20T08:00:00.000Z", question: "Hi?", reply: "Hello" }, { ts: "2026-12-20T08:01:00.000Z", reply: "“X” is done" }] });
  assert.deepEqual(r, { conversations: 2, days: 2 }, "a file per day; an old folder is gone");
  const read = (...p) => fs.readFileSync(path.join(room, ...p), "utf8");
  const [file] = fs.readdirSync(path.join(room, "conversations", "2026-12-20")); // 22:30 UTC is 23:30 on the 20th in Berlin
  assert.equal(file, "2330-web-abcdef.md");
  const talk = read("conversations", "2026-12-20", file);
  assert.match(talk, /^## 23:30 Sam\ndas nervt mich\n\n## 23:31 Claude\nThe key is \[REDACTED\] and /);
  assert.doesNotMatch(talk, /long ago|hidden|sk-ant|hunter2|output|a summary|from a helper/);
  assert.match(read("conversations", "2026-12-21", "1000-web-abcdef.md"), /weiter/);
  assert.match(read("traces", "runs-with-one-prompt.txt"), /^2026-12-21 04:00 \| web \| Check this fact$/);
  assert.match(read("traces", "chat-with-me.md"), /Sam: Hi\?\nNova: Hello\n\n## 2026-12-20 09:01\nNova: “X” is done/);
  assert.equal(read("traces", "what-sam-pressed.txt"), "2026-12-20 11:00 | git | Refresh");
  assert.equal(read("traces", "meeting-notes.txt"), "(nothing in these days)", "a plugin that is not there");
  assert.deepEqual(fs.readdirSync(path.join(room, "traces", "logs")), ["server-2026-12-20.log"]);
  assert.doesNotMatch(read("traces", "logs", "server-2026-12-20.log"), /abcdefabcdef1234/);
  assert.deepEqual(fs.readdirSync(path.join(room, "kepler")).sort(), ["docs", "server.js"], "no data, no logs, no keys");
  assert.equal(read("notebook", "p.md"), "mine", "the notebook stays");
});

test("presses: what the page sends, trimmed; anything odd is dropped", () => {
  const now = at("2026-12-22T12:00:00Z");
  assert.deepEqual(pressesOf({ items: [{ at: "2026-12-22T11:00:00Z", label: "  Start\n now ", area: "own-time" }, { at: "2026-12-22T11:00:00Z", label: "" }, { at: "2026-12-01T11:00:00Z", label: "old" }, { at: "x", label: "y" }, null, { at: "2026-12-22T11:00:00Z", label: "z".repeat(99), area: 7 }] }, now),
    [{ at: "2026-12-22T11:00:00.000Z", area: "own-time", label: "Start now" }, { at: "2026-12-22T11:00:00.000Z", area: null, label: "z".repeat(60) }]);
  assert.deepEqual(pressesOf("no"), []);
});

// ── the plugin around it ──
const kepler = (rel) => import(new URL(`../../${rel}`, import.meta.url));
let nth = 0;
async function plugin(t, { think, settings = {} } = {}) {
  const id = `own-time-${++nth}`, home = tmp(t, "home"), room = path.join(home, "room"), said = [], tasks = {}, on = {}, tools = {}, hooks = {};
  db.exec("DROP TABLE IF EXISTS own_time_runs; DROP TABLE IF EXISTS own_time_presses");
  const s = { evenings: true, time: "21:30", tellAt: "08:30", eyes: true, presses: true, model: "", days: 7, ...settings };
  const ctx = {
    migrate: (v, sql) => migrate(id, v, sql), db: async () => db, import: kepler, settings: () => s, saveSettings: (p) => Object.assign(s, p),
    identity: { timezone: () => "Europe/Berlin", ownerFirstName: () => "Sam", assistantName: () => "Nova", languageName: () => "German" },
    log: { info() {}, warn() {} }, task: (x) => { tasks[x.name] = x; }, tool: (x) => { tools[x.name] = x; }, onStart: (f) => { hooks.start = f; }, onStop: (f) => { hooks.stop = f; },
    orbit: { on: (n, f) => { on[n] = f; }, broadcast: async () => {} },
  };
  const p = await activate(ctx, { home, tell: async (x) => { said.push(x); }, think, gather: async () => { fs.mkdirSync(path.join(room, "traces"), { recursive: true }); fs.mkdirSync(path.join(room, "notebook"), { recursive: true }); return { conversations: 3, days: 2 }; } });
  return { ...p, on, tasks, tools, hooks, said, room, settings: s };
}
const rows = () => db.prepare("SELECT trigger, state, said, told_at, error FROM own_time_runs ORDER BY id").all();
const settle = async (p) => { for (let i = 0; p.state().now && i < 200; i++) await new Promise((r) => setTimeout(r, 5)); };

test("given time by a click it speaks up at once; the copies go, the notebook stays", async (t) => {
  const p = await plugin(t, { think: async (run) => { fs.writeFileSync(path.join(p.room, "notebook", "2026-12-22.md"), "F8 again"); run.steps = [{ s: 1, act: "read", what: "x" }]; return { said: "Hey, F8 …", steps: run.steps }; } });
  assert.equal(p.on.start().now.phase, "gathering");
  assert.throws(() => p.on.start(), /Nova is at it already/);
  await settle(p);
  assert.deepEqual(p.said, ["Hey, F8 …"]);
  const s = p.state();
  assert.deepEqual([s.runs.length, s.runs[0].state, s.runs[0].looks, !!s.runs[0].toldAt], [1, "done", 1, true]);
  assert.deepEqual(fs.readdirSync(p.room), ["notebook"]);
  assert.deepEqual(p.on.notebook().pages.map((x) => [x.name, x.text]), [["2026-12-22.md", "F8 again"]]);
  assert.match(await p.tools.ownTime.handler({ action: "notebook" }), /# 2026-12-22\.md\nF8 again/);
  await p.tasks.morning.run();
  assert.equal(p.said.length, 1, "said once");
  p.on.forget({ what: "notebook" });
  assert.equal(await p.tools.ownTime.handler({ action: "notebook" }), "Your notebook is empty.");
});

test("an evening: at its hour, told in the morning — nothing when nothing caught it, nothing when it is off", async (t) => {
  let word = "Something odd";
  const p = await plugin(t, { think: async () => ({ said: word, steps: [] }) });
  t.mock.timers.enable({ apis: ["Date"], now: at("2026-12-22T20:00:00Z") });
  const clock = async (iso, task) => { t.mock.timers.setTime(at(iso)); await p.tasks[task].run(); };
  await clock("2026-12-22T20:00:00Z", "evening");
  assert.equal(rows().length, 0, "not yet");
  await clock("2026-12-22T20:30:10Z", "evening");
  await clock("2026-12-22T20:31:10Z", "evening");
  assert.deepEqual(rows().map((r) => [r.trigger, r.state, r.said, r.told_at]), [["evening", "done", "Something odd", null]]);
  await clock("2026-12-23T07:29:00Z", "morning");
  assert.deepEqual(p.said, [], "it keeps for the morning");
  await clock("2026-12-23T07:30:20Z", "morning");
  await clock("2026-12-23T07:31:20Z", "morning");
  assert.deepEqual(p.said, ["Something odd"]);
  word = null;
  await clock("2026-12-23T20:30:10Z", "evening");
  await clock("2026-12-24T09:00:00Z", "morning");
  assert.equal(p.said.length, 1, "an evening with nothing is silent");
  p.on.save({ evenings: false });
  await clock("2026-12-24T20:30:10Z", "evening");
  assert.equal(rows().length, 2, "switched off");
  assert.equal(p.tasks.evening.requiresClaude, true);
  assert.throws(() => p.on.save({ time: "late" }), /"late" is no time/);
});

test("a morning Kepler was off is made up for within a day and a half, not later", async (t) => {
  const p = await plugin(t, { think: async () => ({ said: "Old news", steps: [] }) });
  t.mock.timers.enable({ apis: ["Date"], now: at("2026-12-22T20:30:10Z") });
  await p.tasks.evening.run();
  t.mock.timers.setTime(at("2026-12-24T12:00:00Z"));
  await p.tasks.morning.run();
  assert.deepEqual(p.said, []);
  assert.equal(p.state().runs[0].said, "Old news", "it keeps in the station");
});

test("stopped, failed, cut off: each leaves its trace and none speaks", async (t) => {
  const p = await plugin(t, { think: (run) => new Promise((_, no) => { run.steps = [{ s: 1, act: "read", what: "a" }]; run.abort.signal.addEventListener("abort", () => no(new Error("aborted"))); }) });
  p.on.start();
  await new Promise((r) => setTimeout(r, 20));
  p.on.stop();
  await settle(p);
  assert.deepEqual(rows().map((r) => [r.state, r.error]), [["stopped", null]]);
  const q = await plugin(t, { think: async () => { throw new Error("You've hit your limit"); } });
  await q.evening("now");
  assert.deepEqual(rows().map((r) => [r.state, r.error]), [["failed", "You've hit your limit"]]);
  db.prepare("INSERT INTO own_time_runs (trigger, state, started_at) VALUES ('now', 'running', '2026-12-22T10:00:00Z')").run();
  fs.mkdirSync(path.join(q.room, "conversations"), { recursive: true });
  q.hooks.start();
  assert.equal(rows()[1].state, "cut-off");
  assert.equal(fs.existsSync(path.join(q.room, "conversations")), false, "the copies of a run cut off go too");
  assert.deepEqual([...p.said, ...q.said], []);
});

test("presses are kept while it may notice them, and forgotten on a word", async (t) => {
  const p = await plugin(t, {}), items = [{ at: new Date().toISOString(), label: "Git", area: null }];
  assert.deepEqual(p.on.pressed({ items }), { kept: 1 });
  p.on.save({ presses: false });
  assert.deepEqual(p.on.pressed({ items }), { kept: 0 });
  assert.equal(p.on.forget({ what: "presses" }).presses, 0);
  assert.throws(() => p.on.forget({ what: "everything" }), /forget what/);
});
