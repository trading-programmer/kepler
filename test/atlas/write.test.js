// How a run's graph gets in: written to a file of its own (core/db/atlasGraph.js), attached in place of the live one
// with the run's clusters and links (core/db/atlas.js swapAtlasGraph). Before 2026-11-25 the rows went into kepler.db
// on the main thread and the old tables were dropped there — 15.1 s, 8.2 s and 11.0 s the loop stood still on a build
// day. core/db.js is in memory under node --test; the graph's files lie in a folder of the test process's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import db from "../../core/db/connection.js";
import { ATLAS_GRAPH_TABLES, graphRows, writeAtlasGraphFile } from "../../core/db/atlasGraph.js";
import {
  addAtlasLinks, getMeta, insertMemory, nextAtlasGraphFile, readAtlasClusters, readAtlasEdges, readAtlasFiles, readAtlasLinks,
  readAtlasNodes, replaceAtlasGraph, swapAtlasGraph,
} from "../../core/db.js";
import { linkAll } from "../../assistant/atlas/links.js";

const fact = Number(insertMemory({ content: "The trips API lives in api/Functions.", embedding: new Array(512).fill(0.01), source: "session", entities: [] }).lastInsertRowid);

// Generation `gen` of the atlas: `units` units in cluster `gen`, four edges each, in no particular order (as a build's).
function graph(gen, units) {
  const key = (i) => `code:Harbor/g${gen}/u${i}`;
  const nodes = Array.from({ length: units }, (_, i) => ({ key: key(i), repo: "Harbor", kind: "file", path: `g${gen}/u${i}`, name: `u${i}`, activation: 1, commits: 1, cluster: gen }));
  const edges = [];
  for (let j = 1; j <= 4; j++) for (let i = units - 1; i >= 0; i--) edges.push({ a: key(i), b: key((i + j * 7) % units), together: 1, coact: 0, support: 1, anatomy: 0, weight: 1 });
  return {
    nodes, edges,
    changed: nodes.map((n, i) => ({ entity: `ticket:PROJ-${i % 50}`, node: n.key, weight: 1, commits: 1, lastAt: "2026-11-12" })),
    members: nodes.slice(0, 10).map((n) => ({ node: n.key, cluster: gen, share: 1 })),
    clusters: [{ id: gen, size: units, activation: units, repos: { Harbor: units }, topics: [`g${gen}`], facts: 0 }],
    events: [], at: new Date().toISOString(),
    files: { Harbor: nodes.map((n) => [`${n.path}.cs`, n.key]) },
    links: [{ fact, node: key(0), how: "path" }], linkedThrough: fact,
  };
}

// What a reader sees: the generations each table holds, and how many rows.
function look() {
  const gens = new Set([
    ...readAtlasNodes().map((n) => n.key), ...readAtlasEdges().map(([a]) => a), ...readAtlasFiles().map((f) => f.node),
    ...readAtlasLinks().map((l) => l.node), ...readAtlasClusters().map((c) => `code:Harbor/g${c.id}/`),
  ].map((k) => k.split("/")[1]));
  return `${[...gens].sort().join("+")} ${readAtlasNodes().length}/${readAtlasEdges().length}/${readAtlasFiles().length}/${readAtlasLinks().length}`;
}
const graphFiles = () => readdirSync(dirname(nextAtlasGraphFile())).filter((f) => /^atlas-.*\.db$/.test(f));

test("a graph written to its file is not seen until the swap puts it in, links and clusters with it", () => {
  replaceAtlasGraph(graph(1, 200));
  const old = look();
  assert.equal(old, "g1 200/800/200/1");
  const next = graph(2, 3000), file = nextAtlasGraphFile();
  writeAtlasGraphFile(file, graphRows(next));
  assert.equal(look(), old, "written, not yet in");
  swapAtlasGraph({ ...next, file });
  assert.equal(look(), "g2 3000/12000/3000/1");
  assert.equal(getMeta("atlas:graphFile"), file.split(/[\\/]/).pop());
});

// A statement prepared before a swap (better-sqlite3 keeps them; a module may hold one) reads the new graph after it:
// SQLite prepares it again when the schema it was made against is gone.
test("a statement prepared before the swap reads the new graph after it", () => {
  replaceAtlasGraph(graph(3, 40));
  const count = db.prepare("SELECT COUNT(*) FROM atlas_edges").pluck();
  const linked = db.prepare("SELECT COUNT(*) FROM atlas_links l JOIN atlas_nodes n ON n.key = l.node").pluck();
  assert.deepEqual([count.get(), linked.get()], [160, 1]);
  replaceAtlasGraph(graph(4, 70));
  assert.deepEqual([count.get(), linked.get()], [280, 1]);
});

test("the graph's tables carry their indexes, and older graphs' files go at the swap", () => {
  replaceAtlasGraph(graph(5, 40));
  replaceAtlasGraph(graph(6, 40));
  const plan = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join("; ");
  assert.match(plan("SELECT * FROM atlas_edges WHERE b = 'x'"), /USING (COVERING )?INDEX atlas_edges_b/);
  assert.match(plan("SELECT * FROM atlas_changed WHERE entity = 'x' AND node = 'y'"), /USING PRIMARY KEY/);
  // The planner scans a table this small whatever its indexes: they are there.
  assert.deepEqual(db.prepare("SELECT name FROM atlas.sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").pluck().all(),
    ["atlas_changed_node", "atlas_edges_b", "atlas_members_cluster", "atlas_nodes_cluster"]);
  assert.deepEqual(graphFiles(), [getMeta("atlas:graphFile")]);
  assert.deepEqual(db.prepare("SELECT name FROM main.sqlite_master WHERE name GLOB 'atlas_*' AND name IN (SELECT value FROM json_each(?))").pluck().all(JSON.stringify(Object.keys(ATLAS_GRAPH_TABLES))), [],
    "no graph table in kepler.db: it would hide the file's");
});

