// The owner's assistant session (assistant/ownerSession.js) against a stand-in for the session host: started or woken
// once, a turn's reply collected from its items until its result, the deltas and tools handed on, a message sent mid-turn taking
// the turn over, the transcript's id kept in its own file, and the work that runs on past a reply followed as a helper job.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { presentPicture } from "../../assistant/chatPictures.js";
import { ownerTurn, lastSessionTurnAt, ensureOwnerSession, followOwnTurns } from "../../assistant/ownerSession.js";

// bg: a helper or a background command at work; items: what the session holds (followOwnTurns reads them).
function fakeHost({ status = "idle", dormant = [] } = {}) {
  const watchers = new Set();
  const meta = { key: "k1", owner: true, status, sessionId: null };
  const host = {
    started: [], sent: [], bg: false, items: [],
    list: () => (host.started.length || status !== "idle" ? [meta] : []),
    dormant: () => dormant,
    start: async (opts) => { host.started.push(opts); return meta; },
    onChange: (fn) => { watchers.add(fn); return () => watchers.delete(fn); },
    emit: (event, data) => { for (const fn of watchers) fn("k1", event, data); },
    send: (key, text, opts) => { host.sent.push({ key, text, opts }); return "u1"; },
    inBackground: () => host.bg,
    itemsAfter: () => host.items,
    meta,
  };
  return host;
}
const tmpState = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-owner-")), "owner-session.json");

