// Offline speech (assistant/ttsLocal.js, assistant/phonemizer.js) on a fake binding, a fake phonemizer and small files:
// the npm package unpacked safely, a Piper voice made readable for sherpa-onnx without touching the owner's file,
// folders that hold no voice named with why, and the way through Kepler: Settings and the setup refuse "local" until a
// voice is there, download and remove a starter voice, and synthesize() speaks with it.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import { createPhonemizer, unpackTgz } from "../../assistant/phonemizer.js";
import { createSttModel } from "../../assistant/sttModel.js";
import { codePoints, createLocalTts, metadataBytes, onnxMetadata, pronounced, tokenTable, _useLocalTtsForTests } from "../../assistant/ttsLocal.js";
import { synthesize, synthesizeToFile, ttsConfig } from "../../assistant/tts.js";
import createSettingsRouter, { connections } from "../../api/settings.js";
import createSetupRouter from "../../api/setup.js";

const logs = [];
mock.method(console, "log", (...a) => logs.push(a.join(" ")));
mock.method(console, "warn", (...a) => logs.push(a.join(" ")));

const cfg = getConfig(), saved = structuredClone(cfg);
const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-tts-local-"));
const dir = path.join(root, "voices"), cache = path.join(root, "cache");

// ── what the downloads serve ──
function tar(entries) {
  const blocks = entries.flatMap(({ name, body = "", type = "0" }) => {
    const h = Buffer.alloc(512), data = Buffer.from(body);
    h.write(name, 0); h.write(`${data.length.toString(8).padStart(11, "0")}\0`, 124); h.write(type, 156); h.write("ustar\0", 257);
    return [h, data, Buffer.alloc((512 - (data.length % 512)) % 512)];
  });
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}
const CONFIG = {
  audio: { sample_rate: 22050 }, espeak: { voice: "de" }, phoneme_type: "espeak", num_speakers: 1,
  inference: { noise_scale: 0.5, length_scale: 1.1, noise_w: 0.3 },
  phoneme_id_map: { _: [0], "^": [1], $: [2], " ": [3], "?": [4], a: [5], "ɪ": [6], "aɪ": [7], "ʊ": [8], "ɐ": [9], n: [10] },
};
const ONNX = Buffer.concat([Buffer.from([0x08, 0x08]), Buffer.from([0x3a, 0x03, 1, 2, 3])]); // ir_version 8, a graph of three bytes
const CONTENT = {
  "phonemizer.tgz": tar([{ name: "package/", type: "5" }, { name: "package/index.js", body: "module.exports = 1" }]),
  "starter.onnx": ONNX, "starter.onnx.json": Buffer.from(JSON.stringify(CONFIG)),
};
const spec = (file) => ({ file, size: CONTENT[file].length, sha256: createHash("sha256").update(CONTENT[file]).digest("hex") });
const fetchImpl = async (url) => new Response(CONTENT[url.split("/").pop()]);

const phonemizer = createPhonemizer({
  model: createSttModel({ dir: root, fetchImpl, model: { name: "P", what: "phonemizer", tag: "tts", folder: "p", revision: "1", base: "https://npm.example.com", files: { archive: spec("phonemizer.tgz") } } }),
  load: (folder) => {
    assert.ok(fs.existsSync(path.join(folder, "index.js")), "unpacked before it is loaded");
    return { phonemize: (text) => text.split("|").filter(Boolean).map((s) => [...s].map((c) => c.codePointAt(0))) };
  },
});
const created = [], asked = [];
const binding = { OfflineTts: { async createAsync(config) { created.push(config.model.vits); return { generateAsync: async (r) => { asked.push(r.generationConfig); return { samples: new Float32Array(10), sampleRate: 22050 }; } }; } } };
const engine = createLocalTts({
  dir, cache, phonemizer, fetchImpl, sherpa: () => binding,
  starters: [{ id: "starter", label: "Starter", language: "de", license: "CC0", model: { name: "Starter", what: "voice Starter", tag: "tts", folder: "starter", revision: "1", base: "https://hf.example.com", files: { config: spec("starter.onnx.json"), voice: spec("starter.onnx") } } }],
});
_useLocalTtsForTests(engine);

