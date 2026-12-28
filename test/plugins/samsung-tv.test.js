// The Samsung TV plugin (plugins/samsung-tv) against a made-up TV (test/fixtures/fakeSamsungTv.js) on this computer.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { z } from "zod";
import activate from "../../plugins/samsung-tv/server.js";
import { createPosters } from "../../plugins/samsung-tv/lib/posters.js";
import { servicesToOffer } from "../../plugins/samsung-tv/lib/films.js";
import { typed, wayFor } from "../../plugins/samsung-tv/lib/title.js";
import { magicPacket, ownAddressFor } from "../../plugins/samsung-tv/lib/net.js";
import db from "../../core/db.js";
import { migrate } from "../../core/pluginDb.js";
import { fakeSamsungTv } from "../fixtures/fakeSamsungTv.js";

async function setUp(t, tv, { keep = false } = {}) {
  if (!keep) db.exec("DROP TABLE IF EXISTS samsung_tvs; DROP TABLE IF EXISTS samsung_tv_films; DROP TABLE IF EXISTS samsung_tv_facts");
  const on = new Map(), tools = new Map(), stop = [];
  let context, connection, player, screens;
  await activate({
    migrate: (v, sql) => migrate(`tv-test-${Math.random()}`, v, sql), db: async () => db, tool: (x) => tools.set(x.name, x), chatContext: (fn) => { context = fn; }, testConnection: (fn) => { connection = fn; },
    playing: (p) => { player = p; }, screens: (s) => { screens = s; }, orbit: { on: (m, fn) => on.set(m, fn), broadcast: () => {} }, onStart: () => {}, onStop: (fn) => stop.push(fn), log: { info: () => {}, warn: () => {} },
    router: () => {}, identity: { language: () => "de" }, import: (p) => import(`../../${p}`),
  }, { net: tv.net, ports: tv.ports, secure: false, pace: 0.01, fetch: async () => { throw new Error("no network in a test"); } });
  t.after(() => { for (const fn of stop) fn(); tv.close(); });
  const use = (name) => (a = {}) => tools.get(name).handler(z.object(tools.get(name).schema).parse(a));
  return { do: (m, d) => on.get(m)(d ?? {}), set: use("setTv"), get: use("getTv"), films: use("getFilms"), remember: use("rememberFilms"), context: () => context(), connection: () => connection(), player, screens, tools };
}

test("volume and apps work at once, the keys only after Allow on the TV", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv);
  assert.equal(await k.set({ volume: 14 }), "Den: on, showing no known app (TV programme, an input or the menu), volume 14");
  assert.equal(tv.volume, 14);
  await k.set({ change: "quieter" });
  assert.equal(tv.volume, 11);
  await assert.rejects(k.set({ on: false }), /not take the remote's keys.*Allow/);
  assert.equal(tv.on, true);
  assert.match((await k.connection()).detail, /Den \(UE00TEST\) answers; press Connect/);
  tv.answer = "deny";
  await assert.rejects(k.set({ connect: true }), /does not allow/);
  tv.answer = "allow";
  await k.set({ connect: true });
  assert.match(await k.get(), /Apps: Example Channels, Netflix, YouTube/);
  await k.set({ press: ["back", "pause"] });
  await k.set({ channel: 12 });
  assert.deepEqual(tv.keys, ["KEY_RETURN", "KEY_PAUSE", "KEY_1", "KEY_2", "KEY_ENTER"]);
  assert.match(k.context(), /setTv\): Den\./);

  const later = await setUp(t, tv, { keep: true });
  assert.equal((await later.do("tvs")).tvs[0].connected, true, "allowed once is allowed after a restart");
  await tv.takeBack();
  await assert.rejects(later.set({ press: ["home"] }), /connect it/);
  assert.equal((await later.do("tvs")).tvs[0].connected, false);
});

test("on and off: a key only where it does the right thing, woken when it is out of the network", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv);
  await k.set({ connect: true });
  await k.set({ on: true });
  assert.deepEqual(tv.keys, [], "it is on already: the power key would switch it off");
  assert.equal(await k.set({ on: false }), "Den: off");
  await k.set({ on: false });
  assert.deepEqual(tv.keys, ["KEY_POWER"]);
  await assert.rejects(k.set({ volume: 5 }), /it is off/);
  tv.deaf = true;
  assert.match(await k.set({ app: "netflix" }), /on, showing Netflix/);
  assert.equal(tv.woken, 1);
  // It hears no packet, but stays in the network with a dark screen: the key.
  await k.set({ on: false });
  tv.wakes = false;
  tv.keys.length = 0;
  assert.match(await k.set({ on: true }), /^Den: on/);
  assert.deepEqual(tv.keys, ["KEY_POWER"]);
  tv.deaf = true;
  await assert.rejects(k.set({ on: true }), /Power On with Mobile/);
});

