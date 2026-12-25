// Sessions on two Keplers that talk to each other: the line and its rights are the real ones, the session hosts made up.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import { KEPLERS_TABLE, KEPLER_ASKS_TABLE, KEPLER_NOTES_TABLE } from "../../core/db/schema.js";
import { askStore, keplerStore, noteStore } from "../../core/db/keplers.js";
import { createKeplers, takeUpgrades } from "../../assistant/keplers/net.js";
import { createSessionLine } from "../../assistant/keplers/sessions.js";
import { createInbox, dispatch, survey } from "../../assistant/keplers/parcel.js";

const quiet = { info() {}, warn() {}, error() {} };
const until = async (what, fn, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) assert.fail(`never: ${what}`); await new Promise((r) => setTimeout(r, 10)); } };

// A host with sessions by title; reply(text) → what the session says to a prompt.
function fakeHost(awake, asleep = [], reply = (t) => `done: ${t}`) {
  const make = (title, status = "idle") => ({ key: `k-${title}`, sessionId: `id-${title}`, title, repo: "app", status, items: [] });
  const all = awake.map((t) => make(t)), dorm = asleep.map((t) => make(t, "dormant")), watch = new Set();
  const tell = (s) => { for (const f of watch) f(s.key, "item", {}); };
  return {
    all, sent: [],
    say(title, item) { const s = all.find((x) => x.title === title); s.items.push(item); tell(s); },
    list: () => all, dormant: () => dorm.filter((d) => !all.includes(d)), inBackground: () => false, asksOf: () => [],
    wake: async (id) => { const s = dorm.find((x) => x.sessionId === id); if (!s) throw new Error(`Kepler keeps no session ${id}`); s.status = "idle"; all.push(s); return s; },
    onChange: (f) => { watch.add(f); return () => watch.delete(f); },
    itemsAfter: (key, id) => { const { items } = all.find((s) => s.key === key); return items.slice(items.findIndex((i) => i.id === id) + 1); },
    send(key, text, o) {
      const s = all.find((x) => x.key === key), id = crypto.randomUUID();
      this.sent.push({ to: s.title, text, ...o });
      s.items.push({ id, kind: "user", text });
      s.status = "working";
      clearTimeout(s.turn); // one sent while it works is part of the running turn
      s.turn = setTimeout(() => { s.items.push({ kind: "text", text: "on it" }, { kind: "text", text: reply(text) }, { kind: "result" }); s.status = "idle"; tell(s); }, 20);
      return id;
    },
  };
}
async function kepler(t, name, host, o = {}) {
  const db = new Database(":memory:");
  for (const sql of [KEPLERS_TABLE, KEPLER_ASKS_TABLE]) db.exec(sql);
  const store = keplerStore(db), server = http.createServer(), id = crypto.randomUUID();
  let net;
  server.on("upgrade", takeUpgrades(() => net));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const line = createSessionLine({ call: (...a) => net.call(...a), host, asks: askStore(db), owner: () => "Alex", log: quiet, againMs: 20, ...o });
  net = createKeplers({ id, port: server.address().port, name: () => name, about: () => ({ name }), store, serve: line.serve, log: quiet, retryMs: 20, finder: { answerSearches: () => ({ close() {} }), search: async () => [] } });
  net.start();
  net.openForPairing();
  t.after(() => { net.stop(); return new Promise((r) => server.close(r)); });
  return { net, line, id, host, address: `127.0.0.1:${server.address().port}`, other: () => net.all()[0] };
}
async function two(t, hostA, hostB, o) {
  const a = await kepler(t, "Home", hostA), b = await kepler(t, "Work", hostB, o);
  await a.net.pair(b.address);
  await until("seen", () => b.net.pairing());
  a.net.confirm();
  b.net.confirm();
  await until("connected", () => a.net.connected(b.id) && b.net.connected(a.id));
  return { a, b };
}

