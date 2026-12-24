// The WiZ lights plugin (plugins/wiz) against made-up lamps (test/fixtures/fakeWiz.js) on this computer: finding them,
// rooms and names, what is sent for what the owner says, lost packets, lamps without power, and what Alexa switches.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { z } from "zod";
import activate from "../../plugins/wiz/server.js";
import { broadcasts } from "../../plugins/wiz/lib/net.js";
import { backTo, kindOf, pilotFor, stateOf, scenesOf } from "../../plugins/wiz/lib/lamp.js";
import db from "../../core/db.js";
import { migrate } from "../../core/pluginDb.js";
import { fakeWiz } from "../fixtures/fakeWiz.js";

const WHITE = { kind: "white", range: [2700, 6500], min: 10 }, COLOUR = { ...WHITE, kind: "colour", range: [2200, 6500] }, DIM = { kind: "dim", range: null, min: 10 }, PLUG = { ...DIM, kind: "plug" };
const wipe = () => db.exec("DROP TABLE IF EXISTS wiz_lamps; DROP TABLE IF EXISTS wiz_rooms");

// Kepler with the plugin on, and these lamps in the home. keep: what an earlier start has kept stays.
async function setUp(t, lamps, { keep = false, names = {} } = {}) {
  if (!keep) wipe();
  const on = new Map(), tools = new Map(), hooks = { start: [], stop: [] }, told = [], logged = [];
  let context = null, connection = null;
  await activate({
    migrate: (v, sql) => migrate(`wiz-test-${Math.random()}`, v, sql), db: async () => db, tool: (x) => tools.set(x.name, x), chatContext: (fn) => { context = fn; }, testConnection: (fn) => { connection = fn; },
    orbit: { on: (m, fn) => on.set(m, fn), broadcast: (type, d) => told.push([type, d]) }, onStart: (fn) => hooks.start.push(fn), onStop: (fn) => hooks.stop.push(fn),
    log: { info: (s) => logged.push(s), warn: (s) => logged.push(s) },
  }, { everybody: () => lamps.map((l) => l.address), pace: 0.1, blinkMs: 20 });
  for (const fn of hooks.start) await fn();
  t.after(async () => { for (const fn of hooks.stop) await fn(); for (const l of lamps) await l.close().catch(() => {}); });
  const k = { told, logged, tools, context: () => context(), connection: () => connection(), do: (m, d) => on.get(m)(d ?? {}), light: (a) => tools.get("setLights").handler(z.object(tools.get("setLights").schema).parse(a)), read: (a = {}) => tools.get("getLights").handler(a) };
  // At a tenth of the pace a busy computer may miss a lamp's answer: looked for again.
  const there = lamps.filter((l) => !l.silent).length;
  for (let i = 0; i < 10; i++) if ((await k.do("lights", { look: true })).rooms.flatMap((r) => r.lamps).length >= there) break;
  for (const [room, name] of Object.entries(names)) await k.do("nameRoom", { room, name });
  return k;
}
const lampOf = (v, mac) => v.rooms.flatMap((r) => r.lamps).find((l) => l.mac === mac);
const sent = (l) => l.sets.splice(0);

