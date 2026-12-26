// The live voices: a large speech model (VoxCPM2, openbmb, Apache-2.0) on the owner's own Nvidia card. It reads the tone
// out of the text, which the small offline voices cannot, and a voice is only an example of a few seconds, no training.
// Not in the repository: installed on the owner's click into data/models/live-voice/ — uv (astral-sh, pinned), with it a
// Python of its own and the packages of assistant/voiceEngine/requirements-*.txt (pinned by hash), and the model from a
// pinned revision; then the engine is started once, which packs the model for the card. assistant/voiceEngine/engine.py
// speaks, one process for all voices.

import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPace, createSttModel } from "./sttModel.js";
import { createVoiceProgram } from "./voiceProgram.js";

const ENGINE = fileURLToPath(new URL("./voiceEngine/", import.meta.url));
const FROM = "Settings › Voice › Live voices";
const MODEL_REVISION = "7936080b41163874f38610f46f438e2c0757f9fd";
const MODEL = {
  name: "VoxCPM2", what: "live voices' model", tag: "tts", from: FROM, folder: "VoxCPM2", revision: MODEL_REVISION,
  base: `https://huggingface.co/openbmb/VoxCPM2/resolve/${MODEL_REVISION}`,
  files: {
    config: { file: "config.json", size: 4_336, sha256: "405f0dcd92f7feba6011ed4eac5c8d4f74cba9712f07fd5cfa3063bbdd95402c" },
    special: { file: "special_tokens_map.json", size: 1_632, sha256: "068594063e37662c02b21acf42ebb334ef6a74fb810e68a2368f88f08351de76" },
    tokenizerConfig: { file: "tokenizer_config.json", size: 5_059, sha256: "e78a3ebb48a0b9437efd1823b6b726c823da89e49dd8bcc90c02419d9baa772b" },
    tokenizer: { file: "tokenizer.json", size: 3_676_772, sha256: "f8984687e4a92a3503d521396d454b7d68e9fdaab2a0288eb3536c7c1aa4bc20" },
    sound: { file: "audiovae.pth", size: 376_951_122, sha256: "94b5d51e107e0507d4acc976cfdadb64edd6fd06d1f751dadbf2fd1594274bf1" },
    weights: { file: "model.safetensors", size: 4_580_080_592, sha256: "f7f964cfa9da23653baec6e6f7750719977ad944ed9f95fe52fe3a620506891d" },
  },
};
const UV = "0.14.0";
const uvModel = (file, size, sha256) => ({
  name: `uv ${UV}`, what: "installer uv", tag: "tts", from: FROM, folder: "uv", revision: UV, base: `https://github.com/astral-sh/uv/releases/download/${UV}`, files: { archive: { file, size, sha256 } },
});
const PLATFORMS = {
  win32: { uv: uvModel("uv-x86_64-pc-windows-msvc.zip", 15_809_813, "4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f"), exe: "uv.exe", python: "Scripts/python.exe", needs: "requirements-windows.txt" },
  linux: { uv: uvModel("uv-x86_64-unknown-linux-gnu.tar.gz", 17_300_110, "5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9"), exe: "uv-x86_64-unknown-linux-gnu/uv", python: "bin/python", needs: "requirements-linux.txt" },
};
export const NEEDED_GB = 13; // with everything unpacked
const CARD_MB = 5_500;       // tried on one with 6 GB
// The packages: what uv fetches, and what of the disk that takes unpacked. uv does not say how far it is; what the disk
// has lost meanwhile does, near enough.
const PACKAGES = 4e9, UNPACKED = 9e9, PACKAGES_QUIET_S = 90;
const MARKER = "installed.json";
const SYNC_TRIES = 12;
const RESTART_MS = 15 * 60_000; // kept ready, one that did not start is left alone for so long
const POWER = "import psutil; b = psutil.sensors_battery(); print('battery' if b and not b.power_plugged else 'mains')";

// The voices that come along, invented by the model from a description: nobody's. voices/<name>-<language>.flac, its
// words beside it.
export const invented = () => JSON.parse(fs.readFileSync(path.join(ENGINE, "voices", "voices.json"), "utf8")).map((v) => ({ ...v, sound: path.join(ENGINE, "voices", v.sound) }));

