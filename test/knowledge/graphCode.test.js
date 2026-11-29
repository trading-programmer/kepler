// A merge's fact carries its code units as code: tags, which the entity registry keeps like any
// tag: the knowledge graph (api/knowledge.js) draws such a unit once, from the atlas. core/db.js is in memory under
// node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertMemory, replaceAtlasGraph, replaceAtlasLinks } from "../../core/db.js";
import { invalidateAtlas } from "../../assistant/atlas/index.js";
import db from "../../core/db.js";
import { knowledgeGraph as graphOf } from "../../api/knowledge.js";
import { buildGraph, graphReads } from "../../assistant/knowledgeGraphBuild.js";

const knowledgeGraph = (mode) => graphOf(mode, { build: async (m) => buildGraph(graphReads(db), { atlas: m }), fresh: true });

const A = "code:Harbor/web/src/pages/app/trips", GONE = "code:Harbor/web/e2e";

test("a code: tag is no entity node next to its unit", async () => {
  await replaceAtlasGraph({
    nodes: [{ key: A, repo: "Harbor", kind: "folder", path: "web/src/pages/app/trips", name: "trips", commits: 5, activation: 10, cluster: 0 }],
    edges: [], changed: [], members: [],
    clusters: [{ id: 0, size: 1, activation: 10, repos: { Harbor: 1 }, topics: ["trips"], facts: 0 }], events: [], at: new Date().toISOString(),
  });
  invalidateAtlas();
  const id = Number(insertMemory({ content: "Harbor: \"Trips\" is in the product since 2026-10-14.", embedding: new Array(512).fill(0.01), source: "delegation", entities: ["repo:Harbor", A, GONE] }).lastInsertRowid);
  replaceAtlasLinks([{ fact: id, node: A, how: "tag" }]);
  for (const mode of ["linked", "full"]) assert.deepEqual((await knowledgeGraph(mode)).nodes.map((n) => n.key).sort(), [A, "repo:Harbor"], mode);
  assert.deepEqual((await knowledgeGraph("off")).nodes.map((n) => n.key), ["repo:Harbor"]);
});