test("a turn's reply, deltas and tools, from the message to its result; the transcript's id kept", async () => {
  const host = fakeHost();
  const stateFile = tmpState();
  const deltas = [], tools = [];
  const done = ownerTurn({ text: "Is the build green?", context: "Current date/time: now", images: [{ contentType: "image/png", base64: "AAAA" }],
    onDelta: (t) => deltas.push(t), onTool: (n) => tools.push(n) }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  assert.equal(host.started[0].owner, true);
  assert.equal(host.started[0].resume, undefined, "nothing to wake: a new session");
  assert.deepEqual(host.sent[0].opts, { images: [{ mediaType: "image/png", data: "AAAA" }], context: "<context>\nCurrent date/time: now\n</context>" });
  host.emit("item", { id: "t1", kind: "thinking", text: "" });
  host.emit("item", { id: "a:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "a:0", text: "Green" });
  host.emit("delta", { id: "t1", text: "pondering" });
  host.emit("item", { id: "c1", kind: "tool", name: "Bash", input: { command: "npm test" }, state: "running" });
  host.emit("item", { id: "c1", kind: "tool", name: "Bash", input: { command: "npm test" }, state: "done" });
  host.emit("item", { id: "a:0", kind: "text", text: "Green, 1048 tests." });
  host.meta.sessionId = "s-123";
  host.emit("item", { id: "r1", kind: "result", ok: true });
  const r = await done;
  assert.deepEqual([r.text, r.tools.map((t) => t.name), r.sessionId], ["Green, 1048 tests.", ["Bash"], "s-123"]);
  assert.deepEqual(deltas, ["Green"]);
  assert.deepEqual(tools, ["Bash"]);
  assert.equal(JSON.parse(fs.readFileSync(stateFile, "utf8")).sessionId, "s-123");
  assert.ok(lastSessionTurnAt(stateFile));
});

test("a message sent while a turn runs takes it over: the running one ends with what it had, the new one gets the rest", async () => {
  const host = fakeHost();
  const stateFile = tmpState();
  const first = ownerTurn({ text: "run the tests" }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "a:0", kind: "text", text: "Running them." });
  host.emit("item", { id: "c1", kind: "tool", name: "Bash", input: { command: "npm test" }, state: "running" });
  const deltas = [];
  const second = ownerTurn({ text: "and the app?", onDelta: (d) => deltas.push(d) }, { host, stateFile });
  assert.equal((await first).text, "Running them.", "ended with what it had");
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "b:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "b:0", text: "Green; the app next." });
  host.emit("item", { id: "b:0", kind: "text", text: "Green; the app next." });
  host.emit("item", { id: "r", kind: "result", ok: true });
  assert.equal((await second).text, "Green; the app next.");
  assert.deepEqual(deltas, ["Green; the app next."]);

  const quiet = ownerTurn({ text: "status?" }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  const next = ownerTurn({ text: "never mind" }, { host, stateFile });
  assert.match((await quiet).text, /continued|weiter/, "nothing said yet: it says where the answer went");
  host.emit("item", { id: "r2", kind: "result", ok: true });
  await next;
});

// As assistant/sessionHost.js does it: a message sent into a running turn waits, and is said to be taken in.
function waitingHost(host) {
  host.send = (key, text, opts) => { host.sent.push({ key, text, opts }); host.emit("item", { id: "u2", kind: "user", text, queued: true }); return "u2"; };
  return () => host.emit("item", { id: "u2", kind: "user", queued: false });
}

test("asked into the last words of an answer: those and their result are the first question's, whole, and not this one's", async () => {
  const host = fakeHost(), stateFile = tmpState(), deltas = [], heard = [];
  const first = ownerTurn({ text: "Is the build green?", onDelta: (d) => heard.push(d) }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "a:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "a:0", text: "The build is " });
  const takenIn = waitingHost(host), second = ownerTurn({ text: "And the tests?", onDelta: (d) => deltas.push(d) }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  host.emit("delta", { id: "a:0", text: "green." });
  host.emit("item", { id: "a:0", kind: "text", text: "The build is green." });
  host.emit("item", { id: "r1", kind: "result", ok: true });
  assert.equal((await first).text, "The build is green.");
  assert.deepEqual(heard, ["The build is ", "green."]);
  takenIn();
  host.emit("item", { id: "b:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "b:0", text: "All pass." });
  host.emit("item", { id: "b:0", kind: "text", text: "All pass." });
  host.emit("item", { id: "r2", kind: "result", ok: true });
  assert.equal((await second).text, "All pass.");
  assert.deepEqual(deltas, ["All pass."]);
});

test("asked while the session still thinks: the first question gets its answer; taken in between two steps, it ends there", async () => {
  const host = fakeHost(), stateFile = tmpState(), shown = [];
  const first = ownerTurn({ text: "Is the build green?", onPicture: () => shown.push("first") }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  const takenIn = waitingHost(host), second = ownerTurn({ text: "And how late is it in Tokyo?", onPicture: () => shown.push("second") }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "a:0", kind: "text", text: "Red: two tests in billing fail." });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-owner-")), "a.png"), dir = path.dirname(file);
  fs.writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  presentPicture({ path: file }, { dir });
  takenIn();
  assert.equal((await first).text, "Red: two tests in billing fail.");
  presentPicture({ path: file }, { dir });
  assert.deepEqual(shown, ["first", "second"], "a picture goes to the question at work");
  host.emit("item", { id: "b:0", kind: "text", text: "Half past nine." });
  host.emit("item", { id: "r", kind: "result", ok: true });
  assert.equal((await second).text, "Half past nine.");
});

test("taken in unseen, named only by the turn's result: what was written since it was sent is its answer", async () => {
  const host = fakeHost(), stateFile = tmpState();
  const first = ownerTurn({ text: "Write the docs" }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  const takenIn = waitingHost(host), second = ownerTurn({ text: "And the index" }, { host, stateFile });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "b:0", kind: "text", text: "Both are written." });
  host.items = [{ id: "b:0", kind: "text", text: "Both are written." }];
  takenIn();
  host.emit("item", { id: "r", kind: "result", ok: true });
  assert.deepEqual([(await first).text, (await second).text], ["Both are written.", "Both are written."]);
});

test("a message into a turn a timer started is answered by that turn's result; a kept session is woken", async () => {
  const stateFile = tmpState();
  fs.writeFileSync(stateFile, JSON.stringify({ sessionId: "s-old" }));
  const woken = fakeHost({ dormant: [{ sessionId: "s-old" }] });
  const wake = ownerTurn({ text: "hi" }, { host: woken, stateFile });
  await new Promise((r) => setImmediate(r));
  assert.equal(woken.started[0].resume, "s-old");
  woken.emit("item", { id: "x:0", kind: "text", text: "Hello." });
  woken.emit("item", { id: "r", kind: "result", ok: true });
  assert.equal((await wake).text, "Hello.");

  const busy = fakeHost({ status: "working" });
  const queued = ownerTurn({ text: "and now?" }, { host: busy, stateFile });
  await new Promise((r) => setImmediate(r));
  assert.equal(busy.started.length, 0, "the running session takes it");
  busy.emit("item", { id: "m:0", kind: "text", text: "Now: all quiet." });
  busy.emit("item", { id: "r0", kind: "result", ok: true });
  assert.equal((await queued).text, "Now: all quiet.");
});

test("a second text of the turn starts its own paragraph in the stream", async () => {
  const host = fakeHost();
  const deltas = [];
  const t = ownerTurn({ text: "hi", onDelta: (d) => deltas.push(d) }, { host, stateFile: tmpState() });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "a:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "a:0", text: "Let me look." });
  host.emit("item", { id: "a:0", kind: "text", text: "Let me look." });
  host.emit("item", { id: "b:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "b:0", text: "Found" });
  host.emit("delta", { id: "b:0", text: " it." });
  host.emit("item", { id: "b:0", kind: "text", text: "Found it." });
  host.emit("item", { id: "r", kind: "result", ok: true });
  assert.equal((await t).text, "Let me look.\n\nFound it.");
  assert.deepEqual(deltas, ["Let me look.", "\n\n", "Found", " it."]);
});

test("what the session says while it works goes out at once and whole, as a paragraph of its own", async () => {
  const host = fakeHost();
  const out = [];
  const t = ownerTurn({ text: "can it tell two names apart?", onDelta: (d) => out.push(d), onSaid: () => out.push("<said>"), onTool: (n) => out.push(`<${n}>`) }, { host, stateFile: tmpState() });
  await new Promise((r) => setImmediate(r));
  // As the host shows a say call: its row while it is written, then the whole of it.
  host.emit("item", { id: "s1", kind: "text", text: "", said: true, streaming: true });
  host.emit("item", { id: "s1", kind: "text", text: "Nice idea. I'll", said: true, streaming: true });
  assert.deepEqual(out, [], "half a sentence is not said");
  host.emit("item", { id: "s1", kind: "text", text: "Nice idea. I'll look", said: true });
  assert.deepEqual(out, ["Nice idea. I'll look", "<said>"]);
  host.emit("item", { id: "c1", kind: "tool", name: "Bash", input: {}, state: "running" });
  host.emit("item", { id: "a:0", kind: "text", text: "", streaming: true });
  host.emit("delta", { id: "a:0", text: "Yes, it can." });
  host.emit("item", { id: "a:0", kind: "text", text: "Yes, it can." });
  host.emit("item", { id: "r", kind: "result", ok: true });
  assert.equal((await t).text, "Nice idea. I'll look\n\nYes, it can.");
  assert.deepEqual(out, ["Nice idea. I'll look", "<said>", "<Bash>", "\n\n", "Yes, it can."]);
});

test("a session that ends mid-turn says so", async () => {
  const host = fakeHost();
  const t = ownerTurn({ text: "hi" }, { host, stateFile: tmpState() });
  await new Promise((r) => setImmediate(r));
  host.emit("meta", { status: "ended", error: "the process died" });
  await assert.rejects(t, /the process died/);
});

test("two messages while the session is parked wake it once: the second waits for the first's start", async () => {
  let open;
  const gate = new Promise((r) => { open = r; });
  const meta = { key: "k9", owner: true, status: "idle", sessionId: "s-9" };
  // as the real host: a session is listed only once its start has read its history
  const host = { started: [], ready: false, list: () => (host.ready ? [meta] : []), dormant: () => [{ sessionId: "s-9" }],
    start: async (opts) => { host.started.push(opts); await gate; host.ready = true; return meta; } };
  const stateFile = tmpState();
  fs.writeFileSync(stateFile, JSON.stringify({ sessionId: "s-9" }));
  const a = ensureOwnerSession({ host, stateFile }), b = ensureOwnerSession({ host, stateFile });
  open();
  assert.deepEqual(await Promise.all([a, b]), ["k9", "k9"]);
  assert.equal(host.started.length, 1);
});

test("a session that crashed is resumed, not begun anew: its ended entry still names the transcript", async () => {
  const meta = { key: "k2", owner: true, status: "idle", sessionId: "s-old" };
  const host = { started: [], list: () => [{ key: "k1", owner: true, status: "ended", sessionId: "s-old" }, ...(host.started.length ? [meta] : [])],
    dormant: () => [], start: async (opts) => { host.started.push(opts); return meta; } };
  const stateFile = tmpState();
  fs.writeFileSync(stateFile, JSON.stringify({ sessionId: "s-old" }));
  assert.equal(await ensureOwnerSession({ host, stateFile }), "k2");
  assert.equal(host.started[0].resume, "s-old");
});

test("helpers still at work when the reply comes: their end is followed as a helper job; a reply with nothing running on is not", async () => {
  const host = fakeHost();
  const stateFile = tmpState();
  const helpers = [];
  const jobs = { helper: (j) => helpers.push(j) };
  const quiet = ownerTurn({ text: "Is the build green?" }, { host, stateFile, jobs });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "r1", kind: "result", ok: true });
  await quiet;
  assert.deepEqual(helpers, []);
  const busy = ownerTurn({ text: "Review my two open PRs" }, { host, stateFile, jobs });
  await new Promise((r) => setImmediate(r));
  host.emit("item", { id: "a:0", kind: "text", text: "Two helpers are on it." });
  host.bg = true;
  host.emit("item", { id: "r2", kind: "result", ok: true });
  assert.equal((await busy).text, "Two helpers are on it.", "the reply comes at once, as before");
  assert.deepEqual(helpers, [{ key: "k1", request: "Review my two open PRs", sentId: "r2", origin: "pc" }]);
});

test("work that runs on is reported where the owner asked for it: the phone's message, not one typed into the tab after it", async () => {
  const host = fakeHost();
  const helpers = [];
  const jobs = { helper: (j) => helpers.push(j.origin) };
  host.send = () => "m7"; // an id of its own: the module remembers the latest message across the file's tests
  const stop = followOwnTurns({ host, jobs, log: { warn() {} } });
  const turn = ownerTurn({ text: "Watch the deploy", origin: "phone" }, { host, stateFile: tmpState(), jobs });
  await new Promise((r) => setImmediate(r));
  host.bg = true;
  host.emit("item", { id: "r1", kind: "result", ok: true });
  await turn;
  assert.deepEqual(helpers, ["phone"]);
  const wakes = () => { host.emit("meta", { owner: true, status: "idle" }); host.emit("meta", { owner: true, status: "working" }); };
  host.items = [{ id: "m7", kind: "user", text: "Watch the deploy" }, { id: "r1", kind: "result", ok: true }];
  wakes();
  assert.deepEqual(helpers, ["phone", "phone"], "a turn it takes on its own later");
  host.items.push({ id: "u2", kind: "user", text: "and the logs?" }, { id: "r2", kind: "result", ok: true });
  wakes();
  assert.deepEqual(helpers, ["phone", "phone", "pc"]);
  stop();
});

test("a turn the session takes on its own while no message is under way is followed as a helper job; one typed into its tab is not", async () => {
  const host = fakeHost();
  const helpers = [];
  const stop = followOwnTurns({ host, jobs: { helper: (j) => helpers.push(j) }, log: { warn() {} } });
  host.items = [{ id: "u1", kind: "user", text: "Watch the deploy" }, { id: "r1", kind: "result", ok: true }];
  host.emit("meta", { owner: true, status: "idle" });
  host.emit("meta", { owner: true, status: "working" }); // the CLI woke it: a helper ended
  assert.deepEqual(helpers, [{ key: "k1", request: "Watch the deploy", sentId: "r1", origin: "pc" }]);
  host.emit("meta", { owner: true, status: "working" }); // the same turn's meta again
  host.emit("meta", { owner: true, status: "idle" });
  host.items.push({ id: "u2", kind: "user", text: "and the logs?" }); // typed into its tab
  host.emit("meta", { owner: true, status: "working" });
  assert.equal(helpers.length, 1);
  // A message of the owner's under way (ownerTurn) is no turn of its own either.
  host.emit("meta", { owner: true, status: "idle" });
  host.items.push({ id: "r3", kind: "result", ok: true });
  const turn = ownerTurn({ text: "status?" }, { host, stateFile: tmpState(), jobs: { helper: (j) => helpers.push(j) } });
  await new Promise((r) => setImmediate(r));
  host.emit("meta", { owner: true, status: "working" });
  host.emit("item", { id: "r4", kind: "result", ok: true });
  await turn;
  assert.equal(helpers.length, 1);
  stop();
});

test("an earlier session of the assistant's own, clicked awake, does not take the place of the one it talked in last", async () => {
  const stateFile = tmpState();
  fs.writeFileSync(stateFile, JSON.stringify({ sessionId: "s-now" }));
  const old = { key: "k-old", owner: true, status: "idle", sessionId: "s-before" }, now = { ...old, key: "k-now", sessionId: "s-now" };
  const started = [];
  const host = { list: () => [old], dormant: () => [{ sessionId: "s-now" }], start: async (o) => { started.push(o.resume); return now; } };
  assert.equal(await ensureOwnerSession({ host, stateFile }), "k-now");
  assert.deepEqual(started, ["s-now"]);
  assert.equal(await ensureOwnerSession({ host: { ...host, list: () => [old, now], dormant: () => [] }, stateFile }), "k-now");
});
