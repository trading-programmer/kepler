// Local transcription with whisper.cpp: the program (a release build for Windows, OpenBLAS) and a model, downloaded once
// on the owner's click and checked against pinned SHA-256 sums; Silero's voice detection (VAD) in front — without it
// whisper loops on a sentence through silence and loses what was said around it (measured 2026-12-03).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { renameOver } from "../../../core/renameOver.js";

export const PROGRAM = {
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-blas-bin-x64.zip",
  sha256: "98a4691eb23a3a2afe91b0773bea5b2b4bcd5e7432a49e588724e84268711f11", size: 21_955_392,
};
const HF = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
export const MODELS = {
  base: { file: "ggml-base.bin", url: `${HF}/ggml-base.bin`, sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe", size: 147_951_465 },
  small: { file: "ggml-small.bin", url: `${HF}/ggml-small.bin`, sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b", size: 487_601_967 },
  "large-v3-turbo-q5_0": { file: "ggml-large-v3-turbo-q5_0.bin", url: `${HF}/ggml-large-v3-turbo-q5_0.bin`, sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2", size: 574_041_195 },
};
export const VAD = {
  file: "ggml-silero-v5.1.2.bin", url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin",
  sha256: "29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf", size: 885_098,
};

export const programPath = (root) => path.join(root, "bin", "Release", "whisper-cli.exe");
export const serverPath = (root) => path.join(root, "bin", "Release", "whisper-server.exe"); // in the same download
export const modelPath = (root, model) => path.join(root, "models", MODELS[model].file);
export const vadPath = (root) => path.join(root, "models", VAD.file);

// What is there and what a setup would download: { ready, missing: [{ what, size }], bytes }. model: one name or several.
export function installState(root, model) {
  const models = [...new Set([model].flat())];
  for (const m of models) if (!MODELS[m]) throw new Error(`no whisper model "${m}"`);
  const missing = [];
  if (!fs.existsSync(programPath(root))) missing.push({ what: "whisper.cpp", size: PROGRAM.size });
  for (const m of models) if (!fs.existsSync(modelPath(root, m))) missing.push({ what: `the ${m} model`, size: MODELS[m].size });
  if (!fs.existsSync(vadPath(root))) missing.push({ what: "the voice detector", size: VAD.size });
  return { ready: !missing.length, missing, bytes: missing.reduce((a, m) => a + m.size, 0) };
}

// One file, streamed to <to>.part with its hash taken on the way; renamed only when the hash is the pinned one.
async function download({ url, sha256, size }, to, onBytes, fetchImpl) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  const res = await fetchImpl(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${path.basename(to)}: ${res.status} ${res.statusText}`);
  const hash = createHash("sha256"), part = `${to}.part`, out = fs.createWriteStream(part);
  let got = 0;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      onBytes(chunk.length);
    }
    await new Promise((res2, rej) => out.end((e) => (e ? rej(e) : res2())));
  } catch (e) { out.destroy(); fs.rmSync(part, { force: true }); throw e; }
  const sum = hash.digest("hex");
  if (sum !== sha256 || got !== size) { fs.rmSync(part, { force: true }); throw new Error(`${path.basename(to)}: the download is not the pinned file (sha256 ${sum.slice(0, 12)}…, ${got} bytes)`); }
  renameOver(part, to);
}

const run = (cmd, args, opts = {}, onChild = () => {}) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], ...opts });
  onChild(child);
  let err = "";
  child.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve(err) : reject(Object.assign(new Error(`${path.basename(cmd)} ended with ${code}: ${err.trim().split("\n").slice(-3).join(" ")}`), { stderr: err }))));
});

// Downloads what is missing; onProgress({ done, total }) in bytes. The program comes as a zip, unpacked by Windows' tar.
export async function setup(root, model, { onProgress = () => {}, fetchImpl = fetch } = {}) {
  const state = installState(root, model);
  let done = 0;
  const onBytes = (n) => { done += n; onProgress({ done, total: state.bytes }); };
  if (!fs.existsSync(programPath(root))) {
    const zip = path.join(root, "dl", "whisper-blas-bin-x64.zip");
    await download(PROGRAM, zip, onBytes, fetchImpl);
    fs.mkdirSync(path.join(root, "bin"), { recursive: true });
    await run("tar.exe", ["-xf", zip, "-C", path.join(root, "bin")]);
    fs.rmSync(zip, { force: true });
    if (!fs.existsSync(programPath(root))) throw new Error("the whisper.cpp download held no whisper-cli.exe");
  }
  for (const m of new Set([model].flat())) if (!fs.existsSync(modelPath(root, m))) await download(MODELS[m], modelPath(root, m), onBytes, fetchImpl);
  if (!fs.existsSync(vadPath(root))) await download(VAD, vadPath(root), onBytes, fetchImpl);
  return installState(root, model);
}

// "[Musik]", "(applause)", "* laughs *": whisper's words for what is no speech.
const NOT_SPEECH = /^\s*(\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|♪+)\s*$/;

// [{ from, to, text }] in milliseconds of the recording, the words for no speech and a segment repeated word for word
// right after itself left out.
export function speechSegments(raw) {
  const segments = [];
  for (const s of raw) {
    const text = String(s.text ?? "").trim();
    if (!text || NOT_SPEECH.test(text)) continue;
    if (segments.at(-1)?.text === text) continue;
    segments.push({ from: s.from, to: s.to, text });
  }
  return segments;
}

// whisper-cli's JSON (-oj) → { language, segments }.
export function readTranscript(json) {
  const raw = (json.transcription ?? []).map((s) => ({ from: s.offsets?.from ?? 0, to: s.offsets?.to ?? 0, text: s.text }));
  return { language: json.result?.language ?? null, segments: speechSegments(raw) };
}

export const defaultThreads = () => Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2)));

// Both tracks in one run (the model loaded once), at below-normal priority so the PC stays usable.
// language: "auto" or a code; prompt: names and words to spell right. → { [file]: { language, segments } }
export async function transcribe({ root, model, files, language = "auto", prompt = "", threads = defaultThreads(), timeoutMs }) {
  const args = ["-m", modelPath(root, model), "-t", String(threads), "-l", language || "auto", "--vad", "-vm", vadPath(root), "-mc", "0", "-oj", "-np"];
  if (prompt) args.push("--prompt", prompt, "--carry-initial-prompt");
  for (const f of files) args.push("-f", f);
  for (const f of files) fs.rmSync(`${f}.json`, { force: true });
  // The OS's below-normal class: the transcription must not slow down what the owner does meanwhile. spawn takes whole
  // milliseconds only — a meeting's limit (its seconds × 3000) mostly has a fraction.
  await run(programPath(root), args, { timeout: Math.ceil(timeoutMs) }, (child) => {
    if (!child.pid) return; // it did not start (run rejects with why) — without a pid, setPriority would lower Kepler itself
    try { os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it ended already */ }
  });
  const out = {};
  for (const f of files) {
    if (!fs.existsSync(`${f}.json`)) throw new Error(`whisper wrote no transcript for ${path.basename(f)}`);
    out[f] = readTranscript(JSON.parse(fs.readFileSync(`${f}.json`, "utf8")));
  }
  return out;
}
