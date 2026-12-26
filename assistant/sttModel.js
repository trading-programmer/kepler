// The offline speech model: NVIDIA's Parakeet TDT 0.6B v3 (25 European languages, CC BY 4.0) as sherpa-onnx exports it,
// int8, with Silero VAD v5 (MIT), which cuts live dictation into the segments Parakeet decodes. Not in the repository: downloaded on the owner's click into data/models/, file by file from a pinned Hugging Face
// revision, each kept only when its size and SHA-256 sum are the pinned ones; a marker written last says the set is
// whole. The files come as they are (no archive to unpack), so Node alone can fetch and check them on every platform.
// The offline voices and their phonemizer (assistant/ttsLocal.js, phonemizer.js) come through the same download.

import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { renameOverAsync } from "../core/renameOver.js";

const REVISION = "47ae16ffe8296c615b38407145d645adf5f9e8c0";
const VAD_REVISION = "fba88cd2e921609e7675c3aaf51e0b9b295da4bc";
export const PARAKEET = {
  name: "NVIDIA Parakeet TDT 0.6B v3 (int8)",
  folder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
  revision: REVISION,
  base: `https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/resolve/${REVISION}`,
  // Smallest first: a download that cannot work fails within a second, not after the encoder's 650 MB. A file with its
  // own url comes from elsewhere than base, pinned the same way.
  files: {
    tokens: { file: "tokens.txt", size: 93_939, sha256: "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d" },
    vad: {
      file: "silero_vad_v5.onnx", size: 2_313_101, sha256: "6b99cbfd39246b6706f98ec13c7c50c6b299181f2474fa05cbc8046acc274396",
      url: `https://huggingface.co/csukuangfj/vad/resolve/${VAD_REVISION}/silero_vad_v5.onnx`,
    },
    joiner: { file: "joiner.int8.onnx", size: 6_355_277, sha256: "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98" },
    decoder: { file: "decoder.int8.onnx", size: 11_845_274, sha256: "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5" },
    encoder: { file: "encoder.int8.onnx", size: 653_312_901, sha256: "269c3819b33395c9a85b68afa6378d76cb52ccb2f38cb9e657285c23e0a1ebe8" },
  },
};
const MARKER = "verified.json";
const STALL_MS = 60_000;   // no byte for this long: the download has stalled
const SPARE_BYTES = 100e6; // what the disk must keep free beyond the download

const mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;

// How a download goes, for the one who waits for it: add(bytes) as they come; read(rest) → rate (bytes a second over the
// last ten seconds, null before three are over: it only gathers speed), left (the seconds the rest takes at it) and quiet (the seconds since
// something came).
export function createPace(now = Date.now) {
  const seen = [[now(), 0]];
  let got = 0, last = now();
  const forget = () => { while (seen.length > 1 && now() - seen[1][0] >= 10_000) seen.shift(); };
  return {
    add(n) {
      got += n;
      last = now();
      if (last - seen.at(-1)[0] >= 250) { seen.push([last, got]); forget(); }
    },
    read(rest) {
      forget();
      const [since, had] = seen[0], ms = now() - since, rate = ms >= 3000 ? Math.round(((got - had) * 1000) / ms) : null;
      return { rate, left: rate ? Math.ceil(rest / rate) : null, quiet: Math.floor((now() - last) / 1000) };
    },
  };
}

