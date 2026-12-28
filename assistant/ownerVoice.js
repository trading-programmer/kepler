// Whose voice it is, for hands-free (assistant/handsFree.js): the owner talks for half a minute once, and only what sounds
// like them is heard after that — not a television, not someone else in the room. A speaker model (WeSpeaker CAM++, the
// same for everyone, nothing is trained) turns speech into a voiceprint; two of one voice point the same way. The model
// is downloaded on the owner's click, the prints stay in data/owner-voice.json, one per kind of device: each microphone
// sounds different. The model runs in a worker (ownerVoiceWorker.js): the binding has no async call for it.

import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { renameOverAsync } from "../core/renameOver.js";
import { createSttModel } from "./sttModel.js";
import { offlineStt, VAD_FRAME } from "./sttLocal.js";

const RATE = 16000;
const FRAME_MS = (VAD_FRAME * 1000) / RATE; // 32
const REVISION = "7829dca2f727a909e19d85983779c16db91a8f98";
export const SPEAKER_MODEL = {
  name: "WeSpeaker CAM++ (VoxCeleb)", what: "voice filter model", tag: "voice", from: "a session's voice bar › the person beside Hands-free",
  folder: "wespeaker-voxceleb-campplus-lm", revision: REVISION,
  base: `https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/${REVISION}`,
  files: { model: { file: "wespeaker_en_voxceleb_CAM++_LM.onnx", size: 29_281_678, sha256: "0be5daa2973ccf935ff75016ac908e78a2b8bba6b0d92a4d51474a6f4e767704" } },
};
export const LOOK_MS = 1280;       // speech this long tells two voices apart (six voices measured: the same one 0.51 and up, others 0.44 at most)
const LEARN_MS = 12_000;           // speech, without the pauses, a print is made of at least
const ONE_VOICE = 0.25;            // a quarter of the pieces' pairs less alike than this: two people talked
const LEAST = [0.3, 0.45];         // what counts as the owner lies in here, by how alike their own pieces are
const SHORT_MS = 800;              // shorter speech tells nothing about whose it is ("Ruhe" 0.08 to 0.22, a television's words the same) …
const NEAR_DB = 5;                 // … but the owner is nearest: as loud as they are, but for this (2 refused a third of what they said on another day)
const GOING_DB = 9;                // while they talk they may drop this much: a sentence gets quieter towards its end
// Short pieces are less alike: of 0.9 s each, one in five of the owner's stayed under their bar, and 99 of 100 of twenty
// other people's. Where the owner is talking already, two in a hundred are lost instead, and a tenth of the others' passes.
const BRIEF = 0.8, GOING = 0.65;   // that much of the bar for speech under LOOK_MS, and for what goes on
const SURE = 0.45;                 // what only the owner may say has to be this alike, however loud: real voices came to 0.28 at most beside the
                                   // owner's print, made ones to 0.50 (two of one maker); one in eight of the owner's own sentences of 1.3 s is asked for again
const FAR = 0.5;                   // speech from farther off has to be this alike: a television's passed at 0.38 to 0.44 now and then
const fail = (status, message) => Object.assign(new Error(message), { status });

const unit = (v) => { const n = Math.hypot(...v); return Array.from(v, (x) => x / n); };
const loudness = (frame) => 10 * Math.log10(frame.reduce((sum, x) => sum + x * x, 0) / frame.length + 1e-12);
const loudest = (samples) => { let db = -120; for (let at = 0; at < samples.length; at += VAD_FRAME) db = Math.max(db, loudness(samples.subarray(at, at + VAD_FRAME))); return db; };
const alike = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0);

// The model in its worker: embed(samples) → its vector. Started when first asked, again after it died.
export function createEmbedder(modelFile) {
  let worker = null, n = 0;
  const waiting = new Map();
  const end = (why) => {
    worker = null;
    for (const { reject } of waiting.values()) reject(new Error(why));
    waiting.clear();
  };
  function start() {
    const w = new Worker(new URL("./ownerVoiceWorker.js", import.meta.url), { workerData: { model: modelFile() }, execArgv: [] });
    w.unref();
    w.on("message", ({ id, vector, error }) => {
      const job = waiting.get(id);
      waiting.delete(id);
      if (error) job?.reject(new Error(error)); else job?.resolve(vector);
    });
    w.on("error", (e) => { if (worker === w) end(e.message); });
    w.on("exit", (code) => { if (worker === w) end(`the voice filter ended (code ${code})`); });
    return w;
  }
  return {
    embed: (samples) => new Promise((resolve, reject) => {
      worker ??= start();
      waiting.set(++n, { resolve, reject });
      worker.postMessage({ id: n, samples });
    }),
    release() { const w = worker; if (w) { end("the voice filter was let go"); w.terminate(); } },
  };
}

