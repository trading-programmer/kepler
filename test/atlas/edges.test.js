// The atlas's edges as each reader needs them: the read model the five columns of all of them, recall the three of the
// weighted ones, both as arrays — all 91k as objects of all seven columns were 150–210 ms and 62–67 MB a read
// — and a cluster's page its members' weighted edges. The same for what tickets and people changed: recall
// its three columns, the code signals only the people's. core/db.js is in memory under node --test.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  insertMemory, readAtlasEdges, atlasEdgeWeightPages, replaceAtlasGraph, readAtlasChangedWeights, readAtlasPeopleChanged,
  addAtlasLinks, readAtlasLinks, countAtlasLinks,
} from "../../core/db.js";
import { invalidateAtlas, atlasStatus } from "../../assistant/atlas/index.js";
import { graphReady, relatedFacts } from "../../assistant/activation.js";
import createAtlasRouter from "../../api/atlas.js";

const A = "code:Harbor/api/Trips.cs", B = "code:Harbor/web/trips.ts", C = "code:Harbor/web/fleet.ts", D = "code:Harbor/infra/main.tf";
const node = (key, cluster) => ({ key, repo: "Harbor", kind: "file", path: key.slice(11), name: key.split("/").pop(), commits: 5, activation: 10, cluster });
const cluster = (id, size) => ({ id, size, activation: 10 * size, repos: { Harbor: size }, topics: ["trips"], facts: 0 });

await replaceAtlasGraph({
  nodes: [node(A, 1), node(B, 1), node(C, 1), node(D, 2)],
  edges: [
    { a: A, b: B, together: 4, coact: 1, support: 4, anatomy: 0, weight: 0.8 },   // changes together
    { a: A, b: C, together: 1, coact: 0, support: 1, anatomy: 0, weight: 0 },     // once: no weight
    { a: B, b: D, together: 0, coact: 0, support: 0, anatomy: 0.5, weight: 0.3 }, // wired, across clusters
  ],
  changed: [
    { entity: "person:Ada Lovelace", node: D, weight: 2, commits: 2, lastAt: "2026-11-10" },
    { entity: "ticket:BOS-1", node: D, weight: 1, commits: 1, lastAt: "2026-11-09" },
  ],
  members: [], events: [], clusters: [cluster(1, 3), cluster(2, 1)], at: new Date().toISOString(),
});
invalidateAtlas();

const app = express();
app.use("/api", createAtlasRouter());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());

test("the read model reads all edges' five columns, recall the weighted edges' three, as arrays", () => {
  assert.deepEqual(readAtlasEdges(), [[A, C, 1, 1, 0], [A, B, 4, 4, 0], [B, D, 0, 0, 0.5]]); // in key order, as written
  assert.deepEqual([...atlasEdgeWeightPages()], [[[A, B, 0.8], [B, D, 0.3]]]);
  assert.deepEqual([...atlasEdgeWeightPages(1)], [[[A, B, 0.8]], [[B, D, 0.3]]], "page by page, none twice");
});

test("a cluster's page draws the weighted edges among its members", async () => {
  const r = await (await fetch(`http://127.0.0.1:${server.address().port}/api/knowledge/atlas/cluster/1`)).json();
  assert.deepEqual(r.edges, [{ from: A, to: B, w: 0.8, rel: "changes" }]);
});

test("recall reaches a fact through a weighted edge, not through one without weight", () => {
  const embedding = new Array(512).fill(0.01);
  const viaB = Number(insertMemory({ content: "The trips page pages by 50.", embedding, source: "chat", entities: [B] }).lastInsertRowid);
  insertMemory({ content: "The fleet page shows no trips.", embedding, source: "chat", entities: [C] });
  assert.deepEqual(relatedFacts({ seeds: [A], mode: "associated" }).map((f) => f.id), [viaB]);
});

test("built in slices for a recall, the graph has what was noted since", async () => {
  const id = Number(insertMemory({ content: "The trips page sorts by date.", embedding: new Array(512).fill(0.01), source: "chat", entities: [B] }).lastInsertRowid);
  await graphReady();
  assert.ok(relatedFacts({ seeds: [A], mode: "associated" }).some((f) => f.id === id));
});

test("recall reads what was changed as three columns, the code signals only the people's rows; the status counts the links", () => {
  assert.deepEqual(readAtlasChangedWeights(), [["person:Ada Lovelace", D, 2], ["ticket:BOS-1", D, 1]]);
  assert.deepEqual(readAtlasPeopleChanged(), [["person:Ada Lovelace", D, 2]]);
  const fact = Number(insertMemory({ content: "main.tf holds the trips' storage.", embedding: new Array(512).fill(0.01), source: "chat", entities: [D] }).lastInsertRowid);
  addAtlasLinks([{ fact, node: D, how: "path" }]);
  assert.equal(countAtlasLinks(), 1);
  assert.equal(countAtlasLinks(), readAtlasLinks().length);
  assert.equal(atlasStatus().links, 1);
});

// The Atlas page loaded every unit with the map: 3.9 MB each time it opened, 3.3 MB of it units.
test("the Atlas page gets the map without its units, each cluster with its week; a search brings the units it names", async () => {
  replaceAtlasGraph({ nodes: [{ ...node(A, 1), week: 2 }, { ...node(B, 1), week: 3 }, node(C, 1), { ...node(D, 2), week: 1 }],
    edges: [], changed: [], members: [], events: [], clusters: [cluster(1, 3), cluster(2, 1)], at: new Date().toISOString() });
  invalidateAtlas();
  const get = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}/api${p}`)).json();
  const map = await get("/knowledge/atlas");
  assert.equal(map.nodes, undefined);
  assert.deepEqual(map.clusters.map((c) => [c.id, c.week]).sort(), [[1, 5], [2, 1]]);
  assert.equal(map.status.nodes, 4);
  assert.deepEqual((await get("/knowledge/atlas/units?q=Trips")).units.map((u) => [u.key, u.cluster, u.week]), [[A, 1, 2], [B, 1, 3]]);
  assert.deepEqual((await get("/knowledge/atlas/units?q=")).units, []);
});
