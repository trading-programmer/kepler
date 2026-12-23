// core/db/atlas.js — the atlas: units, edges, clusters, links from facts to code, runs, edits.

import db from "./connection.js";
import "./schema.js";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { GRAPH_FILE_KEY, attachAtlasGraph, graphRows, writeAtlasGraphFile } from "./atlasGraph.js";
import { deleteMeta, getMeta, setMeta } from "./meta.js";
import { safeParse } from "./util.js";
import { knowledgeNetChanged } from "./knowledge.js";

// ---- Atlas -----------------------------------------------------------------------

const json = (s, fallback) => (s == null ? fallback : JSON.parse(s));

// ---- The graph's file (core/db/atlasGraph.js) ----
// Beside kepler.db; an in-memory database's (node --test) in a temporary folder of its own, gone with the process —
// never in data/.
const GRAPH_DIR = db.memory ? mkdtempSync(join(tmpdir(), "kepler-atlas-")) : dirname(db.name);
if (db.memory) process.once("exit", () => { db.exec("DETACH DATABASE atlas"); rmSync(GRAPH_DIR, { recursive: true, force: true }); });
const GRAPH_NAME = /^atlas-\d+-\d+\.db$/;
let generation = 0;
// The file a new graph goes to: never the live one's name.
export const nextAtlasGraphFile = () => join(GRAPH_DIR, `atlas-${Date.now()}-${generation++}.db`);

// None yet, or a restored backup's (a backup holds kepler.db alone): an empty graph, built at the next run.
if (!getMeta(GRAPH_FILE_KEY) || !existsSync(join(GRAPH_DIR, getMeta(GRAPH_FILE_KEY)))) {
  const file = nextAtlasGraphFile();
  writeAtlasGraphFile(file, graphRows({}));
  setMeta(GRAPH_FILE_KEY, basename(file));
  deleteMeta("atlas:builtFrom");
}
attachAtlasGraph(db, join(GRAPH_DIR, getMeta(GRAPH_FILE_KEY)));

// Puts a graph a run wrote (writeAtlasGraphFile, at nextAtlasGraphFile) in place of the live one, with the run's
// clusters, events and the links of the facts up to `linkedThrough` (a fact stored later keeps what linkFact gave it on
// the old graph; `manual` ones persist). Clusters keep their row (identity, name) and are marked dead when gone. The
// file is attached and the rest written in the same turn of the loop: a reader on this connection sees the old atlas or
// the new one, never part of it; a failing write puts the old file back. Then the files of older graphs go — one a
// reader still holds open (Windows deletes no open file: the knowledge MCP server's, mid-call) at a later swap.
// Returns its seconds.
export function swapAtlasGraph({ file, clusters, events, links = [], linkedThrough = 0, at }) {
  const t0 = Date.now();
  if (resolve(dirname(file)) !== resolve(GRAPH_DIR)) throw new Error(`an atlas graph lives in ${GRAPH_DIR}, not at ${file}`);
  const before = getMeta(GRAPH_FILE_KEY);
  knowledgeNetChanged();
  attachAtlasGraph(db, file);
  try {
    db.transaction(() => {
      setMeta(GRAPH_FILE_KEY, basename(file));
      db.prepare(`UPDATE atlas_clusters SET alive = 0`).run();
      const cl = db.prepare(`INSERT INTO atlas_clusters (id, alive, size, activation, repos, topics, facts, bornAt, updatedAt)
        VALUES (@id, 1, @size, @activation, @repos, @topics, @facts, @at, @at)
        ON CONFLICT(id) DO UPDATE SET alive = 1, size = excluded.size, activation = excluded.activation, repos = excluded.repos,
          topics = excluded.topics, facts = excluded.facts, updatedAt = excluded.updatedAt`);
      for (const c of clusters) cl.run({ id: c.id, size: c.size, activation: c.activation, repos: JSON.stringify(c.repos), topics: JSON.stringify(c.topics), facts: c.facts ?? 0, at });
      const ev = db.prepare(`INSERT INTO atlas_events (at, kind, fromIds, toIds) VALUES (?, ?, ?, ?)`);
      for (const e of events) ev.run(at, e.kind, JSON.stringify(e.from), JSON.stringify(e.to));
      db.prepare(`DELETE FROM atlas_links WHERE how != 'manual' AND fact <= ?`).run(linkedThrough);
      addAtlasLinks(links);
      recountAtlasClusterFacts();
    })();
  } catch (e) {
    attachAtlasGraph(db, join(GRAPH_DIR, before));
    throw e;
  }
  for (const name of readdirSync(GRAPH_DIR).filter((f) => GRAPH_NAME.test(f) && f !== basename(file))) {
    try { rmSync(join(GRAPH_DIR, name)); } catch (e) { if (e.code !== "EBUSY" && e.code !== "EPERM") throw e; }
  }
  return (Date.now() - t0) / 1000;
}

