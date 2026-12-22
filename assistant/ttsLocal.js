// Offline speech on this computer (voice.tts.provider "local"): Piper voices through sherpa-onnx's Node binding (the
// optional dependency offline listening uses too), their phonemes from assistant/phonemizer.js. A voice is a folder in
// data/voices/ holding a Piper .onnx and its .onnx.json: one the owner trained or got elsewhere, or a starter voice
// downloaded here. It loads on first use (or when Settings picks it), stays warm, and speaks on the binding's own
// threads, one text at a time; the result is a WAV.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPhonemizer } from "./phonemizer.js";
import { loadSherpa, wavFromPcm } from "./sttLocal.js";
import { createSttModel } from "./sttModel.js";

const THREADS = Math.min(4, os.availableParallelism());
const PIPER_VOICES = "97f2183611472245675bc257b5849a85ad0e853e";
const starter = (id, label, language, at, onnx, json) => ({
  id, label, language, license: "CC0",
  model: {
    name: label, what: `voice ${label}`, tag: "tts", from: "Settings › General › Offline voices", folder: id, revision: PIPER_VOICES,
    base: `https://huggingface.co/rhasspy/piper-voices/resolve/${PIPER_VOICES}/${at}`,
    files: { config: { file: `${id}.onnx.json`, ...json }, voice: { file: `${id}.onnx`, ...onnx } },
  },
});
// What the owner can start with, from a pinned revision of the Piper project's voices.
export const STARTERS = [
  starter("de_DE-thorsten-medium", "Thorsten", "de", "de/de_DE/thorsten/medium",
    { size: 63_221_984, sha256: "fd270eb3d1ebf91d763f8a0f949b1b1bebdfefaea18c3aaf8577dd34536e064f" },
    { size: 6_455, sha256: "e5bb7410dcbbcc0be6f4544f6bc66612b315ab5cb3099ec44bb46d860bc7cca9" }),
  starter("en_US-joe-medium", "Joe", "en", "en/en_US/joe/medium",
    { size: 63_221_984, sha256: "abf4b998e34045cbd00eaf050de2de620f81ded6eb8b85a24b022a1c2b3f08d2" },
    { size: 6_284, sha256: "9b91a652090ffa8a49e36569afa9acc8ead2b3a22a950e8e6ca11914f3e85d56" }),
];

// ── a Piper voice as sherpa-onnx loads it: metadata in the model, and a tokens.txt ────────────────────────────────

function varint(buf, at) {
  let value = 0, scale = 1;
  for (let i = at; i < buf.length; i++) {
    value += (buf[i] & 0x7f) * scale;
    if (buf[i] < 0x80) return [value, i + 1];
    scale *= 128;
  }
  throw new Error("it is cut short");
}

function encodeVarint(n) {
  const out = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n % 128) | 0x80);
  return Buffer.from([...out, n]);
}

// The fields of a protobuf message: [number, bytes] for each length-delimited one, the others skipped.
function* fields(buf) {
  for (let at = 0; at < buf.length;) {
    let tag, size;
    [tag, at] = varint(buf, at);
    const wire = tag % 8;
    if (wire === 0) [, at] = varint(buf, at);
    else if (wire === 1) at += 8;
    else if (wire === 5) at += 4;
    else if (wire === 2) {
      [size, at] = varint(buf, at);
      if (at + size > buf.length) throw new Error("it is cut short");
      yield [Math.floor(tag / 8), buf.subarray(at, at + size)];
      at += size;
    } else throw new Error("it is no ONNX file");
  }
}

const METADATA_PROPS = 14; // onnx.proto, ModelProto: repeated { key = 1, value = 2 }

export function onnxMetadata(onnx) {
  const meta = {};
  for (const [number, bytes] of fields(onnx)) {
    if (number !== METADATA_PROPS) continue;
    const entry = Object.fromEntries(fields(bytes));
    meta[String(entry[1] ?? "")] = String(entry[2] ?? "");
  }
  return meta;
}

// Metadata as bytes to append to the model: a protobuf message's repeated fields may come anywhere in it.
export function metadataBytes(meta) {
  const field = (number, bytes) => Buffer.concat([encodeVarint(number * 8 + 2), encodeVarint(bytes.length), bytes]);
  return Buffer.concat(Object.entries(meta).map(([key, value]) => field(METADATA_PROPS, Buffer.concat([field(1, Buffer.from(key)), field(2, Buffer.from(String(value)))]))));
}

/**
 * sherpa-onnx's tokens.txt for a voice's phoneme_id_map, and the clusters in it. sherpa takes one code point per
 * token, but newer Piper voices have vowels of two as one ("aɪ"): each of those gets a private code point, which
 * codePoints() puts in for it.
 */