const firstLine = (s) => String(s ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

// dir, platform, arch, and what runs and fetches: a test's own.
export function createLiveVoice({
  dir = path.resolve("data", "models", "live-voice"), platform = process.platform, arch = process.arch, run = execFile, spawnImpl = spawn, fetchImpl, modelImpl = createSttModel, programImpl = createVoiceProgram, waitMs = 3000, statfs = fs.promises.statfs,
} = {}) {
  const os = PLATFORMS[platform], at = (...p) => path.join(dir, ...p);
  const fetched = { dir, ...(fetchImpl && { fetchImpl }) };
  const model = modelImpl({ ...fetched, model: MODEL }), uv = os && modelImpl({ ...fetched, model: os.uv });
  const revision = () => createHash("sha256").update(MODEL_REVISION).update(UV).update(fs.readFileSync(path.join(ENGINE, os.needs))).digest("hex").slice(0, 16);
  let card = null;     // { ok, name, detail }: this computer's Nvidia card, asked once; null while not asked
  let going = null;    // the installation: { step, since, fetched (of PACKAGES), pace, note, error, finished, promise }
  let program = null;

  // Whether it can run here. ok is null until the card has answered.
  function support() {
    if (!os || arch !== "x64") return { ok: false, detail: "Live voices run on Windows and Linux with an Nvidia card (x64)" };
    if (!card) {
      card = { ok: null, detail: "Looking for an Nvidia card" };
      run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { windowsHide: true, timeout: 15_000 }, (e, out) => {
        const cards = firstLine(out).map((l) => l.split(",")).map(([name, mb]) => ({ name: name.trim(), mb: Number(mb) })).sort((a, b) => b.mb - a.mb);
        card = e || !cards.length ? { ok: false, detail: "No Nvidia card found (nvidia-smi does not answer)" }
          : cards[0].mb < CARD_MB ? { ok: false, detail: `${cards[0].name} has ${(cards[0].mb / 1024).toFixed(0)} GB: a live voice needs a card with 6 GB` }
            : { ok: true, detail: cards[0].name };
      });
    }
    return card;
  }

  function ready() {
    if (!os) return false;
    try { return JSON.parse(fs.readFileSync(at(MARKER), "utf8")).revision === revision(); } catch (e) {
      if (e.code === "ENOENT" || e instanceof SyntaxError) return false;
      throw e;
    }
  }

  // { state: absent | installing | ready | failed, step, note, done, total, error, neededGb, support }, and while it
  // installs seconds (since the step began), rate, left, quiet (createPace). done and total are the whole installation's:
  // the packages, then the model.
  function status() {
    const m = model.status(), installing = !!going && !going.finished, total = PACKAGES + m.total;
    const done = !installing ? 0 : going.step === "packages" ? going.fetched : going.step === "model" ? PACKAGES + m.done : total;
    return {
      state: installing ? "installing" : ready() ? "ready" : going?.error ? "failed" : "absent", step: installing ? going.step : null, note: installing ? going.note : null,
      ...(installing && { seconds: Math.floor((Date.now() - going.since) / 1000), ...(going.step === "packages" ? packagesPace(total - done) : { rate: m.rate ?? null, left: m.left ?? null, quiet: m.quiet ?? 0 }) }),
      done, total: installing ? total : 0, error: installing ? null : going?.error ?? null, neededGb: NEEDED_GB, support: support(),
    };
  }
  // The disk stands still now and then, uv unpacking or another program making room: only a long quiet counts.
  function packagesPace(rest) {
    const p = going.pace.read(rest);
    return { ...p, quiet: p.quiet < PACKAGES_QUIET_S ? 0 : p.quiet };
  }
  // Why a live voice cannot speak now, or null.
  const problem = () => (ready() ? null : `The live voices are not installed yet (${FROM})`);

  // A command of the installation; its last words are the note, and the error when it fails.
  const command = (r, cmd, args, env = {}) => new Promise((resolve, reject) => {
    const child = spawnImpl(cmd, args, { cwd: dir, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } }), said = [];
    const hear = (d) => { for (const l of firstLine(d)) { said.push(l); r.note = l.slice(0, 160); } said.splice(0, said.length - 12); };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(cmd)} ${args[0]} failed (${code}): ${said.slice(-4).join(" · ").slice(0, 500)}`))));
  });

  async function installAll(r) {
    await fs.promises.mkdir(dir, { recursive: true });
    const { bavail, bsize } = await statfs(dir), free = (bavail * bsize) / 1e9;
    if (!fs.existsSync(at("env")) && free < NEEDED_GB + 1) throw new Error(`Not enough free disk space: about ${NEEDED_GB} GB needed, ${free.toFixed(0)} GB free in ${dir}`);
    const enter = (step, note = null) => Object.assign(r, { step, note, since: Date.now() });
    enter("packages", "Fetching the installer");
    await uv.download();
    // Windows' own tar unpacks a zip; another one first on the PATH (Git's) does not.
    await command(r, platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar", ["-xf", path.join("uv", os.uv.files.archive.file), "-C", "uv"]);
    const exe = at("uv", os.exe), env = { UV_CACHE_DIR: at("cache-uv"), UV_PYTHON_INSTALL_DIR: at("python"), UV_NO_CONFIG: "1", UV_NO_PROGRESS: "1" };
    if (!fs.existsSync(at("env", os.python))) await command(r, exe, ["venv", "--managed-python", "--python", "3.12", "--clear", at("env")], env);
    const sync = () => command(r, exe, ["pip", "sync", "--python", at("env", os.python), "--require-hashes", "--only-binary", ":all:", "--index", "https://download.pytorch.org/whl/cu128",
      "--default-index", "https://pypi.org/simple", "--index-strategy", "unsafe-best-match", path.join(ENGINE, os.needs)], env);
    // A virus scanner holds a file that was just written: "Access is denied (os error 5)", now and then over hundreds of
    // packages. What is there already is not fetched again.
    const watch = setInterval(() => statfs(dir).then((s) => {
      const now = Math.min(0.99, (bavail * bsize - s.bavail * s.bsize) / UNPACKED) * PACKAGES;
      if (now > r.fetched) { r.pace.add(now - r.fetched); r.fetched = now; }
    }, () => { /* the next look says it */ }), 1000);
    try {
      for (let n = 1; ; n++) {
        try { await sync(); break; } catch (e) { if (n === SYNC_TRIES || !/os error (5|32)\b/.test(e.message)) throw e; }
        await new Promise((ok) => setTimeout(ok, waitMs));
      }
    } finally { clearInterval(watch); }
    await fs.promises.rm(at("cache-uv"), { recursive: true, force: true });
    enter("model");
    await model.download();
    enter("start", "Starting it once: the model is packed for the card");
    await engine().warm();
    await fs.promises.writeFile(at(MARKER), JSON.stringify({ revision: revision(), at: new Date().toISOString() }));
  }

  // Starts the installation, or answers the one running; what is there and right is not fetched again.
  function install() {
    if (going && !going.finished) return going.promise;
    if (ready()) return Promise.resolve();
    const s = support();
    if (s.ok === false) return Promise.reject(Object.assign(new Error(s.detail), { status: 409 }));
    const r = going = { step: "packages", since: Date.now(), fetched: 0, pace: createPace(), note: null, error: null, finished: false };
    console.log(`[tts] installing the live voices into ${dir}`);
    r.promise = installAll(r).then(
      () => { r.finished = true; console.log("[tts] the live voices are installed"); },
      (e) => { r.finished = true; r.error = e.message; console.warn(`[tts] the live voices' installation failed: ${e.message}`); throw e; });
    return r.promise;
  }

  async function remove() {
    if (going && !going.finished) throw Object.assign(new Error("The live voices are being installed: remove them once that has ended"), { status: 409 });
    await engine().stop();
    program = null;
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
    going = null;
    console.log(`[tts] the live voices are removed (${dir})`);
  }

  // The one process that speaks with every live voice (assistant/voiceProgram.js).
  const engine = () => (program ??= programImpl({ name: "live voice", command: [at("env", os.python), "-u", path.join(ENGINE, "engine.py"), model.folder, at("cache")], cwd: dir }));

  const onMains = () => new Promise((resolve, reject) => {
    run(at("env", os.python), ["-c", POWER], { windowsHide: true, timeout: 15_000 }, (e, out) => (e ? reject(new Error(`the power was not read: ${e.message}`)) : resolve(!/battery/.test(out))));
  });
  // Kept ready (voice.tts.keepReady), asked every minute: one that runs stays past its quiet time, one that does not is
  // started. On battery it leaves the card as ever, and comes back on mains.
  let startAt = 0;
  async function keep(now = Date.now()) {
    if (engine().absent() !== "not running") { engine().stay(); return; }
    if (now < startAt) return;
    startAt = now + RESTART_MS;
    if (await onMains()) await engine().warm();
    startAt = 0;
  }

  return { support, status, ready, problem, install, remove, engine, keep };
}
