// The atlas's idle catch-up (assistant/atlas/index.js atlasCatchUpDue, describe.js): due only while a day's budget has
// room and background work is not held, and a stop is found before the reads — 2026-11-30, ten catch-ups in an evening
// read the whole atlas, each only to be told Claude was held; on 12-01 two more to find the day's budget spent.
// A file of its own: the calls' costs stay in this process's store. core/db.js is in memory under node --test.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { replaceAtlasGraph } from "../../core/db.js";
import db from "../../core/db/connection.js";
import { getConfig } from "../../core/config.js";
import { recordUsage } from "../../core/usage.js";
import { claudeReserve } from "../../assistant/claudeReserve.js";
import { describeUnits, describeDue, lastStop, nameClusters, namingDue } from "../../assistant/atlas/describe.js";
// The atlas is on with a repo picked; its entries are read when assistant/atlas/index.js loads.
const atlas = getConfig().atlas, budget = getConfig().budget;
getConfig().atlas = { ...atlas, repos: ["ai-service"], dailyBudgetUsd: 1, nameBudgetUsd: 0.25 };
const { atlasCatchUpDue, describeAtlas } = await import("../../assistant/atlas/index.js");
after(() => { getConfig().atlas = atlas; getConfig().budget = budget; });

// Background work held: the day's background budget at 0 holds it at once.
const holding = async (fn) => { getConfig().budget = { ...budget, dailyUsd: 0 }; try { return await fn(); } finally { getConfig().budget = budget; } };
// The atlas's tables away: a read throws.
const TABLES = ["atlas_nodes", "atlas_files", "atlas_descriptions", "atlas_clusters", "atlas_describe_failures"];
async function withoutTables(fn) {
  for (const t of TABLES) db.exec(`ALTER TABLE ${t} RENAME TO ${t}_away`);
  try { return await fn(); } finally { for (const t of TABLES) db.exec(`ALTER TABLE ${t}_away RENAME TO ${t}`); }
}
let calls = 0;
const chat = async () => { calls++; return { text: "[]" }; };

test("a stop is found before the reads: background work held, the owner back", async () => {
  await withoutTables(async () => {
    await holding(async () => {
      assert.ok(claudeReserve());
      assert.equal(await describeUnits({ chat }), 0);
      assert.match(lastStop(), /^background work is held: today's background budget of \$0\.00 is spent/);
      assert.equal(await nameClusters({ chat }), 0);
      assert.match(lastStop(), /^background work is held/);
      assert.deepEqual(await describeAtlas({ shouldContinue: () => true }), { named: 0, described: 0 });
    });
    assert.equal(await describeUnits({ chat, shouldContinue: () => false }), 0);
    assert.equal(lastStop(), "the owner is back at the keyboard");
    assert.equal(await nameClusters({ chat, shouldContinue: async () => false }), 0);
    assert.equal(lastStop(), "the owner is back at the keyboard");
  });
  assert.equal(calls, 0);
});

test("due while a budget has room and nothing holds background work; neither, and it is not", async () => {
  await replaceAtlasGraph({ nodes: [], edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
  assert.deepEqual([describeDue(), namingDue(), atlasCatchUpDue()], [true, false, true], "the describe budget has room");
  assert.equal(await holding(() => atlasCatchUpDue()), false, "held");

  recordUsage({ caller: "atlas-describe", model: "stub", resultEvent: { total_cost_usd: 1 } });
  assert.deepEqual([describeDue(), atlasCatchUpDue()], [false, false], "the day's describe budget is spent, no cluster to name");
  await withoutTables(async () => {
    assert.equal(await describeUnits({ chat }), 0);
    assert.equal(lastStop(), "the day's budget is spent");
  });

  // A cluster without a name: naming has room of its own.
  const nodes = [{ key: "code:ai-service/src/A", repo: "ai-service", kind: "folder", path: "src/A", name: "A", commits: 5, activation: 1, cluster: 1 }];
  await replaceAtlasGraph({ nodes, edges: [], changed: [], members: [], clusters: [{ id: 1, size: 1, activation: 1, repos: { "ai-service": 1 }, topics: ["a"], facts: 0 }], events: [], at: new Date().toISOString() });
  assert.deepEqual([namingDue(), atlasCatchUpDue()], [true, true]);
  assert.equal(await holding(() => atlasCatchUpDue()), false, "held");

  recordUsage({ caller: "atlas-names", model: "stub", resultEvent: { total_cost_usd: 0.25 } });
  assert.deepEqual([namingDue(), atlasCatchUpDue()], [false, false], "both budgets spent");
  await withoutTables(async () => {
    assert.equal(await nameClusters({ chat }), 0);
    assert.equal(lastStop(), "the day's naming budget is spent");
  });
  assert.equal(calls, 0);
});