export function tokenTable(phonemeIdMap) {
  const clusters = new Map(), known = new Set(), lines = [];
  for (const [symbol, ids] of Object.entries(phonemeIdMap)) {
    if (symbol === "\n") continue;
    let point = symbol;
    if ([...symbol].length > 1) {
      point = String.fromCodePoint(0xe000 + clusters.size);
      clusters.set(symbol, point);
    }
    known.add(point);
    lines.push(`${point} ${[ids].flat()[0]}`);
  }
  return { tokens: `${lines.join("\n")}\n`, clusters, known };
}

// A sentence's phonemes as the code points of the voice's tokens; one it was not trained on is left out, as Piper does.
export function codePoints(phonemes, { clusters, known }) {
  let s = phonemes;
  for (const [symbol, point] of clusters) s = s.replaceAll(symbol, point);
  return [...s].filter((c) => known.has(c)).map((c) => c.codePointAt(0));
}

function readConfig(file) {
  let c;
  try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Error(`${path.basename(file)} is not readable: ${e.message}`); }
  const name = path.basename(file);
  if (!c?.phoneme_id_map || !(c.audio?.sample_rate > 0)) throw new Error(`${name} is not a Piper voice's config`);
  if ((c.phoneme_type ?? "espeak") !== "espeak" || !c.espeak?.voice) throw new Error(`${name}: only voices trained on espeak phonemes work here (this one: ${c.phoneme_type ?? "no espeak voice"})`);
  return c;
}

// ── the engine ───────────────────────────────────────────────────────────────────────────────────────────────────