// Windows deletes no file a reader has open (the knowledge MCP server's, mid-call): it goes at a later swap.
test("an older graph a reader holds open stays until a later swap", () => {
  replaceAtlasGraph(graph(7, 20));
  const held = getMeta("atlas:graphFile");
  const reader = new Database(join(dirname(nextAtlasGraphFile()), held), { readonly: true });
  reader.prepare("SELECT COUNT(*) FROM atlas_nodes").get();
  replaceAtlasGraph(graph(8, 20));
  if (process.platform === "win32") assert.ok(graphFiles().includes(held), "kept while open");
  reader.close();
  replaceAtlasGraph(graph(9, 20));
  assert.deepEqual(graphFiles(), [getMeta("atlas:graphFile")]);
  assert.equal(look(), "g9 20/80/20/1");
});

test("a swap whose write fails leaves the old atlas in", () => {
  replaceAtlasGraph(graph(10, 30));
  const before = [look(), getMeta("atlas:graphFile")];
  const next = graph(11, 30), file = nextAtlasGraphFile();
  writeAtlasGraphFile(file, graphRows(next));
  assert.throws(() => swapAtlasGraph({ ...next, file, clusters: [{ ...next.clusters[0], size: null }] }), /NOT NULL/);
  assert.deepEqual([look(), getMeta("atlas:graphFile")], before);
});

// A fact stored while a run builds got the old graph's links (linkFact); the run's links are not of it.
test("the links of a fact stored after the run read the facts stay", () => {
  const later = Number(insertMemory({ content: "The fleet page lives in web.", embedding: new Array(512).fill(0.01), source: "session", entities: [] }).lastInsertRowid);
  addAtlasLinks([{ fact: later, node: "code:Harbor/g5/u1", how: "name" }]);
  replaceAtlasGraph(graph(12, 40));
  assert.deepEqual(readAtlasLinks({ fact: later }).map((l) => l.node), ["code:Harbor/g5/u1"]);
  assert.deepEqual(readAtlasLinks({ fact }).map((l) => l.node), ["code:Harbor/g12/u0"]);
});

// A relink after Alex's edit runs on the main thread: 100 facts a turn held the loop 3–4 s once the units had doubled.
test("linking every fact gives the loop its turn every few dozen milliseconds", async () => {
  const { nodes, files } = graph(13, 400);
  const facts = Array.from({ length: 6000 }, (_, i) => ({ id: 10_000 + i, content: `Changed g13/u${i % 400}.cs again, next to u${(i * 7) % 400} and the trips API. ${"Some more words. ".repeat(20)}`, entities: [], source: "session" }));
  let turns = 0, linking = true;
  const tick = () => { if (!linking) return; turns++; setImmediate(tick); };
  setImmediate(tick);
  const t0 = Date.now();
  const links = await linkAll({ repos: ["Harbor"], root: "C:/Git", facts, nodes, descriptions: [], edits: [],
    files: Object.entries(files).flatMap(([repo, rows]) => rows.map(([path, node]) => ({ repo, path, node }))) });
  linking = false;
  assert.equal(links.length, 6000);
  // A turn every 50 ms of linking; every 250 ms at the least, however busy the machine running the tests.
  const ms = Date.now() - t0;
  assert.ok(turns >= Math.floor(ms / 250), `the loop turned ${turns} times in ${ms} ms of linking`);
});

// A fresh database gets an empty graph file beside it. A backup holds kepler.db alone: a graph file it names but that is
// gone is an empty atlas, built at the next run. A process of its own on a database file of its own: under node --test
// core/db.js opens a database in memory.
test("a fresh database starts with an empty graph file; one whose graph file is gone starts empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-start-"));
  try {
    const file = join(dir, "data", "kepler.db");
    mkdirSync(join(dir, "data"));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const start = () => JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
      const { getMeta, readAtlasNodes } = await import(${JSON.stringify(new URL("../../core/db.js", import.meta.url).href)});
      console.log(JSON.stringify({ graph: getMeta("atlas:graphFile"), builtFrom: getMeta("atlas:builtFrom"), nodes: readAtlasNodes().length }));
      process.exit(0);`], { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").pop());
    const first = start();
    assert.deepEqual([first.builtFrom, first.nodes], [null, 0]);
    assert.ok(existsSync(join(dir, "data", first.graph)));
    const again = new Database(file);
    again.prepare("UPDATE kv_meta SET value = 'heads' WHERE key = 'atlas:graphFile'").run();
    again.prepare("INSERT INTO kv_meta VALUES ('atlas:builtFrom', 'heads', '2026-11-25')").run();
    again.close();
    const restored = start();
    assert.deepEqual([restored.builtFrom, restored.nodes], [null, 0]);
    assert.notEqual(restored.graph, "heads");
    assert.ok(existsSync(join(dir, "data", restored.graph)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

