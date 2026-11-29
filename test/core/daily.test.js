// A job done once a day, when due (core/daily.js): a machine may be off every night, so "daily" is the first good tick of
// the day — the owner away, or two hours after it fell due — never a fixed hour, never the tick of a wake. In-memory database.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { runDaily } from "../../core/daily.js";
import { getMeta, setMeta, deleteMeta } from "../../core/db.js";

const H = 3600_000;
const T0 = Date.parse("2026-11-17T08:00:00.000Z");
let runs, slept;
const job = async () => { runs++; };
const tick = (key, { at, away = false, result = job } = {}) =>
  runDaily(key, result, { now: T0 + at, away: async () => away, slept: () => slept });
beforeEach(() => { runs = 0; slept = 0; });

test("due: it waits for the owner to step away, two hours at most; then not again for 20 h", async () => {
  for (const k of ["a:lastRunAt", "a:dueAt"]) deleteMeta(k);
  await tick("a", { at: 0 });
  assert.equal(runs, 0, "at the PC: it waits");
  await tick("a", { at: 0.5 * H, away: true });
  assert.equal(runs, 1, "away: it runs");
  assert.equal(getMeta("a:dueAt"), null);
  await tick("a", { at: 19 * H, away: true });
  assert.equal(runs, 1, "the day's run is done");

  await tick("a", { at: 21 * H });
  await tick("a", { at: 22 * H });
  assert.equal(runs, 1, "due again, the owner at the PC");
  await tick("a", { at: 23.1 * H });
  assert.equal(runs, 2, "two hours after it fell due it runs anyway");
});

test("the due time holds over a restart: a busy day's starts do not keep it waiting", async () => {
  deleteMeta("b:lastRunAt");
  setMeta("b:dueAt", new Date(T0 - 3 * H).toISOString());
  await tick("b", { at: 0 });
  assert.equal(runs, 1);
});

test("never at the tick a wake fired: the next one runs it", async () => {
  for (const k of ["c:lastRunAt", "c:dueAt"]) deleteMeta(k);
  slept = 4 * H; // the machine slept since the last tick
  await tick("c", { at: 0, away: true });
  assert.equal(runs, 0);
  await tick("c", { at: 0.3 * H, away: true });
  assert.equal(runs, 1);
});

test("a job that says it is not done runs again at the next tick", async () => {
  for (const k of ["d:lastRunAt", "d:dueAt"]) deleteMeta(k);
  let left = 2;
  const heal = async () => { runs++; left--; return left === 0; };
  await tick("d", { at: 0, away: true, result: heal });
  assert.equal(getMeta("d:lastRunAt"), null, "work left: no day's run");
  await tick("d", { at: 0.3 * H, away: true, result: heal });
  assert.equal(runs, 2);
  assert.ok(getMeta("d:lastRunAt"));
  await tick("d", { at: 0.6 * H, away: true, result: heal });
  assert.equal(runs, 2);
});
