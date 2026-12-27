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
  assert.match(sheets.at(-1), /data-kdo="station:plugin:voice-studio:studio" aria-label="Voice, Lena, Change"[^>]*>.*<span>Voice<\/span><em>Lena<\/em>/s);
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
  assert.match(sheets.at(-1), /<button type="button" data-kdo="settings"[^>]*>.*<span>Settings<\/span>/s);
  assert.equal(many.click(tap("settings")), null);
  assert.deepEqual(plain(sent), [["b", { do: "settings" }], ["b", { do: "settings" }]]);
  many.openBox("d");
  assert.doesNotMatch(sheets.at(-1), /data-kdo="settings"/);
});

test("the sheet: the plans' use in numbers, a name changed with the pen, a switch that leaves it open, and what is wrong on top", async () => {
  const sent = [], sheets = [], named = [], drawn = [], window = {};
  vm.runInNewContext(CODE, { window, setTimeout, clearTimeout });
  const many = window.KeplerMany({ app: { guest: "", toGuest: (id, act) => sent.push([id, act]), rename: (id, name) => named.push([id, name]) }, esc: String, own: () => data(null), redraw: () => drawn.push(1), sheet: (html) => sheets.push(html) });
  const far = { ...data(null), sessions: [{ key: "j", title: "Nova", owner: true, status: "working" }, { key: "w", status: "working" }], gauges: [{ label: "5h", name: "Claude, the 5-hour window", percent: 59, tone: "#7CC8FF", note: "resets in 59 min" }, { label: "Week", name: "Claude, the week", percent: 84, tone: "#FFB86B", note: "" }], vpn: { cls: "off", text: "VPN off" }, red: 2, hidden: 3 };
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [{ id: "b", name: "Milo", state: "on", data: far }] });
  many.openBox("b");
  const html = sheets.at(-1);
  assert.match(html, /data-assistant="b\|j"/, "the assistant's own session is one tap away here, too");
  assert.match(html, /<h2>Milo<\/h2><small>1 working<\/small>/, "his own is not counted");
  assert.match(html, /<div class="t-bt" style="--p: 59%; --c: #7CC8FF"[^>]*><span>5 hours<\/span><b>59<small>%<\/small><\/b><u><\/u><p>resets in 59 min<\/p>/);
  assert.match(html, /<div class="t-bt hot" style="--p: 84%/);
  assert.ok(html.indexOf("2 red pipelines") < html.indexOf(">Voice<"));
  assert.match(html, /data-kdo="vpn" aria-label="VPN, Connect, it is not connected"/);
  assert.doesNotMatch(html, /<input/, "the name is no open field any more");
  assert.deepEqual(plain(many.click({ target: { closest: (sel) => (sel === "[data-kpen]" ? {} : null) } })), { do: "typing" });
  assert.match(sheets.at(-1), /<input data-kname maxlength="24" value="Milo"/);
  many.rename({ target: { matches: (sel) => sel === "[data-kname]", value: " Mila " } });
  assert.deepEqual(plain(named), [["b", "Mila"]]);
  await new Promise((r) => { setTimeout(r, 300); });
  assert.doesNotMatch(sheets.at(-1), /<input/);
  many.click({ target: { closest: (sel) => (sel === "[data-kpen]" ? {} : null) } });
  many.rename({ target: { matches: (sel) => sel === "[data-kname]", value: "Milo" } });
  await new Promise((r) => { setTimeout(r, 300); });
  assert.deepEqual([named.length, /<input/.test(sheets.at(-1))], [1, false], "left as it was: nothing to tell, and the field goes all the same");
  const before = sheets.length;
  assert.equal(many.click(tap("only")), null);
  assert.deepEqual([sheets.length, drawn.length > 0], [before, true], "the list behind it follows, the sheet stays");
  many.openBox("b");
  assert.match(sheets.at(-1), /aria-checked="true" data-kdo="only"/);
});