// file: where the prints are kept; model, embedder, vad: a test's own.
export function createOwnerVoice({ file = path.resolve("data", "owner-voice.json"), model = createSttModel({ model: SPEAKER_MODEL }), embedder = createEmbedder(() => model.paths().model), vad = () => offlineStt().vad() } = {}) {
  let kept = null; // { on, prints: { [device]: { print, least, level (dB), at } } }

  function read() {
    if (kept) return kept;
    let text = null;
    try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw e; }
    kept = text === null ? { on: false, prints: {} } : JSON.parse(text);
    return kept;
  }
  async function write(next) {
    await fs.promises.writeFile(`${file}.part`, JSON.stringify(next));
    await renameOverAsync(`${file}.part`, file);
    kept = next;
  }

  const learned = () => Object.keys(read().prints);
  const on = () => read().on && learned().length > 0;
  const state = () => ({ on: on(), learned: learned(), model: model.status() });

  // The owner talking, half a minute of it: their print for this device, and the filter on.
  async function learn(samples, device) {
    const v = speechOf(vad()), said = [];
    for (let at = 0; at + VAD_FRAME <= samples.length; at += VAD_FRAME) {
      const frame = samples.slice(at, at + VAD_FRAME);
      if (v(frame)) said.push(frame);
    }
    if (said.length * FRAME_MS < LEARN_MS) throw fail(422, `Too little speech in it (${Math.round((said.length * FRAME_MS) / 1000)} s): talk on without long pauses, once more please`);
    const per = Math.round(LOOK_MS / FRAME_MS), vectors = [], levels = [];
    for (let i = 0; i + per <= said.length; i += per) {
      const piece = join(said.slice(i, i + per));
      vectors.push(unit(await embedder.embed(piece)));
      levels.push(loudest(piece));
    }
    const print = unit(vectors[0].map((_, i) => vectors.reduce((sum, x) => sum + x[i], 0)));
    const own = vectors.map((x) => alike(x, print)).sort((a, b) => a - b), low = own[Math.floor(own.length / 10)];
    console.log(`[voice] the owner's voice on ${device}: ${vectors.length} pieces, alike ${own.map((x) => x.toFixed(2)).join(" ")}`);
    const pairs = vectors.flatMap((a, i) => vectors.slice(i + 1).map((b) => alike(a, b))).sort((a, b) => a - b);
    if (pairs[Math.floor(pairs.length / 4)] < ONE_VOICE) throw fail(422, "That did not sound like one voice: somewhere quiet, with nobody else talking, once more please");
    const level = levels.sort((a, b) => a - b)[Math.floor(levels.length / 2)];
    const least = Math.min(LEAST[1], Math.max(LEAST[0], low * 0.7));
    await write({ on: true, prints: { ...read().prints, [device]: { print, least, level, at: new Date().toISOString() } } });
    return state();
  }

  // Whether speech (samples, ms of it) is the owner's; going: they were talking just before it.
  async function owns(samples, ms, going = false) {
    const prints = Object.values(read().prints);
    const db = loudest(samples), near = (p) => db >= p.level - (going ? GOING_DB : NEAR_DB);
    if (ms < SHORT_MS) return prints.some(near);
    const vector = unit(await embedder.embed(samples));
    return prints.some((p) => alike(vector, p.print) >= (near(p) ? p.least * (going ? GOING : ms < LOOK_MS ? BRIEF : 1) : FAR));
  }

  // Whether this is the owner for what only they may say (assistant/handsFree.js): by the voice alone, never by how near it is.
  async function surely(samples, ms) {
    if (ms < SHORT_MS) return false;
    const vector = unit(await embedder.embed(samples));
    return Object.values(read().prints).some((p) => alike(vector, p.print) >= SURE);
  }

  return {
    state, on, learn, owns, surely, model,
    // The model loaded before the first word needs it; rejects with why it cannot. Let go once nobody listens.
    warm: () => embedder.embed(new Float32Array(RATE)).then(() => {}),
    release: () => embedder.release(),
    async set(value) {
      if (value && !learned().length) throw fail(409, "Your voice is not learned yet");
      await write({ ...read(), on: value });
      if (!value) embedder.release();
      return state();
    },
    async forget() {
      await fs.promises.rm(file, { force: true });
      kept = null;
      embedder.release();
      return state();
    },
  };
}

