// A live voice without the hiss under it: the model that speaks adds some of its own and copies what is in its example. A
// speech denoiser (one of sherpa-onnx's DPDFNet models, the .onnx a voice's live.json names in "clean") takes it out of
// each piece before it is heard. Such a model hears 16 kHz only, and without the highs a voice sounds dull: what lies above
// stays as it was, let down as far as the model lets down the octave below it. It runs in a worker (voiceCleanWorker.js):
// the binding has no async call for it.

import os from "node:os";
import { Worker } from "node:worker_threads";
import { ownFullSpeed, pcmFromWav, wavFromPcm } from "./sttLocal.js";

const RATE = 16000, HEARD_HZ = 7800; // as much as the model can hear
const EDGE_HZ = 7200;               // where its part ends and the highs begin
const HISS_HZ = 4500;               // from here to the edge the highs are measured by
const FAINT_DB = -48;               // softer than this it is no voice
const WORKERS = Math.min(3, os.availableParallelism());
const TAPS = 255, HOP_S = 0.0075, LOOK_S = 0.03;

// A low-pass whose delay is taken off again: windowed sinc, hz of rate.
function lowPass(hz, rate, taps = TAPS) {
  const mid = (taps - 1) / 2, h = Float64Array.from({ length: taps }, (_, i) => {
    const t = i - mid, x = (2 * hz) / rate, w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    return w * (t ? Math.sin(Math.PI * x * t) / (Math.PI * t) : x);
  });
  const sum = h.reduce((a, b) => a + b, 0);
  return h.map((v) => v / sum);
}
// x through h, every step-th sample of it.
function through(x, h, step = 1) {
  const mid = (h.length - 1) / 2, out = new Float32Array(Math.ceil(x.length / step));
  for (let o = 0; o < out.length; o++) {
    const at = o * step, from = Math.max(0, at - mid), to = Math.min(x.length - 1, at + mid);
    let sum = 0;
    for (let i = from; i <= to; i++) sum += x[i] * h[at - i + mid];
    out[o] = sum;
  }
  return out;
}
// Back to times as many samples.
function risen(x, h, times, length) {
  const mid = (h.length - 1) / 2, out = new Float32Array(length);
  for (let o = 0; o < length; o++) {
    let sum = 0;
    for (let i = Math.max(0, Math.ceil((o - mid) / times)); i < x.length && i * times <= o + mid; i++) sum += x[i] * h[o - i * times + mid];
    out[o] = sum * times;
  }
  return out;
}
const minus = (a, b) => a.map((v, i) => v - b[i]);

const loudness = (x, mid, look) => { let sum = 0; for (let i = Math.max(0, mid - look); i < Math.min(x.length, mid + look); i++) sum += x[i] * x[i]; return sum / (2 * look); };

// It needs a moment to come in and swallows a word's first tenth, and now and then a hard t at the end: where it takes more
// than half of what is loud enough to be the voice, the sound stays as it was.
function unswallowed(before, after) {
  const hop = RATE * 0.005, k = Array.from({ length: Math.ceil(before.length / hop) + 1 }, (_, i) => {
    const was = loudness(before, i * hop, hop), voice = Math.max(0, Math.min(1, (10 * Math.log10(was + 1e-12) - FAINT_DB) / 6));
    return voice && voice * Math.max(0, 1 - Math.sqrt(loudness(after, i * hop, hop) / was) / 0.5);
  });
  return after.map((v, i) => { const j = Math.floor(i / hop), t = i / hop - j; return v + (before[i] - v) * (k[j] * (1 - t) + k[j + 1] * t); });
}

// How far the denoiser let the hiss down, from 0 (all of it) to 1, every HOP_S.
function letDown(before, after) {
  const band = lowPass(EDGE_HZ, RATE, 85), low = lowPass(HISS_HZ, RATE, 85), hiss = (x) => minus(through(x, band), through(x, low)), a = hiss(before), b = hiss(after);
  const hop = RATE * HOP_S, look = (RATE * LOOK_S) / 2;
  const g = Array.from({ length: Math.ceil(before.length / hop) + 1 }, (_, k) => { const was = loudness(a, k * hop, look); return was > 1e-12 ? Math.min(1, Math.sqrt(loudness(b, k * hop, look) / was)) : 1; });
  return g.map((v, k) => ((v + (g[k - 1] ?? v) + (g[k + 1] ?? v)) / 3) ** 1.5);
}

