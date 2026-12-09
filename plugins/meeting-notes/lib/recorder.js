// One recording: lib/record.ps1 as a child process — the system's sound and the microphone into two WAVs in a folder.
// It says how far it got (launched, loaded), answers once both devices are open (or failed), reports levels every 5 s,
// and stops on a line on its stdin; when Kepler goes down it goes with it and leaves its files unfinished (sealWav).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RECORD_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "record.ps1");
const START_TIMEOUT_MS = 90_000; // Add-Type compiles the recorder first: seconds on a PC that pages
const STOP_TIMEOUT_MS = 30_000;

// A WAV its recorder could not finish (Kepler restarted or crashed mid-call — the recorder dies with it —, a device
// gone): its header still says no data, and whisper refuses the file. Its sizes from the file's length, whole samples.
// → whether it had to be sealed.
export function sealWav(file) {
  const fd = fs.openSync(file, "r+");
  try {
    const head = Buffer.alloc(44);
    if (fs.readSync(fd, head, 0, 44, 0) < 44 || head.toString("ascii", 0, 4) !== "RIFF" || head.toString("ascii", 36, 40) !== "data") {
      throw new Error(`${path.basename(file)} is no WAV of the recorder's`);
    }
    const bytes = fs.fstatSync(fd).size - 44, data = bytes - (bytes % 2);
    if (head.readUInt32LE(40) === data && head.readUInt32LE(4) === 36 + data) return false;
    head.writeUInt32LE(36 + data, 4);
    head.writeUInt32LE(data, 40);
    fs.writeSync(fd, head, 0, 44, 0);
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

// dir: where the WAVs go; role: 2 the communications devices (a headset in a call), 0 the default ones; cache: where
// the recorder keeps its compiled code. onLevel({ system, mic }) in dBFS; onExit(done) once it ended, stopped or not.
// Resolves to { started, stop, pid, readyMs }.
export function startRecorder({ dir, role = 2, cache = null, onLevel = () => {}, onExit = () => {}, spawnImpl = spawn, script = RECORD_SCRIPT, startTimeoutMs = START_TIMEOUT_MS }) {
  const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Out", dir, "-Role", String(role),
    ...(cache ? ["-Cache", cache] : [])], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const t0 = Date.now(), secs = (ms) => `${Math.round(ms / 1000)} s`;
  let buf = "", err = "", done = null, started = null, phase = null; // phase: { name, ms } — how far it got
  let onStarted, onDone;
  const startedP = new Promise((res, rej) => { onStarted = { res, rej }; });
  const doneP = new Promise((res) => { onDone = res; });
  const startTimer = setTimeout(() => {
    const where = phase ? `it was ${phase.name} after ${secs(phase.ms)}` : "PowerShell never answered";
    onStarted.rej(new Error(`the recorder did not open the devices in ${secs(startTimeoutMs)} (${where})`));
    child.kill();
  }, startTimeoutMs);

  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.phase) phase = { name: m.phase, ms: Date.now() - t0 };
      else if (m.started) { started = m.started; clearTimeout(startTimer); onStarted.res(m.started); }
      else if (m.level) onLevel(m.level);
      else if (m.done) done = m.done;
    }
  });
  child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
  const finish = (code) => {
    clearTimeout(startTimer);
    const result = done ?? { error: `the recorder ended (${code}) without a result${err ? `: ${err.trim().slice(-300)}` : ""}` };
    if (!started) onStarted.rej(new Error(result.error ?? "the recorder ended before it started"));
    onDone(result);
    onExit(result);
  };
  child.on("close", finish);
  // No PowerShell to start: the recording's error, not the server's (an unhandled 'error' event is a crash).
  child.on("error", (e) => { err = e.message; finish(-1); });

  let stopping = null;
  const stop = () => {
    stopping ??= (async () => {
      try { child.stdin.end("stop\n"); } catch { /* it ended already */ }
      const t = setTimeout(() => child.kill(), STOP_TIMEOUT_MS);
      const r = await doneP;
      clearTimeout(t);
      return r;
    })();
    return stopping;
  };
  return startedP.then((s) => ({ started: s, stop, pid: child.pid, readyMs: Date.now() - t0 }), async (e) => { await stop(); throw e; });
}
