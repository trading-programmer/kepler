// The system's load for the System widget (assistant/systemLoad.js): per process, CPU between two samples over the cores;
// Kepler = his supervisor and server and all under them, a session a subtree holding a Claude or a Copilot; the three
// busiest programs besides him, by their exe; the idle process no one's; sampled only while read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSystemLoad, parseSample, summarize } from "../../assistant/systemLoad.js";

const S = 10_000_000; // 1 s in 100 ns ticks
const sample = (ticks, rows) => `S ${ticks}\n${rows.map((r) => r.join(",")).join("\n")}\nE\n`;
// [pid, ppid, cpu (100 ns), its own bytes in RAM, name]
const ROWS_A = [
  [0, 0, 0, 8192, "System Idle Process"], [4, 0, 0, 0, "System"],
  [100, 50, 0, 50e6, "node.exe"], // the supervisor
  [200, 100, 0, 200e6, "node.exe"], // the server
  [300, 200, 0, 0, "claude.exe"], [301, 300, 0, 0, "node.exe"], // a session and its MCP server
  [400, 200, 0, 0, "cmd.exe"], [401, 400, 0, 0, "copilot.exe"], // a Copilot session
  [500, 200, 0, 30e6, "powershell.exe"], // a helper (the sampler itself)
  [600, 1, 0, 0, "chrome.exe"], [601, 600, 0, 0, "chrome.exe"], [700, 1, 0, 0, "Code.exe"], [800, 1, 0, 0, "Figma.exe"],
];

test("a sample reads its time and its processes; anything else is no sample", () => {
  const s = parseSample(sample(5, [[7, 1, 123, 456, "a, b.exe"]]));
  assert.equal(s.ticks, 5);
  assert.deepEqual(s.procs.get(7), { ppid: 1, cpu: 123, mem: 456, name: "a, b.exe" });
  assert.throws(() => parseSample("S 1\n7,1,1,1,x\n"), /not a sample/);
});

test("Kepler is his tree: the server and helpers, the sessions with all they started; the rest by program, busiest first", () => {
  const prev = parseSample(sample(0, ROWS_A));
  // 10 s later on 4 cores (40 core-seconds): the CPU each used, in 100 ns
  const used = { 0: 30 * S, 200: 0.4 * S, 300: 1 * S, 301: 0.2 * S, 401: 0.6 * S, 500: 0.2 * S, 600: 2 * S, 601: 1 * S, 700: 0.8 * S, 800: 1.2 * S };
  const cur = parseSample(sample(10 * S, ROWS_A.map(([pid, ppid, , ws, name]) => [pid, ppid, used[pid] ?? 0, ws + 1e6, name])));
  const v = summarize({ prev, cur, cores: 4, serverPid: 200, supervisorPid: 100, cpuTotal: 20, ramTotal: 16e9, ramUsed: 12e9 });
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
  near(v.cpu.kepler, ((0.4 + 1 + 0.2 + 0.6 + 0.2) / 40) * 100); // 6 %
  assert.equal(v.kepler.sessions.count, 2);
  near(v.kepler.sessions.cpu, ((1 + 0.2 + 0.6) / 40) * 100);
  near(v.kepler.server.cpu, ((0.4 + 0.2) / 40) * 100);
  assert.equal(v.ram.kepler, 51e6 + 201e6 + 1e6 * 4 + 31e6, "supervisor, server, the sessions' four, helper");
  assert.deepEqual(v.top.map((t) => t.name), ["Chrome", "Figma", "VS Code"], "the idle process nowhere");
  near(v.top[0].cpu, (3 / 40) * 100);
  assert.deepEqual([v.cpu.total, v.ram.total, v.ram.used], [20, 16e9, 12e9]);
});