test("switched off although it owes the answer whether it is on; the key once more when it was lost", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv);
  await k.set({ connect: true });
  tv.deaf = true; // its web server is busy, its remote's line is not
  await k.set({ on: false });
  assert.deepEqual([tv.on, tv.keys], [false, ["KEY_POWER"]]);
  Object.assign(tv, { deaf: false, on: true, lost: 1 });
  tv.keys.length = 0;
  await k.set({ on: false });
  assert.deepEqual([tv.on, tv.keys], [false, ["KEY_POWER", "KEY_POWER"]]);
});

test("just switched on, the rest of it answers later", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv);
  await k.set({ connect: true });
  await k.set({ on: false });
  tv.booting = true;
  assert.equal(await k.set({ on: true }), "Den: on");
  await k.set({ on: false });
  setTimeout(() => { tv.booting = false; }, 100);
  assert.equal(await k.set({ on: true, volume: 7 }), "Den: on, showing no known app (TV programme, an input or the menu), volume 7");
});

test("apps by the name they say, and \"TV\" is the app they named for it", async (t) => {
  const tv = await fakeSamsungTv({ apps: { 11: "Disney+", 12: "YouTube", 14: "YouTube Kids", 13: "Example Channels" } }), k = await setUp(t, tv);
  await k.set({ connect: true });
  for (const [said, id] of [["disney plus", "11"], ["you tube", "12"], ["Disney", "11"], ["example", "13"]]) { await k.set({ app: said }); assert.equal(tv.shown, id, said); }
  await assert.rejects(k.set({ app: "Fernsehen" }), /which app shows their TV channels/);
  await assert.rejects(k.set({ app: "Teletext" }), /no app "Teletext".*YouTube Kids/);
  assert.doesNotMatch(k.context(), /TV an/);
  await k.set({ tvApp: "example channels" });
  assert.match(k.context(), /"TV an".*app: "TV"/);
  await k.set({ app: "YouTube" });
  await k.set({ on: false });
  tv.loses = 1;
  tv.shown = null;
  await k.set({ app: "TV" });
  assert.equal(tv.on, true);
  assert.equal(tv.shown, "13");
});

