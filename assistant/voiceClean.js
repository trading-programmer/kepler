// A live voice without the hiss under it: the model that speaks adds some of its own and copies what is in its example. A
// speech denoiser (one of sherpa-onnx's DPDFNet models, the .onnx a voice's live.json names in "clean") takes it out of
// each piece before it is heard. Such a model hears 16 kHz only, and without the highs a voice sounds dull: what lies above
// stays as it was, let down as far as the model lets down the octave below it. It runs in a worker (voiceCleanWorker.js):
// the binding has no async call for it.

import { Worker } from "node:worker_threads";
import { ownFullSpeed } from "./sttLocal.js";

const RATE = 16000, HEARD_HZ = 7800; // as much as the model can hear
const EDGE_HZ = 7200;               // where its part ends and the highs begin
const HISS_HZ = 4500;               // from here to the edge the highs are measured by
const FAINT_DB = -48;               // softer than this it is no voice
const BEFORE_S = 0.3, AFTER_S = 0.03; // how much is heard around a piece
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

/**
 * samples (a multiple of 16 kHz) without their hiss; denoise: 16 kHz samples → the same number of them, clean. last: the
 * piece they go on from. A piece may begin and end in the middle of a word: it is heard with the end of the one before and,
 * turned round, a little of its own end, or it would be softer there.
 */
export function cleaned(samples, sampleRate, denoise, last = new Float32Array(0)) {
  const times = sampleRate / RATE;
  if (!Number.isInteger(times)) throw new Error(`A voice of ${sampleRate} Hz cannot be cleaned: the denoiser needs a multiple of ${RATE}`);
  const lead = last.slice(-BEFORE_S * sampleRate), tail = samples.slice(-AFTER_S * sampleRate).reverse(), whole = new Float32Array(lead.length + samples.length + tail.length);
  whole.set(lead);
  whole.set(samples, lead.length);
  whole.set(tail, lead.length + samples.length);
  return cleanedWhole(whole, sampleRate, denoise, times).slice(lead.length, lead.length + samples.length);
}
function cleanedWhole(samples, sampleRate, denoise, times) {
  if (times === 1) return denoise(samples);
  const h = lowPass(EDGE_HZ, sampleRate), before = through(samples, lowPass(HEARD_HZ, sampleRate), times), after = unswallowed(before, denoise(before));
  const voice = risen(after, h, times, samples.length), highs = minus(samples, through(samples, h)), g = letDown(before, after), hop = sampleRate * HOP_S;
  return voice.map((v, i) => { const k = Math.floor(i / hop), t = i / hop - k; return v + highs[i] * (g[k] * (1 - t) + g[k + 1] * t); });
}

// clean(wav, model, last): a piece of a voice, a WAV in and out; last: the one it goes on from, not cleaned. One worker for
// each denoiser, started when first asked and again after it died. fullSpeed(): takes this process out of Windows' throttling, or a piece takes longer than it lasts.
export function createVoiceCleaner({ fullSpeed = ownFullSpeed, start = (model) => new Worker(new URL("./voiceCleanWorker.js", import.meta.url), { workerData: { model }, execArgv: [] }) } = {}) {
  const running = new Map(); // model → { worker, waiting }
  let n = 0, fast = null;
  function of(model) {
    if (running.has(model)) return running.get(model);
    fast ??= fullSpeed().catch((e) => { fast = null; console.warn(`[tts] Windows throttles the denoiser: ${e.message}`); });
    const me = { worker: start(model), waiting: new Map() };
    const over = (why) => {
      if (running.get(model) === me) running.delete(model);
      for (const { reject } of me.waiting.values()) reject(new Error(`The voice was not cleaned: ${why}`));
      me.waiting.clear();
    };
    me.worker.unref();
    me.worker.on("message", ({ id, wav, error }) => {
      const job = me.waiting.get(id);
      me.waiting.delete(id);
      if (error) job?.reject(new Error(`The voice was not cleaned: ${error}`)); else job?.resolve(Buffer.from(wav));
    });
    me.worker.on("error", (e) => over(e.message));
    me.worker.on("exit", (code) => over(`its denoiser ended (code ${code})`));
    running.set(model, me);
    return me;
  }
  return {
    clean: (wav, model, last) => new Promise((resolve, reject) => {
      const { worker, waiting } = of(model);
      waiting.set(++n, { resolve, reject });
      worker.postMessage({ id: n, wav, last });
    }),
    // Loaded before the first piece needs it.
    warm: (model) => { of(model); },
    release() { for (const { worker } of [...running.values()]) worker.terminate(); },
  };
}
