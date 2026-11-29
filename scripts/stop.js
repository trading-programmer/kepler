// Stops Kepler: the supervisor and what it runs (their pids in logs/supervisor.pid — Windows does not end a child with
// its parent), the supervisor first so it cannot start them again. The voice companion goes with its tree: a SoX left
// behind keeps the microphone. --any: a Kepler from a console too (`npm run kepler`) — whatever node
// server.js listens on the port, and the voice companion by the pid it writes itself. A pid is ended only while its
// command line is still Kepler's: a pid file outlives its process and Windows hands the number on, and another
// program (a dev server) may listen on the same port. Windows only, as the tray and the supervisor's logon task are.
//
//   npm run stop            node scripts/stop.js --any

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('scripts/stop.js is for Windows: elsewhere stop the process you started (Ctrl+C in its console)');

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pidFile = path.join(root, 'logs', 'supervisor.pid');
const voicePidFile = path.join(os.tmpdir(), 'kepler-voice.pid');
const port = Number(process.env.PORT ?? 8081);
const any = process.argv.includes('--any');

// The pids listening on the port (netstat's last column).
function listening() {
  const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
  return [...new Set(out.split('\n').filter((l) => /\sLISTENING\s/.test(l) && new RegExp(`:${port}\\s`).test(l)).map((l) => Number(l.trim().split(/\s+/).pop())))];
}
// pid → its command line, for the ones still running.
function commandLines(pids) {
  if (!pids.length) return new Map();
  const filter = pids.map((p) => `ProcessId=${p}`).join(' OR ');
  const out = execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { "$($_.ProcessId)\`t$($_.CommandLine)" }`], { encoding: 'utf8', windowsHide: true });
  return new Map(out.split(/\r?\n/).filter(Boolean).map((l) => { const i = l.indexOf('\t'); return [Number(l.slice(0, i)), l.slice(i + 1)]; }));
}

const targets = []; // [name, pid, what its command line runs, its tree too]
const pids = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, 'utf8')) : null;
if (pids) targets.push(['supervisor', pids.supervisor, /supervise\.js/], ['server', pids.server, /server\.js/], ['voice companion', pids.voice, /voiceCompanion\.js/, true]);
if (any) {
  for (const pid of listening()) targets.push([`port ${port}`, pid, /server\.js/]);
  if (fs.existsSync(voicePidFile)) targets.push(['voice companion', Number(fs.readFileSync(voicePidFile, 'utf8').trim()), /voiceCompanion\.js/, true]);
}
if (!targets.length) console.log('no Kepler to stop');

const lines = commandLines([...new Set(targets.map(([, pid]) => pid).filter(Boolean))]);
const done = new Set();
for (const [name, pid, runs, tree] of targets) {
  if (!pid || done.has(pid)) continue;
  done.add(pid);
  if (!runs.test(lines.get(pid) ?? '')) { console.log(`${name} (pid ${pid}) not running`); continue; }
  try { execFileSync('taskkill', ['/F', ...(tree ? ['/T'] : []), '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }); }
  catch { console.log(`${name} (pid ${pid}) ended meanwhile`); continue; }
  console.log(`stopped ${name} (pid ${pid})`);
}
if (pids) fs.rmSync(pidFile);