// An app's search as it behaved on a real TV. wide: where the space key over the letters is ("left", "right": the other half
// deletes), null: it is below them. The screen starts with the cursor where the search opens.
function screen({ rows, wide, start }) {
  const s = { text: "", hits: false };
  let [r, c] = start, first = wide === "left";
  s.press = (k) => {
    if (s.hits) return;
    if (r < 0) {
      const space = (c < 3) === (wide === "left");
      if (k === "down") { r = 0; c = first ? 0 : c < 3 ? 1 : 4; first = false; } else if (k === "ok") s.text = space ? `${s.text} ` : s.text.slice(0, -1); else assert.fail(`${k} on the wide keys`);
      return;
    }
    if (!wide && r === rows.length) { if (k === "ok") s.text += " "; else if (k === "up") r--; else assert.fail(`${k} on the space`); return; }
    if (k === "ok") s.text += rows[r][c]; else if (k === "up") r--; else if (k === "down") r++; else if (k === "left") c--; else if (c === 5) { assert.equal(r, 0); s.hits = true; } else c++;
    assert.ok(c >= 0 && (r < 0 ? !!wide : r < rows.length ? !!rows[r][c] : !wide && c === 0), "it stays on the keyboard");
  };
  return s;
}
test("a title is typed into each app's search", () => {
  const six = ["abcdef", "ghijkl", "mnopqr", "stuvwx", "yz1234", "567890"];
  // opened: the last key before the typing, by its place in the way.
  for (const [app, opened, look] of [["Netflix", "ok", { rows: six, wide: "left", start: [-1, 0] }], ["Disney+", "ok", { rows: six, wide: "right", start: [-1, 4] }], ["Prime Video", "ok", { rows: ["abcdef", "ghijkl", "mnopqr", "stuvwx", "yzäöüß", "123456", "7890"], wide: null, start: [0, 0] }]]) {
    for (const title of ["Gremlins", "The Grinch", "Blade Runner 2049", "Zoë & the 7 Größen", "f f a 0", "10 x 9"]) {
      const s = screen(look), keys = wayFor(app).keys(title), waits = keys.flatMap((k, i) => (typeof k === "number" && keys[i - 1] === opened ? [i] : []));
      const from = app === "Netflix" ? waits[1] : app === "Disney+" ? waits[1] : waits[0];
      for (const k of keys.slice(from + 1)) if (typeof k === "string") s.press(k);
      assert.deepEqual([s.text, s.hits], [typed(title), true], `${app}: ${title}`);
    }
  }
  assert.equal(typed("Zoë & the 7 Größen"), "zoe the 7 grossen");
  assert.equal(wayFor("YouTube"), null);
});
test("opening a title: a fresh start, the profile, then the search; what cannot work is said at once", async (t) => {
  const tv = await fakeSamsungTv({ apps: { 11: "Netflix", 12: "YouTube", 13: "Prime Video" } }), k = await setUp(t, tv);
  await assert.rejects(k.set({ app: "Netflix", title: "Tide" }), /connect it/);
  await k.set({ connect: true });
  await k.set({ app: "Netflix" });
  await assert.rejects(k.set({ app: "YouTube", title: "Tide" }), /cannot be opened in YouTube/);
  await assert.rejects(k.set({ title: "Tide" }), /in which app/);
  await assert.rejects(k.set({ app: "Prime Video", title: "Tide", play: true }), /costs extra/);
  assert.match(await k.set({ app: "Netflix", title: "Tide", play: true }), /On its way/);
  await k.set({ volume: 3 }); // comes after it
  assert.equal(tv.starts, 2, "closed and started anew");
  assert.deepEqual(tv.keys, [...wayFor("Netflix").keys("Tide").filter((x) => typeof x === "string"), "ok"].map((x) => ({ ok: "KEY_ENTER" }[x] ?? `KEY_${x.toUpperCase()}`)));
});

test("for a bare pause: on plays, off does not, paused from here it cannot tell", async (t) => {
  const tv = await fakeSamsungTv({ lists: false }), k = await setUp(t, tv);
  await k.do("tvs");
  await k.set({ connect: true });
  assert.equal(await k.player.playing(), true);
  assert.equal(k.player.label(), "Den");
  await k.player.pause();
  assert.equal(await k.player.playing(), null);
  await k.player.resume();
  assert.equal(await k.player.playing(), true);
  assert.deepEqual(tv.keys, ["KEY_PAUSE", "KEY_PLAY"]);
  tv.on = false;
  assert.equal(await k.player.playing(), false);
});

test("films: what they know and thought of it is kept, once each", async (t) => {
  const k = await setUp(t, await fakeSamsungTv());
  assert.match(await k.films(), /not known, ask once/);
  await k.remember({ services: ["Netflix"], taste: "Slow science fiction.", films: [{ title: "The Long Orbit", year: 2019, seen: true }, { title: "Tide", verdict: "loved", note: "the ending" }, { title: "Loud Cars 4", verdict: "not interested" }] });
  await k.remember({ films: [{ title: "the long orbit", verdict: "disliked" }] });
  assert.equal(await k.films(), "Services they have: Netflix\nTheir taste: Slow science fiction.\nLoved: Tide: the ending\nDisliked: The Long Orbit (2019)\nNot interested: Loud Cars 4");
  const { offered, ...kept } = (await k.do("service", { name: "Netflix", have: false })).films;
  assert.deepEqual(kept, { services: [], taste: "Slow science fiction.", favourites: ["Tide"] });
  assert.ok(offered.includes("Netflix"), "still there to tap");
  assert.deepEqual((await k.do("service", { name: "Netflix", have: true })).films.services, ["Netflix"]);
  await assert.rejects(async () => k.do("service", { name: "Nonsense", have: true }), /no such service/);
  assert.deepEqual(servicesToOffer(["WOW", "Netflix", "MagentaTV - DE", "Gallery"], ["netflix", "Mubi"]), ["Netflix", "WOW", "MagentaTV", "Mubi"], "those on the TV, and what they have besides");
  assert.deepEqual((await k.do("favourites", { favourites: "Harbour\n\n tide \n" })).films.favourites, ["Harbour", "Tide"]);
  await k.do("favourites", { favourites: "Tide" });
  assert.match(await k.films(), /Seen, without a word on it: Harbour/, "no favourite any more, but still known");
  await k.remember({ films: [{ title: "Tide", forget: true }] });
  assert.doesNotMatch(await k.films(), /Tide/);
  await assert.rejects(k.remember({}), /nothing to keep/);
});

