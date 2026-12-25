// The small voices to start with: tiny-voca models (4.5 million parameters), a woman and a man in German and in English,
// all four synthetic. They speak on any computer, ten times faster than real time and more on one core. sherpa-onnx does
// not know their kind, so they run on ONNX Runtime's WebAssembly, which comes with each voice's download, in a worker
// (tinyVoiceWorker.js) — the server goes on meanwhile. Their phonemes are espeak-ng's (phonemizer.js), as they learned them.

import { Worker } from "node:worker_threads";
import { ownFullSpeed } from "./sttLocal.js";

const PAUSE_S = 0.12;     // between two sentences
const MAX_TOKENS = 512;   // of one sentence, start and end included

const ORT = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/";
const RUNTIME = {
  runtime: { file: "ort.wasm.bundle.min.mjs", url: `${ORT}ort.wasm.bundle.min.mjs`, size: 77_024, sha256: "51bd7168175767324ab0acfcfc4ca94a096a3826e3ebac9ccc4f195eb865f8dd" },
  wasm: { file: "ort-wasm-simd-threaded.wasm", url: `${ORT}ort-wasm-simd-threaded.wasm`, size: 14_848_852, sha256: "4b884c203b0fa48d057be3332c65513ff85aa3c5bddd6946acc0fab7ecda001d" },
};
const GERMAN = {
  language: "de", espeak: "de", revision: "0b6962273a1d6618f250cdbd621b56ba04b62cef", repo: "apptor/apptor-tiny-tts",
  files: {
    config: { file: "apptor-tiny-tts-de.json", size: 943, sha256: "50835666366dafb41e8d865deba76405e76523623df85cf24329e5e7fb9401c8" },
    filter: { file: "apptor-vocos-de.int8.onnx", size: 16_655_451, sha256: "417f2413163d666b23a89dd73b1829a34ac316fb524a02cc6a4120660a40e6eb" },
    voice: { file: "apptor-tiny-tts-de.onnx", size: 21_379_442, sha256: "594d7536b0138957167bd2a6c9e1ca0301f726e981cab14296799444abdb5e46" },
  },
};
const ENGLISH = {
  language: "en", espeak: "en-us", revision: "5fe06641d0afecb3c04bc9faca2cf64d9b2b1600", repo: "n4ze3m/tiny-voca",
  files: {
    config: { file: "config.json", size: 2_129, sha256: "27bcbf322fc428581f0e959be1c141dd7751c61f4fed5eded326e779b215f69c" },
    voice: { file: "model.onnx", at: "onnx/model.onnx", size: 21_386_372, sha256: "fe6d918791a15b82e37465981d7f27a070e46b46635e5a3482fc8dff87a1ae46" },
  },
};
// speaker: its name in the model's own config.
const tiny = (id, label, speaker, { language, espeak, revision, repo, files }) => {
  const base = `https://huggingface.co/${repo}/resolve/${revision}`, pinned = Object.fromEntries(Object.entries(files).map(([role, { at, ...f }]) => [role, at ? { ...f, url: `${base}/${at}` } : f]));
  return {
    id, label, language, license: "Apache-2.0", tiny: { speaker, espeak },
    model: { name: label, what: `voice ${label}`, tag: "tts", from: "Settings › General › Offline voices", folder: id, revision, base, files: { ...pinned, ...RUNTIME } },
  };
};
// The first of a language stands in for a live voice of it (ttsLocal.js installLive).
export const TINY_VOICES = [
  tiny("lena-de", "Lena", "F2", GERMAN), tiny("paul-de", "Paul", "M2", GERMAN),
  tiny("grace-en", "Grace", "F2", ENGLISH), tiny("jack-en", "Jack", "M2", ENGLISH),
];

// What a German voice reads the German way and nobody says so, in German spelling, as voice.tts.pronunciations has it (the
// owner's own come first).
export const SAYS = {
  de: ["API = A-Pe-I", "App = Äpp", "Apps = Äpps", "Backend = Bäckend", "Backlog = Bäcklock", "Branch = Bränsch", "Branches = Bränsches", "Bug = Bagg", "Bugs = Baggs", "Build = Bild", "Builds = Bilds",
    "Cache = Käsch", "Cloud = Klaud", "Cluster = Klaster", "Code = Koud", "Commit = Kommitt", "Commits = Kommitts", "Container = Kontäner", "Daily = Dehli", "Dashboard = Däschbord", "Deployment = Diplojment", "Deployments = Diplojments",
    "Feature = Fietscher", "Features = Fietschers", "Feedback = Fiedbäck", "Frontend = Frontänd", "GitHub = Gitt-Habb", "Issue = Ischju", "Issues = Ischjus", "Jenkins = Dschenkins", "Laptop = Läpptop", "live = laif", "Main = Mehn",
    "Meeting = Mieting", "Meetings = Mietings", "Merge = Mördsch", "gemerged = gemördscht", "Pipeline = Paiplein", "Pipelines = Paipleins", "Plugin = Plaggin", "Plugins = Plaggins", "Pull Request = Pull Riekwest", "Pull Requests = Pull Riekwests",
    "Release = Rielies", "Request = Riekwest", "Requests = Riekwests", "Review = Riwju", "Reviews = Riwjuhs", "Rollout = Rollaut", "Server = Sörwer", "Sprint = Sprint", "Story = Stori", "Update = Appdeht", "Updates = Appdehts"],
};

