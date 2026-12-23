// Two Keplers in one process, each with a server and a store of its own, over real sockets.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import Database from "better-sqlite3";
import { WebSocket } from "ws";
import { KEPLERS_TABLE } from "../../core/db/schema.js";
import { keplerStore } from "../../core/db/keplers.js";
import { addressOf, createKeplers, PATH, takeUpgrades } from "../../assistant/keplers/net.js";
import { pairHalf, sealed, sha256 } from "../../assistant/keplers/crypt.js";

const quiet = { info() {}, warn() {}, error() {} };
const until = async (what, fn, ms = 4000) => { const end = Date.now() + ms; while (!fn()) { if (Date.now() > end) assert.fail(`never: ${what}`); await new Promise((r) => setTimeout(r, 10)); } };

async function kepler(t, name, serve = {}, { found = [], port = 0, log = quiet, retryMs = 20, open = true, about = () => ({ name, repos: [`${name}-repo`] }) } = {}) {
  const db = new Database(":memory:");
  db.exec(KEPLERS_TABLE);
  const store = keplerStore(db), server = http.createServer();
  let net;
  const sockets = new Set();
  server.on("connection", (s) => { sockets.add(s); s.on("close", () => sockets.delete(s)); });
  server.on("upgrade", takeUpgrades(() => net));
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  net = createKeplers({ id: crypto.randomUUID(), port: server.address().port, name: () => name, about, store, serve, log, retryMs, finder: { answerSearches: () => ({ close() {} }), search: async () => found } });
  net.start();
  if (open) net.openForPairing();
  const close = () => { net.stop(); for (const s of sockets) s.destroy(); return new Promise((r) => server.close(r)); };
  t.after(close);
  return { net, store, close, sockets, id: net.me().id, port: server.address().port, address: `127.0.0.1:${server.address().port}` };
}
async function paired(t, serveA, serveB) {
  const a = await kepler(t, "Home", serveA), b = await kepler(t, "Work", serveB);
  await pairUp(a, b);
  return { a, b };
}
async function pairUp(a, b) {
  await a.net.pair(b.address);
  await until("the other side sees it", () => b.net.pairing());
  a.net.confirm();
  b.net.confirm();
  await until("connected", () => a.net.connected(b.id) && b.net.connected(a.id));
}

test("a pairing shows the same number on both sides and needs both to say yes", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work");
  await a.net.pair(b.address);
  await until("the other side sees it", () => b.net.pairing());
  assert.match(a.net.pairing().code, /^\d{6}$/);
  assert.equal(a.net.pairing().code, b.net.pairing().code);
  assert.deepEqual([a.net.pairing().name, b.net.pairing().name, b.net.pairing().incoming], ["Work", "Home", true]);
  a.net.confirm();
  await until("its yes arrived", () => b.net.pairing().theirs);
  assert.equal(a.store.all().length + b.store.all().length, 0, "one yes is not enough");
  b.net.confirm();
  await until("connected", () => a.net.connected(b.id) && b.net.connected(a.id));
  await until("each knows the other", () => a.net.all()[0].about && b.net.all()[0].about);
  assert.deepEqual(a.net.all()[0].about.repos, ["Work-repo"]);
  assert.deepEqual(a.net.all()[0].about.may, { voice: true, ask: true, tell: true, act: false });
  assert.equal(a.net.all()[0].key, undefined, "the key is not shown");
  assert.equal(b.store.get(a.id).address, null, "who was asked does not dial");
  assert.deepEqual(a.store.get(b.id).key, b.store.get(a.id).key);
});

test("refused on one side, nothing is kept on either", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work");
  await a.net.pair(b.address);
  await until("there", () => b.net.pairing());
  a.net.confirm();
  b.net.cancel();
  await until("told", () => a.net.pairing().over);
  assert.equal(a.net.pairing().over, "the other side said no");
  assert.equal(a.net.pairing().code, null);
  assert.equal(a.store.all().length + b.store.all().length, 0);
  await a.net.pair(b.address); // and it can be tried again
});

test("a second one asking to pair meanwhile is turned away", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work"), c = await kepler(t, "Third");
  await a.net.pair(b.address);
  await until("there", () => b.net.pairing());
  await assert.rejects(c.net.pair(b.address), /another pairing is or was just under way/);
  assert.equal(b.net.pairing().name, "Home");
});

