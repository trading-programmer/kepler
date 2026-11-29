// Background tasks over the machine's standby (background.js): at the wake every timer that fell due in the sleep fires
// at once — every task in the same second, the loop held for a minute after the wake — and a run that
// spanned the sleep counted it as its own time, judged overrun.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runBackgroundTask, stopBackgroundTask, bgHealth } from "../../background.js";
import { watchLoopLag } from "../../core/loopLag.js";

const flush = () => new Promise((r) => setImmediate(r));

test("after a sleep the overdue tasks run a few seconds apart, not all at the wake", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.parse("2026-11-12T05:00:00Z") });
  const ran = new Map();
  const names = ["wake-a", "wake-b", "wake-c"];
  for (const name of names) runBackgroundTask(name, async () => { ran.set(name, [...(ran.get(name) ?? []), Date.now()]); }, 60, 10);
  try {
    t.mock.timers.tick(10_000);
    await flush();
    assert.deepEqual(names.map((n) => ran.get(n).length), [1, 1, 1], "before the sleep: each ran at its time");

    t.mock.timers.setTime(Date.now() + 2 * 3600_000); // two hours asleep: no timer fires in them
    const wake = Date.now();
    t.mock.timers.tick(0); // the wake: every timer that fell due fires
    await flush();
    assert.equal(names.filter((n) => ran.get(n).length === 2).length, 1, "one task at the wake");
    for (let i = 0; i < 2; i++) { t.mock.timers.tick(3_000); await flush(); }
    const after = names.map((n) => ran.get(n)[1] - wake).sort((a, b) => a - b);
    assert.deepEqual(after, [0, 3_000, 6_000]);
  } finally {
    for (const name of names) stopBackgroundTask(name);
  }
});

test("a run's duration leaves out the time the machine slept", async () => {
  const stop = watchLoopLag({ every: 20, sleptAt: 200, warn: () => {} });
  const hold = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* asleep */ } };
  try {
    runBackgroundTask("sleeper", async () => { hold(400); }, 3600, 0); // ends right at the wake, before the watch's tick
    for (let i = 0; i < 50 && bgHealth.sleeper.lastDurationMs === null; i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(bgHealth.sleeper.lastDurationMs < 200, `${bgHealth.sleeper.lastDurationMs} ms`);
    assert.ok(bgHealth.sleeper.maxDurationMs < 200);
  } finally {
    stopBackgroundTask("sleeper");
    stop();
  }
});
