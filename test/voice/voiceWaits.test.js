// A voice choice made before what it needs is downloaded (assistant/voiceWaits.js): kept by the server, saved once it can
// hold, the owner's own voice before any other, and dropped as soon as something else is picked — from Settings and from
// the setup.
import { test, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import createSettingsRouter from "../../api/settings.js";
import createSetupRouter from "../../api/setup.js";
import { _useOfflineSttForTests } from "../../assistant/sttLocal.js";
import { _useLocalTtsForTests } from "../../assistant/ttsLocal.js";
import { settleWaits, waiting } from "../../assistant/voiceWaits.js";

mock.method(console, "log", () => {});
mock.method(console, "warn", () => {});
const saved = structuredClone(getConfig()), cfg = getConfig();
const nothing = () => {};

// This computer: which voices can speak, whether the speech model is there, whether any of it runs here at all.
const here = { speaks: [], offered: [], model: false, runs: true };
const why = (id) => (here.speaks.includes(id) ? null : "not here");
_useLocalTtsForTests({
  problem: why, choices: () => here.offered, support: () => ({ ok: here.runs, detail: "not on this computer" }), live: { support: () => ({ ok: false }), status: () => ({ state: "absent" }) },
  state: () => ({ voices: [], starters: [], phonemizer: { state: "absent" } }), warm: async () => {}, release: nothing,
});
_useOfflineSttForTests({ problem: () => (here.model ? null : "The model is not downloaded yet"), support: () => ({ ok: here.runs, detail: "not on this computer" }), state: () => ({ state: here.model ? "ready" : "downloading" }), warm: async () => {}, release: nothing });

const app = express();
app.use(express.json());
app.use("/api", createSettingsRouter({ copilotModels: async () => [] }));
app.use(createSetupRouter({ exit: nothing, copilot: async () => ({ cli: { ok: false }, user: null }), copilotModels: async () => [] }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const call = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
const pick = (path, value, wait = true) => call("PATCH", "/api/settings", { changes: { [path]: value }, wait });
const SPEECH = "voice.tts.provider", LISTENING = "voice.stt.provider";

beforeEach(async () => {
  Object.assign(here, { speaks: [], offered: [{ id: "grace", language: "en" }, { id: "paul", language: "de" }], model: false, runs: true });
  cfg.identity = { ...cfg.identity, language: "de" };
  cfg.setup = { ...cfg.setup, steps: {} };
  cfg.voice = { tts: { provider: "openai", voice: "fable" }, stt: { provider: "openai" } };
  for (const step of ["voice", "listening"]) await call("DELETE", `/api/setup/wait/${step}`);
});
after(() => {
  server.close();
  _useLocalTtsForTests(null);
  _useOfflineSttForTests(null);
  persistConfig(saved);
});

test("picked too early it is kept, not refused, and saved once it can hold: nobody has to have the page open", async () => {
  assert.equal((await pick(LISTENING, "local", false)).status, 400, "without wait it is refused as ever");
  const r = await pick(LISTENING, "local");
  assert.deepEqual([r.status, r.data.waits, cfg.voice.stt.provider], [200, { [LISTENING]: "local" }, "openai"]);
  settleWaits();
  assert.equal(cfg.voice.stt.provider, "openai", "still downloading");
  here.model = true;
  assert.equal((await call("GET", "/api/settings/stt-model")).data.state, "ready");
  assert.deepEqual([cfg.voice.stt.provider, waiting()], ["local", {}], "saved before a page hears that it is there");
});

test("speaking here: the voice that is set comes before any other, else one in the owner's language", async () => {
  cfg.voice.tts.localVoice = "my-own"; // only its phonemizer is missing
  await pick(SPEECH, "local");
  here.speaks = ["grace", "paul", "my-own"];
  settleWaits();
  assert.deepEqual([cfg.voice.tts.provider, cfg.voice.tts.localVoice], ["local", "my-own"]);

  cfg.voice.tts = { provider: "openai" };
  here.speaks = [];
  await pick(SPEECH, "local");
  here.speaks = ["stand-in", "grace"]; // one that only stands in for a live voice is not offered
  settleWaits();
  assert.equal(cfg.voice.tts.localVoice, "grace");

  cfg.voice.tts = { provider: "openai" };
  here.speaks = ["grace", "paul"];
  await pick(SPEECH, "local"); // nothing to wait for
  assert.deepEqual([cfg.voice.tts.provider, cfg.voice.tts.localVoice, waiting()], ["local", "paul", {}]);
});

test("another choice drops the one that waits; where nothing can be downloaded, it is refused and says why", async () => {
  await pick(LISTENING, "local");
  await pick(LISTENING, "none");
  here.model = true;
  settleWaits();
  assert.equal(cfg.voice.stt.provider, "none");
  Object.assign(here, { model: false, runs: false });
  const r = await pick(LISTENING, "local");
  assert.deepEqual([r.status, r.data.errors[LISTENING], waiting()], [400, "The model is not downloaded yet", {}]);
});

test("the setup: one goes on while it downloads, the step is done once it is there, and starting waits for it", async () => {
  let r = await call("PUT", "/api/setup/voice", { provider: "local", wait: true });
  assert.deepEqual([r.status, r.data.waiting, r.data.steps.voice], [200, ["voice"], undefined]);
  r = await call("PUT", "/api/setup/listening", { provider: "local", wait: true });
  assert.deepEqual(r.data.waiting, ["voice", "listening"]);
  here.speaks = ["paul"];
  await call("GET", "/api/setup/tts-voices");
  r = await call("GET", "/api/setup/state");
  assert.deepEqual([r.data.waiting, !!r.data.steps.voice, r.data.voice.tts.localVoice], [["listening"], true, "paul"]);

  // Back in the step, and another mind: what is picked there and not saved yet is not written over.
  r = await call("DELETE", "/api/setup/wait/listening");
  here.model = true;
  settleWaits();
  assert.deepEqual([r.data.waiting, cfg.voice.stt.provider, cfg.setup.steps.listening], [[], "openai", undefined]);
  here.model = false;
  await call("PUT", "/api/setup/listening", { provider: "local", wait: true });
  r = await call("POST", "/api/setup/step/listening", { skipped: true });
  assert.deepEqual(r.data.waiting, [], "skipped");
});
