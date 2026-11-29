// The atlas's daily run (background.js atlasTick): the day's run is one that fetched its repos. A run off the work
// network builds on what the clones have and must not count as the day's, or the fetching run would wait 20 h behind it.
// In-memory database.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { setMeta, deleteMeta, getMeta } from "../../core/db.js";
import { getConfig } from "../../core/config.js";

// The atlas is on with a repo picked; its entries are read when assistant/atlas/index.js loads.
getConfig().atlas = { ...getConfig().atlas, repos: ["web-app"] };
const { atlasTick } = await import("../../background.js");

const KEYS = ["atlas:lastRunAt", "atlas:lastFetchedAt", "atlas:lastAttemptAt", "atlas:dueAt", "atlas:describeAt"];
const ago = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
const state = (meta) => { for (const k of KEYS) deleteMeta(k); for (const [k, v] of Object.entries(meta)) setMeta(k, v); };
let runs, describes;
const tick = (online) => atlasTick({ away: async () => true, networkNow: async () => online,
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