test("a session asks one on the other Kepler; its last words come back into the session that asked, and that is all", async (t) => {
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds", "Docs"])), me = { sessionId: "id-Lights", title: "Lights" };
  await assert.rejects(a.line.message(a.other(), { to: "builds", text: "hi" }, me), /does not allow that/);
  await assert.rejects(a.net.call(b.id, "sessions", {}), /does not allow that/);
  b.net.setMay(a.id, { act: true });
  assert.deepEqual((await a.net.call(b.id, "sessions", {})).sessions.map((s) => [s.title, s.status, s.repo]), [["Builds", "idle", "app"], ["Docs", "idle", "app"]]);
  assert.deepEqual(await a.line.message(a.other(), { to: "builds", text: "is it green?" }, me), { title: "Builds", was: "idle" });
  assert.deepEqual([b.host.sent[0].to, b.host.sent[0].text, b.host.sent[0].from], ["Builds", "is it green?", { kepler: "Home", session: "Lights" }]);
  assert.match(b.host.sent[0].context, /Not typed by Alex/);
  await until("the answer", () => a.host.sent.length);
  assert.deepEqual([a.host.sent[0].to, a.host.sent[0].text, a.host.sent[0].from], ["Lights", "done: is it green?", { kepler: "Work", session: "Builds", answer: true }]);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual([a.host.sent.length, b.host.sent.length], [1, 1], "an answer is not answered");
  await assert.rejects(b.net.call(a.id, "sessionAnswer", { ask: "made-up", text: "x" }), /nobody here asked that/);
  // Written to again while it is at it: one answer for both.
  await a.line.message(a.other(), { to: "docs", text: "one" }, me);
  await a.line.message(a.other(), { to: "docs", text: "two" }, me);
  await until("the answer", () => a.host.sent.length === 2);
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual([a.host.sent.length, a.host.sent[1].text], [2, "done: two"]);
});

test("an answer waits for what the question set going, not for what ran before it", async (t) => {
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds"])), me = { sessionId: "id-Lights", title: "Lights" };
  b.net.setMay(a.id, { act: true });
  const [s] = b.host.all;
  s.items.push({ id: "old", kind: "tool", task: { state: "running" } });
  await a.line.message(a.other(), { to: "builds", text: "is it green?" }, me);
  await until("the answer", () => a.host.sent.length);
  await a.line.message(a.other(), { to: "builds", text: "build it" }, me);
  const own = { id: "new", kind: "tool", task: { state: "running" } };
  s.items.push(own);
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(a.host.sent.length, 1, "its build still runs");
  own.task.state = "completed";
  b.host.say("Builds", { kind: "text", text: "built" });
  await until("the answer", () => a.host.sent.length === 2);
  assert.equal(a.host.sent[1].text, "built");
});

test("a session that has its Kepler started again still owes its answer: it goes back from the turn it goes on with", async (t) => {
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds"])), me = { sessionId: "id-Lights", title: "Lights" };
  b.net.setMay(a.id, { act: true });
  await a.line.message(a.other(), { to: "builds", text: "start again, please" }, me);
  const kept = JSON.parse(JSON.stringify(b.line.waiting("id-Builds")));
  assert.deepEqual([kept.length, b.line.waiting("id-Lights").length], [1, 0]);
  // Kepler's other process: the same pairing, nothing in memory.
  const host = fakeHost(["Builds"]), after = createSessionLine({ call: (...x) => b.net.call(...x), host, asks: { add() {}, take() {} }, owner: () => "Alex", log: quiet, againMs: 20 });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.host.sent.length, 0, "the turn that asked for the restart is no answer");
  after.goOn("k-Builds", host.send("k-Builds", "Kepler has started again", { from: "kepler" }), kept);
  await until("the answer", () => a.host.sent.length);
  assert.deepEqual([a.host.sent[0].to, a.host.sent[0].text], ["Lights", "done: Kepler has started again"]);
  assert.deepEqual(after.waiting("id-Builds"), []);
});