// A graph written and put in at once, on this thread: what a run does across its worker, for a test's own atlas.
export function replaceAtlasGraph(graph) {
  const file = nextAtlasGraphFile();
  writeAtlasGraphFile(file, graphRows(graph));
  return swapAtlasGraph({ ...graph, file });
}

export const readAtlasFiles = () => db.prepare(`SELECT repo, path, node FROM atlas_files`).all();

const parseNode = (n) => n && { ...n, subjects: json(n.subjects, []) };
export const readAtlasNodes = () => db.prepare(`SELECT * FROM atlas_nodes`).all().map(parseNode);
export const getAtlasNode = (key) => parseNode(db.prepare(`SELECT * FROM atlas_nodes WHERE key = ?`).get(key)) ?? null;
// Each clustered node's [key, cluster]: what naming compares with the members a cluster was named for.
export const readAtlasNodeClusters = () => db.prepare(`SELECT key, cluster FROM atlas_nodes WHERE cluster IS NOT NULL`).raw().all();
// Each cluster's commits this week, summed over its units (the Atlas page's list).
export const readAtlasClusterWeeks = () => new Map(db.prepare(`SELECT cluster, SUM(week) FROM atlas_nodes WHERE cluster IS NOT NULL GROUP BY cluster`).raw().all());
export const readAtlasNodesOfCluster = (id) => db.prepare(`SELECT * FROM atlas_nodes WHERE cluster = ? ORDER BY activation DESC`).all(id).map(parseNode);
// Facts per cluster, through the links of its nodes: the links once, grouped — not a cluster at a time, which reads
// every member through the cluster index.
export function recountAtlasClusterFacts() {
  const counts = db.prepare(`SELECT n.cluster AS id, COUNT(DISTINCT l.fact) AS facts FROM atlas_links l JOIN atlas_nodes n ON n.key = l.node
    WHERE n.cluster IS NOT NULL GROUP BY n.cluster`).all();
  db.prepare(`UPDATE atlas_clusters SET facts = 0 WHERE alive = 1`).run();
  const set = db.prepare(`UPDATE atlas_clusters SET facts = ? WHERE id = ? AND alive = 1`);
  for (const c of counts) set.run(c.facts, c.id);
}
// The edges as arrays of just the columns their reader uses: the edges are the bulk of the graph, and objects of all
// seven columns would double the time and memory of a read. The read model's: [a, b, together, support, anatomy].
export const readAtlasEdges = () => db.prepare(`SELECT a, b, together, support, anatomy FROM atlas_edges`).raw().all();
// Recall's: [a, b, weight] of the weighted ones, a page at a time, in key order: read whole, 211k of them held the event
// loop for 2 s and more.
export function* atlasEdgeWeightPages(size = 5000) {
  const page = db.prepare(`SELECT a, b, weight FROM atlas_edges WHERE (a, b) > (?, ?) AND weight > 0 ORDER BY a, b LIMIT ?`).raw();
  for (let last = ["", ""]; ;) {
    const rows = page.all(...last, size);
    if (rows.length) yield rows;
    if (rows.length < size) return;
    last = rows.at(-1).slice(0, 2);
  }
}
// The edges among the given keys at or above a weight. `+b`: seek by a, test b against the list —
// seeking every (a, b) pair of n keys is n² index probes.
export const readAtlasEdgesAmong = (keys, minWeight) => db.prepare(`SELECT * FROM atlas_edges
  WHERE a IN (SELECT value FROM json_each(@keys)) AND +b IN (SELECT value FROM json_each(@keys)) AND weight >= @minWeight`)
  .all({ keys: JSON.stringify([...keys]), minWeight });