// dir: where models are kept; model: what to fetch (a test's own small one) — what it is called in messages, its log tag
// and where the owner downloads it are the speech model's unless it says so; fetchImpl, stallMs: a test's own.
export function createSttModel({ dir = path.resolve("data", "models"), model = PARAKEET, fetchImpl = fetch, stallMs = STALL_MS } = {}) {
  const { what = "offline speech model", tag = "stt", from = "Settings › Voice › Offline speech recognition" } = model;
  const folder = path.join(dir, model.folder);
  const specs = Object.values(model.files);
  const total = specs.reduce((n, s) => n + s.size, 0);
  const fileOf = (spec) => path.join(folder, spec.file);
  let run = null; // the last download since start: { done, pace, error, finished, promise }

  // Whole: the marker of this revision, and every file there in its size (its sum was checked before the marker).
  function ready() {
    let marker;
    try { marker = JSON.parse(fs.readFileSync(path.join(folder, MARKER), "utf8")); } catch (e) {
      // A marker cut short (the disk full as it was written) is none: the next download checks the files again.
      if (e.code === "ENOENT" || e instanceof SyntaxError) return false;
      throw e;
    }
    return marker.revision === model.revision && specs.every((s) => fs.statSync(fileOf(s), { throwIfNoEntry: false })?.size === s.size);
  }

  // { name, state: absent | downloading | ready | failed, done, total (bytes), error }, and while it downloads rate, left,
  // quiet (createPace)
  function status() {
    const downloading = !!run && !run.finished;
    const whole = !downloading && ready();
    return {
      name: model.name,
      state: downloading ? "downloading" : whole ? "ready" : run?.error ? "failed" : "absent",
      done: downloading ? run.done : whole ? total : 0,
      total,
      error: downloading || whole ? null : run?.error ?? null,
      ...(downloading && run.pace.read(total - run.done)),
    };
  }

  // What of the set is not there in its pinned size, in bytes: a whole set's 0. A set downloaded before a newer Kepler
  // added a file (the VAD) lacks only that file (assistant/stt.js prewarmStt fetches it).
  const missingBytes = () => specs.filter((s) => fs.statSync(fileOf(s), { throwIfNoEntry: false })?.size !== s.size).reduce((n, s) => n + s.size, 0);

  // The files' paths by role (encoder, decoder, joiner, tokens, vad); throws while the model is not whole.
  function paths() {
    if (!ready()) throw new Error(`The ${what} is not downloaded: download it in ${from}`);
    return Object.fromEntries(Object.entries(model.files).map(([role, spec]) => [role, fileOf(spec)]));
  }

  // Whether a file there already is the pinned one (a download stopped after it, or one copied in by hand).
  async function isPinned(spec) {
    const file = fileOf(spec);
    if (fs.statSync(file, { throwIfNoEntry: false })?.size !== spec.size) return false;
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === spec.sha256;
  }

  async function ensureSpace(bytes) {
    if (!bytes) return;
    const { bavail, bsize } = await fs.promises.statfs(folder);
    const free = bavail * bsize;
    if (free < bytes + SPARE_BYTES) throw new Error(`Not enough free disk space for the ${what}: ${mb(bytes)} to download, ${mb(free)} free in ${folder}`);
  }

  // One file streamed to <file>.part, its hash taken on the way; renamed only when size and hash are the pinned ones.
  async function fetchFile(spec, onBytes) {
    const file = fileOf(spec), part = `${file}.part`, url = spec.url ?? `${model.base}/${spec.file}`;
    const ctrl = new AbortController();
    let timer = setTimeout(() => ctrl.abort(), stallMs);
    const hash = createHash("sha256"), out = fs.createWriteStream(part);
    // An open or write error (a disk full, the part held by a scanner) fails this file: unheard it was an uncaught
    // exception, and app.js ends Kepler on one.
    let broken = null;
    out.on("error", (e) => { broken ??= e; ctrl.abort(); });
    let got = 0;
    try {
      const res = await fetchImpl(url, { signal: ctrl.signal, redirect: "follow" });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} ${res.statusText ?? ""}`.trim());
      for await (const chunk of res.body) {
        if (broken) throw broken;
        clearTimeout(timer);
        timer = setTimeout(() => ctrl.abort(), stallMs);
        hash.update(chunk);
        got += chunk.length;
        onBytes(chunk.length);
        if (!out.write(chunk)) await once(out, "drain");
      }
      await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
      if (broken) throw broken;
    } catch (e) {
      if (!out.closed) await new Promise((resolve) => { out.once("close", resolve); out.destroy(); });
      await fs.promises.rm(part, { force: true }).catch((x) => console.warn(`[${tag}] ${part} left behind: ${x.message}`));
      const why = broken ? broken.message : ctrl.signal.aborted ? `no data for ${Math.round(stallMs / 1000)} s` : e.cause?.message ? `${e.message} (${e.cause.message})` : e.message;
      throw new Error(`${spec.file} from ${new URL(url).host}: ${why}`);
    } finally {
      clearTimeout(timer);
    }
    const sum = hash.digest("hex");
    if (got !== spec.size || sum !== spec.sha256) {
      await fs.promises.rm(part, { force: true });
      throw new Error(`${spec.file}: the download is not the pinned file (${got} bytes, sha256 ${sum.slice(0, 12)}…; pinned ${spec.size} bytes, ${spec.sha256.slice(0, 12)}…)`);
    }
    await renameOverAsync(part, file);
  }

  async function fetchAll(r) {
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.rm(path.join(folder, MARKER), { force: true });
    const missing = [];
    for (const spec of specs) {
      if (await isPinned(spec)) r.done += spec.size;
      else missing.push(spec);
    }
    await ensureSpace(missing.reduce((n, s) => n + s.size, 0));
    for (const spec of missing) await fetchFile(spec, (n) => { r.done += n; r.pace.add(n); });
    const marker = { revision: model.revision, at: new Date().toISOString(), files: Object.fromEntries(specs.map((s) => [s.file, s.sha256])) };
    await fs.promises.writeFile(path.join(folder, MARKER), JSON.stringify(marker, null, 2));
  }

  // Starts the download, or answers the one running: resolves with the status once the model is whole, rejects with why
  // not (the status keeps it too). Files already there and pinned are not fetched again.
  function download() {
    if (run && !run.finished) return run.promise;
    if (ready()) return Promise.resolve(status());
    const r = { done: 0, pace: createPace(), error: null, finished: false };
    run = r;
    console.log(`[${tag}] downloading the ${what} (${mb(total)}) into ${folder}`);
    r.promise = fetchAll(r).then(
      () => { r.finished = true; console.log(`[${tag}] the ${what} is downloaded and checked`); return status(); },
      (e) => { r.finished = true; r.error = e.message; console.warn(`[${tag}] the ${what}'s download failed: ${e.message}`); throw e; });
    return r.promise;
  }

  async function remove() {
    if (run && !run.finished) throw Object.assign(new Error(`The ${what} is downloading: remove it once the download has ended`), { status: 409 });
    await fs.promises.rm(folder, { recursive: true, force: true });
    run = null;
    console.log(`[${tag}] the ${what} is removed (${folder})`);
    return status();
  }

  return { status, paths, download, remove, missingBytes, folder };
}
