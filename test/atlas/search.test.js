// What the atlas finds for a query: assistant/atlas/index.js searchAtlas (chat) and the knowledge MCP's units
// (mcp/knowledgeTools.mjs). core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import { replaceAtlasGraph, setAtlasEdit, upsertAtlasDescription } from "../../core/db.js";
import { invalidateAtlas, searchAtlas, nodeRecord, changesWithKeys, formatNode } from "../../assistant/atlas/index.js";
import { atlasData, atlasUnits, searchAtlas as searchUnits, lookupUnits, changesWith, unitText } from "../../mcp/knowledgeTools.mjs";

const node = (key, repo, path, activation) => ({ key, repo, kind: "file", path, name: path.split("/").pop(), commits: 10, lastChangedAt: "2026-10-14", activation });

test("a unit the atlas no longer has is no hit, an outside system is", async () => {
  await replaceAtlasGraph({
    nodes: [node("code:Harbor/api/Functions/TripsApi.cs", "Harbor", "api/Functions/TripsApi.cs", 20)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  // api/Functions was split into its files; its old description topped atlas_lookup.
  upsertAtlasDescription({ key: "code:Harbor/api/Functions", name: "Harbor API Functions", summary: "The API's functions.", source: "describer" });
  upsertAtlasDescription({ key: "service:Stripe", name: "Stripe", summary: "Payments for the API.", source: "analyst" });
  invalidateAtlas();
  assert.deepEqual(searchAtlas("Harbor API functions Stripe").sort(), ["code:Harbor/api/Functions/TripsApi.cs", "service:Stripe"]);
  const units = atlasUnits(db);
  assert.deepEqual([...units.keys()].sort(), ["code:Harbor/api/Functions/TripsApi.cs", "service:Stripe"]);
  assert.deepEqual(searchUnits(units, "Harbor API functions Stripe", "Harbor").map((u) => u.key).sort(), ["code:Harbor/api/Functions/TripsApi.cs", "service:Stripe"]);
});

test("what changed with a unit once is no 'usually changes with'; the predictions keep it", async () => {
  const A = "code:Harbor/api/Functions/TripsApi.cs", B = "code:Harbor/web/src/trips.ts", C = "code:Harbor/web/src/once.ts";
  const edge = (a, b, support) => ({ a, b, together: support, coact: 0, support, anatomy: 0, weight: 1 });
  await replaceAtlasGraph({
    files: { Harbor: [["api/Functions/TripsApi.cs", A], ["web/src/trips.ts", B], ["web/src/once.ts", C]] },
    nodes: [node(A, "Harbor", "api/Functions/TripsApi.cs", 20), node(B, "Harbor", "web/src/trips.ts", 10), node(C, "Harbor", "web/src/once.ts", 10)],
    edges: [edge(A, B, 4), edge(A, C, 1)], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  invalidateAtlas();
  // 28 % of the top five rested on one change, shown as up to 46 %.
  assert.deepEqual(nodeRecord(A).changesWith.map((x) => x.key), [B]);
  assert.deepEqual(changesWith(db, [A]).map((x) => x.key), [B]);
  assert.deepEqual(changesWithKeys([A]).map((x) => x.key).sort(), [B, C].sort());
});

test("a lookup leaves out the units scoring under half the best", async () => {
  await replaceAtlasGraph({
    nodes: [node("code:infra/AzAppConfigModule.groovy", "infra", "Pipelines/Jenkins/vars/AzAppConfigModule.groovy", 10)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  upsertAtlasDescription({ key: "service:App Config", name: "App Configuration", summary: "Where the AzAppConfigModule writes.", source: "analyst" });
  const units = atlasUnits(db);
  // A name hit (15) and a summary word (1): 2026-10-25, two such units made 6k of an 8k answer.
  assert.equal(searchUnits(units, "AzAppConfigModule", "infra").length, 2);
  assert.deepEqual(lookupUnits(units, "AzAppConfigModule", "infra", new Map()).map((u) => u.key), ["code:infra/AzAppConfigModule.groovy"]);
});

// Code deleted lately (the build keeps it half a year) counts half: a removed unit came first for "VIN processor
// consumer", ahead of the code that replaced it. Named on its own, it still comes.
test("a removed unit ranks below the live code a query also finds, and still comes when named alone", async () => {
  const live = "code:fleet-vin-processor/src/Consumers", gone = "code:fleet-vin-processor/libs/ConsumerDefinitions";
  await replaceAtlasGraph({
    files: { "fleet-vin-processor": [["src/Consumers/VinConsumer.cs", live]] },
    nodes: [node(live, "fleet-vin-processor", "src/Consumers", 5), node(gone, "fleet-vin-processor", "libs/ConsumerDefinitions", 50)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  upsertAtlasDescription({ key: gone, name: "VIN processor consumer definitions", summary: "The VIN processor's consumers.", source: "describer" });
  upsertAtlasDescription({ key: live, name: "VIN consumers", summary: "Consumes VIN processor events.", source: "describer" });
  invalidateAtlas();
  assert.deepEqual(searchAtlas("VIN processor consumer"), [live, gone]);
  const units = atlasUnits(db);
  assert.deepEqual(lookupUnits(units, "VIN processor consumer", "fleet-vin-processor", new Map()).map((u) => u.key), [live, gone]);
  assert.deepEqual(lookupUnits(units, "ConsumerDefinitions", null, new Map()).map((u) => u.key), [gone]);
});

// atlas_lookup read every unit, description and file again per call: 1.1–4.7 s a call.
test("the knowledge MCP keeps the atlas it read until a build, a description or an edit changes it", async () => {
  const A = "code:Harbor/api/Cache.cs";
  const graph = () => replaceAtlasGraph({ files: { Harbor: [["api/Cache.cs", A]] }, nodes: [node(A, "Harbor", "api/Cache.cs", 1)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
  await graph();
  const first = atlasData(db);
  assert.equal(atlasData(db), first);
  assert.ok(first.live.has(A));
  upsertAtlasDescription({ key: A, name: "Cache", summary: "Keeps things.", source: "describer", describedAt: "2099-01-01T00:00:00Z" });
  const described = atlasData(db);
  assert.notEqual(described, first);
  setAtlasEdit(A, "name", "The cache");
  assert.equal(atlasData(db).units.get(A).name, "The cache");
  const edited = atlasData(db);
  await graph();
  assert.notEqual(atlasData(db), edited);
  setAtlasEdit(A, "name", null);
});

// How far a unit's words can be trusted (693 busy units had none, 15 had 10 commits or more since theirs):
// on the line a lookup has anyway.
test("a lookup says how old a unit's description is and how many commits it had since, or that it has none", async () => {
  const A = "code:ai-service/src/Orion", B = "code:ai-service/src/Old", C = "code:ai-service/src/Edited", D = "code:ai-service/src/Reset";
  await replaceAtlasGraph({ files: { "ai-service": [["src/Orion/a.ts", A], ["src/Old/b.ts", B], ["src/Edited/c.ts", C], ["src/Reset/d.ts", D]] },
    nodes: [{ ...node(A, "ai-service", "src/Orion", 3), commits: 40 }, node(B, "ai-service", "src/Old", 2), node(C, "ai-service", "src/Edited", 1),
      { ...node(D, "ai-service", "src/Reset", 1), commits: 6, subjects: ["2026-10-28 Fix the reset", "2026-09-01 Add the reset"] }],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString() });
  upsertAtlasDescription({ key: A, name: "ORION", summary: "The dashboard.", source: "describer", basis: "26", describedAt: "2026-09-25T10:00:00Z" });
  setAtlasEdit(C, "summary", "Alex's words.");
  // Its basis set anew after a commit it had since (the 10-30 migration): the dated commit counts.
  upsertAtlasDescription({ key: D, name: "Reset", summary: "Resets.", source: "describer", basis: "6", describedAt: "2026-10-03T10:00:00Z" });
  invalidateAtlas();
  const units = atlasUnits(db);
  const line = (k) => unitText(db, units.get(k), units).split("\n").find((l) => /^\d+ commits/.test(l));
  assert.equal(line(A), "40 commits, last 2026-10-14; described 2026-09-25, 14 commits since");
  assert.equal(line(B), "10 commits, last 2026-10-14; no description");
  assert.equal(line(C), "10 commits, last 2026-10-14; summary by the owner");
  assert.equal(line(D), "6 commits, last 2026-10-14; described 2026-10-03, 1 commit since");
  assert.match(formatNode(nodeRecord(A)), /\n40 commits, last 2026-10-14; described 2026-09-25, 14 commits since\./);
  assert.match(formatNode(nodeRecord(B)), /; no description\./);
  setAtlasEdit(C, "summary", null);
});
