// Offline listening through Kepler's own paths, on a fake binding and a small model downloaded by a fake fetch (no real
// model, no network): assistant/stt.js picks the provider at every call and corrects to the configured vocabulary,
// falling back to Whisper only as the guard says; Settings refuses "local" until the model is whole, downloads and
// removes it, loads and lets go of the recognizer as the choice changes; the setup's listening step does the same.
import { alone } from "../../assistant/sttCorrect.js";
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import axios from "axios";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import { sttProvider, transcribe, openaiKey, vocabularyPrompt, vocabularyTerms, setSttProvider } from "../../assistant/stt.js";
import { createOfflineStt, _useOfflineSttForTests } from "../../assistant/sttLocal.js";
import { createSttModel } from "../../assistant/sttModel.js";
import createSettingsRouter, { connections } from "../../api/settings.js";
import createSetupRouter from "../../api/setup.js";

const logs = [];
mock.method(console, "log", (...a) => logs.push(a.join(" ")));
mock.method(console, "warn", (...a) => logs.push(a.join(" ")));

const cfg = getConfig();
const saved = structuredClone(cfg);
const savedKey = process.env.OPENAI_API_KEY;
delete process.env.OPENAI_API_KEY;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-stt-offline-"));

// The model: four small files; the fetch serves them.
const CONTENT = { "tokens.txt": Buffer.from("▁the 0\n▁stop 1\n"), "encoder.onnx": Buffer.from("encoder"), "decoder.onnx": Buffer.from("decoder"), "joiner.onnx": Buffer.from("joiner") };
const spec = (file) => ({ file, size: CONTENT[file].length, sha256: createHash("sha256").update(CONTENT[file]).digest("hex") });
const MODEL = {
  name: "Test model", folder: "test-model", revision: "r1", base: "https://models.example.com/r1",
  files: { tokens: spec("tokens.txt"), joiner: spec("joiner.onnx"), decoder: spec("decoder.onnx"), encoder: spec("encoder.onnx") },
};
const fetchImpl = async (url) => new Response(CONTENT[url.split("/").pop()]);

// The binding: recognizers counted, each decode answering the next text.
const texts = [];
let created = 0;
const binding = {
  OfflineRecognizer: {
    async createAsync() {
      created++;
      return { createStream: () => ({ acceptWaveform() {} }), decodeAsync: async () => ({ text: texts.shift() ?? "" }) };
    },
  },
};
const model = createSttModel({ dir: root, model: MODEL, fetchImpl });
_useOfflineSttForTests(createOfflineStt({ model, sherpa: () => binding }));

// Whisper, when it is asked: what it got and what it answers.
const whisper = [];
mock.method(axios, "post", async (url, form, opts) => { whisper.push({ url, auth: opts.headers.Authorization }); return { data: { text: "Hello from Whisper." } }; });

const app = express();
app.use(express.json());
app.use("/api", createSettingsRouter({ copilotModels: async () => [] }));
app.use(createSetupRouter({ exit: () => {}, login: () => ({ ok: false }), copilot: async () => ({ cli: { ok: false }, user: null }), copilotModels: async () => [] }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const choose = (provider) => call("PATCH", "/api/settings", { changes: { "voice.stt.provider": provider } });

after(() => {
  server.close();
  _useOfflineSttForTests(null);
  persistConfig(saved);
  if (savedKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = savedKey;
  fs.rmSync(root, { recursive: true, force: true });
});

// A 16 kHz PCM WAV of silence.
function wav(n = 160) {
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0, "ascii"); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8, "ascii"); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36, "ascii"); b.writeUInt32LE(n * 2, 40);
  return b;
}

test("the provider: openai unless set, local and none known, anything else refused", () => {
  delete cfg.voice;
  assert.equal(sttProvider(), "openai");
  assert.equal(sttProvider({ voice: { stt: { provider: "local" } } }), "local");
  assert.throws(() => sttProvider({ voice: { stt: { provider: "vosk" } } }), /"vosk" is unknown: use openai, local, none/);
});

test("Settings: offline refused while its model is missing, downloaded, then picked and warmed", async () => {
  cfg.voice = { tts: { provider: "none" }, stt: { provider: "openai" } };
  let r = await choose("local");
  assert.equal(r.status, 400);
  assert.match(r.data.errors["voice.stt.provider"], /not downloaded yet/);
  assert.equal(cfg.voice.stt.provider, "openai");
  r = await call("GET", "/api/settings/stt-model");
  assert.deepEqual([r.data.state, r.data.support], ["absent", { ok: true }]);
  r = await call("POST", "/api/settings/stt-model");
  assert.equal(r.status, 202);
  await model.download(); // the one the POST started
  assert.equal((await call("GET", "/api/settings/stt-model")).data.state, "ready");
  r = await choose("local");
  assert.equal(r.status, 200);
  assert.equal(cfg.voice.stt.provider, "local");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(created, 1, "picked: the recognizer loads before the first utterance");
  const voice = connections().find((c) => c.id === "voice");
  assert.equal(voice.ok, true);
  assert.match(voice.detail, /listening: this computer \(offline\)/);
});

test("transcribe() on this computer: the vocabulary from the config, corrected", async () => {
  cfg.voice = { stt: { provider: "local", vocabulary: ["Bosco Navigator"] } };
  assert.match(vocabularyPrompt(), /Kepler, Alex Morgan, Claude Code, VS Code, Git\. Bosco Navigator\.$/);
  assert.deepEqual(vocabularyTerms(), ["Kepler", "Alex Morgan", "Claude Code", "VS Code", "Git", "Bosco Navigator"]);
  texts.push("Hey Keppler, ask Alex Morgen about the Bosko Navigator.");
  assert.equal(await transcribe(wav()), "Hey Kepler, ask Alex Morgan about the Bosco Navigator.");
  assert.equal(whisper.length, 0);
  assert.equal(created, 1, "warm: the same recognizer");
});

