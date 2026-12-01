// Stops Kepler: the supervisor and what it runs (their pids in logs/supervisor.pid — Windows does not end a child with
// its parent), the supervisor first so it cannot start them again. The voice companion goes with its tree: a SoX left
// behind keeps the microphone. --any: a Kepler from a console too (`npm run kepler`) — whatever node
// server.js listens on the port, and the voice companion by the pid it writes itself. A pid is ended only while its
// command line is still Kepler's: a pid file outlives its process and the system hands the number on, and another
// program (a dev server) may listen on the same port. On Windows by taskkill; elsewhere by SIGTERM (the server drains
// and ends), the supervisor's to its process group when it leads one — scripts/open-app.mjs (kepler.sh) starts it
// detached, so the server and what it runs end with it.
//
//   npm run stop            node scripts/stop.js [--any]

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The pids listening on the port: netstat's last column on Windows, lsof elsewhere (it exits 1 when none listens).
export function listening(port, { platform = process.platform, run = execFileSync } = {}) {
  if (platform === 'win32') {
    const out = run('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
    return [...new Set(out.split('\n').filter((l) => /\sLISTENING\s/.test(l) && new RegExp(`:${port}\\s`).test(l)).map((l) => Number(l.trim().split(/\s+/).pop())))];
  }
  let out;
  try { out = run('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }); } catch { return []; }
  return [...new Set(String(out).split('\n').map((l) => Number(l.trim())).filter((pid) => pid > 0))];
}

// pid → its command line, for the ones still running: one PowerShell on Windows, ps elsewhere (which exits 1 when one
// of them is gone, its lines for the others printed all the same).
export function commandLines(pids, { platform = process.platform, run = execFileSync } = {}) {
  if (!pids.length) return new Map();
  if (platform === 'win32') {
    const filter = pids.map((p) => `ProcessId=${p}`).join(' OR ');
    const out = run('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { "$($_.ProcessId)\`t$($_.CommandLine)" }`], { encoding: 'utf8', windowsHide: true });
    return new Map(out.split(/\r?\n/).filter(Boolean).map((l) => { const i = l.indexOf('\t'); return [Number(l.slice(0, i)), l.slice(i + 1)]; }));
  }
  let out;
  try { out = run('ps', ['-o', 'pid=,args=', '-p', pids.join(',')], { encoding: 'utf8' }); } catch (e) { out = e.stdout ?? ''; }
  return new Map(String(out).split('\n').map((l) => /^\s*(\d+)\s+(.+?)\s*$/.exec(l)).filter(Boolean).map((m) => [Number(m[1]), m[2]]));
}

// Ends one pid. Windows: taskkill (with its tree for the voice companion). Elsewhere SIGTERM — for the supervisor
// (group) to the process group it leads; one started from a console leads none (ESRCH), then to it alone. Throws when
// the process is gone.
export function end(pid, { tree = false, group = false } = {}, { platform = process.platform, run = execFileSync, kill = (p, s) => process.kill(p, s) } = {}) {
  if (platform === 'win32') {
    run('taskkill', ['/F', ...(tree ? ['/T'] : []), '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    return;
  }
  if (group) {
    try { kill(-pid, 'SIGTERM'); return; }
    catch (e) { if (e.code !== 'ESRCH' && e.code !== 'EPERM') throw e; }
  }
  kill(pid, 'SIGTERM');
}

// sys: { platform, run, kill } — the system's own, or a test's.
export function stopKepler({
  any = false, port = Number(process.env.PORT ?? 8081), pidFile = path.join(root, 'logs', 'supervisor.pid'),
  voicePidFile = path.join(os.tmpdir(), 'kepler-voice.pid'), sys = {}, log = console.log,
} = {}) {
  const targets = []; // [name, pid, what its command line runs, its tree too, its process group]
  const pids = fs.existsSync(pidFile) ? JSON.parse(fs.readFileSync(pidFile, 'utf8')) : null;
  if (pids) targets.push(['supervisor', pids.supervisor, /supervise\.js/, false, true], ['server', pids.server, /server\.js/], ['voice companion', pids.voice, /voiceCompanion\.js/, true]);
  if (any) {
    for (const pid of listening(port, sys)) targets.push([`port ${port}`, pid, /server\.js/]);
    if (fs.existsSync(voicePidFile)) targets.push(['voice companion', Number(fs.readFileSync(voicePidFile, 'utf8').trim()), /voiceCompanion\.js/, true]);
  }
  if (!targets.length) log('no Kepler to stop');

  const lines = commandLines([...new Set(targets.map(([, pid]) => pid).filter(Boolean))], sys);
  const done = new Set();
  for (const [name, pid, runs, tree, group] of targets) {
    if (!pid || done.has(pid)) continue;
    done.add(pid);
    if (!runs.test(lines.get(pid) ?? '')) { log(`${name} (pid ${pid}) not running`); continue; }
    try { end(pid, { tree, group }, sys); }
    catch { log(`${name} (pid ${pid}) ended meanwhile`); continue; }
    log(`stopped ${name} (pid ${pid})`);
  }
  if (pids) fs.rmSync(pidFile);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) stopKepler({ any: process.argv.includes('--any') });
