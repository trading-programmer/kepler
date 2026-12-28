// assistant/systemLoad.js — the machine's load for the orbit's System widget (the system-monitor plugin; Windows): the
// CPU (all cores, as Task Manager counts it) and the RAM in use, Kepler's part of both — its server with its helpers,
// and its sessions — and the three busiest programs besides it.
//
// Per process: Win32_Process (CPU time so far, memory, parent) read by one PowerShell that stays up and samples
// when asked (measured: ~0.5 s of WMI work for ~450 processes; the per-process performance counters took over 10 s) —
// every 10 s, and only while someone asks: 60 s without a read and it ends. Its cost is Kepler's and shows in its line.
// A process's CPU is its CPU time between two samples over the time between them and the cores; the system's comes
// from Node (os.cpus) at the same moments. Kepler: its supervisor (the server's parent), the server, and everything
// under them; a session is a subtree under the server holding a Claude (claude.exe) or a Copilot (copilot.exe) — with
// all it started. A process's memory is what of its own lies in RAM: its private bytes, at most its working set. The
// private bytes alone count what is only reserved (the live voice reserves the graphics card's memory: 9 GB, 16 MB of
// it in RAM), the working set alone the pages processes share in each of them.
import os from "node:os";
import { spawn } from "node:child_process";

const EVERY_MS = 10_000;
const IDLE_MS = 60_000; // no read for a minute: the sampler ends
const HISTORY = 60; // 10 min of samples for the widget's curve
const SESSION_EXES = new Set(["claude.exe", "copilot.exe"]);
const SKIP = new Set([0]); // the System Idle Process
// Friendly names for well-known programs; any other is its exe's name.
const NAMES = { chrome: "Chrome", code: "VS Code", msedge: "Edge", "ms-teams": "Teams", teams: "Teams", outlook: "Outlook", olk: "Outlook",
  winword: "Word", excel: "Excel", powerpnt: "PowerPoint", explorer: "Explorer", msmpeng: "Defender", dwm: "Desktop Window Manager",
  firefox: "Firefox", slack: "Slack", spotify: "Spotify", node: "Node", python: "Python", java: "Java", dotnet: ".NET" };
const friendly = (exe) => { const base = exe.replace(/\.exe$/i, ""); return NAMES[base.toLowerCase()] ?? base; };

// One sample's text: "S <ticks>" then "pid,ppid,cpu,mem,name" lines then "E" — into { ticks, procs: Map(pid → { ppid, cpu, mem, name }) }.
export function parseSample(text) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = /^S (\d+)$/.exec(lines[0] ?? "");
  if (!head || lines.at(-1) !== "E") throw new Error(`not a sample: ${JSON.stringify(text.slice(0, 80))}`);
  const procs = new Map();
  for (const l of lines.slice(1, -1)) {
    const m = /^(\d+),(\d+),(\d+),(\d+),(.*)$/.exec(l);
    if (m) procs.set(Number(m[1]), { ppid: Number(m[2]), cpu: Number(m[3]), mem: Number(m[4]), name: m[5] });
  }
  return { ticks: Number(head[1]), procs };
}

// Two samples and the moment's system numbers into the widget's view. cpu: per process, its CPU time (100 ns) between
// the samples over the wall time and the cores, in % of the machine; a process new since the last sample counts from 0.
export function summarize({ prev, cur, cores, serverPid, supervisorPid, cpuTotal, ramTotal, ramUsed }) {
  const wall = cur.ticks - prev.ticks;
  if (!(wall > 0)) throw new Error("the samples are not in order");
  const cpuOf = (pid) => {
    const a = prev.procs.get(pid), b = cur.procs.get(pid);
    return a && b && b.cpu >= a.cpu ? ((b.cpu - a.cpu) / (wall * cores)) * 100 : 0;
  };
  // The System Idle Process (pid 0) is no one's parent and no one's work: its "CPU time" is the cores' idle time.
  const kids = new Map();
  for (const [pid, p] of cur.procs) {
    if (SKIP.has(pid) || SKIP.has(p.ppid)) continue;
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(pid);
  }
  if (SKIP.has(serverPid)) throw new Error(`no server pid: ${serverPid}`);
  const subtree = (root) => { const out = [], todo = [root]; while (todo.length) { const p = todo.pop(); if (out.includes(p)) continue; out.push(p); todo.push(...(kids.get(p) ?? [])); } return out; };
  const sum = (pids) => pids.reduce((a, p) => ({ cpu: a.cpu + cpuOf(p), ram: a.ram + (cur.procs.get(p)?.mem ?? 0) }), { cpu: 0, ram: 0 });

  // The supervisor (scripts/supervise.js) is a node; a server started from a terminal has a shell for its parent, whose
  // other children are not Kepler's.
  const keplerRoot = cur.procs.get(supervisorPid)?.name.toLowerCase() === "node.exe" ? supervisorPid : serverPid;
  const keplerPids = new Set(cur.procs.has(keplerRoot) ? subtree(keplerRoot) : []);
  const sessionRoots = (kids.get(serverPid) ?? []).filter((c) => subtree(c).some((p) => SESSION_EXES.has(cur.procs.get(p)?.name.toLowerCase())));
  const sessionPids = sessionRoots.flatMap(subtree);
  const sessions = { count: sessionRoots.length, ...sum(sessionPids) };
  const keplerAll = sum([...keplerPids]);
  const server = { cpu: keplerAll.cpu - sessions.cpu, ram: keplerAll.ram - sessions.ram };

  const groups = new Map();
  for (const [pid, p] of cur.procs) {
    if (SKIP.has(pid) || keplerPids.has(pid)) continue;
    const name = friendly(p.name), g = groups.get(name) ?? { name, cpu: 0, ram: 0 };
    g.cpu += cpuOf(pid);
    g.ram += p.mem;
    groups.set(name, g);
  }
  const top = [...groups.values()].sort((a, b) => b.cpu - a.cpu || b.ram - a.ram).slice(0, 3);
  return {
    cpu: { total: cpuTotal, kepler: keplerAll.cpu },
    ram: { total: ramTotal, used: ramUsed, kepler: keplerAll.ram },
    kepler: { server, sessions },
    top,
  };
}

