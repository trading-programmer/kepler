// A page whose connection breaks while a session speaks (assistant/orbitChannel.js, media/host-client.js): what went into the
// dead stream comes again, once, and a request for speech that did not get through is made again. The rest of what a page
// shows it catches up on by itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import express from "express";
import createOrbitRouter from "../../api/orbit.js";
import { createChannels } from "../../assistant/orbitChannel.js";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function channel() {
  const handled = [];
  let send = null;
  const channels = createChannels({ createHost: ({ send: s }) => { send = s; return { visible() {}, dispose() {}, handle: async (m) => { handled.push(m); } }; } });
  const sink = () => { const got = []; return { got, last: () => got.findLast((g) => g.id)?.id ?? null, send: (event, m, id) => got.push({ event, ...m, id }), end() {} }; };
  return { channels, handled, sink, say: (audio, more = {}) => send({ type: "talk", data: { id: "a", audio, ...more } }), send: (m) => send(m) };
}
const heard = (s) => s.got.filter((g) => g.type === "talk").map((g) => g.data.audio ?? "end");

test("speech sent into a dead stream comes again when the page is back, and only what it did not get", () => {
  const { channels, sink, say, send } = channel(), dead = sink(), back = sink();
  channels.attach("client-1", "session", dead);
  say("one");
  const seen = dead.last(); // here the network went; the server has not noticed
  say("two");
  send({ type: "item", data: {} });
  say(null, { end: true });
  channels.attach("client-1", "session", back, { since: seen });
  assert.deepEqual(heard(back), ["two", "end"]);
  assert.equal(back.got.filter((g) => g.type === "item").length, 0, "items it asks for itself");
});

test("what waited while nobody was connected comes once; asked for the next, the last item's speech is let go", () => {
  const { channels, sink, say } = channel(), a = sink(), b = sink(), c = sink();
  channels.attach("client-1", "session", a);
  say("one");
  channels.detach("client-1", a);
  say("two");
  channels.attach("client-1", "session", b, { since: a.last() });
  assert.deepEqual(heard(b), ["two"]);
  channels.post("client-1", [{ type: "talk", id: "b", ask: 2 }]);
  channels.attach("client-1", "session", c, { since: null });
  assert.deepEqual(heard(c), []);
});

test("the same request made twice is answered once", () => {
  const { channels, handled, sink } = channel();
  channels.attach("client-1", "session", sink());
  for (const ask of [1, 1, 2]) channels.post("client-1", [{ type: "talk", id: "a", ask }]);
  channels.post("client-1", [{ type: "talk", id: "a" }, { type: "talk", id: "a" }]);
  assert.deepEqual(handled.map((m) => m.ask), [1, 2, undefined, undefined]);
});

test("the page asks again for speech whose request was lost, but sends no message of the owner's twice", async () => {
  const posts = [], sources = [];
  let fails = true;
  const window = { addEventListener() {}, postMessage() {}, parent: null };
  const document = { currentScript: { dataset: { page: "session", transport: "browser" } }, hidden: false, addEventListener() {}, querySelector: () => null, documentElement: { dataset: {} }, head: { append() {} }, createElement: () => ({ style: {} }) };
  vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/host-client.js", import.meta.url), "utf8"), {
    window, document, URLSearchParams, URL, Uint8Array, Int16Array, Array, JSON, Blob, atob, Date, Math, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 10)), setInterval: () => 0, clearTimeout, crypto, console, screen: { width: 400, height: 800 },
    location: { search: "", origin: "http://127.0.0.1", href: "http://127.0.0.1/session", reload() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    EventSource: class { constructor() { this.on = {}; sources.push(this); } addEventListener(t, f) { this.on[t] = f; } },
    fetch: async (url, o) => { if (o?.method === "POST") posts.push(...JSON.parse(o.body).messages.filter((m) => !m.type.startsWith("host:"))); if (fails) throw new TypeError("Failed to fetch"); return { ok: true, status: 200, json: async () => ({}) }; },
  });
  sources[0].on.hello({ data: '{"fresh":true}' });
  await tick(30);
  window.acquireVsCodeApi().postMessage({ type: "send", text: "hello" });
  await tick(30);
  window.acquireVsCodeApi().postMessage({ type: "talk", id: "a", after: null });
  await tick(5);
  fails = false;
  await tick(60);
  assert.deepEqual(posts.filter((m) => m.type === "send").length, 1);
  const talks = posts.filter((m) => m.type === "talk");
  assert.ok(talks.length >= 2, "asked again");
  assert.equal(new Set(talks.map((m) => m.ask)).size, 1, "as the same request");
  const n = posts.length;
  await tick(40);
  assert.equal(posts.length, n, "once it got through, that is it");
});

