// The describer's and the naming's day budgets (assistant/atlas/describe.js): a call goes out only while one like the last
// still fits in its own.
// A file of its own: the calls' costs stay in this process's store. core/db.js is in memory under node --test.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { getAtlasCluster, nameAtlasCluster, replaceAtlasGraph } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { recordUsage } from "../../core/usage.js";
import db from "../../core/db/connection.js";
import { describeUnits, lastStop, nameClusters, namingDue, spentToday } from "../../assistant/atlas/describe.js";
// The atlas is on with a repo picked; its entries are read when assistant/atlas/index.js loads.
const before = { ...getConfig().atlas, repos: ["ai-service"] };
getConfig().atlas = { ...before, dailyBudgetUsd: 2 };
const { atlasCatchUpDue, describeAtlas } = await import("../../assistant/atlas/index.js");
after(() => { getConfig().atlas = before; });

test("the next batch goes out only if it fits in what is left of the day's budget", async () => {
  const nodes = Array.from({ length: 24 }, (_, i) => ({ key: `code:ai-service/src/U${i}`, repo: "ai-service", kind: "folder", path: `src/U${i}`, name: `U${i}`, commits: 10, activation: 24 - i }));
  await replaceAtlasGraph({ files: { "ai-service": nodes.map((n) => [`${n.path}/index.ts`, n.key]) }, nodes, edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
  let calls = 0;
  const chat = async ({ caller, question }) => {
    calls++;
    recordUsage({ caller, model: "stub", resultEvent: { total_cost_usd: 0.7 } });
    return { text: JSON.stringify([...question.matchAll(/^### (u\d+):/gm)].map((m) => ({ id: m[1], name: "Unit", summary: "Does a thing." }))) };
  };
  await describeUnits({ chat });
  // $0.70 a batch: after two, a third would end at $2.10.
  assert.equal(calls, 2);
  assert.ok(spentToday() <= 2, `spent ${spentToday()}`);
});

// A budget of 0 means no describer calls on purpose: the run line must not say "the day's budget is spent", as if
// something had spent it.
test("a budget of 0 is the describer switched off, and its stop says so", async () => {
  getConfig().atlas = { ...before, dailyBudgetUsd: 0, nameBudgetUsd: 0 };
  try {
    const nodes = [{ key: "code:ai-service/src/Off", repo: "ai-service", kind: "folder", path: "src/Off", name: "Off", commits: 10, activation: 1 }];
    await replaceAtlasGraph({ files: { "ai-service": [["src/Off/index.ts", nodes[0].key]] }, nodes, edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
    let calls = 0;
    // Off, it reads nothing: the catch-up read every description, cluster, file and node ~30 times a night.
    const away = ["atlas_nodes", "atlas_files", "atlas_descriptions", "atlas_clusters", "atlas_describe_failures"];
    for (const t of away) db.exec(`ALTER TABLE ${t} RENAME TO ${t}_away`);
    try {
      assert.equal(await nameClusters({ chat: async () => { calls++; return { text: "[]" }; } }), 0);
      assert.equal(lastStop(), "naming is off (atlas.nameBudgetUsd is 0)");
      await describeUnits({ chat: async () => { calls++; return { text: "[]" }; } });
      assert.deepEqual(await describeAtlas(), { named: 0, described: 0 });
    } finally {
      for (const t of away) db.exec(`ALTER TABLE ${t}_away RENAME TO ${t}`);
    }
    assert.equal(calls, 0);
    assert.equal(lastStop(), "the describer is off (atlas.dailyBudgetUsd is 0)");
  } finally {
    getConfig().atlas = { ...before, dailyBudgetUsd: 2 };
  }
});

// Naming has a budget of its own, so clusters get names while the describer is off. Unnamed clusters go first; a call
// names up to 10.
test("clusters are named on their own budget while the describer is off, the unnamed first", async () => {
  getConfig().atlas = { ...before, dailyBudgetUsd: 0 }; // the naming budget as by default: $0.25 a day
  try {
    const cluster = (id) => [`code:ai-service/c${id}/a`, `code:ai-service/c${id}/b`];
    const nodes = [], clusters = [];
    for (let id = 1; id <= 27; id++) {
      for (const key of cluster(id)) nodes.push({ key, repo: "ai-service", kind: "folder", path: key.slice(13), name: key.slice(13), commits: 5, activation: 30 - id, cluster: id });
      clusters.push({ id, size: 2, activation: 60 - 2 * id, repos: { "ai-service": 2 }, topics: [`c${id}`], facts: 0 });
    }
    await replaceAtlasGraph({ nodes, edges: [], changed: [], members: [], clusters, events: [], at: new Date().toISOString() });
    nameAtlasCluster(1, { name: "Moved", summary: "", members: ["code:ai-service/elsewhere/x"] }); // its members moved since
    nameAtlasCluster(2, { name: "Kept", summary: "", members: cluster(2) });
    assert.equal(atlasCatchUpDue(), true);
    const asked = [];
    const chat = async ({ caller, question }) => {
      asked.push([...question.matchAll(/^### Cluster (\d+)$/gm)].map((m) => Number(m[1])));
      recordUsage({ caller, model: "stub", resultEvent: { total_cost_usd: 0.085 } });
      return { text: JSON.stringify(asked.at(-1).map((id) => ({ id, name: `Cluster ${id}`, summary: "Does a thing." }))) };
    };
    assert.equal(await nameClusters({ chat }), 20);
    // Two calls fit in $0.25; a third would end at $0.255. The moved cluster waits behind the 25 unnamed ones.
    assert.deepEqual(asked, [[3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [13, 14, 15, 16, 17, 18, 19, 20, 21, 22]]);
    assert.equal(lastStop(), "the day's naming budget is spent");
    assert.equal(getAtlasCluster(1).name, "Moved");
    assert.equal(namingDue(), false);
    assert.equal(atlasCatchUpDue(), false);
    // The rest the next day's budget would name, the moved cluster along with them; one moved alone waits for a build.
    getConfig().atlas = { ...before, dailyBudgetUsd: 0, nameBudgetUsd: 1 };
    assert.equal(namingDue(), true);
    assert.equal(await nameClusters({ chat }), 6);
    assert.equal(getAtlasCluster(1).name, "Cluster 1");
    nameAtlasCluster(3, { name: "Cluster 3", summary: "", members: ["code:ai-service/elsewhere/y"] });
    assert.equal(namingDue(), false, "no cluster without a name");
    assert.equal(await nameClusters({ chat }), 1);
    let described = 0;
    await describeUnits({ chat: async () => { described++; return { text: "[]" }; } });
    assert.equal(described, 0);
  } finally {
    getConfig().atlas = { ...before, dailyBudgetUsd: 2 };
  }
});
