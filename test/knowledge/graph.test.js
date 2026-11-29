// The knowledge graph the Knowledge Net and the dashboard draw (api/knowledge.js): what its atlas layer
// keeps, and that it is built once and kept until the net changes — the VS Code view refreshes every
// 2 minutes and every rebuild blocked the server. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
  insertMemory, archiveMemoriesBulk, setMemoryEntities, bumpMemoryRecalls, setMemoryConfirmed, updateMemoryEvaluation,
  replaceAtlasGraph, replaceAtlasLinks,
} from "../../core/db.js";
import { invalidateAtlas } from "../../assistant/atlas/index.js";
import { knowledgeGraph as graphOf } from "../../api/knowledge.js";
import { buildGraph, graphReads, buildInWorker } from "../../assistant/knowledgeGraphBuild.js";
import db from "../../core/db.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Built here on the test's in-memory store (the worker reads the database file — one test below gives it one), and
// waited for: the server answers a stale graph with the last one while the next builds.
const build = async (mode) => buildGraph(graphReads(db), { atlas: mode });
const knowledgeGraph = (mode) => graphOf(mode, { build, fresh: true });

const vec = new Array(512).fill(0.01);
const fact = (content, entities) => Number(insertMemory({ content, embedding: vec, source: "session", entities }).lastInsertRowid);
const node = (key, cluster, activation) => ({ key, repo: "ai-service", kind: "unit", path: key.slice(13), name: key.slice(13), commits: 5, activation, cluster });
const edge = (a, b, together, weight) => ({ a, b, together, coact: 0, support: together, anatomy: together ? 0 : weight, weight });
// Two clusters (Host: A B C, Infra: D E) and a unit in none (U).
const A = "code:ai-service/A", B = "code:ai-service/B", C = "code:ai-service/C", D = "code:ai-service/D", E = "code:ai-service/E", U = "code:ai-service/U";
const atlasRun = async (edges) => {
  await replaceAtlasGraph({
    nodes: [node(A, 0, 30), node(B, 0, 20), node(C, 0, 10), node(D, 1, 25), node(E, 1, 15), node(U, null, 40)],
    edges,
    changed: [{ entity: "ticket:PROJ-1", node: A, weight: 2, commits: 2, lastAt: "2026-10-01" }, { entity: "ticket:PROJ-1", node: E, weight: 1, commits: 1, lastAt: "2026-10-02" }],
    members: [],
    clusters: [{ id: 0, size: 3, activation: 10, repos: { "ai-service": 3 }, topics: ["host"], facts: 0 }, { id: 1, size: 2, activation: 5, repos: { "ai-service": 2 }, topics: ["infra"], facts: 0 }],
    events: [], at: new Date().toISOString(),
  });
  invalidateAtlas();
};
await atlasRun([
  edge(A, B, 4, 0.5),   // changes together, in its cluster
  edge(A, C, 0, 0.01),  // too weak even inside a cluster
  edge(B, C, 0, 0.05),  // weak, in its cluster: only the full view draws it
  edge(A, D, 2, 0.9),   // across clusters: only the linked view draws it
  edge(D, E, 1, 0.3),
  edge(A, U, 3, 0.9),   // U is in no cluster: the full view leaves it out
]);
const f1 = fact("PROJ-1 broke the host in A", ["ticket:PROJ-1", "person:Jane Doe"]);
const f2 = fact("Jane Doe moved the infra to D", ["person:Jane Doe"]);
replaceAtlasLinks([{ fact: f1, node: A, how: "path" }, { fact: f2, node: D, how: "path" }]);

const edgesOf = (g) => g.edges.map((e) => `${[e.a, e.b].sort().join(" ")} ${e.rel ?? "facts"} ${e.w}`).sort();
const weight = (g, a, b) => g.edges.find((e) => (e.a === a && e.b === b) || (e.a === b && e.b === a))?.w ?? 0;

test("the atlas layer keeps the edges among the drawn units, by the view's weight and cluster rules", async () => {
  const facts = [`${A} person:Jane Doe facts 1`, `${A} ticket:PROJ-1 facts 1`, `${D} person:Jane Doe facts 1`, "person:Jane Doe ticket:PROJ-1 facts 1"];
  const full = await knowledgeGraph("full");
  assert.deepEqual(full.nodes.map((n) => n.key), ["person:Jane Doe", "ticket:PROJ-1", A, D, B, E, C]);
  assert.deepEqual(full.nodes.filter((n) => n.repo).map((n) => n.area), ["host", "infra", "host", "infra", "host"]);
  assert.deepEqual(edgesOf(full), [...facts, `${A} ${B} changes 0.5`, `${B} ${C} references 0.05`, `${D} ${E} changes 0.3`, `${E} ticket:PROJ-1 changed 1`].sort());
  const linked = await knowledgeGraph("linked");
  assert.deepEqual(linked.nodes.map((n) => n.key), ["person:Jane Doe", "ticket:PROJ-1", A, D]);
  assert.deepEqual(edgesOf(linked), [...facts, `${A} ${D} changes 0.9`].sort());
  assert.deepEqual(edgesOf(await knowledgeGraph("off")), ["person:Jane Doe ticket:PROJ-1 facts 1"]);
});