test("a dictation that breaks off keeps the words that stand there", () => {
  const src = fs.readFileSync(new URL("../../vscode-extension/media/session.js", import.meta.url), "utf8");
  const part = src.slice(src.indexOf('let dictation = "idle"'), src.indexOf('mic.addEventListener("click"'));
  const msg = { value: "Dear Alex, ", selectionStart: 11, selectionEnd: 11, classList: { add() {}, remove() {} }, focus() {} }, errors = [];
  const { dictate, dictated } = vm.runInNewContext(`${part}; ({ dictate, dictated })`, { msg, mic: {}, $: () => ({}), post() {}, drawGhost() {}, showError: (e) => errors.push(e), setInterval: () => 0, clearInterval() {}, Date, Math, String });
  dictate("start");
  dictated({ state: "recording" });
  dictated({ state: "live", text: "the build is green" });
  dictated({ state: "idle", error: "Failed to fetch" });
  assert.equal(msg.value, "Dear Alex, the build is green");
  assert.equal(msg.readOnly, false);
  assert.deepEqual(errors, ["Failed to fetch"]);
  dictate("start");
  dictated({ state: "live", text: "thrown away" });
  dictate("cancel");
  assert.equal(msg.value, "Dear Alex, the build is green");
});

test("over the wire: an EventSource that comes back names the last number it got (Last-Event-ID)", async (t) => {
  const app = express();
  app.use(express.json());
  app.post("/api/sessions/k1/talk", (req, res) => { res.end('{"text":"One.","audio":"MQ=="}\n{"text":"Two.","audio":"Mg=="}\n'); });
  app.get("/api/sessions/k1/stream", (req, res) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); res.write(": open\n\n"); });
  app.use("/api", (req, res, next) => (req.path.startsWith("/orbit/") ? orbit(req, res, next) : res.json({ sessions: [{ key: "k1", status: "idle" }] })));
  const server = app.listen(0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`, orbit = createOrbitRouter({ base, active: () => false });
  const open = async (last) => {
    const res = await fetch(`${base}/api/orbit/channel?client=client-12345&page=session`, { headers: last === undefined ? {} : { "Last-Event-ID": last } });
    let text = "";
    (async () => { for await (const c of res.body) text += Buffer.from(c); })().catch(() => {});
    return { said: () => [...text.matchAll(/(?:id: (\d+)\n)?event: m\ndata: (.*)\n\n/g)].map((m) => [m[1], JSON.parse(m[2])]).filter(([, m]) => m.type === "talk").map(([n, m]) => [n, m.data.audio ?? "end"]) };
  };
  const first = await open();
  await fetch(`${base}/api/orbit/channel/client-12345`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ type: "host:bind", meta: { key: "k1" } }, { type: "ready" }, { type: "talk", id: "a", ask: 1 }] }) });
  for (let i = 0; i < 100 && first.said().length < 3; i++) await tick(20);
  assert.deepEqual(first.said(), [["1", "MQ=="], ["2", "Mg=="], ["3", "end"]]);
  const back = await open("1");
  await tick(50);
  assert.deepEqual(back.said(), [["2", "Mg=="], ["3", "end"]]);
});