test("a server started from a terminal: its shell is no supervisor, the shell's other children are not Kepler's", () => {
  const rows = [[50, 1, 0, 0, "powershell.exe"], [200, 50, 0, 100e6, "node.exe"], [210, 50, 0, 900e6, "vim.exe"]];
  const v = summarize({ prev: parseSample(sample(0, rows)), cur: parseSample(sample(S, rows)), cores: 1, serverPid: 200, supervisorPid: 50, cpuTotal: 0, ramTotal: 1, ramUsed: 1 });
  assert.equal(v.ram.kepler, 100e6);
  assert.ok(v.top.some((t) => t.name === "vim"));
  assert.throws(() => summarize({ prev: parseSample(sample(0, rows)), cur: parseSample(sample(S, rows)), cores: 1, serverPid: 0, supervisorPid: 50, cpuTotal: 0, ramTotal: 1, ramUsed: 1 }), /no server pid/);
});

// A sampler as the test has it: each ask answers with the next scripted sample.
function fakeSampler(script) {
  const s = { started: 0, stopped: 0, asks: 0 };
  s.start = (onSample) => {
    s.started++;
    return { ask: () => { s.asks++; const next = script.shift(); if (next) onSample(next); }, stop: () => { s.stopped++; } };
  };
  return s;
}

test("the sampler runs only while it is read: the view after two samples, the curve kept, a minute unread and it ends", async () => {
  let t = 0;
  const prevRows = ROWS_A, curRows = ROWS_A.map(([pid, ppid, , ws, name]) => [pid, ppid, pid === 200 ? 1 * S : 0, ws, name]);
  const fake = fakeSampler([sample(0, prevRows), sample(10 * S, curRows), sample(20 * S, curRows)]);
  let cpu = [0, 0];
  const load = createSystemLoad({
    serverPid: 200, supervisorPid: 100, sampler: fake.start, now: () => t, cores: 4, everyMs: 20, idleMs: 100,
    cpus: () => (cpu = [cpu[0] + 800, cpu[1] + 1000]), mem: () => ({ total: 16e9, used: 8e9 }),
  });
  assert.equal(load.read(), null, "one sample: no view yet");
  assert.equal(fake.started, 1);
  await new Promise((r) => setTimeout(r, 30)); // the second ask
  const v = load.read();
  assert.ok(Math.abs(v.cpu.total - 20) < 1e-9, `${v.cpu.total}`);
  assert.ok(Math.abs(v.kepler.server.cpu - 2.5) < 1e-9, `${v.kepler.server.cpu}`);
  assert.equal(v.history.length, 1);
  assert.equal(fake.started, 1, "read again: the same sampler");
  t = 200; // a minute (here 100 ms) without a read
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fake.stopped, 1);
  load.read();
  assert.equal(fake.started, 2, "read again: a new one");
  load.stop();
});

// 2026-11-19 09:54: the loop held 37 s, the idle check stopped sampler A, a waiting read started B — and A's exit,
// coming late, took B for itself (running = null, B never killed); a third started beside B, their samples crossed
// and summarize's "not in order" threw out of the stdout handler: Kepler went down.
test("a stopped sampler's late exit and late samples are its own: the one running stays, nothing throws", async () => {
  let t = 0;
  const made = [];
  const sampler = (onSample, onExit) => { const s = { onSample, onExit, asks: 0, stopped: 0 }; made.push(s); return { ask: () => { s.asks++; }, stop: () => { s.stopped++; } }; };
  const load = createSystemLoad({ serverPid: 200, supervisorPid: 100, sampler, now: () => t, cores: 4, everyMs: 20, idleMs: 100, cpus: () => [0, 1], mem: () => ({ total: 16e9, used: 8e9 }) });
  load.read();
  const [a] = made;
  a.onSample(sample(5 * S, ROWS_A));
  t = 500; // unread past idleMs: the next tick stops A
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(a.stopped, 1);
  load.read(); // B
  const b = made[1];
  b.onSample(sample(20 * S, ROWS_A));
  a.onExit(null, ""); // A's exit, late
  assert.doesNotThrow(() => a.onSample(sample(10 * S, ROWS_A)), "A's late sample, older than B's");
  assert.doesNotThrow(() => b.onSample(sample(15 * S, ROWS_A)), "one out of order from B itself: dropped, not thrown");
  load.read();
  assert.equal(made.length, 2, "B still runs: no third sampler");
  const asked = b.asks;
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(b.asks > asked, "B is still asked");
  b.onExit(1, "boom"); // B ends on its own: the next read starts another
  load.read();
  assert.equal(made.length, 3);
  load.stop();
});
