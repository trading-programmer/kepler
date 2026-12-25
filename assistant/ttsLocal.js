// Offline speech on this computer (voice.tts.provider "local"): Piper voices through sherpa-onnx's Node binding (the
// optional dependency offline listening uses too), their phonemes from assistant/phonemizer.js. A voice is a folder in
// data/voices/ holding a Piper .onnx and its .onnx.json: one the owner trained or got elsewhere, or a starter voice
// downloaded here — or a live voice (assistant/liveVoice.js), an example of a few seconds with a live.json. A Piper voice loads on first use (or when Settings picks it), stays warm, and speaks on the binding's own
// threads, one text at a time; the result is a WAV.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPhonemizer } from "./phonemizer.js";
import { loadSherpa, wavFromPcm } from "./sttLocal.js";
import { createSttModel } from "./sttModel.js";
import { createLiveVoice, invented } from "./liveVoice.js";
import { createVoiceCleaner } from "./voiceClean.js";

const THREADS = Math.min(4, os.availableParallelism());
const EXAMPLES = fileURLToPath(new URL("./voiceEngine/voices/", import.meta.url));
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
  phonemizer = createPhonemizer(), starters = STARTERS, sherpa = () => loadSherpa("Offline speech"), fetchImpl, live = createLiveVoice(), comeAlong = invented, cleaner = createVoiceCleaner(),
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
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { if (e.code !== "ENOENT") throw e; }
    const along = live.ready() ? comeAlong().map((v) => ({ id: v.id, label: v.label, language: v.language, starter: false, live: true, problem: null })) : [];
    return along.concat(entries.filter((e) => e.isDirectory()).flatMap(({ name: id }) => {
      const s = downloads.find((x) => x.id === id);
      if (s && s.model.status().state !== "ready") return [];
      try {
        const v = liveOf(id);
        if (v) return [{ id, label: v.label, language: v.language, starter: false, live: true, problem: live.problem() }];
        const { config } = filesOf(id);
        return [{ id, label: s?.label ?? id, language: config.espeak.voice, starter: !!s, problem: null }];
      } catch (e) { return [{ id, label: s?.label ?? id, language: null, starter: !!s, problem: e.message }]; }
    }));
  }

  // What there is to pick: the voices that work, without one that a live voice names as its backup — it only stands in.
  // keep: the one already chosen stays in the list.
  function choices(keep = null) {
    const ok = voices().filter((v) => !v.problem), standIns = new Set(ok.filter((v) => v.live).map((v) => liveOf(v.id).backup));
    return ok.filter((v) => v.id === keep || !standIns.has(v.id));
  }

  // A live voice, or null for any other: one that comes along, or a folder with a live.json — { label, language, sound: the
  // example's file, words: what is said in it, whose?: another file for whose voice it is, pace?: 1 as it is, less is
  // slower, backup?: the offline voice that speaks while it cannot, says?: names it reads wrong, each "written = spoken",
  // guide?: how strictly it keeps to its example (2, less is looser), clean?: a denoiser's file, for the hiss under it }.
  function liveOf(id) {
    const along = comeAlong().find((v) => v.id === id);
    if (along) return along;
    const folder = path.join(dir, id), file = path.join(folder, "live.json");
    if (path.dirname(folder) !== dir || !fs.existsSync(file)) return null;
    let v;
    try { v = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { throw new Error(`live.json is not readable: ${e.message}`); }
    if (!v.words?.trim() || !v.language || !v.sound) throw new Error('live.json needs "sound", the example\'s file, "words", what is said in it, and "language"');
    const there = (name) => { const f = path.join(folder, path.basename(name)); if (!fs.existsSync(f)) throw new Error(`${name} is missing next to live.json`); return f; };
    return { id, label: v.label ?? id, language: v.language, words: v.words.trim(), pace: v.pace ?? 1, backup: v.backup ?? null, says: v.says ?? [], sound: there(v.sound), ...(v.whose && { whose: there(v.whose) }), ...(v.guide && { guide: v.guide }), ...(v.clean && { clean: there(v.clean) }) };
  }
  // Who speaks while a live voice cannot (it loads, the laptop is on battery): its own backup, else an offline voice of its
  // language. null: none, the live voice is waited for.
  function backupOf(v) {
    const small = voices().filter((x) => !x.live && !x.problem && (v.backup ? x.id === v.backup : x.language?.slice(0, 2) === v.language.slice(0, 2)));
    return small.length && !problem(small[0].id) ? small[0].id : null;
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
    const voice = id ? voices().find((v) => v.id === id) : null;
    if (voice?.live) return voice.problem;
    const s = support();
    if (!s.ok) return s.detail;
    if (!id) return "Pick an offline voice first (Settings › General › Offline voices)";
    if (!voice) return `The offline voice "${id}" is not in ${dir}`;
    if (voice.problem) return `The offline voice "${id}" does not work: ${voice.problem}`;
    return phonemizer.model.status().state === "ready" ? null : "The phonemizer is not downloaded yet (Settings › General › Offline voices)";
  }

  // For the setup and Settings: what is there, what can be downloaded, and whether this computer can run it.
  const state = () => ({
    support: support(), folder: dir, live: live.status(), phonemizer: phonemizer.model.status(), voices: voices(),
    // Heard before anything is downloaded (example).
    along: comeAlong().map(({ id, label, language }) => ({ id, label, language })),
    starters: downloads.map(({ id, label, language, license, model }) => ({ id, label, language, license, ...model.status() })),
  });

  // Downloads the phonemizer and, with a starter's id, that voice; resolves once both are whole.
  function download(id = null) {
    const s = id === null ? null : downloads.find((x) => x.id === id);
    if (s === undefined) throw Object.assign(new Error(`There is no starter voice "${id}"`), { status: 404 });
    return Promise.all([phonemizer.model.download(), s?.model.download()]).then(state);
  }

  // How a voice sounds that is not here yet, from a small file that came with Kepler: a starter's or one of the live voices'.
  async function example(id) {
    const file = comeAlong().find((v) => v.id === id)?.sound ?? (downloads.some((s) => s.id === id) ? path.join(EXAMPLES, `${id}.flac`) : null);
    if (!file) throw Object.assign(new Error(`There is no example of the voice "${id}"`), { status: 404 });
    return fs.promises.readFile(file);
  }

  // The live voices, and with them a small voice of the owner's language when there is none: it speaks while they load, half
  // a minute the first time, and on battery.
  function installLive(language) {
    const s = downloads.find((x) => x.language === language), there = voices().some((v) => !v.live && !v.problem && v.language?.slice(0, 2) === language);
    return Promise.all([live.install(), s && !there && support().ok ? download(s.id) : null]);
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

  // Loads the voice before the first answer needs it; rejects with why it cannot. Of a live one its backup alone, unless
  // it is about to be heard (soon): it takes the graphics card.
  const warm = (id, { soon = false } = {}) => Promise.resolve().then(() => {
    const why = problem(id);
    if (why) throw new Error(why);
    const v = liveOf(id), small = v ? backupOf(v) : id;
    if (soon && v?.clean) cleaner.warm(v.clean);
    return Promise.all([small && voiceOf(small), v && soon && live.engine().warm()]);
  }).then(() => {});

  // The live voice stays ready (voice.tts.keepReady); any other voice is anyway.
  const keep = async (id) => { if (liveOf(id) && !problem(id)) await live.keep(); };

  // Lets go of the voice: the binding frees it once nothing holds it, the live voices' engine ends.
  function release() { loaded = null; cleaner.release(); if (live.ready()) live.engine().stop(); }

  async function speak(text, id) {
    const { tts, table, language, sid } = await voiceOf(id);
    const phonemeCodepoints = phonemizer.phonemes(text, language).map((s) => codePoints(s, table)).filter((s) => s.length);
    if (!phonemeCodepoints.length) throw new Error("There is nothing to say in this text");
    const audio = await tts.generateAsync({ text, enableExternalBuffer: false, generationConfig: { sid, speed: 1, phonemeCodepoints } });
    return wavFromPcm(audio.samples, audio.sampleRate);
  }

  // A text spoken by a voice, piece by piece, each a WAV: a live one's as it speaks them, any other voice's the whole text at
  // once, one text at a time — each uses the cores it was given. as: the text as a voice of phonemes should read it; turn:
  // the same for the texts of one answer. While a live voice cannot speak its backup does, and says so in the log; without
  // one the live voice is waited for.
  async function* parts({ text, as = text, voice, turn }) {
    const why = problem(voice);
    if (why) throw new Error(why);
    const v = liveOf(voice), small = v ? backupOf(v) : voice;
    if (v) {
      const engine = live.engine();
      let absent = engine.absent(), said = false, last;
      if (absent && !small) { await engine.warm(); absent = null; }
      if (!absent) {
        const { sound, whose, words, pace, language, guide, clean, says = [] } = v;
        try { for await (const p of engine.parts(pronounced(text, says), turn, { sound, whose, words, pace, language, ...(guide && { guide }) })) { const heard = clean ? await cleaner.clean(p, clean, last) : p; last = p; said = true; yield heard; } return; } catch (e) {
          if (said || !small) throw e; // half a sentence from one voice and the whole of it from another would be worse
          absent = e.message;
        }
      }
      console.log(`[tts] ${small} speaks for ${voice} (${absent})`);
      engine.warm().catch((e) => console.warn(`[tts] ${e.message}`));
    }
    const run = queue.then(() => speak(as, small));
    queue = run.catch(() => {});
    yield await run;
  }
  const inPieces = (id) => !!id && !!liveOf(id) && !live.engine().absent();
  // The same as one WAV.
  async function synthesize(what) { return joinWavs(await Array.fromAsync(parts(what))); }

  return { support, voices, choices, problem, state, download, remove, installLive, example, warm, keep, release, parts, inPieces, synthesize, live };
}

// Pieces of one text as one WAV: all of the same rate, a header of 44 bytes each. A single one stays as it is.
export function joinWavs(wavs) {
  if (wavs.length === 1) return wavs[0];
  const sound = Buffer.concat(wavs.map((w) => w.subarray(44))), head = Buffer.from(wavs[0].subarray(0, 44));
  head.writeUInt32LE(36 + sound.length, 4);
  head.writeUInt32LE(sound.length, 40);
  return Buffer.concat([head, sound]);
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
