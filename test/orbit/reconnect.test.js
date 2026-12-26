// A page whose connection breaks while a session speaks (assistant/orbitChannel.js, media/host-client.js): what went into the
// dead stream comes again, once, and what the page sent that did not get through goes out again. The rest of what a page
// shows it asks for itself, once it hears how far the session is.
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
  channels.post("client-1", [{ type: "talk", id: "b" }]);
  channels.attach("client-1", "session", c, { since: null });
  assert.deepEqual(heard(c), []);
});

test("a batch that comes twice, or late, is taken once; a page loaded anew counts from the start", () => {
  const { channels, handled, sink } = channel();
  channels.attach("client-1", "session", sink());
  for (const [load, batch] of [["a", 1], ["a", 1], ["a", 2], ["a", 1], ["b", 1], ["b", 1]]) assert.equal(channels.post("client-1", [{ type: "talk", id: load + batch }], { load, batch }), true);
  channels.post("client-1", [{ type: "talk", id: "c" }, { type: "talk", id: "c" }]); // a client that numbers nothing
  assert.deepEqual(handled.map((m) => m.id), ["a1", "a2", "b1", "c", "c"]);
});

// The page's client against a real channel; net: "ok", "lost" (a request does not get there), "deaf" (its answer does not
// come back).
async function pageOn(net) {
  const { channels, handled, sink } = channel(), told = [], sources = [];
  let requests = 0;
  const window = { addEventListener() {}, postMessage: (m) => told.push(m), parent: null };
  const document = { currentScript: { dataset: { page: "session", transport: "browser" } }, hidden: false, addEventListener() {}, querySelector: () => null, documentElement: { dataset: {} }, head: { append() {} }, createElement: () => ({ style: {} }) };
  vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/host-client.js", import.meta.url), "utf8"), {
    window, document, URLSearchParams, URL, Uint8Array, Int16Array, Array, JSON, Blob, atob, Date, Math, setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 10)), setInterval: () => 0, clearTimeout, crypto, console, screen: { width: 400, height: 800 },
    location: { search: "", origin: "http://127.0.0.1", href: "http://127.0.0.1/session", reload() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    EventSource: class { constructor(url) { this.url = url; this.on = {}; sources.push(this); } addEventListener(t, f) { this.on[t] = f; } },
    fetch: async (url, o) => {
      requests++;
      if (net.is === "lost") throw new TypeError("Failed to fetch");
      const { messages, ...batch } = JSON.parse(o.body), known = channels.post(new URL(url, "http://127.0.0.1").pathname.split("/").at(-1), messages, batch);
      if (net.is === "deaf") throw new TypeError("Failed to fetch");
      return { ok: known, status: known ? 200 : 410, json: async () => ({}) };
    },
  });
  channels.attach(new URL(sources[0].url, "http://127.0.0.1").searchParams.get("client"), "session", sink());
  sources[0].on.hello({ data: '{"fresh":true}' });
  await tick(30);
  return { post: window.acquireVsCodeApi().postMessage, handled: () => handled.filter((m) => m.type !== "host:bind").map((m) => m.text ?? m.type), told, requests: () => requests };
}

test("what the owner sends while the network changes gets there, once and in its order", async () => {
  for (const broken of ["lost", "deaf"]) {
    const net = { is: "ok" }, page = await pageOn(net);
    net.is = broken;
    page.post({ type: "send", text: "hello" });
    await tick(30);
    page.post({ type: "talk", id: "a", after: null });
    page.post({ type: "send", text: "and one more" });
    await tick(5);
    net.is = "ok";
    await tick(60);
    assert.deepEqual(page.handled(), ["hello", "talk", "and one more"], broken);
    const n = page.requests();
    await tick(40);
    assert.equal(page.requests(), n, "once it got through, that is it");
  }
});

test("what never gets through is given up and said, and does not hold up the rest", async () => {
  const net = { is: "ok" }, page = await pageOn(net);
  net.is = "lost";
  page.post({ type: "send", text: "hello" });
  for (let i = 0; i < 300 && !page.told.some((m) => m.type === "error"); i++) await tick(10);
  assert.match(page.told.find((m) => m.type === "error").error, /did not get through/);
  net.is = "ok";
  page.post({ type: "send", text: "again" });
  await tick(40);
  assert.deepEqual(page.handled(), ["again"]);
});

test("a chat that hears it is current asks for what went into the dead stream, and is live again", () => {
  const src = fs.readFileSync(new URL("../../vscode-extension/media/session.js", import.meta.url), "utf8");
  const part = src.slice(src.indexOf('case "current":'), src.indexOf('case "gone":', src.indexOf('case "current":')));
  const hears = (rev, m) => {
    const did = [], s = { rev, offline: true, lacks: () => did.push("asks"), syncEnd: () => did.push("bar ends"), drawMeta() {}, m };
    vm.runInNewContext(`switch ("current") { ${part} }`, s);
    return [did, s.offline];
  };
  assert.deepEqual(hears(7, { rev: 7 }), [["bar ends"], false]);
  assert.deepEqual(hears(5, { rev: 7 }), [["asks"], false], "an answer it never got");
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
  await fetch(`${base}/api/orbit/channel/client-12345`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ type: "host:bind", meta: { key: "k1" } }, { type: "ready" }, { type: "talk", id: "a" }] }) });
  for (let i = 0; i < 100 && first.said().length < 3; i++) await tick(20);
  assert.deepEqual(first.said(), [["1", "MQ=="], ["2", "Mg=="], ["3", "end"]]);
  const back = await open("1");
  await tick(50);
  assert.deepEqual(back.said(), [["2", "Mg=="], ["3", "end"]]);
});