test("found: each lamp with its kind and its room's number, named once and still named after a restart", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, rhythm: 4, pilot: { state: true, dimming: 75 } }), b = await fakeWiz({ mac: "bb02", room: 8, module: "ESP06_SHDW1_31", model: null, lose: 2 }), c = await fakeWiz({ mac: "cc03", room: null, module: "ESP03_SHRGB1C_31", model: { extRange: [2200, 2700, 6500, 6500], minDimLevel: 5 }, pilot: { state: true, temp: undefined, r: 255, g: 0, b: 16 } });
  const k = await setUp(t, [a, b, c]), v = await k.do("lights");
  assert.deepEqual(v.rooms.map((r) => [r.id, r.name, r.label, r.lamps.length]), [[0, null, "No room", 1], [7, null, "Room 7", 1], [8, null, "Room 8", 1]]);
  const { kind, range, min, on, brightness, auto, here } = lampOf(v, "aa01");
  assert.deepEqual({ kind, range, min, on, brightness, auto, here }, { kind: "white", range: [2700, 6500], min: 10, on: true, brightness: 75, auto: true, here: true });
  assert.deepEqual([lampOf(v, "bb02").kind, lampOf(v, "bb02").range], ["dim", null], "it lost the first packets, and is too old to tell its model");
  assert.deepEqual([lampOf(v, "cc03").kind, lampOf(v, "cc03").range, lampOf(v, "cc03").min, lampOf(v, "cc03").colour], ["colour", [2200, 6500], 5, "#ff0010"]);
  assert.equal(k.context(), null, "no room has a name yet");
  assert.deepEqual([a, b, c].flatMap(sent), [], "looking switches nothing");
  await k.do("nameRoom", { room: 7, name: " Kitchen " });
  await k.do("nameLamp", { mac: "bb02", name: "Reading lamp" });
  await k.do("place", { mac: "bb02", room: 7 });
  assert.match(k.context(), /setLights\): Kitchen\./);
  assert.equal(k.told.at(-1)[0], "changed");

  const later = await setUp(t, [a, b, c], { keep: true }), w = await later.do("lights");
  assert.deepEqual(w.rooms.map((r) => [r.label, r.lamps.map((l) => l.label)]), [["Kitchen", ["Lamp aa01", "Reading lamp"]], ["No room", ["Lamp cc03"]]]);
  assert.equal(lampOf(w, "bb02").moved, true);
  await later.do("place", { mac: "bb02", room: 8 });
  assert.equal(lampOf(await later.do("lights"), "bb02").moved, false, "back in the room it has in the WiZ app");
  assert.deepEqual(await later.connection(), { ok: true, detail: "3 lamps answer" });
});

test("what is said is switched, and the answer is what the lamps do then", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, pilot: { state: true, dimming: 60, temp: 3000 } }), b = await fakeWiz({ mac: "aa02", room: 7 }), c = await fakeWiz({ mac: "cc03", room: 8, pilot: { state: true, dimming: 20 } });
  const k = await setUp(t, [a, b, c], { names: { 7: "Living room", 8: "Hall" } });
  assert.equal(await k.light({ room: "living room", brightness: 30 }), "Living room: Lamp aa01 30 %, 3000 K; Lamp aa02 30 %, 2700 K");
  assert.deepEqual([sent(a), sent(b), sent(c)], [[{ state: true, dimming: 30 }], [{ state: true, dimming: 30 }], []]);
  assert.equal(await k.light({ room: "Living room", on: false }), "Living room: off");
  await k.light({ room: "Living room", on: true });
  assert.deepEqual([sent(a), sent(b)], [[{ state: false }, { state: true }], [{ state: false }, { state: true }]]);
  assert.equal(await k.light({ room: "hall", change: "brighter" }), "Hall: 45 %, 2700 K");
  assert.equal(await k.light({ room: "Hall", change: "cooler" }), "Hall: 45 %, 3300 K");
  assert.equal(await k.light({ room: "Hall", brightness: 3 }), "Hall: 10 %, 3300 K", "no lamp goes lower");
  assert.equal(await k.light({ room: "Hall", scene: "Candlelight" }), "Hall: 10 %, Candlelight");
  assert.equal(await k.light({ room: "Hall", kelvin: 9000 }), "Hall: 10 %, 6500 K");
  await assert.rejects(k.light({ room: "Hall", scene: "Ocean" }), /Hall: Lamp cc03 it cannot show "Ocean"; it knows Cozy/);
  sent(c);
  assert.equal(await k.light({ room: "all", brightness: 0 }), "Hall: off\nLiving room: off");
  await assert.rejects(k.light({ room: "all", change: "warmer" }), /no light is on there/);
  assert.deepEqual([sent(a), sent(b), sent(c)], [[{ state: false }], [{ state: false }], [{ state: false }]]);
});

test("everywhere, a brightness is for the lamps that are on: nobody wants the whole home lit for it", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, pilot: { state: true } }), b = await fakeWiz({ mac: "bb02", room: 8 });
  const k = await setUp(t, [a, b], { names: { 7: "Kitchen", 8: "Hall" } });
  Object.assign(b.pilot, { state: true }); // by Alexa, a moment ago
  Object.assign(a.pilot, { state: false });
  assert.equal(await k.light({ room: "all", brightness: 40 }), "Hall: 40 %, 2700 K");
  assert.deepEqual(sent(a), []);
  assert.equal(await k.light({ room: "all", on: true, brightness: 40 }), "Hall: 40 %, 2700 K\nKitchen: 40 %, 2700 K");
});

