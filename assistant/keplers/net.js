// One Kepler among others: it can be found in its network (find.js), is paired once — both owners' pages show the same
// number, each side says yes — and from then on keeps a line open to each one paired (line.js). Who reached the other when
// they were paired dials from then on: a work laptop no one can reach from outside reaches the one at home. What the other may have
// done here is decided here, on every single asking.
import { WebSocket, WebSocketServer } from "ws";
import { RIGHTS } from "../../core/db/keplers.js";
import { createLine } from "./line.js";
import { nonce, pairHalf, sameText, sha256, yesOf } from "./crypt.js";
import { answerSearches, cleanName, oneLine, search } from "./find.js";

export const PATH = "/api/keplers/line";
const V = 1, MAX_MESSAGE = 16 * 1024 * 1024;
const HELLO_MS = 8_000, PAIR_MS = 5 * 60_000, FIRST_RETRY_MS = 2_000, MAX_RETRY_MS = 60_000, ABOUT_MS = 60_000;
// What the other one asks for and the right it takes: its sessions work here, so talking to them is a task. Its answer to
// one of ours needs none: only what was asked is taken (sessions.js).
const NEEDS = { voice: "voice", ask: "ask", tell: "tell", act: "act", sessions: "act", session: "act", parcel: "act", spoken: "act", restart: "act", sessionAsk: "act", sessionTell: "act", sessionTalk: "act", sessionWatch: "act", sessionGlance: "act", sessionAllow: "act", sessionShow: "act", sessionAnswer: null };
const LOOK_EVERY = 3; // tries: in between nobody else in the network is bothered
const MAX_FIRST = 4096, MAX_UNPROVEN = 256 * 1024, MAX_STRANGERS = 40; // bytes and lines, for who has not shown yet who it is
const OPEN_MS = 2 * 60_000, MAX_REST_MS = 60_000;