test("asks both ways, in parts, with what went wrong, and stops when nobody listens any more", async (t) => {
  let stopped = false;
  const { a, b } = await paired(t, { tell: async (i, { from }) => `${from.name} told ${i.text}` }, {
    ask: async (i) => { if (i.text === "bad") throw new Error("no such thing"); return { text: i.text.toUpperCase() }; },
    voice: async (i, { signal, part }) => { for (let n = 0; n < 3; n++) part(n); if (i.on) await new Promise((r) => signal.addEventListener("abort", r)); stopped = signal.aborted; },
  });
  assert.deepEqual(await a.net.call(b.id, "ask", { text: "hi" }), { text: "HI" });
  assert.equal(await b.net.call(a.id, "tell", { text: "hello" }), "Work told hello");
  await assert.rejects(a.net.call(b.id, "ask", { text: "bad" }), /no such thing/);
  assert.deepEqual(await Array.fromAsync(a.net.stream(b.id, "voice", {})), [0, 1, 2]);
  assert.equal(stopped, false);
  for await (const n of a.net.stream(b.id, "voice", { on: true })) if (n === 1) break;
  await until("the other side stopped", () => stopped);
  await assert.rejects(a.net.call(b.id, "voice", { on: true }, { firstMs: 1000, nextMs: 30 }), /no answer within/);
});

test("what the other may not do is refused there, and allowed from the moment its owner says so", async (t) => {
  const { a, b } = await paired(t, {}, { act: async () => "done", ask: async () => "yes" });
  await assert.rejects(a.net.call(b.id, "act", {}), /Work does not allow that.*Other Keplers/);
  b.net.setMay(a.id, { act: true, ask: false });
  assert.equal(await a.net.call(b.id, "act", {}), "done");
  await assert.rejects(a.net.call(b.id, "ask", {}), /does not allow/);
  await until("said to the other", () => a.net.all()[0].about.may.act === true);
  await assert.rejects(a.net.call(b.id, "constructor", {}), /does not know "constructor"/);
});

test("without the pair's key nobody gets in, whatever id they show", async (t) => {
  const { a, b } = await paired(t, {}, { ask: async () => "secret" });
  a.net.stop();
  await until("gone", () => !b.net.connected(a.id));
  const ws = new WebSocket(`ws://${b.address}${PATH}`), got = [];
  ws.on("error", () => {});
  ws.on("message", (m, binary) => { got.push(binary ? "sealed" : JSON.parse(m).t); if (got.length === 1) ws.send(crypto.randomBytes(80)); });
  ws.on("open", () => ws.send(JSON.stringify({ t: "hello", v: 1, id: a.id, nonce: "x" })));
  await new Promise((r) => ws.on("close", r));
  assert.deepEqual(got.filter((x) => x !== "sealed"), ["hello"]);
  assert.equal(b.net.connected(a.id), false);
});

test("nothing of what is said can be read on the way", async (t) => {
  const { a, b } = await paired(t, {}, { ask: async () => ({ text: "the answer is swordfish" }) });
  const seen = [], write = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d, ...r) { seen.push(Buffer.from(d).toString("latin1")); return write.call(this, d, ...r); };
  t.after(() => { WebSocket.prototype.send = write; });
  assert.equal((await a.net.call(b.id, "ask", { text: "what is swordfish" })).text, "the answer is swordfish");
  assert.ok(seen.length >= 2);
  assert.ok(!seen.some((s) => s.includes("swordfish")));
});

test("the other one away: said at once, what waits fails, and it is there again when it comes back — at another address too", async (t) => {
  const found = [], a = await kepler(t, "Home", {}, { found }), b = await kepler(t, "Work", { ask: () => new Promise(() => {}) });
  await pairUp(a, b);
  const waits = assert.rejects(a.net.call(b.id, "ask", { text: "x" }), /closed|gone|line/);
  await b.close();
  await waits;
  await assert.rejects(a.net.call(b.id, "ask", {}), /Work is not connected right now/);
  await until("why", () => a.net.all()[0].why === "nothing answers at its address");
  // The same Kepler, its store kept, on another port.
  const server = http.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const again = createKeplers({ id: b.id, port: server.address().port, name: () => "Work", about: () => ({ name: "Work" }), store: b.store, serve: { ask: async () => "back" }, log: quiet, finder: { answerSearches: () => ({ close() {} }), search: async () => [] } });
  server.on("upgrade", (...x) => again.upgrade(...x));
  t.after(() => { again.stop(); server.close(); });
  found.push({ id: b.id, name: "Work", address: `127.0.0.1:${server.address().port}` });
  await until("connected again", () => a.net.connected(b.id));
  assert.equal(await a.net.call(b.id, "ask", {}), "back");
});