test("offline is offline: what it cannot read is transliterated, an OpenAI key or not", async () => {
  cfg.voice = { stt: { provider: "local" } };
  texts.push("Стоп");
  assert.equal(await transcribe(wav()), "Stop");
  texts.push("Привет как дела");
  assert.equal(await transcribe(wav()), "Privet kak dela");
  process.env.OPENAI_API_KEY = "sk-openai-test-0123456789";
  texts.push("Привет как дела");
  assert.equal(await transcribe(wav(), { filename: "audio.wav", contentType: "audio/wav" }), "Privet kak dela");
  assert.equal(whisper.length, 0);
  delete process.env.OPENAI_API_KEY;
});

test("what is always misheard is put right, by the owner's own list, and is no word to correct others to", async () => {
  cfg.voice = { stt: { provider: "local", vocabulary: ["Wakeword = Wakeboard, weight word", "Grafana"] } };
  assert.deepEqual(vocabularyTerms().slice(-2), ["Wakeword", "Grafana"]);
  assert.match(vocabularyPrompt(), /Git\. Wakeword, Grafana\.$/);
  texts.push("The wakeboard and the Weight-Word, but no Wakeboarder.");
  assert.equal(await transcribe(wav()), "The Wakeword and the Wakeword, but no Wakeboarder.");
});

test("Kepler One is written as its name, and \"Kepler ohne\" stays where it is meant", async () => {
  cfg.voice = { stt: { provider: "local" } };
  for (const [heard, meant] of [["Starte Kepler ohne", "Starte Kepler One"], ["Kepler ohne starten.", "Kepler One starten."], ["Mach mal Kepler ohne auf", "Mach mal Kepler One auf"], ["Kepler ohne, bitte", "Kepler One, bitte"],
    ["Start a Kepler one.", "Start a Kepler One."], ["Close Kepler on it", "Close Kepler One"], ["Läuft Kepler ohne Plugins?", "Läuft Kepler ohne Plugins?"], ["Kepler ohne anderes Mikrofon", "Kepler ohne anderes Mikrofon"]]) {
    texts.push(heard);
    assert.equal(await transcribe(wav()), meant);
  }
});

test("a thank-you said alone is written in the owner's language, one in a sentence as it is", () => {
  assert.deepEqual([alone("Thank you.", "de"), alone("Thank you.", "en"), alone("Thank you for that", "de"), alone("", "de")], ["Danke.", "Thank you.", "Thank you for that", ""]);
  assert.deepEqual(["So look.", "Help menu.", "Kids help menu.", "Kepler won by Empton.", "So look at this file"].map((t) => alone(t, "de")), ["Zurück.", "Hauptmenü.", "Geh ins Hauptmenü.", "Kepler One beenden.", "So look at this file"], "short orders heard so at an Echo");
  assert.deepEqual(["Hmm.", "Mm.", "Mm", "Uh.", "Äh...", "Oh.", "Mh.", "Mhm.", "Um.", "Hm, ja.", "Um acht.", "Er", "Oh nein"].map((t) => alone(t, "de")), ["", "", "", "", "", "", "", "", "Um.", "Hm, ja.", "Um acht.", "Er", "Oh nein"], "a hum or a yawn is no sentence");
  assert.equal(alone("Um.", "en"), "");
});

test("a switch holds from the next utterance on; the recognizer is let go and comes back", async () => {
  process.env.OPENAI_API_KEY = "sk-openai-test-0123456789";
  assert.equal((await choose("openai")).status, 200);
  assert.equal(await transcribe(wav()), "Hello from Whisper.");
  assert.equal(whisper.length, 1);
  delete process.env.OPENAI_API_KEY;
  assert.throws(() => openaiKey(), /OPENAI_API_KEY is not set/);
  setSttProvider("local");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(created, 2, "let go on the switch away, loaded again on the switch back");
  assert.throws(() => openaiKey(), /OPENAI_API_KEY is not set/);
  assert.equal((await choose("none")).status, 200);
  await assert.rejects(transcribe(wav()), /Speech input is off/);
});

test("the model is removed only while it is not the choice", async () => {
  cfg.voice = { stt: { provider: "local" } };
  let r = await call("DELETE", "/api/settings/stt-model");
  assert.equal(r.status, 409);
  assert.match(r.data.error, /switch Listening to OpenAI or Off first/);
  cfg.voice.stt.provider = "none";
  r = await call("DELETE", "/api/settings/stt-model");
  assert.deepEqual([r.status, r.data.state], [200, "absent"]);
  assert.ok(!fs.existsSync(model.folder));
  cfg.voice.stt.provider = "local";
  assert.match(connections().find((c) => c.id === "voice").detail, /its model is not downloaded/);
  await assert.rejects(transcribe(wav()), /not downloaded/);
});

test("the setup's listening step: offline once the model is whole", async () => {
  cfg.voice = { stt: { provider: "none" } };
  const pick = () => call("PUT", "/api/setup/listening", { provider: "local" });
  let r = await pick();
  assert.equal(r.status, 400);
  assert.match(r.data.error, /not downloaded yet/);
  r = await call("POST", "/api/setup/stt-model");
  assert.equal(r.status, 200);
  assert.equal(r.data.state, "downloading");
  await model.download();
  assert.equal((await call("GET", "/api/setup/stt-model")).data.state, "ready");
  r = await pick();
  assert.equal(r.status, 200);
  assert.equal(cfg.voice.stt.provider, "local");
});
