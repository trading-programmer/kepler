// Several Keplers in the phone's list (media/keplers.js): what a tap in a Kepler's sheet does here, or on that Kepler's page,
// and the line of a plugin's station under a Kepler's name while it is at work.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const CODE = fs.readFileSync(new URL("../../vscode-extension/media/keplers.js", import.meta.url), "utf8");
const LINE = { id: "plugin:voice-studio:studio", title: "Voice", note: "Lena", button: "Change" };
const data = (busy) => ({ sessions: [], gauges: [], lines: [{ ...LINE, busy }] });

function phone() {
  const sent = [], sheets = [], window = {};
  vm.runInNewContext(CODE, { window, setTimeout, clearTimeout });
  const many = window.KeplerMany({ app: { guest: "", toGuest: (id, act) => sent.push([id, act]) }, esc: String, own: () => data("Making Anna's voice, 2 of 6"), redraw() {}, sheet: (html) => sheets.push(html) });
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [{ id: "b", name: "Milo", state: "on", data: data(null) }] });
  return { many, sent, sheets };
}
// A tap on the button that carries data-kdo.
const tap = (act) => ({ target: { closest: (sel) => (sel === "[data-kdo]" ? { dataset: { kdo: act } } : null) } });
const plain = (v) => JSON.parse(JSON.stringify(v));

test("a station's line in the sheet opens it on the Kepler it belongs to", () => {
  const { many, sent, sheets } = phone();
  many.openBox("a");
  assert.match(sheets.at(-1), /Voice<small>Lena<\/small>.*data-kdo="station:plugin:voice-studio:studio">Change/s);
  assert.deepEqual(plain(many.click(tap("station:plugin:voice-studio:studio"))), { do: "station", id: LINE.id });
  many.openBox("b");
  assert.equal(many.click(tap("station:plugin:voice-studio:studio")), null);
  assert.deepEqual(plain(sent), [["b", { do: "station", id: LINE.id }]]);
});

test("at work it says so under the Kepler's name, and a tap leads there", () => {
  const { many, sent } = phone(), [a, b] = many.keplers();
  assert.match(many.head(a), /class="t-kbusy" data-tk="a" data-tst="plugin:voice-studio:studio"><i><\/i>Making Anna's voice, 2 of 6</);
  assert.doesNotMatch(many.head(b), /t-kbusy/);
  assert.deepEqual(plain(many.station("a", LINE.id)), { do: "station", id: LINE.id, at: "busy" });
  assert.equal(many.station("b", LINE.id), null);
  assert.deepEqual(plain(sent), [["b", { do: "station", id: LINE.id, at: "busy" }]]);
  assert.equal(many.name(), "Juno");
});

test("a Kepler that is away, or older and without lines, shows none", () => {
  const { many } = phone();
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [{ id: "b", name: "Milo", state: "off", data: data("Making a voice") }, { id: "c", name: "Nova", state: "on", data: { sessions: [], gauges: [] } }] });
  for (const k of many.keplers().slice(1)) assert.doesNotMatch(many.head(k), /t-kbusy/);
  many.openBox("c");
});

test("the settings are each Kepler's own: here from its sheet, another's on its page, and it says why one cannot be opened", () => {
  const { many, sent, sheets } = phone(), on = { ...data(null), settings: true };
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [{ id: "b", name: "Milo", state: "on", data: on }, { id: "c", name: "Nova", state: "off", data: on }, { id: "d", name: "Vega", state: "on", data: data(null) }] });
  assert.deepEqual(plain(many.settings()), [{ id: "b", name: "Milo", why: null }, { id: "c", name: "Nova", why: "not reachable" }, { id: "d", name: "Vega", why: "needs an update" }]);
  many.openSettings("b");
  many.openBox("b");
  assert.match(sheets.at(-1), /Settings<\/div><button type="button" data-kdo="settings">Open/);
  assert.equal(many.click(tap("settings")), null);
  assert.deepEqual(plain(sent), [["b", { do: "settings" }], ["b", { do: "settings" }]]);
  many.openBox("d");
  assert.doesNotMatch(sheets.at(-1), /data-kdo="settings"/);
});
