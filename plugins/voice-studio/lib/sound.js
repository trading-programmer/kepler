// Small tools for samples, at 48 kHz for what is heard and 16 kHz for what listens.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const HIGH = 48_000, LOW = 16_000;
export const LONGEST_S = 1200; // only the first 20 minutes of a recording are listened to
const run = promisify(execFile);

export const db = (x) => 10 * Math.log10(x.reduce((sum, v) => sum + v * v, 0) / Math.max(1, x.length) + 1e-12);
// The value a share t of the list lies under, 0 for an empty one.
export const share = (list, t) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * t))] ?? 0;
// How loud it is, every 50 ms.
export const levels = (x, n = 0.05 * HIGH) => Array.from({ length: Math.floor(x.length / n) }, (_, i) => db(x.subarray(i * n, (i + 1) * n)));

export function concat(list) {
  const all = new Float32Array(list.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of list) { all.set(p, at); at += p.length; }
  return all;
}

/** n bars for a picture of a sound, 0 to 1. */
export function peaks(x, n) {
  const per = Math.max(1, Math.floor(x.length / n));
  const bars = Array.from({ length: n }, (_, i) => {
    let most = 0;
    for (let k = i * per; k < Math.min(x.length, (i + 1) * per); k += 7) most = Math.max(most, Math.abs(x[k]));
    return most;
  });
  const top = Math.max(0.02, ...bars);
  return bars.map((v) => +(v / top).toFixed(2));
}

const LOUD = 0.5, FADE_S = 0.03; // how loud a voice's example is: a live voice speaks as loud as it, and Kepler's own lie about there
/** A stretch as loud as Kepler's other voices are, beginning and ending softly. */
export function levelled(x) {
  const n = 0.02 * HIGH, moments = Array.from({ length: Math.floor(x.length / n) }, (_, i) => x.subarray(i * n, (i + 1) * n).reduce((most, v) => Math.max(most, Math.abs(v)), 0));
  const usual = share(moments, 0.95), gain = usual ? Math.min(LOUD / usual, 0.97 / Math.max(...moments)) : 1, fade = FADE_S * HIGH;
  return x.map((v, i) => v * gain * Math.min(1, i / fade, (x.length - 1 - i) / fade));
}

const AFTER_S = 0.35;
/** A stretch as an example: with a moment of silence after it. Without one the voice went on speaking the example first, its own text began with a bang. */
export const exampleOf = (x) => concat([levelled(x), new Float32Array(AFTER_S * HIGH)]);

const TAPS = [-0.012, -0.022, 0.012, 0.094, 0.186, 0.228, 0.186, 0.094, 0.012, -0.022, -0.012], WEIGHT = TAPS.reduce((a, b) => a + b);
/** 48 kHz to 16 kHz. */
export function lower(x) {
  const out = new Float32Array(Math.floor(x.length / 3));
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    for (let k = 0; k < TAPS.length; k++) sum += (x[i * 3 + k - 5] ?? 0) * TAPS[k];
    out[i] = sum / WEIGHT;
  }
  return out;
}

/** The pitch of 16 kHz samples in Hz, every 50 ms where there is one. */
export function pitches(x) {
  const out = [], n = 1024;
  for (let i = 0; i + n <= x.length; i += 800) {
    const w = x.subarray(i, i + n), all = w.reduce((sum, v) => sum + v * v, 0);
    if (all / n < 1e-5) continue;
    let best = 0, lag = 0;
    for (let l = 40; l <= 230; l++) {
      let sum = 0;
      for (let k = 0; k + l < n; k += 2) sum += w[k] * w[k + l];
      sum *= (2 * n) / (n - l);
      if (sum > best) { best = sum; lag = l; }
    }
    if (best > 0.45 * all) out.push(LOW / lag);
  }
  return out;
}

const plain = (message) => Object.assign(new Error(message), { plain: true }); // said to the owner as it is

/** Any sound or video file as a 48 kHz mono WAV in `to`, its sound track alone. */
export async function decode(from, to) {
  try {
    await run("ffmpeg", ["-v", "error", "-y", "-i", from, "-t", String(LONGEST_S), "-vn", "-ac", "1", "-ar", String(HIGH), "-c:a", "pcm_s16le", to], { windowsHide: true, maxBuffer: 1e7 });
  } catch (e) {
    if (e.code === "ENOENT") throw plain("ffmpeg is missing on this computer. Install it and restart Kepler, then try again.");
    throw plain(/does not contain any stream|matches no streams/.test(e.stderr ?? "") ? "There is no sound in this file." : "This file could not be read. Try an MP3, WAV, M4A or MP4.");
  }
}
export { plain };