export const readAtlasChanged = ({ entity, node } = {}) => (entity
  ? db.prepare(`SELECT * FROM atlas_changed WHERE entity = ? ORDER BY weight DESC`).all(entity)
  : node ? db.prepare(`SELECT * FROM atlas_changed WHERE node = ? ORDER BY weight DESC`).all(node)
    : db.prepare(`SELECT * FROM atlas_changed`).all());
// What tickets and people changed, as arrays of just what their reader uses (recall and the code signals read them
// whole). Recall's: [entity, node, weight].
export const readAtlasChangedWeights = () => db.prepare(`SELECT entity, node, weight FROM atlas_changed`).raw().all();
// The code signals': the people's rows only — by the primary key's range (';' follows ':').
export const readAtlasPeopleChanged = () => db.prepare(`SELECT entity, node, weight FROM atlas_changed
  WHERE entity >= 'person:' AND entity < 'person;'`).raw().all();
export const readAtlasMembers = (node) => db.prepare(`SELECT * FROM atlas_members WHERE node = ? ORDER BY share DESC`).all(node);

function parseCluster(r) {
  return r && { ...r, alive: !!r.alive, repos: json(r.repos, {}), topics: json(r.topics, []), namedMembers: json(r.namedMembers, null) };
}
export const readAtlasClusters = ({ alive = true } = {}) => db.prepare(`SELECT * FROM atlas_clusters ${alive ? "WHERE alive = 1" : ""} ORDER BY activation DESC`).all().map(parseCluster);
// Whether a live cluster has no name yet: the idle catch-up's question every 5 min (assistant/atlas/describe.js namingDue).
export const hasUnnamedAtlasCluster = () => !!db.prepare(`SELECT 1 FROM atlas_clusters WHERE alive = 1 AND name IS NULL LIMIT 1`).get();
export const getAtlasCluster = (id) => parseCluster(db.prepare(`SELECT * FROM atlas_clusters WHERE id = ?`).get(id));
export const maxAtlasClusterId = () => db.prepare(`SELECT COALESCE(MAX(id), -1) AS m FROM atlas_clusters`).get().m;
export function nameAtlasCluster(id, { name, summary, members }) {
  knowledgeNetChanged();
  db.prepare(`UPDATE atlas_clusters SET name = ?, summary = ?, namedAt = ?, namedMembers = ? WHERE id = ?`)
    .run(name, summary, new Date().toISOString(), JSON.stringify(members), id);
}
export const readAtlasEvents = ({ limit = 50 } = {}) => db.prepare(`SELECT * FROM atlas_events ORDER BY id DESC LIMIT ?`).all(limit)
  .map((e) => ({ ...e, from: json(e.fromIds, []), to: json(e.toIds, []) }));

// Links from facts to code nodes, rebuilt by every run; `manual` ones persist.
export function replaceAtlasLinks(links) {
  knowledgeNetChanged();
  db.transaction(() => {
    db.prepare(`DELETE FROM atlas_links WHERE how != 'manual'`).run();
    const ins = db.prepare(`INSERT OR IGNORE INTO atlas_links (fact, node, how) VALUES (?, ?, ?)`);
    for (const l of links) ins.run(l.fact, l.node, l.how);
  })();
}
export const addAtlasLinks = (links) => db.transaction(() => { knowledgeNetChanged(); const ins = db.prepare(`INSERT OR IGNORE INTO atlas_links (fact, node, how) VALUES (?, ?, ?)`); for (const l of links) ins.run(l.fact, l.node, l.how); })();
export const readAtlasLinks = ({ fact, node } = {}) => (fact != null
  ? db.prepare(`SELECT * FROM atlas_links WHERE fact = ?`).all(fact)
  : node ? db.prepare(`SELECT * FROM atlas_links WHERE node = ?`).all(node)
    : db.prepare(`SELECT * FROM atlas_links`).all());