const app = express();
app.use(express.json());
app.use("/api", createSettingsRouter({ copilotModels: async () => [] }));
app.use(createSetupRouter({ exit: () => {}, login: () => ({ ok: false }), copilot: async () => ({ cli: { ok: false }, user: null }), copilotModels: async () => [] }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const call = async (method, url, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json() };
};
const change = (changes) => call("PATCH", "/api/settings", { changes });

after(() => {
  server.close();
  _useLocalTtsForTests(null);
  persistConfig(saved);
  fs.rmSync(root, { recursive: true, force: true });
});

test("the npm package: its files written, a path out of the folder and a link refused", () => {
  const to = path.join(root, "unpack");
  unpackTgz(tar([{ name: "package/a/b.txt", body: "hello" }, { name: "package/empty" }]), to);
  assert.equal(fs.readFileSync(path.join(to, "package", "a", "b.txt"), "utf8"), "hello");
  assert.equal(fs.statSync(path.join(to, "package", "empty")).size, 0);
  assert.throws(() => unpackTgz(tar([{ name: "../out.txt", body: "x" }]), to), /path outside its folder: \.\.\/out\.txt/);
  assert.ok(!fs.existsSync(path.join(root, "out.txt")));
  assert.throws(() => unpackTgz(tar([{ name: "package/link", type: "2" }]), to), /entry of type "2"/);
});

test("the tokens: one code point each, a cluster a private one, unknown phonemes left out", () => {
  const table = tokenTable(CONFIG.phoneme_id_map);
  assert.match(table.tokens, /^_ 0\n\^ 1\n\$ 2\n {2}3\n/);
  assert.match(table.tokens, /\ue000 7\n/u);
  assert.deepEqual(codePoints("naɪn aß", table), [..."n\ue000n a"].map((c) => c.codePointAt(0)));
});

test("the model's metadata: read, and appended without touching what is there", () => {
  assert.deepEqual(onnxMetadata(ONNX), {});
  const more = Buffer.concat([ONNX, metadataBytes({ comment: "piper", sample_rate: 22050, long: "x".repeat(300) })]);
  assert.deepEqual(onnxMetadata(more), { comment: "piper", sample_rate: "22050", long: "x".repeat(300) });
  assert.throws(() => onnxMetadata(ONNX.subarray(0, 5)), /cut short/);
});

test("Settings: refused without a voice; a starter voice downloaded with the phonemizer, then picked and warmed", async () => {
  cfg.voice = { tts: { provider: "openai", voice: "fable" }, stt: { provider: "none" } };
  let r = await change({ "voice.tts.provider": "local" });
  assert.equal(r.status, 400);
  assert.match(r.data.errors["voice.tts.provider"], /Pick an offline voice first/);
  assert.equal((await call("POST", "/api/settings/tts-voices", { voice: "nobody" })).status, 404);
  r = await call("POST", "/api/settings/tts-voices", { voice: "starter" });
  assert.equal(r.status, 202);
  await engine.download("starter"); // the one the POST started
  r = await call("GET", "/api/settings/tts-voices");
  assert.deepEqual([r.data.phonemizer.state, r.data.starters[0].state, r.data.voices], ["ready", "ready", [{ id: "starter", label: "Starter", language: "de", starter: true, problem: null }]]);
  r = await change({ "voice.tts.provider": "local", "voice.tts.localVoice": "starter" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.settings.find((e) => e.path === "voice.tts.localVoice").options, [{ value: "starter", label: "Starter (de)" }]);
  assert.deepEqual(cfg.voice.tts, { provider: "local", voice: "fable", localVoice: "starter" }, "OpenAI's voice stays for the switch back");
  await engine.warm("starter");
  assert.equal(created.length, 1, "picked: the voice loads before the first answer");
  assert.match(connections().find((c) => c.id === "voice").detail, /^speaking: this computer \(offline\) · /);
  assert.equal(connections().find((c) => c.id === "voice").ok, true);
});

test("synthesize() on this computer: a WAV, the voice's own scales, German ʊɐ mended, the file as it was", async () => {
  assert.deepEqual(ttsConfig(), { provider: "local", voice: "starter", model: null, instructions: null });
  const wav = await synthesize({ text: "a??n|na?", voiceId: "fable", markState: false });
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.deepEqual(asked.at(-1).phonemeCodepoints.map((s) => String.fromCodePoint(...s)), ["aʊɐn", "na?"]);
  assert.equal(created.length, 1, "warm: the same voice");
  const v = created[0];
  assert.deepEqual([v.noiseScale, v.noiseScaleW, v.lengthScale], [0.5, 0.3, 1.1]);
  assert.ok(v.model.startsWith(cache));
  assert.deepEqual(onnxMetadata(fs.readFileSync(v.model)), { model_type: "vits", comment: "piper", language: "de", voice: "de", version: "1", has_espeak: "1", has_g2pw: "0", n_speakers: "1", sample_rate: "22050" });
  assert.deepEqual(fs.readFileSync(path.join(dir, "starter", "starter.onnx")), ONNX);
  await assert.rejects(synthesize({ text: "|", markState: false }), /nothing to say/);
  await assert.rejects(synthesizeToFile({ text: "a" }), /no stream/);
});

test("the owner's own voices: a folder of its own; one that holds none says why and is refused", async () => {
  const put = (id, files) => { fs.mkdirSync(path.join(dir, id), { recursive: true }); for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(dir, id, f), c); };
  put("mine", { "voice.onnx": ONNX, "voice.onnx.json": JSON.stringify(CONFIG) });
  put("bare", { "voice.onnx": ONNX });
  put("two", { "a.onnx": ONNX, "b.onnx": ONNX });
  put("text", { "voice.onnx": ONNX, "voice.onnx.json": JSON.stringify({ ...CONFIG, phoneme_type: "text" }) });
  const why = Object.fromEntries(engine.voices().map((v) => [v.id, v.problem]));
  assert.equal(why.mine, null);
  assert.match(why.bare, /voice\.onnx\.json is missing/);
  assert.match(why.two, /2 \.onnx files instead of one/);
  assert.match(why.text, /only voices trained on espeak phonemes/);
  assert.equal((await change({ "voice.tts.localVoice": "bare" })).status, 400);
  assert.equal((await change({ "voice.tts.localVoice": "../starter" })).status, 400);
  assert.equal((await change({ "voice.tts.localVoice": null })).status, 400, "no voice while this computer speaks");
  assert.equal((await change({ "voice.tts.localVoice": "mine" })).status, 200);
  await synthesize({ text: "a", markState: false });
  assert.equal(created.length, 2, "another voice is loaded");
});

test("words read another way: whole words in any case, the longest first; a wrong entry is refused", async () => {
  const list = ["Pull = pul", "Pull Request = pullriquest", "C++ = zeplusplus", "Über = üba"];
  assert.equal(pronounced("Der PULL request, ein Pull und die Pullover: C++, über. Hinüber", list), "Der pullriquest, ein pul und die Pullover: zeplusplus, üba. Hinüber");
  assert.equal(pronounced("Pull", []), "Pull");
  assert.throws(() => pronounced("a", ["a ="]), /is not written = spoken/);
  assert.equal((await change({ "voice.tts.pronunciations": ["Kai"] })).status, 400);
  assert.equal((await change({ "voice.tts.pronunciations": ["Kai = na"] })).status, 200);
  await synthesize({ text: "kai", markState: false });
  assert.equal(String.fromCodePoint(...asked.at(-1).phonemeCodepoints[0]), "na");
  assert.equal((await change({ "voice.tts.pronunciations": null })).status, 200);
});

test("a starter voice is removed while another speaks; an own one is not removed here", async () => {
  assert.equal((await call("DELETE", "/api/settings/tts-voices/mine")).status, 409);
  assert.equal((await change({ "voice.tts.provider": "none" })).status, 200);
  assert.equal((await call("DELETE", "/api/settings/tts-voices/mine")).status, 404);
  assert.ok(fs.existsSync(path.join(dir, "mine", "voice.onnx")));
  const r = await call("DELETE", "/api/settings/tts-voices/starter");
  assert.deepEqual([r.status, r.data.starters[0].state], [200, "absent"]);
  assert.ok(!fs.existsSync(path.join(dir, "starter")) && !fs.existsSync(path.join(cache, "starter")));
});

test("the setup's voice step: an offline voice heard, then saved beside the other providers' voice", async () => {
  cfg.voice = { tts: { provider: "openai", voice: "fable" }, stt: { provider: "none" } };
  const pick = (voice) => call("PUT", "/api/setup/voice", { tts: { provider: "local", voice }, stt: { provider: "none" } });
  assert.equal((await pick("starter")).status, 400);
  const heard = await call("POST", "/api/setup/voice/preview", { provider: "local", voice: "mine", language: "en" });
  assert.equal(heard.data.ok, true);
  assert.equal(Buffer.from(heard.data.audio, "base64").toString("ascii", 0, 4), "RIFF");
  assert.match(asked.at(-1).phonemeCodepoints.map((s) => String.fromCodePoint(...s)).join(""), /^a/, "a German voice reads the German sample");
  const r = await pick("mine");
  assert.equal(r.status, 200, r.data.error);
  assert.deepEqual(cfg.voice.tts, { provider: "local", voice: "fable", localVoice: "mine" });
  assert.equal(r.data.voice.tts.localVoice, "mine");
});
