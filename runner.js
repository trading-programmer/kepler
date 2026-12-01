// One-shot launcher from a console: stops a Kepler server still on the port, then starts the server and — where SoX is —
// the voice companion side by side, with prefixed coloured logs. It does not restart anything: the server's exit
// (restart request 42 included) ends it; for a Kepler that is brought back, use the supervisor (scripts/supervise.js).
//
//   npm run kepler

import { spawn, execSync } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import dotenv from "dotenv";
import { scrubSecrets } from "./core/scrub.js";
dotenv.config();

const PID_FILE = path.join(os.tmpdir(), "kepler-voice.pid");

const SERVER_PORT = process.env.PORT || 8081;

console.log("════════════════════════════════════════════");
console.log("  KEPLER — restart everything");
console.log("════════════════════════════════════════════");

// The command line a pid runs, "" when it is gone.
function commandLine(pid) {
  try {
    return process.platform === "win32"
      ? execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine"`, { encoding: "utf8", windowsHide: true }).trim()
      : execSync(`ps -o args= -p ${pid}`, { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

// 1. Stop a Kepler server still bound to the server port — only one whose command line runs server.js: another
// program on the same port is left alone (and the new server will say the port is taken).
function killPort(port) {
  let pids;
  try {
    if (process.platform === "win32") {
      const output = execSync("netstat -ano", { encoding: "utf8" });
      pids = new Set();
      for (const line of output.split("\n")) {
        if (line.includes(`:${port}`) && line.includes("LISTENING")) {
          const parts = line.trim().split(/\s+/);
          const pid = parseInt(parts[parts.length - 1], 10);
          if (pid && !isNaN(pid)) pids.add(pid);
        }
      }
    } else {
      pids = new Set(execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, { encoding: "utf8" }).split("\n").map((p) => parseInt(p, 10)).filter(Boolean));
    }
  } catch {
    return false;
  }
  const ours = [...pids].filter((pid) => /server\.js/.test(commandLine(pid)));
  for (const pid of ours) {
    try {
      if (process.platform === "win32") execSync(`taskkill /F /PID ${pid}`, { stdio: "ignore" });
      else process.kill(pid, "SIGKILL");
    } catch {}
  }
  if (ours.length < pids.size) console.log(`   port ${port} is held by another program: left alone`);
  return ours.length ? ours : false;
}

console.log(`✂  killing port ${SERVER_PORT}...`);
const killed = killPort(SERVER_PORT);
if (killed && killed.length > 0) {
  console.log(`   ok (pid ${killed.join(", ")})`);
} else {
  console.log("   nothing to kill");
}

// 2. Kill any old voiceCompanion.js via PID lockfile (avoids slow WMI scans on Windows)
console.log("✂  killing old voiceCompanion...");
try {
  if (fs.existsSync(PID_FILE)) {
    const oldPid = parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
    if (oldPid && oldPid !== process.pid) {
      try { process.kill(oldPid); console.log(`   ok (pid ${oldPid})`); }
      catch { console.log("   stale pidfile, nothing running"); }
    }
    try { fs.unlinkSync(PID_FILE); } catch {}
  } else {
    console.log("   nothing to kill");
  }
} catch (e) {
  console.log("   skipped:", e.message);
}

// 3. Spawn the children: the voice companion (F8 push-to-talk) only on Windows — its hotkey hook and its player are
// Windows's — and only where SoX records the microphone. The orbit's dictation is the server's: SoX alone, anywhere.
const hasSox = () => { try { execSync("sox --version", { stdio: "ignore", windowsHide: true }); return true; } catch { return false; } };
const withVoice = process.platform === "win32" && hasSox();
const noVoice = process.platform === "win32" ? "no SoX here" : "push-to-talk runs on Windows only";
console.log(withVoice ? "▶  starting server + voice companion\n" : `▶  starting the server (${noVoice}: no voice companion)\n`);

// Every line also goes to logs/server-<day>.log, as scripts/supervise.js writes it, so an error at runtime leaves a
// trace beyond this console. Kept 14 days; a day's file stops at 50 MB with a line saying so.
const LOG_DIR = path.resolve("logs");
const KEEP_DAYS = 14;
const DAY_CAP_BYTES = 50 * 1024 * 1024;
fs.mkdirSync(LOG_DIR, { recursive: true });
let logDay = null, logStream = null, logBytes = 0;
function pruneLogs() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const f of fs.readdirSync(LOG_DIR)) {
    const m = /^server-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
    if (m && m[1] < cutoff) fs.rmSync(path.join(LOG_DIR, f));
  }
}
function toLog(name, line) {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== logDay) {
    logStream?.end();
    logDay = day;
    const file = path.join(LOG_DIR, `server-${day}.log`);
    logBytes = fs.existsSync(file) ? fs.statSync(file).size : 0;
    logStream = fs.createWriteStream(file, { flags: "a" });
    pruneLogs();
  }
  if (logBytes > DAY_CAP_BYTES) return;
  const text = logBytes + line.length > DAY_CAP_BYTES
    ? `${new Date().toISOString()} [runner] the log reached 50 MB today — nothing more until tomorrow\n`
    : `${new Date().toISOString()} [${name.trim()}] ${line}\n`;
  logBytes += Buffer.byteLength(text);
  if (logBytes > DAY_CAP_BYTES) logBytes = DAY_CAP_BYTES + 1;
  logStream.write(text);
}

function prefix(name, colorCode, stream, isErr) {
  const reset = "\x1b[0m";
  const color = `\x1b[${colorCode}m`;
  const errColor = "\x1b[31m";
  stream.on("data", (chunk) => {
    const lines = chunk.toString().split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      // stderr red; a WARN line (core/logLevels.js) yellow
      const tag = isErr ? errColor + `[${name}]` + reset : line.startsWith("WARN ") ? "\x1b[33m" + `[${name}]` + reset : color + `[${name}]` + reset;
      process.stdout.write(`${tag} ${line}\n`);
      // Without the colour codes the child wrote, and without a secret a line carried: the file stays 14 days.
      toLog(name, scrubSecrets(line).replace(/\x1b\[[0-9;]*m/g, ""));
    }
  });
}

const server = spawn(process.execPath, ["server.js"], { stdio: ["ignore", "pipe", "pipe"] });
prefix("server", "36", server.stdout, false);   // cyan
prefix("server", "36", server.stderr, true);

const voice = withVoice ? spawn(process.execPath, ["assistant/voiceCompanion.js"], { stdio: ["ignore", "pipe", "pipe"] }) : null;
if (voice) {
  prefix("voice ", "35", voice.stdout, false);    // magenta
  prefix("voice ", "35", voice.stderr, true);
}

const RESTART_EXIT_CODE = 42;

let dying = false;
function shutdown(code = 0) {
  if (dying) return;
  dying = true;
  const isRestart = code === RESTART_EXIT_CODE;
  console.log(isRestart
    ? "\n♻  restart requested (exit code 42) — shutting down for restart..."
    : "\n✂  shutting down...");
  try { server.kill(); } catch {}
  try { voice?.kill(); } catch {}
  setTimeout(() => process.exit(code), 500);
}

server.on("exit", (code) => {
  console.log(`\n[server] exited (code=${code})`);
  shutdown(code ?? 0);
});
// The voice companion ending leaves the server running: voice is optional.
voice?.on("exit", (code) => console.log(`\n[voice ] exited (code=${code}); the server runs on`));

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
