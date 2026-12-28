// Kepler One's opening and closing (assistant/one/): what it needs first, one screen at a time, a screen put back as it was
// however it ends, and its page reached by its own key alone.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createOne, _useOneForTests } from "../../assistant/one/index.js";
import { createMonitors, parseScreens } from "../../assistant/one/monitors.js";
import { createOnePages } from "../../assistant/one/pages.js";
import createOneRouter from "../../api/one.js";

mock.method(console, "log", () => {});
mock.method(console, "warn", () => {});
const soon = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// A television that does as it is told: did is what was done to it.
function setUp({ chosen = "tv:1", missing = () => null, open = async () => {}, ...more } = {}) {
  const did = [], seen = [];
  let screen = chosen, run = null;
  const tv = { key: "tv", list: async () => [{ id: "1", name: "TV", weak: true, press: true }, { id: "2", name: "Projector" }], open: async (id, r) => { run = r; did.push(`open ${id}`); await open(r); }, close: async (id, how) => { did.push(`close ${id}${how.taken ? " taken" : ""}`); } };
  const one = createOne({ providers: () => [tv, { key: "broken", list: async () => { throw new Error("no"); } }], chosen: () => screen, choose: (id) => { screen = id; }, missing, port: () => 8081, openMs: 60, leaveMs: 20, awayMs: 15, silentMs: 60, log: { log() {}, warn() {} }, ...more });
  one.on((v) => seen.push(v.state));
  const key = () => /\/one\/([\w-]+)\//.exec(run.url())[1];
  return { one, did, seen, key, run: () => run };
}

test("it needs a voice first, then a screen; which there are is asked everywhere", async () => {
  const mute = setUp({ missing: () => "listening" });
  await assert.rejects(mute.one.open(), (e) => e.needs === "voice" && /Settings › Voice › Listening/.test(e.message));
  assert.equal(mute.one.view().needs, "voice");
  const { one, did } = setUp({ chosen: null });
  await assert.rejects(one.open(), (e) => e.needs === "screen" && e.status === 409);
  assert.deepEqual((await one.screens()).map((s) => s.id), ["tv:1", "tv:2"], "a provider that fails leaves its own out");
  await assert.rejects(one.pick("tv:9"), /not there/);
  assert.deepEqual([(await one.pick("tv:2")).screen, one.view().needs, did], ["Projector", null, []]);
  const away = setUp({ chosen: "tv:7" }).one;
  await away.look();
  assert.deepEqual(away.options().map((s) => s.name), ["TV", "Projector", "The chosen screen (not there right now)"], "the settings keep what was chosen");
});

test("opened at once, on when the page shows it, and the way back: the light first, then the screen", async () => {
  const { one, did, seen, key, run } = setUp();
  assert.equal((await one.open()).state, "opening");
  assert.equal((await one.open()).state, "opening", "a second press opens no second one");
  await soon();
  assert.match(run().url("192.168.1.5"), /^http:\/\/192\.168\.1\.5:8081\/one\/[\w-]{32}\/$/);
  assert.deepEqual([one.weak(key()), one.presses(key()), one.knows("x".repeat(32)), run().opened()], [true, true, false, 0]);
  const got = [], k = key(), leave = one.join(k, (m) => got.push(m.type), "a");
  for (const what of ["open", "pressed", "shown"]) one.said(k, { what, page: "a" });
  assert.deepEqual([run().opened(), run().pressed(), one.view().state], [1, true, "on"]);
  const closing = one.close();
  assert.deepEqual([got, did], [["close"], ["open 1"]], "the light goes out first");
  one.said(k, { what: "left", page: "a" });
  assert.equal((await closing).state, "off");
  leave();
  assert.deepEqual([did, seen, one.knows(k)], [["open 1", "close 1"], ["opening", "on", "closing", "closing", "off"], false]);
});

test("a permission is given only there while it is on, comes or goes, and for what was said to it: closing it is no way round", async () => {
  const { one, key } = setUp();
  assert.equal(one.guards(), false);
  one.asking("pc")();
  assert.equal(one.guards(), false, "said elsewhere");
  await one.open();
  assert.equal(one.guards(), true, "it comes");
  await soon();
  one.said(key(), { what: "shown", page: "a" });
  const answered = one.asking("pc:open"); // "close Kepler One and allow it"
  await one.close();
  assert.deepEqual([one.view().state, one.guards()], ["off", true]);
  answered();
  assert.equal(one.guards(), false);
});

