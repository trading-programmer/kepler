// assistant/knowledgeGraphBuild.js — the knowledge graph (api/knowledge.js: the Knowledge Net's and the VS Code view's) as it
// is built: the net's entities and, as a layer on top, the atlas' units. Built in a worker thread on its own read-only
// connection: a cold build on a machine under memory pressure can take many seconds of page faults, and the VS Code
// view asks for the full one with a 30 s timeout. The worker does its reads and its sums; the event loop never waits on
// them.
//
// Standalone on purpose, like mcp/knowledgeTools.mjs: core/db.js would run every schema migration again on a second,
// writable connection inside the worker. So its reads are its own SQL, the same rows core/db/atlas.js and
// core/db/knowledge.js read for the graph, over whatever handle it is given — the worker's, or a test's in-memory store.

import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import Database from "better-sqlite3";
import { attachLiveAtlasGraph } from "../core/db/atlasGraph.js";

const json = (s, fallback) => (s == null ? fallback : JSON.parse(s));
// A fact's tags as core/db's safeParse reads them: a row the distillers wrote broken is no tags, not a failed graph.
const tagsOf = (s) => { try { return JSON.parse(s) ?? []; } catch { return []; } };

// What the graph reads, over a better-sqlite3 handle.
export function graphReads(db) {
  const now = new Date().toISOString();
  return {
    // readEntities({ kind: null, limit: 2000 })
    entities: () => db.prepare(`SELECT * FROM entities ORDER BY lastSeenAt DESC LIMIT 2000`).all(),
    atlasNodes: () => db.prepare(`SELECT key, repo, cluster, activation FROM atlas_nodes`).all(),
    clusters: () => db.prepare(`SELECT id, name, topics FROM atlas_clusters WHERE alive = 1 ORDER BY activation DESC`).all()
      .map((c) => ({ ...c, topics: json(c.topics, []) })),
    linkedNodes: () => db.prepare(`SELECT node FROM atlas_links`).pluck().all(),
    // readFactGraphRows' tags: the live facts' entities plus the code the atlas links them to, no dossiers, nothing expired.
    factTags: () => {
      const code = new Map();
      for (const l of db.prepare(`SELECT fact, node FROM atlas_links`).all()) { if (!code.has(l.fact)) code.set(l.fact, []); code.get(l.fact).push(l.node); }
      return db.prepare(`SELECT id, entities FROM memories
        WHERE archived_at IS NULL AND (source IS NULL OR source != 'dossier') AND (valid_until IS NULL OR valid_until > ?)`).all(now)
        .map((r) => [...(r.entities ? tagsOf(r.entities) : []), ...(code.get(r.id) ?? [])])
        .filter((tags) => tags.length);
    },
    // readAtlasEdgesAmong: seek by a, test b against the list.
    edgesAmong: (keys, minWeight) => db.prepare(`SELECT a, b, together, weight FROM atlas_edges
      WHERE a IN (SELECT value FROM json_each(@keys)) AND +b IN (SELECT value FROM json_each(@keys)) AND weight >= @minWeight`)
      .all({ keys: JSON.stringify([...keys]), minWeight }),
    changed: (minWeight) => db.prepare(`SELECT entity, node, weight FROM atlas_changed WHERE weight >= ?`).all(minWeight),
    // assistant/atlas displayOf's name: the owner's, else the describer's, else the build's.
    names: () => {
      const names = new Map(db.prepare(`SELECT key, name FROM atlas_nodes WHERE name IS NOT NULL`).all().map((n) => [n.key, n.name]));
      for (const d of db.prepare(`SELECT key, name FROM atlas_descriptions WHERE name IS NOT NULL`).all()) names.set(d.key, d.name);
      for (const e of db.prepare(`SELECT key, value FROM atlas_edits WHERE field = 'name'`).all()) if (json(e.value, null) != null) names.set(e.key, json(e.value));
      return names;
    },
    // When the next of the graph's facts runs out: the rows change then without a write (core/db/atlas.js nextFactExpiry).
    nextExpiry: () => db.prepare(`SELECT MIN(valid_until) AS at FROM memories
      WHERE archived_at IS NULL AND (source IS NULL OR source != 'dossier') AND valid_until > ?`).get(now).at,
  };
}

const pairKey = (a, b) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

