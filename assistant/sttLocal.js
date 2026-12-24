// Offline speech recognition on this computer (voice.stt.provider "local"): sherpa-onnx's Node binding — an optional
// dependency with native builds for Windows, macOS and Linux — running the Parakeet model of assistant/sttModel.js,
// greedy decoding on four threads. In the voice lab (2026-12, German phone recordings) it was as accurate as OpenAI's
// whisper-1 and about twice as fast. The recognizer loads on first use (or when Settings picks it) and stays warm;
// decoding runs on the binding's own threads (decodeAsync), never on the event loop. The transcript then goes through
// assistant/sttCorrect.js: near misses of the vocabulary corrected, one in the wrong script read as a command. Live
// dictation comes here segment by segment (assistant/sttLive.js), cut by the binding's Silero VAD.

import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { createSttModel } from "./sttModel.js";
import { correct, commonWordsOf, guardForeignScript, inForeignScript } from "./sttCorrect.js";
import { createFullSpeed } from "../core/fullSpeed.js";

const RATE = 16000;
// Silero's window at 16 kHz (32 ms): the VAD judges one at a time.
export const VAD_FRAME = 512;
// The lab's measure (0.9 s a sentence on four); more threads buy little on a model this size.
const THREADS = Math.min(4, os.availableParallelism());
// ffmpeg's output for about 35 minutes of audio (16 kHz float): far beyond a spoken turn.
const MAX_PCM_BYTES = 128 << 20;

export function loadSherpa(what = "Offline speech recognition") {
  try {
    return createRequire(import.meta.url)("sherpa-onnx-node");
  } catch (e) {
    // The binding's own message lists where it looked ("Could not find sherpa-onnx-node. Tried …") and, on macOS and
    // Linux, the library path to set: its first words and that line are what helps.
    const lines = e.message.split("\n").map((l) => l.trim());
    const hint = lines.find((l) => /^export (DYLD|LD)_LIBRARY_PATH=/.test(l));
    const why = lines[0].replace(/\.?\s*Tried$/, "");
    throw new Error(`${what} is not available on this computer (${process.platform}-${process.arch}): sherpa-onnx-node did not load (${why}). `
      + `It is an optional dependency with builds for Windows (x64, arm64, ia32), macOS (x64, arm64) and Linux (x64, arm64): run npm install in the Kepler folder${hint ? `, then ${hint}` : ""}.`);
  }
}

// ── audio: what the recognizer takes is mono float samples ────────────────────────────────────────────────────────

/**
 * A WAV's samples, read here: 16-bit PCM or 32-bit float, any rate (the recognizer resamples), channels averaged.
 * null for anything else, which ffmpeg reads. The phone app's hands-free turns and push-to-talk on the PC send WAV.
 * @param {Buffer} buf
 * @returns {{ samples: Float32Array, sampleRate: number } | null}
 */
export function pcmFromWav(buf) {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let off = 12, fmt = null;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4), size = buf.readUInt32LE(off + 4), body = off + 8;
    if (id === "fmt " && size >= 16) {
      let format = buf.readUInt16LE(body);
      if (format === 0xfffe && size >= 26) format = buf.readUInt16LE(body + 24); // WAVE_FORMAT_EXTENSIBLE: its sub-format
      fmt = { format, channels: buf.readUInt16LE(body + 2), rate: buf.readUInt32LE(body + 4), bits: buf.readUInt16LE(body + 14) };
    } else if (id === "data") {
      if (!fmt) return null;
      // A WAV written to a pipe (SoX recording for the voice companion) cannot go back to put in the data's size:
      // everything after the header is the data.
      const end = size === 0 || body + size > buf.length ? buf.length : body + size;
      return samplesOf(buf.subarray(body, end), fmt);
    }
    off = body + size + (size & 1);
  }
  return null;
}

// Samples back into a 16-bit mono WAV: a live segment for Whisper, when the guard hands it on.
export function wavFromPcm(samples, sampleRate) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0, "ascii"); buf.writeUInt32LE(36 + samples.length * 2, 4); buf.write("WAVEfmt ", 8, "ascii");
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii"); buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return buf;
}

function samplesOf(data, { format, channels, rate, bits }) {
  const pcm16 = format === 1 && bits === 16, float = format === 3 && bits === 32;
  if ((!pcm16 && !float) || !channels || !rate) return null;
  const width = bits / 8, frames = Math.floor(data.length / (width * channels));
  const samples = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) {
      const at = (i * channels + c) * width;
      sum += pcm16 ? data.readInt16LE(at) / 32768 : data.readFloatLE(at);
    }
    samples[i] = sum / channels;
  }
  return { samples, sampleRate: rate };
}