test("a sleeping session is woken, on both ends; an unclear name is asked back", async (t) => {
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds one", "Builds two"], ["Old one"]));
  b.net.setMay(a.id, { act: true });
  const me = { sessionId: "id-Lights", title: "Lights" };
  await assert.rejects(a.line.message(a.other(), { to: "builds", text: "x" }, me), /which one: "Builds one"/);
  await assert.rejects(a.line.message(a.other(), { to: "nope", text: "x" }, me), /no session is called "nope"; there are: "Builds one"/);
  assert.equal((await a.line.message(a.other(), { to: "Old one", text: "still there?" }, me)).was, "asleep");
  // Meanwhile the one that asked went to sleep.
  const asked = a.host.all.pop();
  a.host.dormant = () => (a.host.all.includes(asked) ? [] : [asked]);
  a.host.wake = async () => { a.host.all.push(asked); return asked; };
  await until("the answer", () => a.host.sent.length);
  assert.equal(a.host.sent[0].to, "Lights");
});

test("files go along in pieces into a folder of their own, a lost one again; a name that leads out of it is refused", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-parcel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "lights"), inbox = path.join(dir, "in"), big = crypto.randomBytes(100_000), home = { id: "home-id", name: "My: Home/.." };
  fs.mkdirSync(path.join(src, "lib"), { recursive: true });
  fs.mkdirSync(path.join(src, "node_modules"));
  for (const [f, data] of [["plugin.json", "{}"], ["lib/a.bin", big], ["lib/empty", ""], ["node_modules/x.js", "no"]]) fs.writeFileSync(path.join(src, f), data);
  const { files } = await survey([src]), box = createInbox({ inbox });
  assert.deepEqual(files.map((f) => f.path), ["lights/lib/a.bin", "lights/lib/empty", "lights/plugin.json"]);
  // Every third piece: it does not get there, or our word that it did gets lost.
  let n = 0;
  const id = await dispatch(files, async (input) => {
    n++;
    if (n % 3 === 1) throw new Error("Home is not connected right now");
    const r = await box.take(input, home);
    if (n % 3 === 2) throw new Error("the line closed");
    return r;
  }, { piece: 9000, againMs: 1 });
  const got = box.close(id, home);
  assert.equal(path.dirname(got.folder), inbox);
  assert.deepEqual(fs.readFileSync(path.join(got.folder, "lights", "lib", "a.bin")), big);
  assert.deepEqual(got.files, files.map((f) => f.path));
  assert.throws(() => box.close(id, home), /did not arrive whole/);
  await box.take({ id: "parcel-two", path: "a.txt", at: 0, data: "AAAA" }, home);
  assert.throws(() => box.close("parcel-two", home), /did not arrive whole/, "its end is missing");
  assert.throws(() => box.close("parcel-two", { id: "work-id" }), /whole/, "nobody else's");
  await assert.rejects(box.take({ id: "parcel-two", path: "a.txt", at: 3, data: "AAAA", sha256: "00" }, home), /not arrive whole/);
  await assert.rejects(box.take({ id: "parcel-two", path: "a.txt", at: 99, data: "" }, home), /is missing/);
  for (const bad of ["../x", "a/../../x", "/etc/x", "C:/x", "a\\..\\x", "a/", "a/. ", ".", ""]) await assert.rejects(box.take({ id: "parcel-bad", path: bad, at: 0, data: "" }, home), /no usable name/, bad);
  await assert.rejects(survey(["relative.txt"]), /not an absolute path/);
});