// The net's entities and, as a layer on top, the atlas' units: in the default
// view the ones facts are about, in the full view every unit of a cluster.
// A unit carries its repo and, as `area`, the name of its cluster, so views
// group them by cluster; its edges say how units belong together (`rel`:
// changes — changed together, references — wired, changed — a ticket or
// person changed it). → { data: { nodes, edges }, expiresAt }
export function buildGraph(read, { maxNodes = 130, maxUnits = 30, maxClusters = 12, maxPerCluster = 40, maxChanged = 3, minEdgeWeight = 1, atlas = "linked" } = {}) {
  // A fact's code: tags are registered like any tag; their units come from the atlas, once.
  const entities = read.entities().filter(e => e.kind !== "code");
  const byKey = new Map(entities.map(e => [e.key, e]));
  const units = atlas === "off" ? new Map() : new Map(read.atlasNodes().map(n => [n.key, n]));
  const clusters = read.clusters();
  const clusterName = new Map(clusters.map(c => [c.id, c.name ?? c.topics.join(" / ")]));
  const names = units.size ? read.names() : new Map();
  const factsOf = new Map();
  for (const node of read.linkedNodes()) factsOf.set(node, (factsOf.get(node) ?? 0) + 1);
  // Co-occurrence: every pair of entities (or units) on the same fact = one edge hit.
  const pair = new Map();
  const degree = new Map();
  for (const tags of read.factTags()) {
    const keys = [...new Set(tags)].filter(k => byKey.has(k) || units.has(k));
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        const k = pairKey(keys[i], keys[j]);
        pair.set(k, (pair.get(k) ?? 0) + 1);
        degree.set(keys[i], (degree.get(keys[i]) ?? 0) + 1);
        degree.set(keys[j], (degree.get(keys[j]) ?? 0) + 1);
      }
    }
  }
  // Keep the strongest entities: connected first (by degree+facts), topics
  // only when they earned it — otherwise 240 one-fact topics drown the picture.
  const ranked = entities
    .map(e => ({ ...e, score: (degree.get(e.key) ?? 0) * 2 + e.factCount }))
    .filter(e => e.factCount > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, maxNodes);
  const unitNode = (n) => ({ key: n.key, kind: "code", name: names.get(n.key) ?? n.key.replace(/^[a-z]+:/, ""), factCount: factsOf.get(n.key) ?? 0, repo: n.repo, area: n.cluster != null ? clusterName.get(n.cluster) : null, cluster: n.cluster });
  // The full view draws the busiest clusters by their busiest units: all 2.7k
  // units would bury the canvas, and every cluster gets a sector of its own.
  const shown = new Set(clusters.slice(0, maxClusters).map(c => c.id));
  const perCluster = new Map();
  const layer = atlas === "full"
    ? [...units.values()].filter(n => shown.has(n.cluster)).sort((a, b) => b.activation - a.activation)
      .filter(n => { const k = perCluster.get(n.cluster) ?? 0; perCluster.set(n.cluster, k + 1); return k < maxPerCluster; }).map(unitNode)
    : atlas === "linked" ? [...units.values()].filter(n => factsOf.has(n.key)).sort((a, b) => (factsOf.get(b.key) - factsOf.get(a.key)) || (b.activation - a.activation)).slice(0, maxUnits).map(unitNode) : [];
  const scored = [...ranked, ...layer];
  const keep = new Set(scored.map(e => e.key));
  const edges = [];
  for (const [k, w] of pair) {
    if (w < minEdgeWeight) continue;
    const [a, b] = k.split("\u0000");
    if (keep.has(a) && keep.has(b)) edges.push({ a, b, w });
  }
  if (atlas !== "off") {
    const byPair = new Map(edges.map(e => [pairKey(e.a, e.b), e]));
    const link = (a, b, rel, w) => {
      if (!keep.has(a) || !keep.has(b) || byPair.has(pairKey(a, b))) return;
      const e = { a, b, w, rel };
      byPair.set(pairKey(a, b), e);
      edges.push(e);
    };
    // The full view draws a cluster's own edges only: an edge across clusters
    // gets the cluster spring and glues two sectors into one.
    const clusterOf = new Map([...units.values()].map(n => [n.key, n.cluster]));
    // Only the edges between drawn nodes come from the store: reading all 85k
    // rows to keep 2k was half a second of every build.
    // Inside a cluster the weak edges too: they give it its shape.
    for (const e of read.edgesAmong(keep, atlas === "full" ? 0.02 : 0.1)) {
      if (atlas === "full" && clusterOf.get(e.a) !== clusterOf.get(e.b)) continue;
      link(e.a, e.b, e.together > 0 ? "changes" : "references", e.weight);
    }
    // A ticket or colleague keeps only its strongest few: someone who touched
    // every cluster would otherwise pull them all into one knot.
    const perEntity = new Map();
    for (const c of read.changed(0.5).filter(c => keep.has(c.entity) && keep.has(c.node)).sort((a, b) => b.weight - a.weight)) {
      const k = perEntity.get(c.entity) ?? 0;
      if (k >= maxChanged) continue;
      perEntity.set(c.entity, k + 1);
      link(c.entity, c.node, "changed", Math.min(1, c.weight));
    }
  }
  return {
    data: {
      nodes: scored.map(e => ({
        key: e.key, kind: e.kind, name: e.name, factCount: e.factCount,
        ...(e.repo && { repo: e.repo, area: e.area, cluster: e.cluster }),
      })),
      edges,
    },
    expiresAt: read.nextExpiry(),
  };
}

// One build in a worker thread on its own read-only connection to `file`: resolves with { data, expiresAt, ms }.
export function buildInWorker(file, mode) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { knowledgeGraph: { file, mode } } });
    w.once("message", (m) => (m.ok ? resolve(m.result) : reject(new Error(m.error))));
    w.once("error", reject);
    w.once("exit", (code) => { if (code !== 0) reject(new Error(`the knowledge graph's worker stopped (exit ${code})`)); });
  });
}

if (!isMainThread && workerData?.knowledgeGraph) {
  const { file, mode } = workerData.knowledgeGraph;
  try {
    const t0 = Date.now();
    const db = new Database(file, { readonly: true, fileMustExist: true });
    // The atlas's units, edges and who changed what live in a file of their own since 2026-11-25 (core/db/atlasGraph.js):
    // the live one attached, as the main connection has it.
    attachLiveAtlasGraph(db);
    try {
      const built = buildGraph(graphReads(db), { atlas: mode });
      parentPort.postMessage({ ok: true, result: { ...built, ms: Date.now() - t0 } });
    } finally {
      db.close();
    }
  } catch (e) {
    parentPort.postMessage({ ok: false, error: e.stack ?? String(e) });
  }
}
