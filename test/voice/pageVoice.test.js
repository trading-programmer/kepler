// The page's own part of a session's voice (vscode-extension/media/voice.js), with a made-up browser and app: hands-free
// is on, an answer of several sentences plays, and the owner speaks over it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../../vscode-extension/media/voice.js", import.meta.url), "utf8");
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
function node() {
  const on = {};
  return { dataset: {}, style: { setProperty() {} }, classList: { toggle() {} }, setAttribute() {}, getAttribute() {}, addEventListener(t, f) { (on[t] ??= []).push(f); },
    querySelectorAll: () => [node(), node(), node()], click() { for (const f of on.click ?? []) f({ target: this }); } };
}

// app: in the phone's app, else in a browser → what the page does with the sound and the app, once the owner speaks.
async function spokenOver(app) {
  const log = [], els = {}, posts = [], store = { getItem: () => "tab", setItem() {} };
  let events = [], proc = null;
  const window = { isSecureContext: true, ...(app && { keplerApp: { voice: (m) => log.push(`app ${m}`), sound: (a) => { if (a !== "volume") log.push(a); }, soundNext: () => log.push("next"), onAudio: null } }) };
  class Audio { addEventListener() {} play() { if (this.src?.startsWith("blob")) log.push("play"); return Promise.resolve(); } pause() { log.push("pause"); } }
  class AudioContext { createScriptProcessor() { return proc = { connect() {} }; } createMediaStreamSource() { return { connect() {} }; } async resume() {} close() {} }
  vm.runInNewContext(src, { window, Audio, AudioContext, console, setTimeout, clearTimeout, crypto, Blob, sessionStorage: store, localStorage: store,
    URL: { createObjectURL: () => "blob:x", revokeObjectURL() {} }, atob: (s) => Buffer.from(s, "base64").toString("latin1"),
    document: { documentElement: { dataset: {} } }, navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } },
    fetch: async (url) => ({ ok: true, json: async () => (/owner-voice/.test(url) ? { on: false, learned: [], model: { state: "ready" } } : { events: events.splice(0) }) }) });
  const v = window.KeplerVoice.mount({ el: (id) => (els[id] ??= node()), post: (m) => posts.push(m), key: () => "s1", title: () => "Builds", onSpeak() {}, showError: assert.fail });
  const hears = async () => { if (app) window.keplerApp.onAudio(new Int16Array(3200)); else proc.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048) } }); await tick(20); };
  v.setMeta({ key: "s1", voice: null }, true);
  els.vHands.click();
  await tick(app ? 5 : 20);
  await hears();
  v.setMeta({ key: "s1", voice: "hands", voiceAt: posts.find((p) => p.type === "voice").client }, true);
  v.onItem({ id: "a", kind: "text", text: "x", streaming: true, heard: true }, null);
  for (let i = 0; i < 3; i++) v.onTalk({ key: "s1", id: "a", audio: "AAAA" });
  await tick();
  assert.ok(log.includes("play"), "the answer plays");
  log.length = 0;
  events = [{ type: "speech" }];
  await hears();
  return log;
}

test("the owner speaks over an answer: it pauses", async () => {
  assert.deepEqual(await spokenOver(false), ["pause"]);
});

test("in the app too, and the microphone they speak into stays on", async () => {
  assert.deepEqual(await spokenOver(true), ["pause"]);
});