test("what holds secrets stays here, and the one that sends a folder is told; named itself it is refused", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-parcel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, "app"), data = path.join(src, "data");
  for (const f of ["server.js", ".env", "keys/server.pem", "lib/a.js", "data/kepler.db", "data/config.json", "data/plugins/lights/plugin.json", "data/plugins/lights/.env"]) {
    fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), "x");
  }
  const whole = await survey([src], { data });
  assert.deepEqual([whole.files.map((f) => f.path), whole.left], [["app/lib/a.js", "app/server.js"], ["app/.env", "app/data", "app/keys/server.pem"]]);
  const plugin = await survey([path.join(data, "plugins", "lights")], { data });
  assert.deepEqual([plugin.files.map((f) => f.path), plugin.left], [["lights/plugin.json"], ["lights/.env"]], "a folder in the data folder may go, named itself");
  for (const f of [path.join(src, ".env"), data, path.join(data, "kepler.db"), path.join(src, "lib", "..", "data")]) await assert.rejects(survey([f], { data }), /stays on this computer/, f);
  // The session that sent it hears of it.
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds"]), { inbox: createInbox({ inbox: path.join(dir, "in") }) });
  b.net.setMay(a.id, { act: true });
  const r = await a.line.message(a.other(), { to: "builds", text: "try it", files: [path.join(data, "plugins", "lights")] }, { sessionId: "id-Lights", title: "Lights" });
  assert.deepEqual(r.left, ["lights/.env"]);
  assert.doesNotMatch(b.host.sent[0].text, /\.env/);
});

test("password lists, key stores and settings with keys stay here by their names; code and a voice's files of such names go", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-parcel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, "app"), put = (names) => { for (const n of names) { fs.mkdirSync(path.dirname(path.join(app, n)), { recursive: true }); fs.writeFileSync(path.join(app, n), "x"); } };
  const stay = [".htpasswd", "Passwörter.txt", "api-keys.txt", "auth.json", "infra/prod.tfvars", "infra/terraform.tfstate", "infra/terraform.tfstate.backup", "kubeconfig", "local.settings.json", "my passwords.xlsx", "passwd", "passwort.md", "putty.ppk", "release.keystore", "service-account-prod.json", "vault.kdbx"];
  const go = ["src/PasswordField.tsx", "src/password-reset/index.js", "src/apiKeys.js", "settings.json", "voice/tokens.txt", "voice/tokenizer.json"];
  put(stay);
  put(go);
  const r = await survey([app]);
  assert.deepEqual(r.left.map((f) => f.slice(4)).sort(), [...stay].sort());
  assert.deepEqual(r.files.map((f) => f.path.slice(4)).sort(), [...go].sort());
  await assert.rejects(survey([path.join(app, "Passwörter.txt")]), /stays on this computer/);
});

test("a folder sent with a message is there when the session reads it", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-parcel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { a, b } = await two(t, fakeHost(["Lights"]), fakeHost(["Builds"]), { inbox: createInbox({ inbox: path.join(dir, "in") }) });
  b.net.setMay(a.id, { act: true });
  fs.writeFileSync(path.join(dir, "voice.onnx"), Buffer.alloc(5_000_000, 7));
  await a.line.message(a.other(), { to: "builds", text: "install it", files: [path.join(dir, "voice.onnx")] }, { sessionId: "id-Lights", title: "Lights" });
  const folder = /Sent along, in (.+):\n- voice\.onnx/.exec(b.host.sent[0].text)[1];
  assert.equal(fs.statSync(path.join(folder, "voice.onnx")).size, 5_000_000);
  await assert.rejects(a.line.message(a.other(), { to: "nope", text: "x", files: [path.join(dir, "voice.onnx")] }, { sessionId: "id-Lights" }), /no session is called/);
});

test("notes beside the chat: the newest first", () => {
  const db = new Database(":memory:");
  db.exec(KEPLER_NOTES_TABLE);
  const n = noteStore(db);
  n.add({ kepler: "Home", about: "the build", text: "green" });
  n.add({ kepler: "Home", text: "later" });
  assert.deepEqual(n.last(5).map((x) => [x.about, x.text]), [[null, "later"], ["the build", "green"]]);
});
