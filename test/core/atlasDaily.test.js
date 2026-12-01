// The atlas's daily run (background.js atlasTick): the day's run is one that fetched its repos. A run off the work
// network builds on what the clones have and must not count as the day's, or the fetching run would wait 20 h behind it.
// In-memory database.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setMeta, deleteMeta, getMeta } from "../../core/db.js";
import { getConfig } from "../../core/config.js";

// The atlas is on with a repo picked; its entries are read when assistant/atlas/index.js loads.
getConfig().atlas = { ...getConfig().atlas, repos: ["web-app"] };
const { atlasTick, ATLAS_FORCED_MS } = await import("../../background.js");

const KEYS = ["atlas:lastRunAt", "atlas:lastFetchedAt", "atlas:lastAttemptAt", "atlas:dueAt", "atlas:describeAt"];
const ago = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
const state = (meta) => { for (const k of KEYS) deleteMeta(k); for (const [k, v] of Object.entries(meta)) setMeta(k, v); };
let runs, describes;
const tick = (online, away = true) => atlasTick({ away: async () => away, networkNow: async () => online,
  run: async (o) => { runs.push(o); }, describe: async () => { describes++; } });
beforeEach(() => { runs = []; describes = 0; });

test("a run that did not fetch is no day's run: the fetching one follows once the network is there", async () => {
  state({ "atlas:lastRunAt": ago(1), "atlas:lastAttemptAt": ago(1.5), "atlas:lastFetchedAt": ago(30) });
  await tick(false);
  assert.equal(runs.length, 0, "off the network it waits for it");
  await tick(true);
  assert.deepEqual(runs.map((o) => o.fetch), [true]);
});

test("a run that fetched is the day's: none again within 20 h, only the LLM part is caught up", async () => {
  state({ "atlas:lastRunAt": ago(1), "atlas:lastAttemptAt": ago(1.5), "atlas:lastFetchedAt": ago(1) });
  await tick(true);
  assert.equal(runs.length, 0);
  assert.equal(describes, 1);
});

test("a day without the network: it builds on what the clones have, then waits for the network again", async () => {
  state({ "atlas:lastRunAt": ago(45), "atlas:lastAttemptAt": ago(45), "atlas:lastFetchedAt": ago(45) });
  await tick(false);
  assert.deepEqual(runs.map((o) => o.fetch), [false]);
  setMeta("atlas:lastRunAt", ago(0)); // that run, as runAtlas stamps it
  setMeta("atlas:lastAttemptAt", ago(2));
  await tick(false);
  assert.equal(runs.length, 1, "built today, still off the network: no second run");
});

// With the describer off (atlas.dailyBudgetUsd 0) the catch-up is not even looked at: each would read the whole atlas
// only to stop at its first batch.
test("with the describer off the catch-up is not even looked at", async () => {
  const atlas = getConfig().atlas;
  getConfig().atlas = { ...atlas, dailyBudgetUsd: 0 };
  try {
    state({ "atlas:lastRunAt": ago(1), "atlas:lastAttemptAt": ago(1.5), "atlas:lastFetchedAt": ago(1) });
    let asked = 0;
    await atlasTick({ away: async () => { asked++; return true; }, networkNow: async () => true, run: async (o) => { runs.push(o); }, describe: async () => { describes++; } });
    assert.deepEqual([runs.length, describes, asked, getMeta("atlas:describeAt")], [0, 0, 0, null]);
  } finally {
    getConfig().atlas = atlas;
  }
});

// 2026-11-30: ten catch-ups in an evening read the whole atlas, each only to be told Claude was held.
test("while background work is held the catch-up is not even looked at", async () => {
  const budget = getConfig().budget;
  getConfig().budget = { ...budget, dailyUsd: 0 };
  try {
    state({ "atlas:lastRunAt": ago(1), "atlas:lastAttemptAt": ago(1.5), "atlas:lastFetchedAt": ago(1) });
    let asked = 0;
    await atlasTick({ away: async () => { asked++; return true; }, networkNow: async () => true, run: async (o) => { runs.push(o); }, describe: async () => { describes++; } });
    assert.deepEqual([runs.length, describes, asked, getMeta("atlas:describeAt")], [0, 0, 0, null]);
  } finally {
    getConfig().budget = budget;
  }
});

// Due, the run waits for the owner to step away. Forced two hours after it fell due, it came two hours earlier each day,
// into the working hours (2026-11-30: the event loop stood still for up to 19.5 s while the owner worked); now it is
// forced only when the graph is about to age, ATLAS_FORCED_MS after the last run that fetched.
const hours = ATLAS_FORCED_MS / 3600_000;
test("due, it waits for the owner to step away; forced only once the graph is about to age", async () => {
  state({ "atlas:lastRunAt": ago(26), "atlas:lastAttemptAt": ago(26), "atlas:lastFetchedAt": ago(26), "atlas:dueAt": ago(6) });
  await tick(true, false);
  assert.equal(runs.length, 0, "due six hours, the owner at the PC: it waits");
  await tick(true, true);
  assert.equal(runs.length, 1, "the owner away: it runs");
  state({ "atlas:lastRunAt": ago(hours + 0.5), "atlas:lastAttemptAt": ago(hours + 0.5), "atlas:lastFetchedAt": ago(hours + 0.5), "atlas:dueAt": ago(24.5) });
  await tick(true, false);
  assert.deepEqual(runs.map((o) => o.fetch), [true, true], "the graph about to age: forced at the PC");
});

test("forced, it still leaves two hours from the tick that found it due: the first start after a weekend", async () => {
  state({ "atlas:lastRunAt": ago(64), "atlas:lastAttemptAt": ago(64), "atlas:lastFetchedAt": ago(64) });
  await tick(true, false);
  assert.equal(runs.length, 0, "the start's first tick");
  assert.ok(getMeta("atlas:dueAt"), "due from now, over restarts");
  setMeta("atlas:dueAt", ago(2.1));
  await tick(true, false);
  assert.equal(runs.length, 1);
});
