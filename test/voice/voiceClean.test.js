// A live voice without its hiss (assistant/voiceClean.js): the denoiser's part below 7 kHz, the highs following it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { cleaned, createVoiceCleaner } from "../../assistant/voiceClean.js";

const RATE = 48000, tone = (hz, seconds = 0.5) => Float32Array.from({ length: RATE * seconds }, (_, i) => 0.3 * Math.sin((2 * Math.PI * hz * i) / RATE));
const loud = (x) => { const m = x.subarray(4800, x.length - 4800); return Math.sqrt(m.reduce((s, v) => s + v * v, 0) / m.length); };
const add = (...xs) => xs[0].map((_, i) => xs.reduce((s, x) => s + x[i], 0));

test("a denoiser that takes nothing away leaves the voice as it was, the highs too", () => {
  const x = add(tone(200), tone(3000), tone(5500), tone(10_000)), y = cleaned(x, RATE, (s) => s);
  assert.equal(y.length, x.length);
  assert.ok(loud(add(x, y.map((v) => -v))) < loud(x) / 50, "the same sound at the same time");
});

test("a piece goes on from the one before it: the denoiser does not begin anew in the middle of a word", () => {
  const x = add(tone(200), tone(3000)).map((v) => v / 200), before = x.slice(0, 12_000), piece = x.slice(12_000), cold = (s) => s.map((v, i) => (i < 1600 ? 0 : v)); // too soft for a word: a cold start is heard
  const start = (s) => Math.sqrt(s.subarray(0, 480).reduce((q, v) => q + v * v, 0) / 480), y = cleaned(piece, RATE, cold, before);
  assert.equal(y.length, piece.length);
  assert.ok(start(cleaned(piece, RATE, cold)) < start(piece) / 10 && start(y) > start(piece) * 0.95, `${start(y)} of ${start(piece)}`);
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

test("one worker for a denoiser, pieces in order, its death said and a new one the next time", async () => {
  const made = [], start = (model) => { const w = Object.assign(new EventEmitter(), { model, asked: [], unref() {}, terminate() {}, postMessage(m) { w.asked.push(m); } }); made.push(w); return w; };
  const c = createVoiceCleaner({ start, fullSpeed: async () => {} }), first = c.clean(Buffer.from("a"), "m.onnx"), second = c.clean(Buffer.from("b"), "m.onnx");
  assert.equal(made.length, 1);
  for (const { id, wav } of made[0].asked) made[0].emit("message", { id, wav: Uint8Array.from([...wav, 33]) });
  assert.deepEqual([String(await first), String(await second)], ["a!", "b!"]);
  const broken = c.clean(Buffer.from("c"), "m.onnx");
  made[0].emit("message", { id: made[0].asked.at(-1).id, error: "no WAV" });
  await assert.rejects(broken, /not cleaned: no WAV/);
  const lost = c.clean(Buffer.from("d"), "m.onnx");
  made[0].emit("exit", 1);
  await assert.rejects(lost, /ended \(code 1\)/);
  c.warm("m.onnx");
  assert.equal(made.length, 2);
});