test("they see it: a room says nothing of it, unless they asked for more in the same breath", async (t) => {
  const k = await setUp(t, [await fakeWiz({ mac: "aa01", room: 7 })]), { seen, schema } = k.tools.get("setLights");
  assert.deepEqual([seen({ on: true }), seen({ on: true, andMore: true }), k.tools.get("getLights").seen], [true, false, undefined]);
  assert.equal(z.object(schema).parse({ on: true, andMore: true }).andMore, true);
  assert.equal(await k.light({ on: true, andMore: true }), "Room 7: 100 %, 2700 K");
  await assert.rejects(k.light({ andMore: true }), /say what to do/);
});

test("which lamps are meant: by part of a name, one lamp, or the question which room", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7 }), b = await fakeWiz({ mac: "aa02", room: 7 }), c = await fakeWiz({ mac: "cc03", room: 8 });
  const k = await setUp(t, [a, b, c], { names: { 7: "Schlafzimmer", 8: "Gästezimmer" } });
  await k.do("nameLamp", { mac: "aa02", name: "Nachttisch links" });
  await k.light({ room: "gästezimmer", on: true });
  await k.light({ room: "das Schlafzimmer", lamp: "Nachttisch", on: true });
  assert.deepEqual([sent(a).length, sent(b).length, sent(c).length], [0, 1, 1]);
  await assert.rejects(k.light({ on: true }), /which room\? There are: Gästezimmer, Schlafzimmer, or "all"/);
  await assert.rejects(k.light({ room: "zimmer", on: true }), /may be Gästezimmer or Schlafzimmer: which one\?/);
  await assert.rejects(k.light({ room: "Garage", on: true }), /no lamp is in a room "Garage"; there are: Gästezimmer, Schlafzimmer/);
  await assert.rejects(k.light({ room: "Schlafzimmer", lamp: "Decke", on: true }), /no lamp "Decke" in "Schlafzimmer"; there are: Lamp aa01, Nachttisch links/);
  await assert.rejects(k.light({ room: "Schlafzimmer" }), /say what to do/);
  assert.deepEqual([a, b, c].flatMap(sent), []);
  const one = await setUp(t, [await fakeWiz({ mac: "dd04", room: 9 })]);
  assert.equal(await one.light({ on: true }), "Room 9: 100 %, 2700 K", "with one room there is nothing to ask");
});

test("a packet lost on the way, a lamp without power, one with a new address", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, pilot: { state: true } }), b = await fakeWiz({ mac: "aa02", room: 7, pilot: { state: true } }), lamps = [a, b];
  const k = await setUp(t, lamps, { names: { 7: "Kitchen" } });
  a.lose = 2;
  b.silent = true;
  await assert.rejects(k.light({ room: "Kitchen", on: false }), { message: "Kitchen: Lamp aa01 off; Lamp aa02 it does not answer: it may have no power at its wall switch" });
  assert.equal(lampOf(await k.do("lights"), "aa02").here, false);
  await assert.rejects(k.do("set", { room: 7, want: { on: true } }), /Kitchen: Lamp aa02 it does not answer/, "the widget says so too, and the other one is on");
  assert.equal(a.pilot.state, true);
  const moved = await fakeWiz({ mac: "aa02", room: 7, pilot: { state: true } });
  lamps[1] = moved;
  t.after(() => b.close());
  assert.equal(await k.light({ room: "Kitchen", on: false }), "Kitchen: off");
  assert.equal(moved.pilot.state, false);
});

test("an answer that comes late is none to the next question", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, pilot: { state: true, dimming: 50 } });
  const k = await setUp(t, [a], { names: { 7: "Bedroom" } });
  await new Promise((r) => setTimeout(r, 100));
  a.late = 40;
  assert.equal(await k.read(), "Bedroom: 50 %, 2700 K");
  a.silent = true;
  assert.match(await k.read(), /it does not answer/);
});

