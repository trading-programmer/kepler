// A small voice of assistant/tinyVoice.js in a thread of its own: { id } in, { id } out once it is loaded; { id, phonemes }
// in, { id, wav } out.
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";
import { wavFromPcm } from "./sttLocal.js";
import { short, tokensOf } from "./tinyVoice.js";

const { files, speaker, pause } = workerData;
const FLOOR = 10 ** -3, FADE_S = 0.04, LOUDEST = 0.95; // the end of a sentence: from 30 dB under its loudest moment on, faded

const load = (async () => {
  const ort = await import(pathToFileURL(files.runtime));
  ort.env.wasm.wasmBinary = fs.readFileSync(files.wasm);
  ort.env.wasm.numThreads = 1;
  const config = JSON.parse(fs.readFileSync(files.config, "utf8"));
  const symbols = config.symbols ?? Object.keys(config.vocab), voice = config.voices.indexOf(speaker);
  if (voice < 0) throw new Error(`the voice's model has no speaker ${speaker}`);
  const open = (file) => ort.InferenceSession.create(fs.readFileSync(file));
  return { ort, symbols, voice, rate: config.sample_rate, model: await open(files.voice), filter: files.filter ? await open(files.filter) : null, kernels: files.filter ? kernels(ort) : null };
})();
load.catch(() => {}); // told to whoever asks

// What the German voice's sound filter (a Vocos) wants beside the sound: the Fourier transform of a Hann window's 1024
// samples, there and back.
function kernels(ort, size = 1024) {
  const bins = size / 2 + 1, real = new Float32Array(bins * size), imag = new Float32Array(bins * size), back = new Float32Array(2 * bins * size);
  for (let k = 0; k < bins; k++) for (let n = 0; n < size; n++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size), a = (2 * Math.PI * ((k * n) % size)) / size, c = (k === 0 || k === size / 2 ? 1 : 2) / size, i = k * size + n;
    real[i] = w * Math.cos(a);
    imag[i] = -w * Math.sin(a);
    back[i] = c * Math.cos(a) * w;
    back[bins * size + i] = -c * Math.sin(a) * w;
  }
  const tensor = (data, rows) => new ort.Tensor("float32", data, [rows, 1, size]);
  return { a_real: tensor(real, bins), a_imag: tensor(imag, bins), synth: tensor(back, 2 * bins) };
}

// Without the breath after the last sound, and never louder than it may be.
function trimmed(x, rate) {
  const hop = rate / 100, loud = Array.from({ length: Math.floor(x.length / hop) }, (_, i) => { let sum = 0; for (let k = i * hop; k < (i + 1) * hop; k++) sum += x[k] * x[k]; return sum; });
  const last = loud.findLastIndex((v) => v >= Math.max(...loud) * FLOOR), fade = FADE_S * rate, end = Math.min(x.length, (last + 1) * hop + fade), out = x.slice(0, end);
  for (let k = 0; k < Math.min(fade, end); k++) out[end - 1 - k] *= 0.5 - 0.5 * Math.cos((Math.PI * k) / fade);
  const peak = out.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  return peak > LOUDEST ? out.map((v) => (v * LOUDEST) / peak) : out;
}

async function say(phonemes) {
  const { ort, symbols, voice, rate, model, filter, kernels: beside } = await load, pieces = [];
  const whole = (list) => new ort.Tensor("int64", BigInt64Array.from(list, BigInt), [1, list.length]), one = (v) => new ort.Tensor("float32", Float32Array.of(v), [1]);
  for (const { tokens, stress } of phonemes.map((s) => tokensOf(s, symbols)).filter(Boolean).flatMap((s) => short(s, symbols))) {
    const { audio } = await model.run({ tokens: whole(tokens), stress: whole(stress), voice: new ort.Tensor("int64", BigInt64Array.of(BigInt(voice)), [1]), speed: one(1), pitch_shift: one(0), pitch_range: one(1) });
    const sound = filter ? (await filter.run({ audio, ...beside })).output.data.slice(0, audio.data.length) : audio.data;
    if (pieces.length) pieces.push(new Float32Array(pause * rate));
    pieces.push(trimmed(sound, rate));
  }
  if (!pieces.length) throw new Error("There is nothing to say in this text");
  const all = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pieces) { all.set(p, at); at += p.length; }
  return wavFromPcm(all, rate);
}

parentPort.on("message", async ({ id, phonemes }) => {
  try {
    if (phonemes) parentPort.postMessage({ id, wav: await say(phonemes) });
    else { await load; parentPort.postMessage({ id }); }
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
