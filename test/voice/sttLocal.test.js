// Offline speech recognition's engine (assistant/sttLocal.js) on a fake binding and a model of the test's own: WAV read
// here, the recognizer made once (greedy, from the model's files) and kept warm, let go and made again, one decode at a
// time, the correction and the script guard, and why it cannot run. No real model.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOfflineStt, pcmFromWav } from "../../assistant/sttLocal.js";

const logs = [];
mock.method(console, "log", (...a) => logs.push(a.join(" ")));
mock.method(console, "warn", (...a) => logs.push(a.join(" ")));

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-stt-local-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
fs.writeFileSync(path.join(dir, "tokens.txt"), "<blk> 0\n▁the 1\n▁stop 2\n▁weiter 3\n");
const PATHS = { encoder: path.join(dir, "encoder.onnx"), decoder: path.join(dir, "decoder.onnx"), joiner: path.join(dir, "joiner.onnx"), tokens: path.join(dir, "tokens.txt") };

// A model in the state given; paths() as assistant/sttModel.js answers them.
function fakeModel(state = "ready") {
  return {
    state,
    status() { return { name: "Test model", state: this.state, done: 0, total: 1, error: null }; },
    paths() { if (this.state !== "ready") throw new Error("The offline speech model is not downloaded"); return PATHS; },
  };
}

// The binding: a recognizer whose decodes answer the texts in turn, slowly enough for two to overlap if let.
function fakeSherpa(texts = []) {
  const seen = { loads: 0, created: 0, configs: [], waves: [], running: 0, most: 0 };
  const binding = {
    OfflineRecognizer: {
      async createAsync(config) {
        seen.created++;
        seen.configs.push(config);
        return {
          createStream: () => { const s = { acceptWaveform: (w) => { s.wave = w; } }; return s; },
          async decodeAsync(s) {
            seen.running++;
            seen.most = Math.max(seen.most, seen.running);
            await new Promise((r) => setTimeout(r, 15));
            seen.running--;
            seen.waves.push(s.wave);
            return { text: texts.shift() ?? "" };
          },
        };
      },
    },
  };
  return { load: () => { seen.loads++; return binding; }, seen };
}

// A PCM WAV: samples as 16-bit (or 32-bit float) in `channels` channels; dataSize 0 as a WAV written to a pipe has it.
function wav(samples, { rate = 16000, channels = 1, float = false, dataSize, extensible = false } = {}) {
  const width = float ? 4 : 2, data = Buffer.alloc(samples.length * width);
  samples.forEach((v, i) => (float ? data.writeFloatLE(v, i * 4) : data.writeInt16LE(Math.round(v * 32767), i * 2)));
  const fmtSize = extensible ? 40 : 16, fmt = Buffer.alloc(8 + fmtSize);
  fmt.write("fmt ", 0, "ascii");
  fmt.writeUInt32LE(fmtSize, 4);
  fmt.writeUInt16LE(extensible ? 0xfffe : float ? 3 : 1, 8);
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(rate, 12);
  fmt.writeUInt32LE(rate * channels * width, 16);
  fmt.writeUInt16LE(channels * width, 20);
  fmt.writeUInt16LE(width * 8, 22);
  if (extensible) { fmt.writeUInt16LE(22, 24); fmt.writeUInt16LE(float ? 3 : 1, 32); }
  const head = Buffer.alloc(12), dataHead = Buffer.alloc(8);
  head.write("RIFF", 0, "ascii"); head.writeUInt32LE(4 + fmt.length + 8 + data.length, 4); head.write("WAVE", 8, "ascii");
  dataHead.write("data", 0, "ascii"); dataHead.writeUInt32LE(dataSize ?? data.length, 4);
  return Buffer.concat([head, fmt, dataHead, data]);
}
const close = (a, b) => [...a].every((v, i) => Math.abs(v - b[i]) < 1e-3);

