// api/knowledge.js — read surface of the knowledge net (2026-08 overhaul
// phase 2). Entities are the hubs, facts (unified memories rows) the content.

import express from "express";
import db, { readEntities, readMemoriesByEntity, readFactsOfNode, knowledgeNetVersion } from "../core/db.js";
import { searchMemories } from "../assistant/memoryStore.js";
import { recordKnowledgeCall, knowledgeCallSummary, recordRecalls } from "../assistant/knowledgeCalls.js";
import { knowledgeOverview } from "../assistant/knowledgeOverview.js";
import { buildInWorker } from "../assistant/knowledgeGraphBuild.js";

// One graph per variant: without the atlas, with the code the facts are about, with all of it.
// Kept until the net changes — a write to it (knowledgeNetVersion) or a fact running out. A
// minute's cache rebuilt it on every refresh of the VS Code view, synchronously: up to 24 s of a
// blocked server, 110 slow requests in a week. Built in a worker since 2026-11-25
// (assistant/knowledgeGraphBuild.js; a cold build held the loop 62.7 s that day): a request while the
// graph is stale gets the last build and starts the next; only the first ever waits for one.
const _graphCache = {};  // mode → { version, expiresAt, data }
const _building = {};    // mode → the build under way

// The build on the database's file, in the worker (a test's store is in memory: it gives its own `build`).
const workerBuild = async (mode) => {
  if (db.name === ":memory:") throw new Error("the knowledge graph is built in a worker on the database file — an in-memory store has none");
  const r = await buildInWorker(db.name, mode);
  console.log(`[knowledge] graph (${mode}) built in a worker: ${r.data.nodes.length} nodes, ${r.data.edges.length} edges, ${(r.ms / 1000).toFixed(1)} s`);
  return r;
};

function rebuild(mode, build) {
  if (_building[mode]) return _building[mode];
  const version = knowledgeNetVersion(); // a write while it builds leaves it stale: the next request builds again
  _building[mode] = build(mode)
    .then(({ data, expiresAt }) => { _graphCache[mode] = { version, expiresAt, data }; return data; })
    .finally(() => { delete _building[mode]; });
  return _building[mode];
}

// fresh: wait for a stale graph's rebuild instead of answering with the last one.
export async function knowledgeGraph(mode, { build = workerBuild, fresh = false } = {}) {
  const cached = _graphCache[mode];
  if (cached && cached.version === knowledgeNetVersion() && !(cached.expiresAt && cached.expiresAt <= new Date().toISOString())) return cached.data;
  const next = rebuild(mode, build);
  if (!cached || fresh) return next;
  next.catch((e) => console.warn(`[knowledge] graph (${mode}) not rebuilt, the last one stays: ${e.message}`));
  return cached.data;
}

export default function createKnowledgeRouter() {
  const router = express.Router();

  // Node/edge data for the animated graph view.
  router.get("/knowledge/graph", async (req, res) => {
    try {
      // The graph's atlas layer: ?atlas=0 leaves the code out, ?atlas=full
      // brings every clustered unit, the default the units facts are about.
      const mode = req.query.atlas === "0" ? "off" : req.query.atlas === "full" ? "full" : "linked";
      res.json(await knowledgeGraph(mode));
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // The orbit's Knowledge station: the net, the fact checks, the atlas, its care and use (assistant/knowledgeOverview.js).
  router.get("/knowledge/overview", (req, res) => {
    try { res.json(knowledgeOverview()); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // Entity browser: ?kind=repo|ticket|person|pipeline|service|topic
  router.get("/knowledge/entities", (req, res) => {
    const kind = req.query.kind && req.query.kind !== "all" ? String(req.query.kind) : null;
    res.json({ entities: readEntities({ kind, limit: Math.min(parseInt(req.query.limit) || 300, 1000) }) });
  });

  // All non-archived facts tagged with one entity, newest first.
  // A code unit (the net's atlas nodes) is no entity tag: its facts are the ones the atlas links to it.
  router.get("/knowledge/entity/:key", (req, res) => {
    const key = req.params.key;
    res.json({ key, facts: key.startsWith("code:") ? readFactsOfNode(key, { limit: 50 }) : readMemoriesByEntity(key) });
  });

  // The knowledge MCP server reports each call of its atlas and knowledge tools; ?days= sums them up.
  router.post("/knowledge/calls", (req, res) => {
    try { recordKnowledgeCall(req.body); res.json({ ok: true }); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.get("/knowledge/calls", (req, res) => {
    res.json(knowledgeCallSummary(Math.min(Math.max(parseInt(req.query.days) || 7, 1), 90)));
  });
  // ... and the ids of the facts its knowledge_search returned: { ids: [...] }, each recalled once more.
  router.post("/knowledge/recalled", (req, res) => {
    try { recordRecalls(req.body); res.json({ ok: true }); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  // Semantic search across ALL fact sources (chat/claude-code/session/...).
  router.get("/knowledge/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    try {
      const hits = await searchMemories(q, Math.min(parseInt(req.query.topK) || 12, 30), 0.3);
      res.json({ query: q, hits });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}