// The status' count, without reading every link (the Knowledge station asks every minute while it is open).
export const countAtlasLinks = () => db.prepare(`SELECT COUNT(*) FROM atlas_links`).pluck().get();

// Facts linked to a code node, newest first (active, not expired).
export function readFactsOfNode(key, { limit = 20 } = {}) {
  return db.prepare(`SELECT m.id, m.content, m.created_at AS createdAt, m.source, l.how FROM atlas_links l JOIN memories m ON m.id = l.fact
    WHERE l.node = ? AND m.archived_at IS NULL AND (m.valid_until IS NULL OR m.valid_until > ?) ORDER BY m.created_at DESC LIMIT ?`)
    .all(key, new Date().toISOString(), limit);
}

// What the LLM wrote about a node (a code node, or a system outside the repos).
function parseDescription(r) {
  return r && { ...r, facts: json(r.factsJson, []), aliases: json(r.aliasesJson, []), names: json(r.namesJson, []) };
}
export const readAtlasDescriptions = () => db.prepare(`SELECT * FROM atlas_descriptions`).all().map(parseDescription);
export const getAtlasDescription = (key) => parseDescription(db.prepare(`SELECT * FROM atlas_descriptions WHERE key = ?`).get(key));
export function upsertAtlasDescription(d) {
  db.prepare(`INSERT INTO atlas_descriptions (key, name, kind, summary, factsJson, aliasesJson, namesJson, source, describedAt, basis)
    VALUES (@key, @name, @kind, @summary, @factsJson, @aliasesJson, @namesJson, @source, @describedAt, @basis)
    ON CONFLICT(key) DO UPDATE SET name = excluded.name, kind = excluded.kind, summary = excluded.summary, factsJson = excluded.factsJson,
      aliasesJson = excluded.aliasesJson, namesJson = excluded.namesJson, source = excluded.source, describedAt = excluded.describedAt, basis = excluded.basis`)
    .run({ kind: null, basis: null, ...d, factsJson: JSON.stringify(d.facts ?? []), aliasesJson: JSON.stringify(d.aliases ?? []), namesJson: JSON.stringify(d.names ?? []), describedAt: d.describedAt ?? new Date().toISOString() });
}

// Answers that left a unit undescribed, counted from 1 again when its commits (the basis) changed.
export const readAtlasDescribeFailures = () => db.prepare(`SELECT * FROM atlas_describe_failures`).all();
export const recordAtlasDescribeFailure = (key, basis) => db.prepare(`INSERT INTO atlas_describe_failures (key, failures, basis, failedAt) VALUES (?, 1, ?, ?)
  ON CONFLICT(key) DO UPDATE SET failures = CASE WHEN basis = excluded.basis THEN failures + 1 ELSE 1 END, basis = excluded.basis, failedAt = excluded.failedAt`)
  .run(key, basis, new Date().toISOString());

// Typed relations between nodes ("calls", "deploys"). Nothing writes them yet: the table stays empty.
export const readAtlasRelations = (key) => (key
  ? db.prepare(`SELECT * FROM atlas_relations WHERE a = ? OR b = ?`).all(key, key)
  : db.prepare(`SELECT * FROM atlas_relations`).all());

// The owner's edits: a name, aliases, a summary, hidden. They always win.
export const readAtlasEdits = () => db.prepare(`SELECT * FROM atlas_edits`).all().map((e) => ({ ...e, value: JSON.parse(e.value) }));
export function setAtlasEdit(key, field, value) {
  if (value == null) db.prepare(`DELETE FROM atlas_edits WHERE key = ? AND field = ?`).run(key, field);
  else db.prepare(`INSERT INTO atlas_edits (key, field, value, at) VALUES (?, ?, ?, ?) ON CONFLICT(key, field) DO UPDATE SET value = excluded.value, at = excluded.at`)
    .run(key, field, JSON.stringify(value), new Date().toISOString());
}