export function join(frames) {
  const samples = new Float32Array(frames.length * VAD_FRAME);
  frames.forEach((f, i) => samples.set(f, i * VAD_FRAME));
  return samples;
}

// The VAD's speech without what it adds after a word: up to 0.8 s of the room went on as speech (measured on a phone).
const TAIL_DB = 25, PEAK_FRAMES = 32; // so far under the loudest frame of the last second: not speech
export function speechOf(vad) {
  const last = [];
  return (frame) => {
    const db = loudness(frame);
    last.push(db);
    if (last.length > PEAK_FRAMES) last.shift();
    return vad.speech(frame) && db > Math.max(...last) - TAIL_DB;
  };
}

let live = null;
export const ownerVoice = () => (live ??= createOwnerVoice());

// ── the gate: the microphone's frames in, the same frames out in their order, someone else's speech as silence ───────

const FIRST_MS = 800;   // speech this long is looked at for the first time …
const NEXT_MS = LOOK_MS; // … the owner's own again after this much more
const AGAIN_MS = 640;   // … someone else's after this much: the owner may talk into it
const KEEP_MS = 800;    // of someone else's this much stays to be looked at again: the owner's first words are in it
const PAUSE_MS = 320;   // a pause: what there is is looked at, however short
const FORGET_MS = 1500; // quiet for this long: whoever speaks next may be anyone, unless the owner is not done yet
const ALONE_MS = 1000;  // speech this long tells by itself whose it is

// owns(samples, ms, going) → whether it is the owner; out(frame, { speech, tag }): tag as pushed with it; onError(e);
// open(): whether what the owner says is still to go on, however long the pause.
export function createOwnerGate({ owns, out, onError, open = () => false }) {
  // fresh: ms of speech not looked at; owner, other: whose the last was; said: the owner's last speech.
  let held = [], fresh = 0, silent = 0, owner = false, other = false, said = [], looking = false;
  const voiced = (frames) => frames.filter((f) => f.speech).length * FRAME_MS;
  const mute = (frames) => { for (const f of frames) out(f.speech ? new Float32Array(VAD_FRAME) : f.frame, { speech: false, tag: f.tag }); };

  async function look() {
    if (looking || !held.length) return;
    const paused = silent >= PAUSE_MS;
    if (!fresh) { if (paused) mute(held.splice(0)); return; }
    if (!paused && fresh < (owner ? NEXT_MS : other ? AGAIN_MS : FIRST_MS)) return;
    const n = held.length, now = held.filter((f) => f.speech).map((f) => f.frame), ms = now.length * FRAME_MS;
    // A word or a sentence's end goes with what the owner said before it: alone it tells too little.
    const frames = (owner && ms < ALONE_MS ? [...said, ...now] : now).slice(-Math.round(LOOK_MS / FRAME_MS));
    looking = true;
    let theirs = true;
    try { theirs = await owns(join(frames), frames.length * FRAME_MS, owner || open()); } catch (e) { onError(e); }
    looking = false;
    owner = theirs;
    other = !theirs && !paused;
    if (theirs) {
      said = now.slice(-Math.round(LOOK_MS / FRAME_MS));
      for (const f of held.splice(0, n)) out(f.frame, { speech: f.speech, tag: f.tag });
    } else {
      said = [];
      mute(held.splice(0, paused ? n : Math.max(0, n - Math.round(KEEP_MS / FRAME_MS))));
    }
    fresh = voiced(theirs || paused ? held : held.slice(Math.min(n, Math.round(KEEP_MS / FRAME_MS))));
    await look();
  }

  return {
    push(frame, speech, tag) {
      silent = speech ? 0 : silent + FRAME_MS;
      if (silent >= FORGET_MS && !open()) { owner = false; said = []; }
      if (!speech && !held.length) { out(frame, { speech, tag }); return; }
      held.push({ frame, speech, tag });
      if (speech) fresh += FRAME_MS;
      look();
    },
  };
}