test("the other one off for long: it is tried on and on, and the log has one line for it and one when it is back", async (t) => {
  const lines = [], log = { info: (l) => lines.push(l), warn: (l) => lines.push(l), error: (l) => lines.push(l) };
  const a = await kepler(t, "Home", {}, { log, retryMs: 0.01 }), b = await kepler(t, "Work");
  await pairUp(a, b);
  lines.length = 0;
  await b.close();
  let tries = 0;
  const net = await import("node:net"), real = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...x) { tries++; return real.apply(this, x); };
  t.after(() => { net.Socket.prototype.connect = real; });
  await until("many tries", () => tries > 12, 8000);
  assert.deepEqual(lines, ["[keplers] Work is gone: the line closed"]);
  const back = http.createServer().listen(b.port, "127.0.0.1"), again = createKeplers({ id: b.id, port: b.port, name: () => "Work", about: () => ({ name: "Work" }), store: b.store, serve: {}, log: quiet, finder: { answerSearches: () => ({ close() {} }), search: async () => [] } });
  back.on("upgrade", (...x) => again.upgrade(...x));
  t.after(() => { again.stop(); back.close(); });
  await until("back", () => a.net.connected(b.id), 8000);
  assert.deepEqual(lines.slice(1), ["[keplers] Work is connected"]);
});

test("unpaired on one side, the other forgets it too; unpaired while away, it learns why it gets no line", async (t) => {
  const { a, b } = await paired(t, {}, {});
  b.net.unpair(a.id);
  await until("both forgot", () => !a.store.all().length && !b.store.all().length);
  const two = await paired(t, {}, {});
  two.b.store.remove(two.a.id);
  two.a.net.stop();
  two.a.net.start();
  await until("why", () => /does not know this Kepler any more/.test(two.a.net.all()[0].why ?? ""));
});

// A client that is no Kepler: its messages as they come, "closed" at the end.
async function raw(to, headers) {
  const ws = new WebSocket(`ws://${to.address}${PATH}`, { headers }), got = [];
  ws.on("error", () => {});
  ws.on("message", (m, binary) => got.push(binary ? "sealed" : JSON.parse(m)));
  ws.on("close", () => got.push("closed"));
  await new Promise((r) => ws.on("open", r));
  return { ws, got, say: (m) => ws.send(JSON.stringify(m)), next: async (n = 1) => { await until("an answer", () => got.length >= n); return got[n - 1]; } };
}
// As one who asks to be paired under another's id: its half of the pairing up to the number.
async function askAs(to, id, name = "Home") {
  const half = pairHalf(), r = await raw(to);
  r.say({ t: "pair", v: 1, id, name, commit: sha256(half.pub) });
  const m = await r.next();
  return { ...r, m, half, ...(m.t === "pair" && half.agree(m.pub, { id, pub: half.pub }, { id: to.id, pub: m.pub })) };
}

test("a pairing is taken only while the owner has the settings open", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work", {}, { open: false });
  await assert.rejects(a.net.pair(b.address), /only while its settings are open/);
  b.net.openForPairing();
  await a.net.pair(b.address);
});

test("nobody can try numbers unseen: one asks at a time, and each that breaks off makes the next wait longer", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work");
  const one = await askAs(b, a.id);
  assert.match(one.code, /^\d{6}$/, "who asks knows the number first");
  assert.deepEqual((await askAs(b, a.id)).m, { t: "no", why: "busy" });
  one.ws.terminate();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual((await askAs(b, a.id)).m, { t: "no", why: "busy" }, "a second must pass first");
  assert.equal(b.net.pairing(), null);
  await new Promise((r) => setTimeout(r, 1000));
  const two = await askAs(b, a.id);
  assert.equal(two.m.t, "pair");
  two.say({ t: "key", v: 1, pub: "not what it said" });
  await new Promise((r) => setTimeout(r, 1200));
  assert.equal((await askAs(b, a.id)).m.why, "busy", "now it is two seconds");
  await b.net.pair(a.address); // the owner's own is not held up
});

