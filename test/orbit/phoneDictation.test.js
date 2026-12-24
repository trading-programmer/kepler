// The phone app's microphone button (media/host-client.js, assistant/dictation.js createPageDictation): who writes down what
// is dictated, the server says at each start — the phone by itself, or Kepler, which gets the sound piece by piece.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createPageDictation } from "../../assistant/dictation.js";

const CLIENT = fs.readFileSync(new URL("../../vscode-extension/media/host-client.js", import.meta.url), "utf8");
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

// The page in the app, its server the real page dictation on a made-up recognizer: each byte it gets is a word.
function phone({ by = "kepler", slow = 0, fails = false, goneMs = 5000 } = {}) {
  const asked = [], app = [], got = [], lives = [];
  const d = createPageDictation({ by: () => by, goneMs, offline: async ({ onText, onError }) => {
    const l = { words: [], closed: false }; lives.push(l);
    return { audio(b) { l.words.push(...Buffer.from(b).toString().split("").filter((c) => c.trim())); if (fails) onError("a stretch of it was lost"); onText(l.words.join(" ")); }, settle: async () => `${l.words.join(" ")}.`, close() { l.closed = true; } };
  } });
  const answer = async (url, { method = "GET", body } = {}) => {
    asked.push(`${method} ${url.replace(/[0-9a-f-]{36}/, "ID")}`);
    await tick(slow);
    const id = /page\/([^/]+)/.exec(url)?.[1];
    if (method === "DELETE") return d.cancel(id);
    if (url.endsWith("/stop")) return d.stop(id);
    return id ? d.audio(id, Buffer.from(await body.arrayBuffer())) : d.start();
  };
  const window = { addEventListener() {}, postMessage: (m) => { if (m.type === "dictation") got.push(m); }, KeplerHost: { mic: (on) => app.push(`mic ${on}`), dictate: (a) => app.push(`device ${a}`) } };
  const document = { currentScript: { dataset: { page: "orbit", transport: "app" } }, hidden: false, addEventListener() {}, querySelector: () => null, documentElement: { dataset: {} }, head: { append() {} }, createElement: () => ({ style: {} }) };
  vm.runInNewContext(CLIENT, { window, document, URLSearchParams, URL, Uint8Array, Int16Array, Array, JSON, Blob, atob, Date, Math, setTimeout, setInterval: () => 0, crypto, console, screen: { width: 400, height: 800 },
    location: { search: "", origin: "http://127.0.0.1", href: "http://127.0.0.1/orbit", reload() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    EventSource: class { addEventListener() {} },
    fetch: async (url, o) => { try { const v = await answer(url, o); return { ok: true, status: 200, json: async () => v }; } catch (e) { return { ok: false, status: e.status ?? 500, json: async () => ({ error: e.message }) }; } } });
  const vscode = window.acquireVsCodeApi();
  return { asked, app, got, lives, d, press: (action) => vscode.postMessage({ type: "dictate", action, pane: 1 }), says: (t) => window.keplerOrbit.micAudio(btoa(t), null), breaks: (e) => window.keplerOrbit.micAudio(null, e), shown: (on) => window.keplerOrbit.visible(on),
    states: () => got.map((m) => [m.state, m.text ?? m.error ?? null]) };
}

test("Kepler writes it down: what is said before the server answers counts too, the text grows, the stop settles it", async () => {
  const p = phone({ slow: 10 });
  p.press("start");
  p.says("ab");
  await tick(60);
  p.says("c");
  await tick(40);
  p.press("stop");
  await tick(60);
  assert.deepEqual(p.app, ["mic true", "mic false"]);
  assert.deepEqual(p.states(), [["recording", null], ["live", "a b"], ["live", "a b c"], ["idle", "a b c."]]);
  assert.equal(p.got[0].pane, 1);
});

test("the phone's own recognition where the settings say so: the microphone is given back to it", async () => {
  const p = phone({ by: "device" });
  p.press("start");
  await tick(40);
  p.press("stop");
  assert.deepEqual(p.app, ["mic true", "mic false", "device start", "device stop"]);
});

test("what was sounding at the stop is still written, a second stop changes nothing, and a page put away ends it", async () => {
  const p = phone({ slow: 15 });
  p.press("start");
  await tick(50);
  p.says("a");
  p.says("b");
  p.shown(false);
  p.press("stop");
  await tick(120);
  assert.deepEqual(p.states().at(-1), ["idle", "a b."]);
  assert.equal(p.asked.filter((x) => x.endsWith("/stop")).length, 1);
});

test("thrown away, even before the server answered: nothing is left listening; a broken microphone says why", async () => {
  const p = phone({ slow: 20 });
  p.press("start");
  p.press("cancel");
  await tick(90);
  assert.deepEqual(p.asked, ["POST /api/dictation/page", "DELETE /api/dictation/page/ID"]);
  assert.equal(p.lives[0].closed, true);
  p.press("start");
  await tick(50);
  p.breaks("the microphone broke off (-3)");
  assert.deepEqual(p.states().at(-1), ["idle", "the microphone broke off (-3)"]);
});

test("a page that is gone keeps no dictation open; a stretch that fails is said once, the rest goes on", async () => {
  const p = phone({ fails: true, goneMs: 60 }), { id } = await p.d.start();
  assert.deepEqual(p.d.audio(id, Buffer.from("a")), { text: "a", error: "a stretch of it was lost" });
  assert.deepEqual(p.d.audio(id, Buffer.from("b")), { text: "a b", error: "a stretch of it was lost" });
  await tick(100);
  assert.equal(p.lives[0].closed, true);
  assert.throws(() => p.d.audio(id, Buffer.from("c")), (e) => e.status === 410);
});