test("the graph is kept while nothing changes and built again after a fact, an archive, a retag or an atlas run", async () => {
  const g = await knowledgeGraph("full");
  assert.equal(await knowledgeGraph("full"), g);
  bumpMemoryRecalls([f1]); // a recall or a confirmation changes nothing the graph shows
  setMemoryConfirmed(f1);
  assert.equal(await knowledgeGraph("full"), g);

  const f3 = fact("PROJ-1 needs Jane Doe again", ["ticket:PROJ-1", "person:Jane Doe"]);
  const added = await knowledgeGraph("full");
  assert.notEqual(added, g);
  assert.equal(weight(added, "ticket:PROJ-1", "person:Jane Doe"), 2);
  assert.equal(await knowledgeGraph("full"), added);

  archiveMemoriesBulk([f3], "duplicate (hygiene)");
  assert.equal(weight(await knowledgeGraph("full"), "ticket:PROJ-1", "person:Jane Doe"), 1);

  setMemoryEntities(f2, ["ticket:PROJ-1"]);
  assert.equal(weight(await knowledgeGraph("full"), "ticket:PROJ-1", D), 1);

  const before = await knowledgeGraph("linked");
  await atlasRun([edge(A, B, 4, 0.5), edge(B, C, 0, 0.05), edge(A, D, 2, 0.4), edge(D, E, 1, 0.3)]);
  assert.equal(weight(await knowledgeGraph("linked"), A, D), 0.4);
  assert.notEqual(await knowledgeGraph("linked"), before);
});

test("a fact that runs out leaves the graph without a write", async () => {
  const soon = fact("PROJ-1 is blocked until tomorrow", ["ticket:PROJ-1", "person:Jane Doe"]);
  updateMemoryEvaluation({ id: soon, evaluationStatus: "current", validUntil: new Date(Date.now() + 400).toISOString() });
  assert.equal(weight(await knowledgeGraph("full"), "ticket:PROJ-1", "person:Jane Doe"), 2);
  await sleep(500);
  assert.equal(weight(await knowledgeGraph("full"), "ticket:PROJ-1", "person:Jane Doe"), 1);
});

test("a stale graph is answered with the last build while the next one builds; a failed build keeps the last", async () => {
  const last = await knowledgeGraph("off");
  fact("PROJ-1 and Jane Doe once more", ["ticket:PROJ-1", "person:Jane Doe"]);
  let release;
  const slow = (mode) => new Promise((r) => { release = () => r(buildGraph(graphReads(db), { atlas: mode })); });
  assert.equal(await graphOf("off", { build: slow }), last, "the last build, at once");
  assert.equal(await graphOf("off", { build: slow }), last, "one build at a time");
  release();
  await sleep(10);
  const next = await graphOf("off", { build: slow });
  assert.notEqual(next, last);
  assert.equal(weight(next, "ticket:PROJ-1", "person:Jane Doe"), weight(last, "ticket:PROJ-1", "person:Jane Doe") + 1);
  fact("PROJ-1 and Jane Doe, again", ["ticket:PROJ-1", "person:Jane Doe"]);
  assert.equal(await graphOf("off", { build: async () => { throw new Error("worker gone"); } }), next);
  await sleep(10);
  await assert.rejects(graphOf("never-built", { build: async () => { throw new Error("worker gone"); } }), /worker gone/);
});

test("the worker builds the same graph from the database file, on its own read-only connection", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-graph-")), "kepler.db");
  db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
  // The atlas's graph is a file of its own beside kepler.db (core/db/atlasGraph.js), named in kv_meta: the worker attaches
  // it as the server's connection does.
  const graph = db.prepare(`SELECT file FROM pragma_database_list WHERE name = 'atlas'`).pluck().get();
  fs.copyFileSync(graph, path.join(path.dirname(file), path.basename(graph)));
  for (const mode of ["off", "linked", "full"]) {
    const here = await build(mode), there = await buildInWorker(file, mode);
    assert.deepEqual(there.data, here.data, mode);
    assert.equal(there.expiresAt, here.expiresAt);
    assert.ok(there.ms >= 0);
  }
  await assert.rejects(buildInWorker(path.join(path.dirname(file), "none.db"), "off"), /unable to open|does not exist|SQLITE_CANTOPEN/i);
});