test("whatever a stranger sends, this Kepler goes on", async (t) => {
  const errors = [], log = { info() {}, warn() {}, error: (l) => errors.push(l) };
  const { a, b } = await (async () => { const a = await kepler(t, "Home", {}, { log }), b = await kepler(t, "Work", { ask: async () => "yes" }, { log }); await pairUp(a, b); return { a, b }; })();
  const odd = { toString: 0, valueOf: 0 }, id = "stranger-1";
  for (const m of [null, 7, [], { t: "no" }, { v: 1 }, { t: "hello", v: 1, id: odd }, { t: "hello", v: 1, id: a.id, nonce: odd }, { t: odd, v: 1, id }, { t: "pair", v: 1, id: "constructor", name: odd, commit: odd }, { t: "hello", v: 1, id: a.id, nonce: "x".repeat(5000) }]) (await raw(b)).say(m);
  const p = await raw(b);
  await new Promise((r) => setTimeout(r, 100));
  p.ws.send(Buffer.alloc(300 * 1024));
  await p.next();
  assert.deepEqual(p.got, ["closed"]);
  // A server that answers our own pairing with nonsense.
  const bad = http.createServer(), { WebSocketServer } = await import("ws"), wss = new WebSocketServer({ server: bad });
  await new Promise((r) => bad.listen(0, "127.0.0.1", r));
  t.after(() => { wss.close(); bad.close(); bad.closeAllConnections(); });
  for (const m of [{ t: "no", why: odd }, { t: "no", why: "constructor" }, { t: "pair", v: 1, id, name: odd, pub: "abc" }, { t: "pair", v: 1, id: odd, pub: odd }]) {
    wss.removeAllListeners("connection");
    wss.on("connection", (ws) => ws.on("message", () => ws.send(JSON.stringify(m))));
    await assert.rejects(a.net.pair(`127.0.0.1:${bad.address().port}`), Error);
  }
  assert.equal(await a.net.call(b.id, "ask", {}), "yes");
  assert.deepEqual(errors, []);
});

test("a yes that is none ends the pairing", async (t) => {
  const b = await kepler(t, "Work"), x = await askAs(b, "stranger-1");
  x.say({ t: "key", v: 1, pub: x.half.pub });
  await until("the number shows", () => b.net.pairing());
  assert.equal(b.net.pairing().code, x.code);
  x.say({ t: "yes", mac: { toString: 0, valueOf: 0 } });
  await until("over", () => b.net.pairing().over);
  assert.equal(b.net.pairing().over, "the other side did not prove itself");
});

