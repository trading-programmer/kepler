// core/loopLag.js: a WARN when the event loop stood still — the block itself showed nowhere in the log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { watchLoopLag } from "../../core/loopLag.js";

const hold = (ms) => { const until = Date.now() + ms; while (Date.now() < until) { /* the loop held */ } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("a loop held past warnAt is said with how long; a loop that runs says nothing", async () => {
  const said = [];
  const stop = watchLoopLag({ every: 20, warnAt: 150, warn: (m) => said.push(m) });
  await wait(100);
  assert.deepEqual(said, []);
  hold(300);
  await wait(60);
  stop();
  assert.equal(said.length, 1);
  assert.match(said[0], /^\[loop\] blocked 0\.\d s$/);
});