/** samples (a multiple of 16 kHz) without their hiss; denoise: 16 kHz samples → the same number of them, clean. */
export function cleaned(samples, sampleRate, denoise) {
  const times = sampleRate / RATE;
  if (!Number.isInteger(times)) throw new Error(`A voice of ${sampleRate} Hz cannot be cleaned: the denoiser needs a multiple of ${RATE}`);
  if (times === 1) return denoise(samples);
  const h = lowPass(EDGE_HZ, sampleRate), before = through(samples, lowPass(HEARD_HZ, sampleRate), times), after = unswallowed(before, denoise(before));
  const voice = risen(after, h, times, samples.length), highs = minus(samples, through(samples, h)), g = letDown(before, after), hop = sampleRate * HOP_S;
  return voice.map((v, i) => { const k = Math.floor(i / hop), t = i / hop - k; return v + highs[i] * (g[k] * (1 - t) + g[k + 1] * t); });
}

// Where a piece is divided, for as many workers as it is worth: at the stillest moment around each share's end.
const SHARE_S = 0.9, AROUND_S = 0.3, STEP_S = 0.01; // a share is at least so long; each hears so much beyond its ends
export function shares(samples, sampleRate, most) {
  const n = Math.min(most, Math.floor(samples.length / sampleRate / SHARE_S)), step = Math.round(sampleRate * STEP_S), around = Math.round(sampleRate * AROUND_S), cuts = [0];
  for (let k = 1; k < n; k++) {
    const mid = Math.round((samples.length * k) / n);
    let best = mid, least = Infinity;
    for (let at = mid - around; at <= mid + around; at += step) { const l = loudness(samples, at, step); if (l < least) [best, least] = [at, l]; }
    cuts.push(best);
  }
  return [...cuts, samples.length].slice(1).map((to, k) => ({ from: cuts[k], to, first: Math.max(0, cuts[k] - around), last: Math.min(samples.length, to + around) }));
}

// clean(wav, model): a piece of a voice, a WAV in and out, its shares side by side: the voice waits for it. The workers of a
// denoiser are started when first asked and again after one died. fullSpeed(): takes this process out of Windows'
// throttling, or a piece takes longer than it lasts.
export function createVoiceCleaner({ fullSpeed = ownFullSpeed, most = WORKERS, start = (model) => new Worker(new URL("./voiceCleanWorker.js", import.meta.url), { workerData: { model }, execArgv: [] }) } = {}) {
  const running = new Map(); // model → its workers, each { worker, waiting }
  let n = 0, fast = null;
  function of(model) {
    if (running.has(model)) return running.get(model);
    fast ??= fullSpeed().catch((e) => { fast = null; console.warn(`[tts] Windows throttles the denoiser: ${e.message}`); });
    const all = Array.from({ length: most }, () => ({ worker: start(model), waiting: new Map() }));
    const over = (why) => {
      if (running.get(model) !== all) return;
      running.delete(model);
      for (const { worker, waiting } of all) {
        for (const { reject } of waiting.values()) reject(new Error(`The voice was not cleaned: ${why}`));
        waiting.clear();
        worker.terminate();
      }
    };
    for (const { worker, waiting } of all) {
      worker.unref();
      worker.on("message", ({ id, samples, error }) => {
        const job = waiting.get(id);
        waiting.delete(id);
        if (error) job?.reject(new Error(`The voice was not cleaned: ${error}`)); else job?.resolve(samples);
      });
      worker.on("error", (e) => over(e.message));
      worker.on("exit", (code) => over(`its denoiser ended (code ${code})`));
    }
    running.set(model, all);
    return all;
  }
  async function clean(wav, model) {
    const { samples, sampleRate } = pcmFromWav(wav), all = of(model), out = new Float32Array(samples.length);
    await Promise.all(shares(samples, sampleRate, most).map(async ({ from, to, first, last }, k) => {
      const { worker, waiting } = all[k], id = ++n;
      const done = await new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); worker.postMessage({ id, samples: samples.slice(first, last), sampleRate }); });
      out.set(done.subarray(from - first, to - first), from);
    }));
    return wavFromPcm(out, sampleRate);
  }
  return {
    clean,
    // Loaded before the first piece needs it.
    warm: (model) => { of(model); },
    release() { for (const all of [...running.values()]) for (const { worker } of all) worker.terminate(); },
  };
}