test("what the WiZ app or Alexa switches shows; back to its rhythm, and a look at a lamp by its blinking", async (t) => {
  const a = await fakeWiz({ mac: "aa01", room: 7, rhythm: 4, pilot: { state: true, dimming: 75 } });
  const k = await setUp(t, [a], { names: { 7: "Bedroom" } });
  assert.equal(await k.read(), "Bedroom: 75 %, following its rhythm");
  a.pilot.state = false;
  assert.equal(await k.read({ room: "Bedroom" }), "Bedroom: off");
  assert.equal(lampOf(k.told.at(-1)[1], "aa01").on, false, "open pages are told");
  a.silent = true;
  assert.equal(await k.read(), "Bedroom: Lamp aa01 it does not answer: it may have no power at its wall switch");
  a.silent = false;
  assert.equal(await k.light({ room: "Bedroom", change: "warmer", on: true }), "Bedroom: 75 %, 2909 K");
  assert.equal(await k.light({ room: "Bedroom", rhythm: true }), "Bedroom: 75 %, following its rhythm");
  sent(a);
  await k.do("blink", { mac: "aa01" });
  assert.deepEqual(sent(a), [{ state: false }, { state: true }]);
  // "On" alone would bring the rhythm back: what the owner had set by hand is told again.
  for (const [want, says] of [[{ brightness: 30 }, "30 %, 3509 K"], [{ scene: "Candlelight", brightness: 40 }, "40 %, Candlelight"], [{ on: false }, "off"]]) {
    await k.light({ room: "Bedroom", ...want });
    await k.do("blink", { mac: "aa01" });
    assert.equal(await k.read(), `Bedroom: ${says}`);
  }
  await k.do("forget", { mac: "aa01" });
  assert.deepEqual((await k.do("lights")).rooms, []);
});

test("nobody there: it says why it may be", async (t) => {
  const k = await setUp(t, []);
  assert.equal((await k.connection()).ok, false);
  await assert.rejects(k.light({ room: "Kitchen", on: true }), /no WiZ lamp was found/);
  assert.equal(k.context(), null);
});

test("a lamp's kind and its state, and what is sent for a wish", () => {
  assert.deepEqual(["ESP14_SHTW1C_01", "ESP03_SHRGB1C_31", "ESP06_SHDW1_31", "ESP10_SOCKET_06", "ESP20_DHRGB_01B", undefined].map((m) => kindOf(m).kind), ["white", "colour", "dim", "plug", "colour", "dim"]);
  assert.deepEqual(stateOf({ state: true, sceneId: 6, dimming: 50, temp: 2700 }), { on: true, brightness: 50, kelvin: 2700, colour: null, scene: "Cozy", auto: false });
  assert.equal(stateOf({ state: true, sceneId: 14, schdPsetId: 9 }).scene, null, "a rhythm, whichever scene it is at");
  assert.equal(stateOf({ state: true, sceneId: 250 }).scene, "scene 250");
  const now = { state: true, dimming: 90, temp: 2800 };
  assert.deepEqual(pilotFor(WHITE, now, { change: "brighter" }), { state: true, dimming: 100 });
  assert.deepEqual(pilotFor(WHITE, now, { change: "warmer", brightness: 50 }), { state: true, temp: 2700, dimming: 50 });
  assert.deepEqual(pilotFor(COLOUR, now, { colour: "#FF8000" }), { state: true, r: 255, g: 128, b: 0 });
  assert.deepEqual(pilotFor(COLOUR, { state: true, r: 9, g: 9, b: 9 }, { change: "warmer" }), { state: true, temp: 3750 }, "from a colour: from the middle");
  assert.deepEqual(backTo({ mac: "aa01", rssi: -50, state: true, sceneId: 0, r: 9, g: 0, b: 8, c: 0, w: 4, dimming: 50 }), { state: true, r: 9, g: 0, b: 8, c: 0, w: 4, dimming: 50 });
  assert.deepEqual(backTo({ state: true, sceneId: 4, speed: 80, dimming: 50 }), { state: true, sceneId: 4, speed: 80, dimming: 50 });
  assert.throws(() => pilotFor(WHITE, now, { colour: "#ff0000" }), /it has no colours/);
  assert.throws(() => pilotFor(DIM, now, { change: "warmer" }), /one white only/);
  assert.throws(() => pilotFor(PLUG, now, { brightness: 50 }), /it is a plug/);
  assert.deepEqual([pilotFor(PLUG, now, { on: true }), pilotFor(PLUG, now, { on: false }), pilotFor(PLUG, now, { brightness: 0 })], [{ state: true }, { state: false }, { state: false }]);
  assert.ok(scenesOf("dim").includes("Night light") && !scenesOf("dim").includes("Cozy") && !scenesOf("plug").length);
});