test("closed while the screen still wakes: nothing is tried any more, and it is put back once it is there", async () => {
  let awake;
  const { one, did, run } = setUp({ open: () => new Promise((resolve) => { awake = resolve; }) });
  await one.open();
  await soon();
  assert.equal(run().over(), false);
  const closing = one.close();
  await soon();
  assert.deepEqual([run().over(), did, one.view().state], [true, ["open 1"], "closing"]);
  awake();
  await closing;
  assert.deepEqual([did, one.view().state], [["open 1", "close 1"], "off"]);
});

test("opened while it still goes out: it comes back right after, unless it is closed once more", async () => {
  const { one, did } = setUp();
  await one.open();
  await soon();
  const first = one.close();
  assert.equal((await one.open()).state, "closing");
  await first;
  await soon();
  assert.deepEqual([did, one.view().state], [["open 1", "close 1", "open 1"], "opening"]);
  const second = one.close();
  one.open();
  await Promise.all([one.close(), second]);
  await soon();
  assert.equal(one.view().state, "off");
});

test("on a television: something else put over it ends it and stays; a start that came late lies in front and counts", async () => {
  const { one, did, run, key } = setUp({ openMs: 5000 }), got = [], k = () => key();
  await one.open();
  await soon();
  one.join(k(), (m) => got.push(m.type), "a");
  for (const what of ["open", "pressed"]) one.said(k(), { what, page: "a" });
  one.join(k(), () => got.push("never"), "b");
  one.said(k(), { what: "open", page: "b" });
  assert.deepEqual([got, run().opened(), run().pressed()], [["end"], 2, false], "the one behind goes dark, the new one needs its key");
  one.said(k(), { what: "shown", page: "a" });
  assert.equal(one.view().state, "opening", "what the one behind says is nothing");
  one.said(k(), { what: "shown", page: "b" });
  for (let i = 0; i < 4; i++) { await soon(25); one.said(k(), { what: "here", page: "b" }); }
  assert.equal(one.view().state, "on", "it says that it is there");
  await soon(120);
  assert.deepEqual([one.view().state, did.at(-1)], ["off", "close 1 taken"], "its browser stands still behind something else");

  const behind = setUp({ openMs: 5000 });
  await behind.one.open();
  await soon();
  behind.one.join(behind.key(), () => {}, "a"); // hears that it is closed, and says nothing
  for (const what of ["open", "shown"]) behind.one.said(behind.key(), { what, page: "a" });
  await behind.one.close();
  assert.deepEqual(behind.did, ["open 1", "close 1 taken"]);
});

test("a screen that goes away ends it: switched off by hand, never answered, or it could not be opened", async () => {
  const off = setUp();
  await off.one.open();
  await soon();
  const leave = off.one.join(off.key(), () => {}, "a");
  for (const what of ["open", "shown"]) off.one.said(off.key(), { what, page: "a" });
  leave();
  await soon(40);
  assert.deepEqual([off.one.view().state, off.did], ["off", ["open 1", "close 1 taken"]], "the browser was left, or the television put out: either way not ours any more");
  const left = setUp({ awayMs: 5000 });
  await left.one.open();
  await soon();
  const gone1 = left.one.join(left.key(), () => {}, "a");
  for (const what of ["open", "shown"]) left.one.said(left.key(), { what, page: "a" });
  gone1();
  await left.one.close();
  assert.equal(left.did.at(-1), "close 1 taken", "closed right after its browser was left");

  const deaf = setUp();
  await deaf.one.open();
  await soon(100);
  assert.deepEqual([deaf.one.view().state, deaf.did.at(-1)], ["off", "close 1"]);
  assert.match(deaf.one.view().error, /TV did not show it in time/);

  const refuses = setUp({ open: async () => { throw new Error("nobody chose Allow"); } });
  await refuses.one.open();
  await soon();
  assert.deepEqual([refuses.one.view().state, refuses.one.view().error, refuses.did], ["off", "nobody chose Allow", ["open 1", "close 1"]]);
  const gone = setUp({ chosen: "tv:7" });
  await gone.one.open();
  await soon();
  assert.match(gone.one.view().error, /not there right now/);
});

