// core/loopWatch.js: who held the event loop. The boot of 2026-11-13 held it up to 55 s and the log could say how long,
// never what — Kepler's code or the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { watchLoopHolds, logHold } from "../../core/loopWatch.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(ok, ms) {
  const end = Date.now() + ms;
  while (!ok()) { if (Date.now() > end) throw new Error("not reported in time"); await wait(20); }
}

function holdTheLoop(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* the loop held */ }
}

test("a held loop is reported with the main thread's stack where it was held; a loop that runs reports nothing", async () => {
  const reports = [];
  // A second, not less: a busy CI machine holds a loop that runs for 300 ms, too (2026-12-26).
  const watch = watchLoopHolds({ holdMs: 1000, beatMs: 50, report: (m) => reports.push(m) });
  // Stopped however the test ends: a watch left running paused the main thread beside the next test's (two inspector
  // sessions, "Can only perform operation while paused").
  try {
    await watch.ready;
    await wait(500);
    assert.deepEqual(reports, []);

    holdTheLoop(3000);
    await until(() => reports.length, 5000);
  } finally { await watch.stop(); }

  const [held] = reports;
  assert.equal(held.kind, "held");
  assert.match(held.frames[0], /^holdTheLoop \(test\/core\/loopWatch\.test\.js:\d+\)$/);
  assert.ok(held.heldMs >= 1000 && held.heldMs < 3000, `held ${held.heldMs} ms when asked`);
  assert.ok(held.landedMs < 1500, `the pause landed after ${held.landedMs} ms: JS was running`);
  // On a machine that is busy itself the pause lands late (a Mac at GitHub, 2026-12-31), and late is what counts as native.
  assert.equal(held.native, held.landedMs >= 250);
  assert.equal(reports.length, 1, "one stack per hold");
});

test("a loop held in a native call (a sync child process) is said as one: the pause lands only after it", async () => {
  const reports = [];
  const watch = watchLoopHolds({ holdMs: 300, beatMs: 50, report: (m) => reports.push(m) });
  try {
    await watch.ready;
    execFileSync(process.execPath, ["-e", "setTimeout(() => {}, 1500)"]);
    await until(() => reports.length, 5000);
  } finally { await watch.stop(); }
  const [held] = reports;
  assert.equal(held.kind, "held");
  assert.equal(held.native, true);
  assert.ok(held.landedMs >= 500, `the pause landed after ${held.landedMs} ms`);
});

test("a watch never stopped holds no process open: one did, and a test file that failed before its stop ran for days", () => {
  const url = new URL("../../core/loopWatch.js", import.meta.url).href;
  execFileSync(process.execPath, ["--input-type=module", "-e", `const { watchLoopHolds } = await import(${JSON.stringify(url)}); await watchLoopHolds({ report() {} }).ready;`], { timeout: 15_000 });
});

test("the log line says a native hold as one and keeps the app's frames past Node's own", () => {
  const said = [];
  const warn = console.warn;
  console.warn = (m) => said.push(m);
  try {
    logHold({ kind: "held", heldMs: 3100, landedMs: 20, native: false, frames: ["readSeries (brain/modules/onCall/store.js:101)", "signalView (brain/modules/onCall/overview.js:67)"] });
    logHold({ kind: "held", heldMs: 3100, landedMs: 9000, native: true, frames: ["onwrite (node:internal/streams/writable:616)", "_write (node:internal/streams/writable:501)", "poll (assistant/teams.js:40)"] });
    logHold({ kind: "stalled", ms: 33000 });
    // 2026-11-16 06:20: a 4-h standby read as a hold.
    logHold({ kind: "held", heldMs: 3200, landedMs: 14_504_900, lateMs: 0, native: true, frames: ["poll (assistant/teams.js:40)"] });
    logHold({ kind: "held", heldMs: 3200, landedMs: 900, lateMs: 3_600_000, native: true, frames: ["poll (assistant/teams.js:40)"] });
  } finally { console.warn = warn; }
  assert.equal(said[0], "[loop] held 3.1 s at readSeries (brain/modules/onCall/store.js:101) ← signalView (brain/modules/onCall/overview.js:67)");
  assert.equal(said[1], "[loop] held 3.1 s in a native call (a sync child process, file or SQLite read, or paging) — paused 9.0 s later, at what ran next: onwrite (node:internal/streams/writable:616) ← … ← poll (assistant/teams.js:40)");
  assert.match(said[2], /^\[loop\] the whole process stood still 33\.0 s, its watch too — the machine/);
  assert.equal(said[3], "[loop] stood 3.2 s, then the machine slept: the pause landed 14504.9 s later — a sleep, not a hold");
  assert.match(said[4], /then the machine slept/, "its own timer late past a sleep: the same");
});