// "host", "host:port", "http://host:port/orbit" → host:port
export function addressOf(text, port = 8081) {
  const s = String(text ?? "").trim();
  let url;
  try { url = new URL(/^[a-z]+:\/\//i.test(s) ? s : `http://${s}`); } catch { throw new Error(`"${s}" is not an address: write it like 192.168.1.20 or my-laptop:8081`); }
  if (!s || url.protocol !== "http:" || !url.hostname) throw new Error("an address looks like 192.168.1.20 or my-laptop:8081");
  return `${url.hostname}:${url.port || port}`;
}

// What another one says of itself, as this one keeps it: it goes into prompts and settings, so only what is known, and short.
function aboutOf(a) {
  const list = (xs, of) => (Array.isArray(xs) ? xs.slice(0, 100).map(of).filter(Boolean) : []);
  return {
    name: cleanName(a.name), about: oneLine(a.about, 500) || null, version: oneLine(a.version, 20) || null,
    repos: list(a.repos, (r) => oneLine(r, 80)), plugins: list(a.plugins, (p) => oneLine(p, 60)),
    speaks: a.speaks === true, pieces: a.pieces === true,
    voices: list(a.voices, (v) => typeof v?.id === "string" && v.id.length <= 80 && { id: v.id, label: oneLine(v.label, 60) || oneLine(v.id, 60), language: oneLine(v.language, 12) || null }),
    may: Object.fromEntries(Object.keys(RIGHTS).map((r) => [r, a.may?.[r] === true])),
  };
}

// The server's upgrades (app.js): a line from another Kepler — net(): the ones here, null while that is off —, else none.
export const takeUpgrades = (net) => (req, socket, head) => {
  socket.on("error", () => {}); // the server no longer listens for it, and a reset line would end the process
  if (net() && req.url === PATH && !req.headers.origin) net().upgrade(req, socket, head);
  else socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n", () => socket.destroy());
};

// id: this Kepler's own; port: where it listens; name(), about(): what it says of itself; serve: one for each of
// NEEDS, (input, { signal, part, from }) → its answer; floor: who speaks (assistant/floor.js); finder, retryMs: a test's own.
export function createKeplers({ id, port, name, about, store, serve, floor = null, log = console, finder = { answerSearches, search }, retryMs = FIRST_RETRY_MS }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE, perMessageDeflate: false });
  const lines = new Map();   // id → its open line
  const dials = new Map();   // id → { tries, timer, why, said, found, at }: the next try to reach it, why the last one failed, whether the log has it, the address a search found, the one tried last
  const strangers = new Set(); // lines on which the other side has not shown yet who it is
  let pairing = null;        // { id, name, address, incoming, code, key, ws, mine, theirs, over }: the one under way, or how it ended
  let asking = null, broken = 0, restUntil = 0, openUntil = 0; // who asks to be paired and has no number yet, how many broke off there
  let beacon = null, retell = null, told = "", stopped = false;
  const me = () => ({ id, name: cleanName(name()), port });
  const nameOf = (kid) => store.get(kid)?.name ?? kid;
  const dialOf = (kid) => { if (!dials.has(kid)) dials.set(kid, { tries: 0 }); return dials.get(kid); };
  const dropDial = (kid) => { clearTimeout(dials.get(kid)?.timer); dials.delete(kid); };

  // ── the lines ──
  function open(k, ws, nonces, dialed) {
    const line = createLine({
      ws, me: id, other: k.id, dialer: dialed ? id : k.id, key: k.key, nonces,
      serve: (does, input, ctx) => {
        const from = store.get(k.id);
        if (!from) throw new Error("not paired any more");
        if (!Object.hasOwn(NEEDS, does) || !serve[does]) throw new Error(`${me().name} does not know "${does}": it needs an update`);
        if (NEEDS[does] && !from.may[NEEDS[does]]) throw new Error(`${me().name} does not allow that. The owner can: on ${me().name}, Settings › Phone & remote › Other Keplers`);
        return serve[does](input, { ...ctx, from: { id: from.id, name: from.name } });
      },
      onUp: () => {
        strangers.delete(ws);
        const older = lines.get(k.id);
        lines.set(k.id, line);
        older?.close("a newer line took its place");
        const d = dials.get(k.id);
        if (d) Object.assign(d, { tries: 0, why: null, said: false });
        store.seen(k.id);
        log.info(`[keplers] ${nameOf(k.id)} is connected`);
        floor?.came();
      },
      onMessage: (m) => {
        if (m.t === "about" && m.about && typeof m.about === "object") store.setAbout(k.id, aboutOf(m.about));
        else if (m.t === "floor") floor?.heard(k.id, m);
        else if (m.t === "unpair") { log.info(`[keplers] ${nameOf(k.id)} ended the pairing`); forget(k.id); }
      },
      onDown: (why, was) => {
        if (lines.get(k.id) === line) lines.delete(k.id);
        if (!lines.has(k.id)) floor?.gone(k.id);
        if (stopped || lines.has(k.id) || !store.get(k.id)) return;
        if (was) { store.seen(k.id); log.info(`[keplers] ${nameOf(k.id)} is gone: ${why}`); Object.assign(dialOf(k.id), { tries: 0, said: true }); }
        // Who came in under its name without its key says nothing about it, and must not put off the next try.
        if (was || dialed) again(k.id, was ? null : why);
      },
    });
    line.send({ t: "about", about: { ...about(), may: store.get(k.id).may } });
  }
  const tell = (kid) => lines.get(kid)?.send({ t: "about", about: { ...about(), may: store.get(kid).may } });

  // A new line, whichever side opened it: until the other has shown who it is, it may send only so much.
  function stranger(ws, socket) {
    strangers.add(ws);
    ws.on("close", () => strangers.delete(ws));
    socket.on("data", () => { if (strangers.has(ws) && socket.bytesRead > MAX_UNPROVEN) ws.terminate(); });
  }
  // The first message of the other side, taken at once: the next one may come in the same breath.
  function first(ws, then, ms = HELLO_MS) {
    const late = setTimeout(() => ws.terminate(), ms);
    ws.once("message", (raw, binary) => {
      clearTimeout(late);
      let m = null;
      try { if (!binary && raw.length <= MAX_FIRST) m = JSON.parse(raw.toString()); } catch { /* no Kepler */ }
      if (m?.v !== V && m?.t !== "no") { ws.terminate(); return; }
      try { then(m); } catch (e) { log.error(`[keplers] a new line failed: ${e.stack}`); ws.terminate(); }
    });
    ws.once("close", () => clearTimeout(late));
  }

  // Someone comes in (app.js): one paired, or one who wants to be.
  function upgrade(req, socket, head) {
    if (strangers.size >= MAX_STRANGERS) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on("error", () => {});
      stranger(ws, socket);
      const no = (why) => ws.send(JSON.stringify({ t: "no", why }), () => ws.close());
      first(ws, (m) => {
        if (typeof m.id !== "string" || !/^[\w-]{8,64}$/.test(m.id)) { ws.terminate(); return; }
        if (m.id === id) { no("self"); return; }
        if (m.t === "pair") { askedToPair(ws, m, no); return; }
        const k = store.get(m.id);
        if (m.t !== "hello" || typeof m.nonce !== "string") ws.terminate();
        else if (!k) no("unknown");
        else { const mine = nonce(); ws.send(JSON.stringify({ t: "hello", v: V, id, nonce: mine })); open(k, ws, [m.nonce, mine], false); }
      });
    });
  }

  function connect(address) {
    const ws = new WebSocket(`ws://${address}${PATH}`, { handshakeTimeout: HELLO_MS, maxPayload: MAX_MESSAGE, perMessageDeflate: false });
    ws.on("upgrade", (res) => stranger(ws, res.socket));
    ws.on("unexpected-response", (_req, res) => { res.resume(); ws.emit("error", new Error("a Kepler answers there, but its \"Other Keplers\" is off")); ws.terminate(); });
    return ws;
  }
  const WHY = {
    unknown: "it does not know this Kepler any more: pair them again", self: "that is this Kepler itself, or a copy of its data folder",
    busy: "another pairing is or was just under way there: try again in a minute",
    closed: "it takes a pairing only while its settings are open: open Settings › Phone & remote › Other Keplers there, then connect again",
  };
  const refusal = (m) => (typeof m.why === "string" && Object.hasOwn(WHY, m.why) ? WHY[m.why] : "it said no");
  const whyOf = (e) => (e.code === "ECONNREFUSED" ? "nothing answers at its address" : ["ETIMEDOUT", "EHOSTUNREACH", "ENOTFOUND", "ENETUNREACH"].includes(e.code) || /handshake has timed out/.test(e.message) ? "its address is not reachable" : e.message);

  function dial(kid) {
    const k = store.get(kid);
    if (stopped || !k?.address || lines.has(kid)) return;
    // The address the owner gave and the one a search found, in turn: a laptop is at home, then on the road.
    const d = dialOf(kid);
    d.at = d.found && d.at !== d.found ? d.found : k.address;
    const ws = connect(d.at), mine = nonce();
    let over = false;
    const fail = (why, gone) => { if (over) return; over = true; ws.terminate(); if (gone && d.tries % LOOK_EVERY === 1) lookFor(kid); again(kid, why); };
    ws.on("error", (e) => fail(whyOf(e), true));
    ws.on("close", () => fail("it did not answer", false));
    ws.on("open", () => {
      first(ws, (m) => {
        if (m.t === "no") { fail(refusal(m), false); return; }
        if (m.id !== kid || typeof m.nonce !== "string") { fail("another Kepler answers at its address", true); return; }
        over = true;
        const now = store.get(kid); // unpaired, or paired again, since it was dialed
        if (stopped || !now) ws.terminate(); else open(now, ws, [mine, m.nonce], true);
      });
      ws.send(JSON.stringify({ t: "hello", v: V, id, nonce: mine }));
    });
  }
  // The other one may be off for a night or a week: a quiet knock once a minute, one line in the log for all of it.
  function again(kid, why) {
    if (stopped || !store.get(kid)?.address) return;
    const d = dialOf(kid);
    if (why && !d.said) { d.said = true; log.info(`[keplers] ${nameOf(kid)} is not there: ${why}. It is tried again until it is`); }
    clearTimeout(d.timer);
    d.why = why;
    d.timer = setTimeout(() => dial(kid), Math.min(retryMs * 2 ** d.tries++, MAX_RETRY_MS));
    d.timer.unref?.();
  }
  // A home network gives a computer another address now and then: asked for by its id. Anybody may answer that, so the
  // address is only tried beside the owner's, never kept in its place; the key still decides who is there.
  async function lookFor(kid) {
    const at = (await finder.search({ id }).catch(() => [])).find((x) => x.id === kid)?.address, d = dials.get(kid);
    if (at && d) d.found = at;
  }

  // ── pairing ── who asks commits to its key before it sees the other's, so neither can pick one that makes the numbers match
  const underWay = () => pairing && !pairing.over;
  function overWith(p, over) {
    if (p.over) return;
    p.over = over;
    p.key = null;
    clearTimeout(p.timer);
    p.ws.close();
  }
  function startPairing(p) {
    pairing = p;
    p.timer = setTimeout(() => overWith(p, "nobody said yes within five minutes"), PAIR_MS);
    p.timer.unref?.();
    p.ws.on("close", () => overWith(p, "the other side ended it"));
  }
  function askedToPair(ws, m, no) {
    if (Date.now() > openUntil) { no("closed"); return; }
    if (underWay() || asking || Date.now() < restUntil) { no("busy"); return; }
    // Who asks knows the number first. Free to break off unseen, it could ask again until the number suits it — the one the
    // owner's other Kepler shows: so one at a time, and each that breaks off makes the next wait longer.
    asking = ws;
    ws.on("close", () => { if (asking !== ws) return; asking = null; restUntil = Date.now() + Math.min(1000 * 2 ** broken++, MAX_REST_MS); });
    const half = pairHalf(), name = cleanName(m.name) || "A Kepler";
    first(ws, (r) => {
      if (r.t !== "key" || typeof r.pub !== "string" || !sameText(sha256(r.pub), m.commit)) { ws.terminate(); return; }
      let made;
      try { made = half.agree(r.pub, { id: m.id, pub: r.pub }, { id, pub: half.pub }); } catch { ws.terminate(); return; }
      asking = null;
      if (underWay()) { no("busy"); return; }
      const p = { ws, id: m.id, name, address: null, incoming: true, ...made, mine: false, theirs: false };
      ws.on("message", (raw) => heardYes(p, raw));
      startPairing(p);
      log.info(`[keplers] ${name} wants to be paired: Settings › Phone & remote › Other Keplers`);
    });
    ws.send(JSON.stringify({ t: "pair", v: V, id, name: me().name, pub: half.pub }));
  }
  // Asks the Kepler at this address; resolves once there is a number to show.
  function pair(address) {
    if (underWay()) throw new Error("a pairing is under way: finish or cancel it first");
    const at = addressOf(address), ws = connect(at), half = pairHalf();
    return new Promise((resolve, reject) => {
      const fail = (why) => { ws.terminate(); reject(new Error(why)); };
      ws.on("error", (e) => fail(whyOf(e)));
      ws.on("close", () => fail("it did not answer"));
      ws.on("open", () => {
        first(ws, (m) => {
          if (m.t === "no") { fail(refusal(m)); return; }
          if (m.t !== "pair" || typeof m.pub !== "string" || typeof m.id !== "string" || m.id === id) { fail(WHY.self); return; }
          if (underWay()) { fail("another pairing has begun meanwhile"); return; }
          let made;
          try { made = half.agree(m.pub, { id, pub: half.pub }, { id: m.id, pub: m.pub }); } catch (e) { fail(e.message); return; }
          const p = { ws, id: m.id, name: cleanName(m.name) || at, address: at, incoming: false, ...made, mine: false, theirs: false };
          ws.on("message", (raw) => heardYes(p, raw));
          ws.send(JSON.stringify({ t: "key", v: V, pub: half.pub }));
          startPairing(p);
          resolve();
        });
        ws.send(JSON.stringify({ t: "pair", v: V, id, name: me().name, commit: sha256(half.pub) }));
      });
    });
  }
  function heardYes(p, raw) {
    if (p.over) return;
    let m = null;
    try { m = JSON.parse(raw.toString()); } catch { /* nothing of ours */ }
    if (m?.t === "yes" && sameText(m.mac, yesOf(p.key, p.id))) { p.theirs = true; if (p.mine) paired(p); }
    else overWith(p, m?.t === "no" ? "the other side said no" : "the other side did not prove itself");
  }
  function paired(p) {
    lines.get(p.id)?.close("paired again");
    store.add(p);
    log.info(`[keplers] paired with ${p.name}`);
    overWith(p, "paired");
    broken = 0;
    dropDial(p.id);
    if (p.address) dial(p.id);
  }
  function confirm() {
    const p = pairing;
    if (!underWay()) throw new Error("no pairing is under way");
    if (p.mine) return;
    p.mine = true;
    const yes = JSON.stringify({ t: "yes", mac: yesOf(p.key, id) });
    // Kept before the other side hears it: it may dial at once.
    if (p.theirs) { p.ws.send(yes); paired(p); } else p.ws.send(yes);
  }
  function cancel() {
    if (underWay()) { pairing.ws.send(JSON.stringify({ t: "no" })); overWith(pairing, "cancelled"); }
    pairing = null;
  }

  function forget(kid) {
    store.remove(kid);
    dropDial(kid);
    lines.get(kid)?.close("not paired any more");
  }

  const lineTo = (kid) => {
    const line = lines.get(kid);
    if (!line) throw new Error(`${nameOf(kid)} is not connected right now`);
    return line;
  };
  return {
    upgrade, pair, confirm, cancel,
    // The owner looks at the settings (api/keplers.js): for a while others may ask to be paired.
    openForPairing() { openUntil = Date.now() + OPEN_MS; },
    start() {
      stopped = false;
      beacon = finder.answerSearches({ me, log });
      for (const k of store.all()) dial(k.id);
      // What it knows and can do changes while it runs (a voice, a repository): said again when it did.
      retell = setInterval(() => {
        const was = told;
        try { told = JSON.stringify(about()); if (told !== was) for (const kid of lines.keys()) tell(kid); } catch (e) { told = e.message; if (told !== was) log.error(`[keplers] what this one can do is not told to the others: ${e.message}`); }
      }, ABOUT_MS);
      retell.unref?.();
    },
    stop() {
      stopped = true;
      beacon?.close();
      clearInterval(retell);
      for (const d of dials.values()) clearTimeout(d.timer);
      if (underWay()) overWith(pairing, "stopped");
      for (const line of [...lines.values()]) line.close("Kepler stops");
      for (const ws of wss.clients) ws.terminate();
    },
    search: async () => { const paired = new Set(store.all().map((k) => k.id)); return (await finder.search({ id })).map((k) => ({ ...k, paired: paired.has(k.id) })); },
    unpair(kid) { lines.get(kid)?.send({ t: "unpair" }); forget(kid); },
    setMay(kid, may) { const k = store.get(kid); store.setMay(kid, { ...k.may, ...may }); tell(kid); },
    connected: (kid) => lines.has(kid),
    tellAll(m) { for (const line of lines.values()) line.send(m); },
    // The paired ones, as anybody here may see them: without the key.
    all: () => store.all().map(({ key, ...k }) => ({ ...k, connected: lines.has(k.id), why: lines.has(k.id) ? null : dials.get(k.id)?.why ?? null })),
    pairing: () => pairing && { id: pairing.id, name: pairing.name, incoming: pairing.incoming, code: pairing.over ? null : pairing.code, mine: pairing.mine, theirs: pairing.theirs, over: pairing.over ?? null },
    me,
    stream: (kid, does, input, opts) => lineTo(kid).stream(does, input, opts),
    call: async (kid, does, input, opts) => lineTo(kid).call(does, input, opts),
  };
}