test("the Films page: ticked ones are kept once, under the title of the owner's language", async (t) => {
  const k = await setUp(t, await fakeSamsungTv());
  await k.remember({ films: [{ title: "The Godfather", verdict: "loved", note: "the music" }] });
  const list = await k.do("library"), one = (title) => list.find((f) => f.title === title || f.also === title);
  assert.ok(list.length > 500 && new Set(list.map((f) => f.id)).size === list.length);
  assert.ok(list.some((f) => f.tv) && list.some((f) => !f.tv), "films and series");
  const father = one("The Godfather"), other = list.find((f) => f.also && f.also !== "The Godfather" && !f.seen);
  assert.deepEqual([father.title, father.seen, father.loved], ["Der Pate", true, true], "found under its other title");
  await k.do("mark", { ids: [other.id, father.id], seen: true });
  await k.do("mark", { ids: [other.id], seen: true });
  const said = await k.films();
  assert.equal(said.split(other.title).length, 2);
  assert.match(said, /Loved: The Godfather.*: the music/);
  await k.do("mark", { ids: [father.id], loved: false });
  assert.match(await k.films(), /Seen, without a word on it:.*The Godfather/);
  await k.do("mark", { ids: [other.id], seen: false });
  assert.equal((await k.do("library")).find((f) => f.id === other.id).seen, false);
  await k.do("mark", { ids: [other.id], loved: true });
  assert.deepEqual((({ seen, loved }) => [seen, loved])((await k.do("library")).find((f) => f.id === other.id)), [true, true]);
  await assert.rejects(async () => k.do("mark", { ids: ["Q0"], seen: true }), /no such film/);
});

test("a poster is fetched once and only as a picture", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "posters-")), asked = [];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const p = createPosters({ dir, get: async (url) => { asked.push(url); return new Response("x", { headers: { "content-type": url.includes("bad") ? "text/html" : "image/jpeg" } }); } });
  const [a, b] = await Promise.all([p.file("Q1", "https://example.com/a.jpg"), p.file("Q1", "https://example.com/a.jpg")]);
  assert.deepEqual([a, fs.readFileSync(a.file, "utf8"), (await p.file("Q1", "https://example.com/a.jpg")).type, asked.length], [b, "x", "image/jpeg", 1]);
  await assert.rejects(p.file("Q2", "https://example.com/bad.png"), /not a picture/);
});

test("the packet that wakes it, and the widget", async () => {
  const p = magicPacket("AA:BB:CC:00:11:22");
  assert.deepEqual([p.length, p.subarray(0, 6).toString("hex"), p.subarray(96).toString("hex")], [102, "ffffffffffff", "aabbcc001122"]);
  const asked = [], first = { looked: true, pairing: null, failed: null, films: { services: [], taste: "", favourites: [], offered: ["Netflix", "WOW"] }, tvs: [{ id: "x", name: "Den <1>", on: true, connected: false, volume: 9, muted: false, app: "Netflix", tvApp: null, apps: [{ id: "11", name: "Netflix" }] }] };
  let spec;
  const KeplerOrbit = { registerWidget: (w) => { spec = w; return { refresh() {} }; }, send: async (_, m, d) => { asked.push([m, JSON.parse(JSON.stringify(d))]); return first; }, on() {} };
  vm.runInNewContext(fs.readFileSync("plugins/samsung-tv/ui/tv.js", "utf8"), { window: { KeplerOrbit }, document: { activeElement: null } });
  await new Promise(setImmediate);
  assert.match(spec.render(), /Den &lt;1&gt;.*Netflix · Volume 9[\s\S]*Connect/);
  spec.events.change({ dataset: { stvSet: "volume", id: "x" }, value: "12" });
  spec.events.change({ dataset: { stvSet: "app", id: "x" }, value: "Netflix" });
  spec.events.change({ dataset: { stvTaste: "" }, value: "Space" });
  const tap = (dataset, pressed) => { const b = { dataset, getAttribute: () => pressed }; spec.events.click({ closest: () => b }); };
  tap({ stv: "likes" });
  assert.match(spec.render(), /data-name="WOW" aria-pressed="false"/);
  tap({ stv: "service", name: "WOW" }, "false");
  assert.deepEqual(asked.splice(4), [["service", { name: "WOW", have: true }]]);
  assert.deepEqual(asked.slice(1), [["set", { id: "x", want: { volume: 12 } }], ["set", { id: "x", want: { app: "Netflix" } }], ["taste", { taste: "Space" }]]);
});