test("a request for a line that is reset, or for none of ours, leaves nothing open", async (t) => {
  const { connect } = await import("node:net");
  const a = await kepler(t, "Home");
  for (const path of ["/x", PATH]) {
    for (let i = 0; i < 40; i++) {
      const s = connect(a.port, "127.0.0.1");
      s.on("error", () => {});
      await new Promise((r) => s.on("connect", () => s.write(`GET ${path} HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`, r)));
      if (i % 2) await new Promise((r) => setTimeout(r, 1));
      s.resetAndDestroy();
    }
  }
  const held = connect({ port: a.port, host: "127.0.0.1", allowHalfOpen: true });
  held.on("error", () => {});
  held.resume();
  held.write("GET /x HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  await new Promise((r) => held.on("end", r));
  await until("closed on our side", () => a.sockets.size === 0);
  held.destroy();
});

test("a false answer to a search is only tried beside the owner's address, and nothing of it is kept", async (t) => {
  const found = [], a = await kepler(t, "Home", {}, { found }), b = await kepler(t, "Work");
  await pairUp(a, b);
  found.push({ id: b.id, name: "Work", address: "127.0.0.1:1" });
  await b.close();
  await until("tried there", () => a.net.all()[0].why);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(a.store.get(b.id).address, b.address);
  const back = http.createServer(), again = createKeplers({ id: b.id, port: b.port, name: () => "Work", about: () => ({ name: "Work" }), store: b.store, serve: {}, log: quiet, finder: { answerSearches: () => ({ close() {} }), search: async () => [] } });
  back.on("upgrade", takeUpgrades(() => again));
  await new Promise((r) => back.listen(b.port, "127.0.0.1", r));
  t.after(() => { again.stop(); back.close(); });
  await until("connected at the owner's address again", () => a.net.connected(b.id));
});

test("someone in its name without its key does not put off the next try, nor say why it is away", async (t) => {
  const a = await kepler(t, "Home", {}, { retryMs: 400 }), b = await kepler(t, "Work");
  await pairUp(a, b);
  await b.close();
  await until("gone", () => !a.net.connected(b.id));
  const back = http.createServer(), again = createKeplers({ id: b.id, port: b.port, name: () => "Work", about: () => ({ name: "Work" }), store: b.store, serve: {}, log: quiet, finder: { answerSearches: () => ({ close() {} }), search: async () => [] } });
  back.on("upgrade", takeUpgrades(() => again));
  await new Promise((r) => back.listen(b.port, "127.0.0.1", r));
  t.after(() => { again.stop(); back.close(); });
  const end = Date.now() + 1500;
  while (!a.net.connected(b.id) && Date.now() < end) {
    const x = await raw(a);
    x.say({ t: "hello", v: 1, id: b.id, nonce: "x" });
    await x.next();
    x.ws.send(Buffer.alloc(40));
    await until("turned away", () => x.got.includes("closed"));
    assert.doesNotMatch(a.net.all()[0].why ?? "", /key/);
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.ok(a.net.connected(b.id));
});

test("unpaired while a line is being opened: it is not opened", async (t) => {
  const a = await kepler(t, "Home"), b = await kepler(t, "Work");
  await pairUp(a, b);
  a.net.stop();
  a.net.start();
  a.net.unpair(b.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(a.net.connected(b.id), false);
});

// A paired one that does what no Kepler does: its line by hand.
async function byHand(t, b, id, key) {
  const x = await raw(b), mine = "bm9uY2U=";
  x.say({ t: "hello", v: 1, id, nonce: mine });
  const { nonce } = await x.next(), out = sealed(key, { dialer: id, nonces: [mine, nonce] }, id), into = sealed(key, { dialer: id, nonces: [mine, nonce] }, b.id), heard = [];
  x.ws.removeAllListeners("message");
  x.ws.on("message", (m) => heard.push(JSON.parse(into.open(m))));
  t.after(() => x.ws.terminate());
  return { ...x, heard, send: (m) => x.ws.send(out.seal(typeof m === "string" ? m : JSON.stringify(m))) };
}
test("a paired one is held to its limits: what it says of itself is cut to what is known, one number is one request", async (t) => {
  let running = 0;
  const { a, b } = await paired(t, {}, { ask: () => { running++; return new Promise(() => {}); } });
  a.net.stop();
  await until("gone", () => !b.net.connected(a.id));
  const key = b.store.get(a.id).key, x = await byHand(t, b, a.id, key);
  x.send({ t: "about", about: { name: "Home", about: "a".repeat(5000), repos: "x", plugins: [{}, "mail", 3], voices: [{ id: "tony", label: "Tony<b>" }, { id: {} }, null], speaks: "yes", more: "?", may: { act: "yes", ask: true } } });
  await until("kept", () => b.net.all()[0].about?.plugins?.length);
  assert.deepEqual(b.net.all()[0].about, { name: "Home", about: "a".repeat(500), version: null, repos: [], plugins: ["mail"], speaks: false, pieces: false, voices: [{ id: "tony", label: "Tony b", language: null }], may: { voice: false, ask: true, tell: false, act: false } });
  for (let i = 0; i < 30; i++) x.send({ t: "ask", id: 1, does: "ask", input: {} });
  await until("the line is ended", () => x.got.includes("closed"));
  assert.equal(running, 1);
  const y = await byHand(t, b, a.id, key);
  y.send("null");
  await until("ended too", () => y.got.includes("closed"));
});

test("two lines with the same nonces, made by somebody in between, still have keys of their own", () => {
  const key = crypto.randomBytes(32), nonces = ["x", "y"], text = "the same words";
  assert.notDeepEqual(sealed(key, { dialer: "a", nonces }, "a").seal(text), sealed(key, { dialer: "b", nonces }, "a").seal(text));
});

test("addresses as people write them", () => {
  assert.equal(addressOf(" 192.168.1.20 "), "192.168.1.20:8081");
  assert.equal(addressOf("my-laptop:9000"), "my-laptop:9000");
  assert.equal(addressOf("http://my-laptop:8081/orbit"), "my-laptop:8081");
  for (const bad of ["", "  ", "https://x", "a b"]) assert.throws(() => addressOf(bad), /address/);
});