// Any other recording (the phone app's tap-to-talk sends AAC in MP4) through ffmpeg, from a temp file: an MP4 may keep
// its index at the end, which ffmpeg cannot reach on a pipe.
async function ffmpegPcm(audio, { filename, contentType, ffmpeg }) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "kepler-stt-"));
  const ext = path.extname(filename ?? "");
  const file = path.join(dir, `audio${/^\.[a-z0-9]{2,5}$/i.test(ext) ? ext : ".bin"}`);
  try {
    await fs.promises.writeFile(file, audio);
    const out = await new Promise((resolve, reject) => {
      const args = ["-nostdin", "-hide_banner", "-loglevel", "error", "-i", file, "-ac", "1", "-ar", String(RATE), "-f", "f32le", "pipe:1"];
      execFile(ffmpeg, args, { encoding: "buffer", maxBuffer: MAX_PCM_BYTES, windowsHide: true, timeout: 60_000 }, (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (err.code === "ENOENT") {
          reject(new Error(`Offline speech recognition reads WAV itself; this recording is ${contentType}, which needs ffmpeg — it is not on this computer's PATH (https://ffmpeg.org/download.html)`));
        } else if (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(new Error("The recording is longer than offline speech recognition takes at once (about 35 minutes)"));
        } else {
          reject(new Error(`ffmpeg could not read the recording (${contentType}): ${String(stderr).trim().split("\n")[0] || err.message}`));
        }
      });
    });
    const samples = new Float32Array(Math.floor(out.length / 4));
    Buffer.from(samples.buffer).set(out.subarray(0, samples.length * 4));
    return { samples, sampleRate: RATE };
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

// ── the recognizer ───────────────────────────────────────────────────────────────────────────────────────────────

const recognizerConfig = (paths) => ({
  featConfig: { sampleRate: RATE, featureDim: 80 },
  modelConfig: {
    transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
    tokens: paths.tokens, numThreads: THREADS, provider: "cpu", debug: 0, modelType: "nemo_transducer",
  },
  // Greedy: beam search with hotwords was slower in the lab and put in words nobody said.
  decodingMethod: "greedy_search",
});

// Windows throttles a process without a window: 20 s of speech took 4.8 s to read, 0.9 s without, for a third of the
// processor time (i7-13700H, 2026-12-24). So Kepler's own process runs at full speed from the first load on. At the
// computer's start PowerShell may need a while.
const FULL_SPEED_MS = 120_000;
export async function ownFullSpeed() {
  if (process.platform !== "win32") return;
  const speed = createFullSpeed({ timeoutMs: FULL_SPEED_MS });
  try { await speed.off(process.pid); } finally { speed.close(); }
}

// model: assistant/sttModel.js's (a test's own in a temp folder); sherpa: loads the binding (a test's fake); ffmpeg:
// the program that reads what is no WAV; fullSpeed(): takes this process out of Windows' throttling.
export function createOfflineStt({ model = createSttModel(), sherpa = loadSherpa, ffmpeg = "ffmpeg", fullSpeed = async () => {} } = {}) {
  let binding = null, bindingError = null;
  let loaded = null;  // { key, recognizer: Promise } — the warm recognizer and the encoder file it was made of
  let common = null;  // { file, words }: the model's common words
  let queue = Promise.resolve();
  let fast = null;    // the throttling taken off, once; null again when that failed

  // Whether the binding loads here: { ok } or { ok: false, detail }. Tried once; a failure holds until a restart.
  function support() {
    if (!binding && bindingError === null) {
      try { binding = sherpa(); } catch (e) { bindingError = e.message; }
    }
    return binding ? { ok: true } : { ok: false, detail: bindingError };
  }

  // Why offline recognition cannot be the choice now, or null.
  function problem() {
    const s = support();
    if (!s.ok) return s.detail;
    const { state } = model.status();
    if (state === "ready") return null;
    return state === "downloading" ? "The offline speech model is still downloading: pick it once it is ready" : "The offline speech model is not downloaded yet";
  }

  // The model's state for the setup and Settings, with whether this computer can run it.
  const state = () => ({ ...model.status(), support: support() });

  function recognizer() {
    const paths = model.paths();
    if (loaded?.key === paths.encoder) return loaded.recognizer;
    const s = support();
    if (!s.ok) throw new Error(s.detail);
    const entry = { key: paths.encoder }, t0 = Date.now();
    fast ??= fullSpeed().catch((e) => { fast = null; console.warn(`[stt] Windows throttles offline listening: ${e.message}`); });
    entry.recognizer = binding.OfflineRecognizer.createAsync(recognizerConfig(paths)).then(
      (r) => { console.log(`[stt] the offline recognizer is loaded (${((Date.now() - t0) / 1000).toFixed(1)} s)`); return r; },
      (e) => { if (loaded === entry) loaded = null; throw new Error(`The offline speech model did not load: ${e.message}`); });
    loaded = entry;
    return entry.recognizer;
  }

  // Loads the recognizer before the first utterance needs it; rejects with why it cannot.
  const warm = () => Promise.resolve().then(recognizer).then(() => {});

  // Lets go of the recognizer (about 800 MB): the binding frees it once nothing holds it — a decode still running
  // keeps it until it ends.
  function release() {
    if (loaded) console.log("[stt] the offline recognizer is let go");
    loaded = null;
  }

  function commonWords(tokensFile) {
    if (common?.file !== tokensFile) common = { file: tokensFile, words: commonWordsOf(fs.readFileSync(tokensFile, "utf8")) };
    return common.words;
  }

  // One decode at a time: each uses the cores it was given, and the next one waits a fraction of a second.
  function serially(fn) {
    const run = queue.then(fn);
    queue = run.catch(() => {});
    return run;
  }

  async function recognize(pcm) {
    const rec = await recognizer();
    const stream = rec.createStream();
    stream.acceptWaveform({ sampleRate: pcm.sampleRate, samples: pcm.samples });
    return String((await rec.decodeAsync(stream)).text ?? "").trim();
  }

  /**
   * A recording's text. terms: the vocabulary (assistant/stt.js vocabularyTerms); language: the owner's, for the
   * phonetic code and the command words. A transcript in another script the guard cannot read as a command is transliterated.
   */
  async function transcribe(audio, { filename = "audio.wav", contentType = "audio/wav", ...opts } = {}) {
    model.paths(); // first: a model not there is said as that, before any decoding
    const pcm = pcmFromWav(audio) ?? await ffmpegPcm(audio, { filename, contentType, ffmpeg });
    return transcribePcm(pcm, opts);
  }

  // The same for samples already read ({ samples, sampleRate }): a live dictation's segment.
  async function transcribePcm(pcm, { language = "en", terms = [] } = {}) {
    const { tokens } = model.paths();
    const raw = await serially(() => recognize(pcm));
    const opts = { language, commonWords: commonWords(tokens) };
    if (inForeignScript(raw)) {
      const g = guardForeignScript(raw, terms, opts);
      if (g.resolved) {
        console.log(`[stt] offline transcript "${raw}" is in another script: read as "${g.text}"`);
        return g.text;
      }
      console.warn(`[stt] offline transcript "${raw}" is in another script and no command or vocabulary word: transliterated, "${g.text}"`);
      return g.text;
    }
    const fixed = correct(raw, terms, opts);
    if (fixed.replaced.length) console.log(`[stt] vocabulary: ${fixed.replaced.map((r) => `"${r.from}" → "${r.to}"`).join(", ")}`);
    return fixed.text;
  }

  /**
   * Silero VAD for one live dictation: speech(frame) takes the next VAD_FRAME samples (16 kHz) and answers whether the
   * speaker is speaking. The binding's own segmenter is held at its most direct — speech starts after 100 ms above 0.5,
   * ends at the first frame under 0.35 — so the pause that ends a segment is assistant/sttLive.js's to count; the
   * segments it keeps meanwhile are dropped as they come.
   */
  function vad() {
    const { vad: file } = model.paths();
    const s = support();
    if (!s.ok) throw new Error(s.detail);
    const v = new binding.Vad({
      sileroVad: { model: file, threshold: 0.5, minSilenceDuration: 0, minSpeechDuration: 0.1, windowSize: VAD_FRAME, maxSpeechDuration: 30 },
      sampleRate: RATE, numThreads: 1, provider: "cpu", debug: 0,
    }, 60);
    return {
      speech(frame) {
        v.acceptWaveform(frame);
        while (!v.isEmpty()) v.pop();
        return v.isDetected();
      },
    };
  }

  return { model, support, problem, state, warm, release, transcribe, transcribePcm, vad };
}

let live = null;
export const offlineStt = () => (live ??= createOfflineStt({ fullSpeed: ownFullSpeed }));
// A test's own engine (a fake binding, a model in a temp folder) in place of this computer's; null brings that back.
export function _useOfflineSttForTests(engine) { live = engine; }
