// The live transcript's pieces ("assistant live"): the PCM a track's recorder has written so far, where a piece of it
// ends, and the words two overlapping pieces share. Energy (RMS) per 20 ms frame is enough to find a speech pause;
// whisper's own voice detector still runs on each piece.
import fs from "node:fs";

export const RATE = 16_000;  // the recorder's WAVs: 16 kHz, 16-bit mono (record.ps1)
const HEADER = 44;
const FRAME = RATE / 50;     // 20 ms
// 8 to 20 s: a line shows 10 to 25 s after it was said; whisper's server keeps up with pieces this short (2026-12-17).
export const CUT = { minMs: 8_000, maxMs: 20_000, pauseMs: 500, overlapMs: 1500 };
const SPEECH_DB = -45;       // a frame this loud may be speech; a piece with less than 300 ms of it goes to no recognizer
const SPEECH_FRAMES = 15;

// The samples a track's recorder has written from sample `from` on, at most `max`. While it records, the header still
// says no data (record.ps1 writes the sizes when it stops), so the file's length tells how far it got; a half-written
// sample at the end waits for the next read. No file (that device did not open): nothing.
export function readPcm(file, from, max = Infinity) {
  let fd;
  try { fd = fs.openSync(file, "r"); } catch (e) { if (e.code === "ENOENT") return new Int16Array(0); throw e; }
  try {
    const n = Math.max(0, Math.min(Math.floor(Math.max(0, fs.fstatSync(fd).size - HEADER) / 2) - from, max));
    const buf = Buffer.alloc(n * 2);
    if (n) fs.readSync(fd, buf, 0, n * 2, HEADER + from * 2);
    return new Int16Array(buf.buffer, buf.byteOffset, n);
  } finally {
    fs.closeSync(fd);
  }
}

// How many samples a track's file holds so far.
export function samplesIn(file) {
  try { return Math.floor(Math.max(0, fs.statSync(file).size - HEADER) / 2); } catch (e) { if (e.code === "ENOENT") return 0; throw e; }
}

// A piece as a WAV of its own, for whisper-cli.
export function writeWav(file, samples) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.length * 2);
  const h = Buffer.alloc(HEADER);
  h.write("RIFF", 0, "ascii"); h.writeUInt32LE(36 + data.length, 4); h.write("WAVEfmt ", 8, "ascii"); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii"); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
}

// The level of each whole 20 ms frame, in dBFS (-120 for digital silence: the loopback while nothing plays).
export function frameDb(samples) {
  const n = Math.floor(samples.length / FRAME), out = new Float64Array(n);
  for (let f = 0; f < n; f++) {
    let sq = 0;
    for (let i = f * FRAME, e = i + FRAME; i < e; i++) sq += samples[i] * samples[i];
    const rms = Math.sqrt(sq / FRAME) / 32768;
    out[f] = rms > 0 ? 20 * Math.log10(rms) : -120;
  }
  return out;
}

// What counts as quiet in this stretch: 10 dB over its floor (the quietest tenth), never above -35 or below -60 dBFS —
// a headset's room noise and the loopback's digital silence alike.
function quietLevel(db) {
  if (!db.length) return -60;
  const floor = Float64Array.from(db).sort()[Math.floor(db.length / 10)];
  return Math.min(-35, Math.max(-60, floor + 10));
}

const silent = (samples) => frameDb(samples).filter((d) => d > SPEECH_DB).length < SPEECH_FRAMES;

// Where the piece that starts at samples[0] ends → { end, next, overlap, silent } in samples, or null while it is too
// early to say. A piece ends in the middle of the first speech pause after 8 s; someone talking on without one is cut
// by 20 s at the quietest 200 ms, the next piece starting 1.5 s earlier (next < end) so no word is lost in the cut —
// dropOverlap takes the doubled words out again. final: the recording ended, a rest of up to 20 s goes as it is.
// silent: hardly anything above the speech level — no recognizer needed.
export function findCut(samples, opts = {}) {
  const { minMs, maxMs, pauseMs, overlapMs, final = false } = { ...CUT, ...opts };
  const ms = (x) => Math.round((x * RATE) / 1000);
  const n = samples.length, minS = ms(minMs), maxS = ms(maxMs);
  const piece = (end, next = end) => ({ end, next, overlap: next < end, silent: silent(samples.subarray(0, end)) });
  if (final && n <= maxS) return n ? piece(n) : null;
  if (n < minS) return null;
  const db = frameDb(samples.subarray(0, Math.min(n, maxS)));
  const quiet = quietLevel(db);
  const pauseF = Math.max(1, Math.round(pauseMs / 20)), minF = Math.floor(minS / FRAME);
  let run = 0;
  for (let f = minF; f < db.length; f++) {
    run = db[f] < quiet ? run + 1 : 0;
    if (run === pauseF) return piece((f - pauseF + 1 + Math.floor(pauseF / 2)) * FRAME);
  }
  if (n < maxS) return null;
  const W = 10; // 200 ms
  let best = minF, bestDb = Infinity;
  for (let f = minF; f + W <= db.length; f++) {
    let s = 0;
    for (let k = f; k < f + W; k++) s += db[k];
    if (s < bestDb) { bestDb = s; best = f; }
  }
  const end = (best + W / 2) * FRAME;
  return piece(end, Math.max(1, end - ms(overlapMs)));
}

const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// The words the piece after an overlap repeats from the one before (whisper heard the same 1.5 s twice): the longest run
// of words that ends the earlier text — give or take its last two, maybe cut in half — and starts the later one, give or
// take its first two. → the later text without that run and what came before it. One shared word counts only when it
// is long and sits right at both edges ("the", "und" repeat on their own).
export function dropOverlap(prev, next, { maxWords = 12 } = {}) {
  const a = String(prev ?? "").split(/\s+/).filter(Boolean).map(norm), words = String(next ?? "").split(/\s+/).filter(Boolean);
  const b = words.map(norm);
  for (let k = Math.min(maxWords, a.length, b.length); k >= 1; k--) {
    for (let j = 0; j <= 2; j++) {
      const aEnd = a.length - j;
      if (aEnd - k < 0) continue;
      for (let i = 0; i <= 2 && i + k <= b.length; i++) {
        if (k === 1 && (i || j || a[aEnd - 1].length < 4)) continue;
        let same = true;
        for (let x = 0; x < k && same; x++) same = a[aEnd - k + x] !== "" && a[aEnd - k + x] === b[i + x];
        if (same) return words.slice(i + k).join(" ");
      }
    }
  }
  return words.join(" ");
}