// "What else changes?" hints, scored once the work they were given for is done.
// A task's hint once (taskId, unique), also when its delivery is tried again.
export const insertAtlasHint = ({ context, query, predicted, taskId = null }) => db.prepare(`INSERT OR IGNORE INTO atlas_hints (at, context, queryJson, predictedJson, taskId) VALUES (?, ?, ?, ?, ?)`)
  .run(new Date().toISOString(), context, JSON.stringify(query), JSON.stringify(predicted), taskId).lastInsertRowid;
export const readOpenAtlasHints = () => db.prepare(`SELECT * FROM atlas_hints WHERE scoredAt IS NULL ORDER BY id`).all()
  .map((h) => ({ ...h, query: json(h.queryJson, []), predicted: json(h.predictedJson, []) }));
export const readScoredAtlasHints = ({ limit = 500 } = {}) => db.prepare(`SELECT * FROM atlas_hints WHERE scoredAt IS NOT NULL ORDER BY id DESC LIMIT ?`).all(limit)
  .map((h) => ({ ...h, query: json(h.queryJson, []), predicted: json(h.predictedJson, []), outcome: json(h.outcomeJson, null) }));
export const scoreAtlasHint = (id, outcome) => db.prepare(`UPDATE atlas_hints SET outcomeJson = ?, scoredAt = ? WHERE id = ?`).run(JSON.stringify(outcome), new Date().toISOString(), id);

export const startAtlasRun = () => db.prepare(`INSERT INTO atlas_runs (startedAt) VALUES (?)`).run(new Date().toISOString()).lastInsertRowid;
// The runs a restart cut off, ended as such at the next start (else they would stand open for good).
export const closeOrphanedAtlasRuns = () => db.prepare(`UPDATE atlas_runs SET finishedAt = ?, error = 'cut off by a restart' WHERE finishedAt IS NULL`)
  .run(new Date().toISOString()).changes;
export const finishAtlasRun = (id, { heads, stats, error }) => db.prepare(`UPDATE atlas_runs SET finishedAt = ?, headsJson = ?, statsJson = ?, error = ? WHERE id = ?`)
  .run(new Date().toISOString(), JSON.stringify(heads ?? null), JSON.stringify(stats ?? null), error ?? null, id);
export const lastAtlasRun = ({ ok = true } = {}) => {
  const r = db.prepare(`SELECT * FROM atlas_runs WHERE finishedAt IS NOT NULL ${ok ? "AND error IS NULL" : ""} ORDER BY id DESC LIMIT 1`).get();
  return r ? { ...r, heads: json(r.headsJson, null), stats: json(r.statsJson, null) } : null;
};
// How many of the units the describer has words for (the orbit's Knowledge station).
export const countAtlasDescribed = () => db.prepare(`SELECT COUNT(*) AS n FROM atlas_descriptions d JOIN atlas_nodes n ON n.key = d.key`).get().n;

// Active facts for spreading activation (assistant/activation.js): each with its
// entity tags plus the code the atlas links it to; no dossiers (they only
// restate their entity's facts), nothing expired.
export function readFactGraphRows() {
  const code = new Map();
  for (const l of db.prepare(`SELECT fact, node FROM atlas_links`).all()) { if (!code.has(l.fact)) code.set(l.fact, []); code.get(l.fact).push(l.node); }
  return db.prepare(`SELECT id, content, created_at, last_recalled_at, confirmed_at, entities FROM memories
    WHERE archived_at IS NULL AND (source IS NULL OR source != 'dossier') AND (valid_until IS NULL OR valid_until > ?)`).all(new Date().toISOString())
    .map((r) => ({ id: r.id, content: r.content, createdAt: r.created_at, lastRecalledAt: r.last_recalled_at, confirmedAt: r.confirmed_at,
      entities: [...(safeParse(r.entities) ?? []), ...(code.get(r.id) ?? [])] }))
    .filter((f) => f.entities.length);
}
// When the next of those facts runs out (valid_until): the rows above change then without a write.
export const nextFactExpiry = () => db.prepare(`SELECT MIN(valid_until) AS at FROM memories
  WHERE archived_at IS NULL AND (source IS NULL OR source != 'dossier') AND valid_until > ?`).get(new Date().toISOString()).at;
