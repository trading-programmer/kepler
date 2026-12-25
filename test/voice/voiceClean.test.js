// A live voice without its hiss (assistant/voiceClean.js): the denoiser's part below 7 kHz, the highs following it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { pcmFromWav, wavFromPcm } from "../../assistant/sttLocal.js";
import { cleaned, createVoiceCleaner, shares } from "../../assistant/voiceClean.js";

const RATE = 48000, tone = (hz, seconds = 0.5) => Float32Array.from({ length: RATE * seconds }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / RATE));
const loud = (x) => { const m = x.subarray(4800, x.length - 4800); return Math.sqrt(m.reduce((s, v) => s + v * v, 0) / m.length); };
const add = (...xs) => xs[0].map((_, i) => xs.reduce((s, x) => s + x[i], 0));

test("a denoiser that takes nothing away leaves the voice as it was, the highs too", () => {
  const x = add(tone(200), tone(3000), tone(5500), tone(10_000)), y = cleaned(x, RATE, (s) => s);
  assert.equal(y.length, x.length);
  assert.ok(loud(add(x, y.map((v) => -v))) < loud(x) / 50, "the same sound at the same time");
});

test("the highs go as far as the hiss below them went", () => {
  const x = add(tone(5500), tone(10_000)), half = loud(cleaned(x, RATE, (s) => s.map((v) => v * 0.6)));
  assert.ok(half > loud(x) * 0.4 && half < loud(x) * 0.6, `${half} of ${loud(x)}`);
});

test("a word the denoiser swallows is kept, a hiss is not", () => {
  const x = add(tone(700), tone(10_000)), cold = (s) => s.map((v, i) => (i < 3200 ? 0 : v)); // it needs a moment to come in
  const y = cleaned(x, RATE, cold), start = (s) => loud(s.subarray(0, 9600 + 4800));
  assert.ok(start(y) > start(x) * 0.8, `${start(y)} of ${start(x)}`);
  const hiss = tone(5500).map((v) => v / 100);
  assert.ok(loud(cleaned(hiss, RATE, (s) => new Float32Array(s.length))) < loud(hiss) / 10);
});

test("a rate the denoiser cannot take is said", () => {
  assert.throws(() => cleaned(new Float32Array(100), 22050, (s) => s), /22050 Hz cannot be cleaned/);
});

// Workers that answer when told to, with the samples as they came.
function workers() {
  const made = [], start = () => { const w = Object.assign(new EventEmitter(), { asked: [], ended: false, unref() {}, terminate() { w.ended = true; }, postMessage(m) { w.asked.push(m); } }); made.push(w); return w; };
  const answer = (w, m = w.asked.shift()) => w.emit("message", { id: m.id, samples: m.samples });
  return { made, answer, c: createVoiceCleaner({ start, most: 3, fullSpeed: async () => {} }) };
}

test("a piece is shared among the workers and comes back whole, whoever is done first", async () => {
  const { made, answer, c } = workers(), x = add(tone(300, 3.1), tone(2000, 3.1)), wav = wavFromPcm(x, RATE), whole = c.clean(wav, "m.onnx");
  assert.equal(made.length, 3);
  assert.ok(made.every((w) => w.asked.length === 1 && w.asked[0].samples.length < RATE * 2), "each hears a part of it");
  for (const w of [...made].reverse()) answer(w);
  const y = pcmFromWav(await whole).samples;
  assert.ok(y.length === x.length && y.every((v, i) => Math.abs(v - x[i]) < 0.001));
  const short = c.clean(wavFromPcm(tone(300, 0.4), RATE), "m.onnx");
  assert.deepEqual(made.map((w) => w.asked.length), [1, 0, 0]);
  answer(made[0]);
  assert.equal((await short).length, 44 + RATE * 0.4 * 2);
});

test("it is divided where it is stillest", () => {
  const x = tone(300, 2).map((v, i) => (i > RATE * 0.8 && i < RATE * 0.86 ? 0 : v));
  const [a, b] = shares(x, RATE, 3);
  assert.ok(a.to > RATE * 0.8 && a.to < RATE * 0.86 && b.from === a.to && b.to === x.length, JSON.stringify([a, b]));
});

test("a worker's error and its death are said, new ones the next time", async () => {
  const { made, c } = workers(), wav = wavFromPcm(tone(300, 0.4), RATE), broken = c.clean(wav, "m.onnx");
  made[0].emit("message", { id: made[0].asked[0].id, error: "no memory" });
  await assert.rejects(broken, /not cleaned: no memory/);
  const lost = c.clean(wav, "m.onnx");
  made[2].emit("exit", 1);
  await assert.rejects(lost, /ended \(code 1\)/);
  assert.ok(made.every((w) => w.ended));
  c.warm("m.onnx");
  assert.equal(made.length, 6);
});
