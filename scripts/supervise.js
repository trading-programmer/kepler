// Keeps Kepler running without a console: server.js and, on Windows where SoX is, the voice companion (F8 push-to-talk;
// without SoX it exits at once; its hotkey hook and player are Windows's). Each is started again when it exits, the
// server's exit-42 restart request included (backoff 1 s → 60 s, reset after 5 min up), and writes its output to
// logs/server-<day>.log as the console's runner does — `[server]` / `[voice]` before each line, ` ERR` after the tag for
// what went to stderr (14 days kept). Started by the tray (scripts/tray.ps1, from the logon task of
// scripts/install-autostart.ps1), which names itself with --parent: when the tray is gone, so is Kepler; elsewhere by
// scripts/open-app.mjs (kepler.sh), detached, the leader of its own process group. `npm run stop` ends it all.
//
//   node scripts/supervise.js [--parent <tray pid>]

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrubSecrets } from '../core/scrub.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const logDir = path.join(root, 'logs');
const pidFile = path.join(logDir, 'supervisor.pid');
const port = Number(process.env.PORT ?? 8081);
const KEEP_DAYS = 14;
fs.mkdirSync(logDir, { recursive: true });

const logFile = () => path.join(logDir, `server-${new Date().toISOString().slice(0, 10)}.log`);
// Without a secret a line carried: the file stays 14 days.
const log = (line) => fs.appendFileSync(logFile(), `${new Date().toISOString()} ${scrubSecrets(line)}\n`);

function prune() {
  const cutoff = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const f of fs.readdirSync(logDir)) {
    const m = /^server-(\d{4}-\d{2}-\d{2})\.log$/.exec(f);
    if (m && m[1] < cutoff) fs.rmSync(path.join(logDir, f));
  }
}

// Another instance (a console's `npm run kepler`, a second tray) already holds the port → do nothing. Held, not
// answering: a server too busy to answer in time is still there, and a second one beside it would fail on the taken
// port and be started again every minute.
function portHeld() {
  return new Promise((resolve) => {
    const sock = net.connect({ host: '127.0.0.1', port }, () => { sock.destroy(); resolve(true); });
    sock.on('error', () => resolve(false));
  });
}

const hasSox = () => { try { execFileSync('sox', ['--version'], { stdio: 'ignore', windowsHide: true }); return true; } catch { return false; } };

// name → { script, child, backoffMs, startedAt }
const kept = new Map([['server', { script: 'server.js' }]]);
// Off Windows its hotkey hook needs a permission it would ask for at every start, and its player is Windows's: it
// would end and be started again every minute. The orbit's dictation (the server's, SoX alone) is not this.
if (process.platform === 'win32' && hasSox()) kept.set('voice', { script: 'assistant/voiceCompanion.js' });

const writePids = () => fs.writeFileSync(pidFile, JSON.stringify({
  supervisor: process.pid, ...Object.fromEntries([...kept].map(([name, k]) => [name, k.child?.pid ?? null])),
}));

function start(name) {
  const k = kept.get(name);
  k.startedAt = Date.now();
  k.backoffMs ??= 1000;
  // KEPLER_SUPERVISED: the server knows an exit (42, a restart request) brings it back — the setup wizard's Start relies on it.
  k.child = spawn(process.execPath, [k.script], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: { ...process.env, KEPLER_SUPERVISED: '1', ...(k.again && { KEPLER_AGAIN: '1' }) } });
  k.again = true; // from the second time on: no window opens for it (assistant/boot.js)
  writePids();
  log(`[supervisor] ${name} started (pid ${k.child.pid})`);
  for (const [stream, err] of [[k.child.stdout, false], [k.child.stderr, true]]) {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        log(`[${name}]${err ? ' ERR' : ''} ${buf.slice(0, i).replace(/\r$/, '').replace(/\x1b\[[0-9;]*m/g, '')}`);
        buf = buf.slice(i + 1);
      }
    });
  }
  k.child.on('exit', (code, signal) => {
    if (Date.now() - k.startedAt > 5 * 60_000) k.backoffMs = 1000;
    log(`[supervisor] ${name} exited (code ${code}, signal ${signal}) — restarting in ${k.backoffMs / 1000} s`);
    setTimeout(() => start(name), k.backoffMs);
    k.backoffMs = Math.min(k.backoffMs * 2, 60_000);
  });
}

// The tray that started it is gone — quit from .NET's crash dialog, ended in the Task Manager: Kepler ends with it.
// Left running, nothing would own it, and the next tray's supervisor would find the port held and stand aside.
function watchParent(pid) {
  setInterval(() => {
    try { process.kill(pid, 0); } catch (e) {
      if (e.code !== 'ESRCH') throw e;
      log(`[supervisor] the tray (pid ${pid}) is gone — stopping`);
      for (const k of kept.values()) {
        if (!k.child || k.child.exitCode !== null || k.child.signalCode !== null) continue;
        try { execFileSync('taskkill', ['/F', '/T', '/PID', String(k.child.pid)], { stdio: 'ignore', windowsHide: true }); }
        catch { /* ended meanwhile */ }
      }
      fs.rmSync(pidFile, { force: true });
      process.exit(0);
    }
  }, 5000);
}

if (await portHeld()) {
  log(`[supervisor] port ${port} is held — another instance is running, exiting`);
  process.exit(0);
}
prune();
setInterval(prune, 6 * 3600_000).unref();
log(`[supervisor] up (pid ${process.pid})${kept.has('voice') ? '' : ` — ${process.platform === 'win32' ? 'no SoX here' : 'push-to-talk runs on Windows only'}: the server alone`}`);
const parentArg = process.argv.indexOf('--parent');
if (parentArg > 0) watchParent(Number(process.argv[parentArg + 1]));
for (const name of kept.keys()) start(name);