test("a WAV is read here: 16-bit or float, channels averaged, a piped one's missing size; anything else is not", () => {
  const mono = pcmFromWav(wav([0, 0.5, -0.5]));
  assert.equal(mono.sampleRate, 16000);
  assert.ok(close(mono.samples, [0, 0.5, -0.5]));
  assert.ok(close(pcmFromWav(wav([0.2, 0.4, -0.2, -0.4], { channels: 2 })).samples, [0.3, -0.3]));
  const f = pcmFromWav(wav([0.25, -0.75], { float: true, rate: 48000 }));
  assert.deepEqual([f.sampleRate, [...f.samples]], [48000, [0.25, -0.75]]);
  assert.ok(close(pcmFromWav(wav([0.1, 0.2], { dataSize: 0 })).samples, [0.1, 0.2]));
  assert.ok(close(pcmFromWav(wav([0.1, 0.2], { dataSize: 0xffffffff })).samples, [0.1, 0.2]));
  assert.ok(close(pcmFromWav(wav([0.1, -0.1], { extensible: true })).samples, [0.1, -0.1]));
  assert.equal(pcmFromWav(Buffer.from("\0\0\0 ftypM4A  rest of an mp4")), null);
  const eightBit = wav([0.1]); eightBit.writeUInt16LE(8, 34);
  assert.equal(pcmFromWav(eightBit), null, "8-bit: for ffmpeg");
});

test("why it cannot be the choice: the binding, then the model", () => {
  const missing = createOfflineStt({ model: fakeModel(), sherpa: () => { throw new Error("Offline speech recognition is not available on this computer (test)"); } });
  assert.deepEqual(missing.support(), { ok: false, detail: "Offline speech recognition is not available on this computer (test)" });
  assert.match(missing.problem(), /not available/);
  const { load, seen } = fakeSherpa();
  const model = fakeModel("absent"), o = createOfflineStt({ model, sherpa: load });
  assert.match(o.problem(), /not downloaded yet/);
  model.state = "downloading";
  assert.match(o.problem(), /still downloading/);
  model.state = "ready";
  assert.equal(o.problem(), null);
  assert.deepEqual(o.state().support, { ok: true });
  o.support();
  assert.equal(seen.loads, 1, "the binding is loaded once");
});

test("the recognizer is made on first use from the model's files, greedy, and kept warm", async () => {
  const { load, seen } = fakeSherpa(["Hallo Kepler.", "Und weiter."]);
  const o = createOfflineStt({ model: fakeModel(), sherpa: load });
  assert.equal(seen.created, 0, "nothing loaded before it is needed");
  assert.equal(await o.transcribe(wav([0, 0.1]), { language: "de" }), "Hallo Kepler.");
  assert.equal(await o.transcribe(wav([0, 0.1]), { language: "de" }), "Und weiter.");
  assert.equal(seen.created, 1);
  const c = seen.configs[0];
  assert.equal(c.decodingMethod, "greedy_search");
  assert.deepEqual([c.modelConfig.transducer.encoder, c.modelConfig.tokens, c.modelConfig.modelType], [PATHS.encoder, PATHS.tokens, "nemo_transducer"]);
  assert.equal(seen.waves[0].sampleRate, 16000);
  o.release();
  await o.warm();
  assert.equal(seen.created, 2, "let go, then warmed again");
});

test("Windows' throttling is taken off once, as the recognizer loads; without that it listens all the same, and says so", async () => {
  let asked = 0;
  const o = createOfflineStt({ model: fakeModel(), sherpa: fakeSherpa(["eins", "zwei"]).load, fullSpeed: async () => { asked++; } });
  o.support();
  assert.equal(asked, 0, "not before it listens");
  await o.transcribe(wav([0]), { language: "de" });
  await o.transcribe(wav([0]), { language: "de" });
  o.release();
  await o.warm();
  assert.equal(asked, 1);
  logs.length = 0;
  const slow = createOfflineStt({ model: fakeModel(), sherpa: fakeSherpa(["trotzdem"]).load, fullSpeed: async () => { throw new Error("OpenProcess failed (5)"); } });
  assert.equal(await slow.transcribe(wav([0]), { language: "de" }), "trotzdem");
  assert.ok(logs.some((l) => /throttles offline listening: OpenProcess failed \(5\)/.test(l)), logs.join("\n"));
});

test("one decode at a time", async () => {
  const { load, seen } = fakeSherpa(["eins", "zwei", "drei"]);
  const o = createOfflineStt({ model: fakeModel(), sherpa: load });
  const out = await Promise.all([1, 2, 3].map(() => o.transcribe(wav([0]), { language: "de" })));
  assert.deepEqual(out, ["eins", "zwei", "drei"]);
  assert.equal(seen.most, 1);
});