test("the page: by its key alone, only its own files, its story made safe; the API says what is missing", async () => {
  const s = setUp({ openMs: 5000 });
  _useOneForTests(s.one);
  const app = express();
  app.use(createOnePages());
  app.use("/api", express.json(), createOneRouter());
  const server = await new Promise((resolve) => { const x = app.listen(0, "127.0.0.1", () => resolve(x)); }), base = `http://127.0.0.1:${server.address().port}`;
  after(() => { server.close(); _useOneForTests(null); });
  assert.equal((await fetch(`${base}/one/${"x".repeat(32)}/`)).status, 404);
  const odd = await fetch(`${base}/one/%zz/`);
  assert.deepEqual([odd.status, await odd.text()], [400, ""], "in front of the guard: nothing of this computer in an error");
  assert.equal((await (await fetch(`${base}/api/one/open`, { method: "POST" })).json()).state, "opening");
  await soon();
  assert.equal((await fetch(`${base}/one/${"%C3%BC".repeat(32)}/`)).status, 404, "as long as the key, but no key");
  const at = `${base}/one/${s.key()}`, page = await fetch(`${at}/`), html = await page.text();
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  const story = JSON.parse(/id="story">([^]*?)<\/script>/.exec(html)[1]);
  assert.deepEqual([story.name, story.weak, story.press, typeof story.ask], ["Kepler One", true, true, "string"]);
  assert.doesNotMatch(html, /src="boot\.js"/, "a television gets the video");
  assert.deepEqual(await Promise.all(["one.js", "one.css", "kepler.webp", "film.mp4", "server.js", "..%2f..%2fdata%2fconfig.json"].map(async (f) => (await fetch(`${at}/${f}`, { method: "GET", headers: { Range: "bytes=0-9" } })).status)), [206, 206, 206, 206, 404, 404]);
  const line = (await fetch(`${at}/events`)).body.getReader(), first = await line.read();
  assert.match(new TextDecoder().decode(first.value), /"hello"/);
  assert.equal((await fetch(`${at}/said`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ what: "open", page: story.page }) })).status, 204);
  await fetch(`${at}/said`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ what: "shown", page: story.page }) });
  assert.equal((await (await fetch(`${base}/api/one`)).json()).state, "on");
  assert.equal((await (await fetch(`${base}/api/one/close`, { method: "POST" })).json()).state, "off");
  assert.equal((await fetch(`${at}/`)).status, 404, "its key ended with it");
  await line.cancel();
});

test("the monitors: the main one first; a browser of its own on the picked one, ended with all it started", async () => {
  const text = "\\\\.\\DISPLAY2|1920|0|3840|2160|False\r\n\\\\.\\DISPLAY1|0|0|1920|1200|True\r\n\r\n";
  assert.deepEqual(parseScreens(text).map((s) => [s.id, s.x, s.w, s.main]), [["1", 0, 1920, true], ["2", 1920, 3840, false]]);
  const calls = [], child = { pid: 1, on(e, fn) { this[e] = fn; return this; }, kill() { calls.push("kill"); } };
  const m = createMonitors({ platform: "win32", exec: (c, a, o, done) => done(null, text), run: (cmd, args) => { calls.push([cmd, args]); return child; }, browser: () => "chrome", profile: "p" });
  assert.deepEqual((await m.list()).map((s) => s.name), ["This computer's screen (1920 × 1200)", "The second monitor (3840 × 2160)"]);
  let gone = 0;
  await m.open("2", { url: () => "http://127.0.0.1:1/one/k/", gone: () => { gone++; } });
  const [cmd, args] = calls[0];
  assert.equal(cmd, "chrome");
  for (const a of ["--app=http://127.0.0.1:1/one/k/", "--kiosk", "--window-position=1960,40", "--user-data-dir=p", "--autoplay-policy=no-user-gesture-required"]) assert.ok(args.includes(a), a);
  child.exit();
  assert.equal(gone, 1, "closed by the owner");
  await assert.rejects(m.open("7", { url: () => "" }), /not connected/);
});