test("everybody is asked in each home network, not in a tunnel or in this computer itself", () => {
  const net = (address, netmask, internal = false, family = "IPv4") => ({ address, netmask, internal, family });
  assert.deepEqual(broadcasts({ wifi: [net("192.168.1.21", "255.255.255.0"), net("fe80::1", "ffff::", false, "IPv6")], lan: [net("10.4.17.3", "255.255.240.0")], vpn: [net("100.64.1.2", "255.255.255.255")], lo: [net("127.0.0.1", "255.0.0.0", true)] }), ["192.168.1.255", "10.4.31.255"]);
});

// The widget's script in a page that has only what it needs of it. focus: what has the owner's cursor.
function page(first) {
  const asked = [], told = new Map(), at = { focus: null };
  let spec = null, drawn = 0;
  const KeplerOrbit = {
    registerWidget: (w) => { spec = w; return { refresh: () => { drawn++; } }; },
    send: async (_, msg, d) => { asked.push([msg, JSON.parse(JSON.stringify(d ?? {}))]); return first; },
    on: (_, msg, fn) => told.set(msg, fn),
  };
  vm.runInNewContext(fs.readFileSync("plugins/wiz/ui/wiz.js", "utf8"), { window: { KeplerOrbit }, document: { get activeElement() { return at.focus; } } });
  return { asked, at, html: () => spec.render(), events: spec.events, drawn: () => drawn, tell: (d) => told.get("changed")(d) };
}
const input = (dataset, value, type = "text") => ({ dataset, value, type, closest: () => null });

test("the widget: a slider moved, a scene picked and a name written reach the lamps", async () => {
  const room = { id: 7, name: "Kitchen", label: "Kitchen", lamps: [{ mac: "aa01", name: null, label: "Lamp aa01", kind: "white", range: [2700, 6500], min: 10, scenes: ["Cozy"], here: true, on: true, brightness: 50, kelvin: 3000, scene: null, colour: null, auto: false }] };
  const p = page({ looked: true, failed: null, rooms: [room] });
  await new Promise(setImmediate);
  const passed = JSON.parse(/for \(const type of (\["click"[^\]]*\])\)/.exec(fs.readFileSync("vscode-extension/media/orbit.js", "utf8"))[1]);
  assert.deepEqual(Object.keys(p.events).filter((e) => !passed.includes(e)), [], "the orbit passes on every event it listens for");
  p.asked.length = 0;
  for (const i of [input({ wzSet: "brightness", room: "7" }, "35", "range"), input({ wzSet: "kelvin", room: "7" }, "4000", "range"), input({ wzSet: "scene", room: "7" }, "Cozy"), input({ wzRoom: "7" }, "Hall"), input({ wzLamp: "aa01" }, "Desk"), input({ wzPlace: "aa01" }, "8")]) { p.events.change(i); await new Promise(setImmediate); }
  assert.deepEqual(p.asked, [["set", { room: 7, want: { brightness: 35 } }], ["set", { room: 7, want: { kelvin: 4000 } }], ["set", { room: 7, want: { scene: "Cozy" } }], ["nameRoom", { room: 7, name: "Hall" }], ["nameLamp", { mac: "aa01", name: "Desk" }], ["place", { mac: "aa01", room: 8 }]]);

  // While they write, the page draws its column again for something else: their field stays as it is until they left it.
  p.at.focus = { closest: () => ({}) };
  const before = p.html();
  p.tell({ looked: true, rooms: [{ ...room, lamps: [{ ...room.lamps[0], brightness: 80 }] }] });
  assert.equal(p.html(), before);
  p.at.focus = null;
  assert.match(p.html(), /80 %/);
});