test("one Kepler has its area like several have, from the start; what only tells them apart is left out", () => {
  const sheets = [], window = {};
  vm.runInNewContext(CODE, { window, setTimeout, clearTimeout });
  const mount = (app) => window.KeplerMany({ app, who: () => "Juno", esc: String, own: () => ({ ...data(null), settings: true }), redraw() {}, sheet: (html) => sheets.push(html) });
  const many = mount({ guest: "", toGuest() {} }), look = () => {
    const [k] = many.keplers();
    assert.deepEqual([many.keplers().length, many.several(), many.name()], [1, false, null]);
    assert.match(many.head(k), /class="t-kh"[^>]*><b>Juno<\/b>.*aria-label="New session on Juno"/s);
    assert.deepEqual(plain(many.start(k.id)), { do: "new" });
    assert.deepEqual(plain(many.merge([{ key: "s" }]).map((s) => [s.key, s.of.id, many.away(s)])), [["s", k.id, false]]);
    many.openBox(k.id);
    assert.match(sheets.at(-1), /data-kdo="settings"/);
    assert.doesNotMatch(sheets.at(-1), /Main Kepler|data-kdo="only"/);
  };
  look(); // before the app has said anything
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [] });
  look();
  assert.deepEqual(plain(mount(null).keplers()), [], "outside of the app there is no such list");
});

test("one Kepler alone: its list stays when the server is away, its tablet chip says all, and the pen waits for the app's name", () => {
  const sheets = [], window = {}, off = { ...data("Making Anna's voice, 2 of 6"), offline: true };
  vm.runInNewContext(CODE, { window, setTimeout, clearTimeout });
  let own = off;
  const many = window.KeplerMany({ app: { guest: "", toGuest() {} }, who: () => "Juno", esc: String, own: () => own, redraw() {}, sheet: (html) => sheets.push(html) }), other = { id: "b", name: "Milo", state: "on", data: data(null) };
  assert.equal(many.merge([{ key: "s" }]).length, 1);
  own = { ...off, offline: false, vpn: { cls: "off", text: "VPN" }, red: 1, asks: 1, signIn: { code: "ABCD1234" } };
  many.openBox("own");
  assert.doesNotMatch(sheets.at(-1), /data-kpen/);
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [] });
  many.openBox("a");
  assert.match(sheets.at(-1), /data-kpen/);
  assert.match(many.rows(), /VPN off.*1 red.*Teams sign-in.*asks 1.*class="t-kbusy" data-tk="a" data-tst="plugin:voice-studio:studio"/s);
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [other] });
  own = off;
  assert.equal(many.merge([{ key: "s" }]).length, 0, "beside another one that is there, the one away has none");
});

test("the Teams sign-in has a line of its own with the code, here and on another Kepler; an older one only says so", () => {
  const { many, sent, sheets } = phone(), kepler = (id, signIn) => ({ id, name: id, state: "on", data: { ...data(null), signIn } });
  many.take({ main: "a", self: { id: "a", name: "Juno" }, others: [kepler("b", { code: "ABCD1234" }), kepler("c", true)] });
  many.openBox("b");
  assert.match(sheets.at(-1), /data-kdo="signin" aria-label="Teams sign-in, ABCD1234, copies the code/);
  assert.doesNotMatch(sheets.at(-1), /Waiting there/);
  many.click(tap("signin"));
  assert.deepEqual(plain(sent), [["b", { do: "signin" }]]);
  many.openBox("c");
  assert.match(sheets.at(-1), /Waiting there<\/span><em>Teams sign-in/);
});

// One page draws both: a class of the sheet that the chat has too gives its button there the sheet's look.
test("the classes of a Kepler's sheet are none of the chat's", () => {
  const read = (f) => fs.readFileSync(new URL(`../../vscode-extension/media/${f}`, import.meta.url), "utf8");
  const classes = (src) => new Set(src.match(/\bt-[a-z]+\b/g));
  const chat = classes(read("session.js") + read("session.html"));
  assert.ok(chat.has("t-bg"), "the chat's own are found");
  assert.deepEqual([...classes(CODE)].filter((c) => chat.has(c)), []);
});