test("no microphone picked and none a plugin brings: this computer's with F8, so it is never deaf", async () => {
  const own = { key: "kepler", list: async () => [{ id: "phone", name: "The phone", place: "phone", chosenOnly: true }, { id: "pc", name: "F8", place: "pc", chosenOnly: true, fallback: true }] };
  let ears = [own], picked = null;
  const { one, key } = setUp({ openMs: 5000, ears: () => ears, chosenMic: () => picked });
  await one.open();
  await soon();
  one.join(key(), () => {}, "a");
  for (const what of ["open", "shown"]) one.said(key(), { what, page: "a" });
  await one.microphones();
  assert.deepEqual([one.talk.here("pc"), one.talk.here("phone"), one.keyed()], [true, false, true]);
  assert.equal((await one.devices()).picked.mic, "kepler:pc", "and the card says so");
  ears = [{ key: "ears", list: async () => [{ id: "a", name: "Den", place: "room:a", ready: true }] }, own];
  await one.microphones();
  assert.deepEqual([one.talk.here("room:a"), one.talk.here("pc"), one.keyed()], [true, false, false], "an ear in the room is there for that");
  picked = "kepler:phone";
  assert.equal(one.talk.here("phone"), true);
  await one.close();
});

test("the talk: what was heard at its microphone stands on the screen, the voice comes out of it until it was heard, or the talk is cut off", async () => {
  let speaker = "screen", mic = null;
  const ears = () => [{ key: "ears", list: async () => [{ id: "a", name: "Den", place: "room:a", ready: false }, { id: "b", name: "Kitchen", place: "room:b", ready: true }] }, { key: "broken", list: async () => { throw new Error("no"); } }];
  const { one, key } = setUp({ openMs: 5000, ears, chosenMic: () => mic, speaker: () => speaker, chooseSound: (d) => { mic = d.mic ?? mic; speaker = d.speaker ?? speaker; } }), got = [];
  one.talk.heard("room:b", "nobody shows this");
  assert.deepEqual([one.talk.voice("room:b"), one.talk.aloud()], [null, false], "not open: every device speaks for itself");
  await one.open();
  await soon();
  one.join(key(), (m) => got.push(m), "a");
  for (const what of ["open", "shown"]) one.said(key(), { what, page: "a" });
  assert.equal(one.talk.aloud(), true, "a television is not turned down now");
  assert.deepEqual([one.talk.here("room:b"), one.talk.here("room:a"), one.talk.here(null)], [true, false, false], "none picked: the first that is there");
  one.talk.at("room:b", "listening");
  one.talk.heard("room:b", "what is up");
  one.talk.heard("room:a", "another room");
  assert.deepEqual(got, [{ type: "at", state: "listening" }, { type: "heard", text: "what is up" }]);
  got.length = 0;
  const v = one.talk.voice("room:b");
  v.play(Buffer.alloc(960), "Hello");
  let over = false;
  const heard = v.end().then(() => { over = true; });
  await soon();
  assert.deepEqual([got.map((m) => m.type), got[0].words, over], [["voice", "voiceEnd"], "Hello", false]);
  one.said(key(), { what: "played", turn: got[0].turn, page: "a" });
  await heard;
  const cut = one.talk.voice("room:b");
  cut.play(Buffer.alloc(960));
  cut.stop();
  await cut.end();
  assert.equal(got.at(-1).type, "hush");
  const last = one.talk.voice("room:b");
  last.play(Buffer.alloc(960));
  speaker = "mic";
  assert.equal(one.talk.voice("room:b"), null, "the device with the microphone speaks itself");
  mic = "ears:a";
  assert.deepEqual([one.talk.here("room:a"), one.talk.here("room:b")], [true, false], "the one picked");
  assert.deepEqual((await one.devices()).picked, { screen: "tv:1", mic: "ears:a", speaker: "mic" });
  await assert.rejects(one.pickDevices({ mic: "ears:nowhere" }), /microphone is not there/);
  await assert.rejects(one.pickDevices({ speaker: "loud" }), /No such speaker/);
  await one.pickDevices({ mic: "ears:b", speaker: "screen", screen: "tv:1" });
  assert.deepEqual([mic, speaker, one.view().state], ["ears:b", "screen", "on"], "picked while it is open");
  mic = "ears:gone";
  assert.equal(one.micOptions().at(-1).name, "The chosen microphone (not there right now)");
  await one.close();
  assert.deepEqual([await last.end(), last.gone()], [false, true], "it went away with the rest of the answer");
});