test("near misses of the vocabulary are corrected; the model's common words are not names", async () => {
  const { load } = fakeSherpa(["Öffne Keppler und Cloud Code.", "Stop the music"]);
  const o = createOfflineStt({ model: fakeModel(), sherpa: load });
  const terms = ["Kepler", "Claude Code", "Stopp"];
  assert.equal(await o.transcribe(wav([0]), { language: "de", terms }), "Öffne Kepler und Claude Code.");
  assert.equal(await o.transcribe(wav([0]), { language: "de", terms }), "Stop the music", "Stop is one of the model's whole words");
});

test("the script guard: a command read, else the transliteration, said in the log", async () => {
  const { load } = fakeSherpa(["Стоп", "Привет как дела"]);
  const o = createOfflineStt({ model: fakeModel(), sherpa: load });
  assert.equal(await o.transcribe(wav([0]), { language: "de", terms: [] }), "Stopp");
  logs.length = 0;
  assert.equal(await o.transcribe(wav([0]), { language: "de", terms: [] }), "Priwet kak dela");
  assert.ok(logs.some((l) => /another script.*transliterated/.test(l)), logs.join("\n"));
});

test("what it cannot do is said: no model, a model that does not load, no ffmpeg for what is no WAV", async () => {
  const { load } = fakeSherpa();
  await assert.rejects(createOfflineStt({ model: fakeModel("absent"), sherpa: load }).transcribe(wav([0])), /not downloaded/);
  let tries = 0;
  const broken = { OfflineRecognizer: { async createAsync() { if (++tries === 1) throw new Error("bad file"); return fakeSherpa(["ok"]).load().OfflineRecognizer.createAsync(); } } };
  const o = createOfflineStt({ model: fakeModel(), sherpa: () => broken });
  await assert.rejects(o.transcribe(wav([0])), /The offline speech model did not load: bad file/);
  assert.equal(await o.transcribe(wav([0])), "ok", "the next utterance tries again");
  const noFfmpeg = createOfflineStt({ model: fakeModel(), sherpa: load, ffmpeg: path.join(dir, "no-such-ffmpeg") });
  await assert.rejects(noFfmpeg.transcribe(Buffer.from("not a wav"), { filename: "audio.m4a", contentType: "audio/mp4" }),
    /reads WAV itself; this recording is audio\/mp4, which needs ffmpeg/);
});

test("live dictation's VAD: the binding's Silero on the model's file, judged frame by frame, its own segments dropped", () => {
  const made = [];
  const binding = {
    Vad: class {
      constructor(config, seconds) { made.push({ config, seconds }); this.queue = []; this.on = false; }
      acceptWaveform(frame) { this.on = frame[0] > 0.5; if (!this.on) this.queue.push("segment"); }
      isEmpty() { return this.queue.length === 0; }
      pop() { this.queue.shift(); }
      isDetected() { return this.on; }
    },
  };
  const model = { ...fakeModel(), paths: () => ({ ...PATHS, vad: path.join(dir, "vad.onnx") }) };
  const v = createOfflineStt({ model, sherpa: () => binding }).vad();
  assert.equal(v.speech(new Float32Array(512).fill(1)), true);
  assert.equal(v.speech(new Float32Array(512)), false);
  const { sileroVad, sampleRate } = made[0].config;
  assert.deepEqual([sileroVad.model, sileroVad.windowSize, sileroVad.threshold, sileroVad.minSilenceDuration, sampleRate], [path.join(dir, "vad.onnx"), 512, 0.5, 0, 16000]);
});

test("a live segment's samples are decoded and corrected like a recording", async () => {
  const { load, seen } = fakeSherpa(["Hallo Keppler."]);
  const o = createOfflineStt({ model: fakeModel(), sherpa: load });
  assert.equal(await o.transcribePcm({ samples: new Float32Array(1600), sampleRate: 16000 }, { language: "de", terms: ["Kepler"] }), "Hallo Kepler.");
  assert.equal(seen.waves[0].samples.length, 1600);
});