// What Kepler One's page would say, by what the TV was told so far.
function pageOn(tv, { opensAt = 1, hearsAt = 1 } = {}) {
  let over = false, gone = 0;
  return { url: (own) => `http://${own}:8081/one/k/`, opened: () => Math.max(0, tv.pages.length - opensAt + 1), gone: () => { gone++; }, get wentAway() { return gone; }, pressed: () => tv.keys.filter((k) => k === "KEY_ENTER").length >= hearsAt, over: () => over, end: () => { over = true; } };
}

test("Kepler One's page: the TV woken, started again where the start got lost, OK until it is heard; and put back as it was", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv);
  tv.net.ownAddressFor = () => "192.168.1.5";
  await k.do("tvs");
  const [{ id, note }] = await k.screens.list();
  assert.match(note, /Connect it first/);
  await assert.rejects(k.screens.open(id, pageOn(tv)), /connect it/i);
  await k.set({ connect: true });
  assert.deepEqual((await k.screens.list()).map((s) => [s.name, s.weak, s.press, s.note]), [["Den", true, true, "Television"]]);
  await k.screens.open(id, pageOn(tv, { opensAt: 2, hearsAt: 3 }));
  assert.deepEqual([tv.pages, tv.keys], [["http://192.168.1.5:8081/one/k/", "http://192.168.1.5:8081/one/k/"], ["KEY_ENTER", "KEY_ENTER", "KEY_ENTER"]]);
  await k.screens.close(id);
  await new Promise((r) => setTimeout(r, 50)); // the key is on its way
  assert.deepEqual([tv.on, tv.keys.at(-1)], [true, "KEY_EXIT"], "it was on before: only the browser goes");

  await k.set({ on: false });
  tv.pages.length = tv.keys.length = 0;
  await k.screens.open(id, pageOn(tv));
  assert.equal(tv.on, true);
  await k.screens.close(id);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([tv.on, tv.keys.slice(-2)], [false, ["KEY_POWER", "KEY_EXIT"]], "Kepler switched it on, Kepler switches it off, and its browser goes with it");
  await k.screens.close(id);
  assert.equal(tv.on, false, "asked twice it stays off");
  const never = pageOn(tv, { opensAt: 9 });
  never.end();
  tv.pages.length = 0;
  await k.screens.open(id, never);
  assert.deepEqual(tv.pages, [], "closed while it woke: no browser any more");
  await k.screens.close(id);
  assert.equal(tv.on, false);
});

test("Kepler One's page: what the owner puts on the TV meanwhile stays on it", async (t) => {
  const tv = await fakeSamsungTv(), k = await setUp(t, tv), show = async () => { tv.pages.length = tv.keys.length = 0; const run = pageOn(tv); await k.screens.open(id, run); tv.keys.length = 0; return run; };
  tv.net.ownAddressFor = () => "192.168.1.5";
  await k.do("tvs");
  const [{ id }] = await k.screens.list();
  await k.set({ connect: true });
  await k.set({ on: false });
  const run = await show();
  await k.set({ app: "netflix" });
  assert.equal(run.wentAway, 1, "an app put on from here: it is over");
  await k.screens.close(id);
  assert.deepEqual([tv.on, tv.shown, tv.keys], [true, "11", []]);

  await k.set({ on: false });
  tv.shown = null;
  await show();
  await k.screens.close(id, { taken: true }); // something put on with the remote: the page has gone quiet
  assert.deepEqual([tv.on, tv.keys], [true, []]);
  const left = await show();
  await k.set({ press: ["exit"] });
  assert.equal(left.wentAway, 1, "a key that leaves the page");

  await k.set({ press: ["ok"] });
  await show();
  await k.screens.close(id);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([tv.on, tv.keys], [true, ["KEY_EXIT"]]);
});

test("this computer's address where the TV reaches it", () => {
  const nets = { lan: [{ family: "IPv4", internal: false, address: "192.168.1.5", netmask: "255.255.255.0" }], vpn: [{ family: "IPv4", internal: false, address: "10.8.0.2", netmask: "255.255.0.0" }] };
  assert.equal(ownAddressFor("192.168.1.77", nets), "192.168.1.5");
  assert.throws(() => ownAddressFor("172.16.0.9", nets), /not in the TV's network/);
});
