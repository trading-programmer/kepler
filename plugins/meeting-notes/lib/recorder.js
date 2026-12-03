// One recording: lib/record.ps1 as a child process — the system's sound and the microphone into two WAVs in a folder.
// It answers once both devices are open (or failed), reports levels every 5 s, and stops on a line on its stdin; when
// Kepler goes down its stdin closes and it finishes the files all the same.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const RECORD_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "record.ps1");
const START_TIMEOUT_MS = 90_000; // Add-Type compiles the recorder first: seconds on a PC that pages
const STOP_TIMEOUT_MS = 30_000;

// dir: where the WAVs go; role: 2 the communications devices (a headset in a call), 0 the default ones.
// onLevel({ system, mic }) in dBFS; onExit(done) once it ended, stopped or not. Resolves to { started, stop, pid }.
export function startRecorder({ dir, role = 2, onLevel = () => {}, onExit = () => {}, spawnImpl = spawn, script = RECORD_SCRIPT }) {
  const child = spawnImpl("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Out", dir, "-Role", String(role)],
    { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", err = "", done = null, started = null;
  let onStarted, onDone;
  const startedP = new Promise((res, rej) => { onStarted = { res, rej }; });
  const doneP = new Promise((res) => { onDone = res; });
  const startTimer = setTimeout(() => { onStarted.rej(new Error("the recorder did not open the devices in time")); child.kill(); }, START_TIMEOUT_MS);

  child.stdout.on("data", (d) => {
    buf += d;
    for (let i; (i = buf.indexOf("\n")) >= 0;) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.started) { started = m.started; clearTimeout(startTimer); onStarted.res(m.started); }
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
  return startedP.then((s) => ({ started: s, stop, pid: child.pid }), async (e) => { await stop(); throw e; });
}