// Phonemes a voice has under another name, or none for: loan words, mostly.
const OTHERWISE = { "ɒ": "ɔ", "ɹ": "ɾ", w: "v", "θ": "s", "ð": "d", "æ": "ɛ", "ʌ": "a", e: "eː", o: "oː", u: "uː", "ø": "øː", "ɜː": "øː", "ɔː": "oː", "aː": "ɑː", "ʏ": "y", "ʁ": "ɾ" };
const STRESS = { "ˈ": 1, "ˌ": 2 };

/**
 * A sentence's phonemes (espeak-ng's, one string) as a voice's tokens → { tokens, stress }, null when nothing in it is
 * said. symbols: the voice's, by number; a phoneme it does not know is left out, as Piper does.
 */
export function tokensOf(phonemes, symbols) {
  const number = new Map(symbols.map((s, i) => [s, i])), said = (s) => /\p{L}/u.test(s) && !s.startsWith("<");
  const known = [...symbols.filter((s) => !s.startsWith("<")), ...Object.keys(OTHERWISE).filter((s) => !number.has(s) && number.has(OTHERWISE[s]))].sort((a, b) => b.length - a.length);
  const tokens = [number.get("<bos>")], stress = [0], push = (n, s = 0) => { tokens.push(n); stress.push(s); };
  let next = 0, gap = false, any = false;
  // A nasal vowel loses its tilde.
  for (let rest = phonemes.normalize("NFC").replace(/\u0303/g, ""); rest;) {
    const c = rest[0];
    if (STRESS[c]) { next = STRESS[c]; rest = rest.slice(1); continue; }
    if (c === " ") { gap = true; rest = rest.slice(1); continue; }
    const s = known.find((k) => rest.startsWith(k));
    if (!s) { rest = rest.slice(1); continue; }
    rest = rest.slice(s.length);
    const n = number.get(s) ?? number.get(OTHERWISE[s]);
    if (said(s)) {
      if (gap && said(symbols[tokens.at(-1)])) push(number.get("<sp>"));
      push(n, next);
      any = true;
      next = 0;
    } else if (tokens.at(-1) !== n) push(n);
    gap = false;
  }
  if (!any) return null;
  push(number.get("<eos>"));
  return { tokens, stress };
}

// Sentences too long for the model, cut between two words. The parts keep their start and end.
export function short({ tokens, stress }, symbols, max = MAX_TOKENS) {
  if (tokens.length <= max) return [{ tokens, stress }];
  const comma = symbols.indexOf(","), space = symbols.indexOf("<sp>"), end = max - 2;
  const at = Math.max(tokens.lastIndexOf(comma, end), 0) || Math.max(tokens.lastIndexOf(space, end), 0) || end;
  const part = (from, to) => ({ tokens: [tokens[0], ...tokens.slice(from, to), tokens.at(-1)], stress: [0, ...stress.slice(from, to), 0] });
  return [part(1, at + 1), ...short(part(at + 1, -1), symbols, max)];
}

/**
 * A voice in its worker: say(phonemes: one string per sentence) → a WAV; stop(). files: the download's paths by role; speaker:
 * its name in the config. It rejects with why the worker ended; the next voice starts another.
 */
export function createTinyVoice({ files, speaker, fullSpeed = ownFullSpeed, start = (workerData) => new Worker(new URL("./tinyVoiceWorker.js", import.meta.url), { workerData, execArgv: [] }) }) {
  const waiting = new Map();
  let n = 0, ended = null, ready;
  const worker = start({ files, speaker, pause: PAUSE_S });
  const over = (why) => {
    ended ??= `the small voice ended: ${why}`;
    for (const { reject } of waiting.values()) reject(new Error(ended));
    waiting.clear();
  };
  const ask = (what) => new Promise((resolve, reject) => {
    if (ended) { reject(new Error(ended)); return; }
    waiting.set(++n, { resolve, reject });
    worker.postMessage({ id: n, ...what });
  });
  worker.unref();
  worker.on("message", ({ id, wav, error }) => {
    const job = waiting.get(id);
    waiting.delete(id);
    if (error) job?.reject(new Error(error)); else job?.resolve(wav && Buffer.from(wav));
  });
  worker.on("error", (e) => over(e.message));
  worker.on("exit", (code) => over(`code ${code}`));
  return {
    // Loaded; out of Windows' throttling, or a sentence takes longer than it lasts.
    ready: () => (ready ??= Promise.all([ask({}), fullSpeed().catch((e) => console.warn(`[tts] Windows throttles the small voice: ${e.message}`))])),
    say: (phonemes) => ask({ phonemes }),
    ended: () => ended,
    stop: () => worker.terminate(),
  };
}