// Node's own view of all cores: [idle, total] ms so far.
function cpuTimes() {
  return os.cpus().reduce(([idle, total], c) => [idle + c.times.idle, total + Object.values(c.times).reduce((a, b) => a + b, 0)], [0, 0]);
}

const SAMPLER = `$ErrorActionPreference = 'Stop'
while ($null -ne [Console]::In.ReadLine()) {
  $t = [DateTime]::UtcNow.Ticks
  $rows = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,KernelModeTime,UserModeTime,PrivatePageCount,WorkingSetSize
  $sb = New-Object System.Text.StringBuilder
  [void]$sb.Append("S $t\`n")
  foreach ($p in $rows) { [void]$sb.Append("$($p.ProcessId),$($p.ParentProcessId),$([uint64]$p.KernelModeTime + [uint64]$p.UserModeTime),$([Math]::Min([uint64]$p.PrivatePageCount, [uint64]$p.WorkingSetSize)),$($p.Name)\`n") }
  [void]$sb.Append("E\`n")
  [Console]::Out.Write($sb.ToString())
  [Console]::Out.Flush()
}`;

// The PowerShell that samples on each line it reads; onSample(text) for each sample's text.
function startSampler(onSample, onExit) {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", SAMPLER], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\nE\n")) >= 0) { onSample(buf.slice(0, i + 3)); buf = buf.slice(i + 3); } // the script ends its lines with LF
  });
  let err = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { err += d; });
  child.on("exit", (code) => onExit(code, err.trim()));
  // No PowerShell to start, or a pipe to one that ended: its end, never the server's (an unhandled 'error' is a crash).
  child.on("error", (e) => onExit(-1, e.message));
  child.stdin.on("error", () => {});
  return { ask: () => { if (child.exitCode === null && !child.stdin.destroyed) child.stdin.write("\n"); }, stop: () => { child.stdin.end(); child.kill(); } };
}

// serverPid, supervisorPid: Kepler's processes; sampler, now, cpus, mem: a test's own.
export function createSystemLoad({ serverPid = process.pid, supervisorPid = process.ppid, sampler = startSampler, now = Date.now, cpus = cpuTimes,
  mem = () => ({ total: os.totalmem(), used: os.totalmem() - os.freemem() }), cores = os.cpus().length, everyMs = EVERY_MS, idleMs = IDLE_MS } = {}) {
  let running = null, timer = null, askedAt = 0, prev = null, prevCpu = null, latest = null, warned = null;
  const history = [];

  // A sample arrives in the sampler's stdout handler: what throws here would throw out of it and end the server — a
  // sample that cannot be measured is dropped, said, and becomes the next one's base.
  function onSample(text) {
    let cur;
    try { cur = parseSample(text); } catch (e) { console.warn(`[system] ${e.message}`); return; }
    const c = cpus(), m = mem();
    const cpuTotal = prevCpu ? Math.max(0, Math.min(100, (1 - (c[0] - prevCpu[0]) / (c[1] - prevCpu[1])) * 100)) : null;
    if (prev && cpuTotal !== null) {
      let view;
      try { view = summarize({ prev, cur, cores, serverPid, supervisorPid, cpuTotal, ramTotal: m.total, ramUsed: m.used }); }
      catch (e) { console.warn(`[system] a sample dropped: ${e.message}`); prev = cur; prevCpu = c; return; }
      latest = { at: new Date(now()).toISOString(), cores, ...view };
      history.push({ t: latest.at, total: latest.cpu.total, kepler: Math.min(latest.cpu.total, latest.cpu.kepler) });
      if (history.length > HISTORY) history.shift();
    }
    prev = cur;
    prevCpu = c;
  }
  function stop() {
    clearInterval(timer);
    timer = null;
    running?.stop();
    running = null;
    prev = null; // a gap: the next round's first sample only sets the base
    prevCpu = null;
  }
  // Each sampler answers for itself: a stopped one's late samples and exit are not the running one's (a stopped sampler
  // A may exit late, after a read started B, and must not take B down with it).
  function start() {
    const mine = sampler((text) => { if (running === mine) onSample(text); }, (code, err) => {
      if (running !== mine) return; // stopped on purpose, or one before
      const why = `the sampler ended (exit ${code})${err ? `: ${err.slice(0, 200)}` : ""}`;
      if (why !== warned) console.warn(`[system] ${why}`);
      warned = why;
      running = null;
      clearInterval(timer);
      timer = null;
    });
    running = mine;
    running.ask();
    timer = setInterval(() => {
      if (now() - askedAt > idleMs) { stop(); return; }
      running?.ask();
    }, everyMs);
  }
  // The latest view (null until two samples are in) with the last 10 min of CPU, and the sampler kept up.
  function read() {
    askedAt = now();
    if (!running) start();
    return latest && { ...latest, history: [...history] };
  }
  return { read, stop };
}

let live;
export const systemLoad = () => (live ??= createSystemLoad()).read();