// dir: the voices; cache: where a voice's copy with metadata goes; phonemizer, starters, sherpa, fetchImpl: a test's own.
export function createLocalTts({
  dir = path.resolve("data", "voices"), cache = path.resolve("data", "models", "voices"),
  phonemizer = createPhonemizer(), starters = STARTERS, sherpa = () => loadSherpa("Offline speech"), fetchImpl,
} = {}) {
  const downloads = starters.map((s) => ({ ...s, model: createSttModel({ dir, model: s.model, ...(fetchImpl && { fetchImpl }) }) }));
  let binding = null, bindingError = null;
  let loaded = null; // { key, voice: Promise } — the warm voice and the file it was made of
  let queue = Promise.resolve();

  // Whether the binding loads here: { ok } or { ok: false, detail }. Tried once; a failure holds until a restart.
  function support() {
    if (!binding && bindingError === null) {
      try { binding = sherpa(); } catch (e) { bindingError = e.message; }
    }
    return binding ? { ok: true } : { ok: false, detail: bindingError };
  }

  // The voices there: { id, label, language, starter, problem }, problem being why a folder holds none that works. A
  // starter counts once its download is whole.
  function voices() {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    return entries.filter((e) => e.isDirectory()).flatMap(({ name: id }) => {
      const s = downloads.find((x) => x.id === id);
      if (s && s.model.status().state !== "ready") return [];
      try {
        const { config } = filesOf(id);
        return [{ id, label: s?.label ?? id, language: config.espeak.voice, starter: !!s, problem: null }];
      } catch (e) { return [{ id, label: s?.label ?? id, language: null, starter: !!s, problem: e.message }]; }
    });
  }

  function filesOf(id) {
    const folder = path.join(dir, id), onnx = fs.readdirSync(folder).filter((f) => f.endsWith(".onnx"));
    if (onnx.length !== 1) throw new Error(`the folder holds ${onnx.length} .onnx files instead of one`);
    const file = path.join(folder, onnx[0]);
    if (!fs.existsSync(`${file}.json`)) throw new Error(`${onnx[0]}.json is missing next to ${onnx[0]}`);
    return { file, config: readConfig(`${file}.json`) };
  }

  // Why this voice cannot speak now, or null.
  function problem(id) {
    const s = support();
    if (!s.ok) return s.detail;
    if (!id) return "Pick an offline voice first (Settings › General › Offline voices)";
    const voice = voices().find((v) => v.id === id);
    if (!voice) return `The offline voice "${id}" is not in ${dir}`;
    if (voice.problem) return `The offline voice "${id}" does not work: ${voice.problem}`;
    return phonemizer.model.status().state === "ready" ? null : "The phonemizer is not downloaded yet (Settings › General › Offline voices)";
  }

  // For the setup and Settings: what is there, what can be downloaded, and whether this computer can run it.
  const state = () => ({
    support: support(), folder: dir, phonemizer: phonemizer.model.status(), voices: voices(),
    starters: downloads.map(({ id, label, language, license, model }) => ({ id, label, language, license, ...model.status() })),
  });

  // Downloads the phonemizer and, with a starter's id, that voice; resolves once both are whole.
  function download(id = null) {
    const s = id === null ? null : downloads.find((x) => x.id === id);
    if (s === undefined) throw Object.assign(new Error(`There is no starter voice "${id}"`), { status: 404 });
    return Promise.all([phonemizer.model.download(), s?.model.download()]).then(state);
  }

  async function remove(id) {
    const s = downloads.find((x) => x.id === id);
    if (!s) throw Object.assign(new Error(`"${id}" is no starter voice: delete its folder in ${dir} yourself`), { status: 404 });
    await s.model.remove();
    await fs.promises.rm(path.join(cache, id), { recursive: true, force: true });
    return state();
  }

  // The voice's model with the metadata sherpa reads, and its tokens.txt: made once per version of the file, in the
  // cache — the owner's files stay as they are.
  async function prepare(id, file, config, tokens) {
    const { size, mtimeMs } = await fs.promises.stat(file);
    const home = path.join(cache, id), folder = path.join(home, `${size}-${Math.round(mtimeMs)}`);
    const out = { model: path.join(folder, "voice.onnx"), tokens: path.join(folder, "tokens.txt") };
    if (fs.existsSync(folder)) return out;
    const onnx = await fs.promises.readFile(file);
    let meta;
    try { meta = onnxMetadata(onnx); } catch (e) { throw new Error(`${path.basename(file)} does not load: ${e.message}`); }
    const wanted = {
      model_type: "vits", comment: "piper", language: config.language?.name_english ?? config.espeak.voice, voice: config.espeak.voice,
      version: 1, has_espeak: 1, has_g2pw: 0, n_speakers: config.num_speakers ?? 1, sample_rate: config.audio.sample_rate,
    };
    const missing = Object.fromEntries(Object.entries(wanted).filter(([key]) => !Object.hasOwn(meta, key)));
    await fs.promises.rm(home, { recursive: true, force: true });
    const part = path.join(home, "part");
    await fs.promises.mkdir(part, { recursive: true });
    await fs.promises.writeFile(path.join(part, "voice.onnx"), Buffer.concat([onnx, metadataBytes(missing)]));
    await fs.promises.writeFile(path.join(part, "tokens.txt"), tokens);
    await fs.promises.rename(part, folder);
    return out;
  }

  async function load(id) {
    const { file, config } = filesOf(id), table = tokenTable(config.phoneme_id_map), t0 = Date.now();
    const paths = await prepare(id, file, config, table.tokens);
    const { noise_scale = 0.667, noise_w = 0.8, length_scale = 1 } = config.inference ?? {};
    const tts = await binding.OfflineTts.createAsync({
      model: {
        vits: { model: paths.model, tokens: paths.tokens, noiseScale: noise_scale, noiseScaleW: noise_w, lengthScale: length_scale },
        numThreads: THREADS, provider: "cpu", debug: false,
      },
    });
    console.log(`[tts] the offline voice ${id} is loaded (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    return { tts, table, language: config.espeak.voice, sid: config.default_speaker_id ?? 0 };
  }

  function voiceOf(id) {
    const why = problem(id);
    if (why) throw new Error(why);
    const key = `${id}:${fs.statSync(filesOf(id).file).mtimeMs}`;
    if (loaded?.key === key) return loaded.voice;
    const entry = { key, voice: load(id) };
    entry.voice.catch(() => { if (loaded === entry) loaded = null; });
    loaded = entry;
    return entry.voice;
  }

  // Loads the voice before the first answer needs it; rejects with why it cannot.
  const warm = (id) => Promise.resolve().then(() => voiceOf(id)).then(() => {});

  // Lets go of the voice: the binding frees it once nothing holds it.
  function release() { loaded = null; }

  async function speak(text, id) {
    const { tts, table, language, sid } = await voiceOf(id);
    const phonemeCodepoints = phonemizer.phonemes(text, language).map((s) => codePoints(s, table)).filter((s) => s.length);
    if (!phonemeCodepoints.length) throw new Error("There is nothing to say in this text");
    const audio = await tts.generateAsync({ text, enableExternalBuffer: false, generationConfig: { sid, speed: 1, phonemeCodepoints } });
    return wavFromPcm(audio.samples, audio.sampleRate);
  }

  // A text spoken by a voice, as a WAV. One at a time: each uses the cores it was given.
  function synthesize({ text, voice }) {
    const run = queue.then(() => speak(text, voice));
    queue = run.catch(() => {});
    return run;
  }

  return { support, voices, problem, state, download, remove, warm, release, synthesize };
}

// One entry of voice.tts.pronunciations, "Pipeline = Paiplein": what is written and what the offline voice reads instead.
// null for a text that is none.
export function pronunciation(entry) {
  const at = entry.indexOf("="), written = entry.slice(0, at).trim(), spoken = entry.slice(at + 1).trim();
  return at > 0 && written && spoken ? { written, spoken } : null;
}

// A text as the offline voice should read it: whole words, upper or lower case, the longest entry first.
export function pronounced(text, entries) {
  const words = new Map(entries.map((e) => {
    const p = pronunciation(e);
    if (!p) throw new Error(`voice.tts.pronunciations: "${e}" is not written = spoken`);
    return [p.written.toLowerCase(), p.spoken];
  }));
  if (!words.size) return text;
  const any = [...words.keys()].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, "giu"), (w) => words.get(w.toLowerCase()));
}

let live = null;
export const localTts = () => (live ??= createLocalTts());
// A test's own engine in place of this computer's; null brings that back.
export function _useLocalTtsForTests(engine) { live = engine; }
