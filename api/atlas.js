import express from "express";
import {
  getAtlasCluster, readAtlasClusters, readAtlasClusterWeeks, readAtlasEdgesAmong, readAtlasEvents, readAtlasLinks, readAtlasNodes,
  readAtlasDescriptions, readScoredAtlasHints, setAtlasEdit,
} from "../core/db.js";
import {
  ATLAS_OFF, atlasOn, atlasRunning, atlasStatus, displayOf, invalidateAtlas, nodeRecord, relinkAtlas, runAtlas,
} from "../assistant/atlas/index.js";

const EDITABLE = ["name", "summary", "aliases", "hidden"];

export default function createAtlasRouter() {
  const router = express.Router();

  // Thrown errors become { error } responses; validation and lookup errors
  // carry their status, anything else is a 500.
  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });
  const cleanAliases = (aliases) => [...new Set((Array.isArray(aliases) ? aliases : String(aliases ?? "").split(/[,\n]/)).map((a) => String(a).trim()).filter(Boolean))];

  // The map: clusters (with their units' commits this week), outside systems, the runs. Not every unit: they are most
  // of the graph's weight; a cluster's units come with /knowledge/atlas/cluster/:id, a search's with
  // /knowledge/atlas/units, a unit's record with /knowledge/atlas/node.
  router.get("/knowledge/atlas", handle(() => {
    const facts = new Map();
    for (const l of readAtlasLinks()) facts.set(l.node, (facts.get(l.node) ?? 0) + 1);
    const week = readAtlasClusterWeeks();
    // Outside the repos: systems the facts name, not code a run no longer has (a repo taken out of the atlas leaves
    // its units' descriptions behind).
    const outside = readAtlasDescriptions().filter((d) => !d.key.startsWith("code:")).map((d) => ({ key: d.key, ...displayOf(d.key), facts: facts.get(d.key) ?? 0 }));
    return { status: atlasStatus(), running: atlasRunning(), clusters: readAtlasClusters().map((c) => ({ ...c, week: week.get(c.id) ?? 0 })), outside };
  }));

  // The units whose name, path or summary hold what the page's search box says, at most 200.
  router.get("/knowledge/atlas/units", handle((req) => {
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const units = [];
    for (const n of q ? readAtlasNodes() : []) {
      const d = displayOf(n.key);
      if (d.hidden || !`${d.name} ${n.repo}/${n.path} ${d.summary ?? ""}`.toLowerCase().includes(q)) continue;
      units.push({ key: n.key, name: d.name, repo: n.repo, path: n.path, cluster: n.cluster, commits: n.commits, week: n.week });
      if (units.length === 200) break;
    }
    return { units };
  }));

  router.get("/knowledge/atlas/node", handle((req) => {
    const key = String(req.query.key ?? "");
    const r = nodeRecord(key);
    if (!r.node && !r.description) throw fail(404, `no atlas node ${key}`);
    return r;
  }));

  router.get("/knowledge/atlas/cluster/:id", handle((req) => {
    const c = getAtlasCluster(Number(req.params.id));
    if (!c) throw fail(404, `no cluster ${req.params.id}`);
    const nodes = readAtlasNodes().filter((n) => n.cluster === c.id).sort((a, b) => b.activation - a.activation)
      .map((n) => ({ key: n.key, name: displayOf(n.key).name, repo: n.repo, path: n.path, commits: n.commits, week: n.week, activation: n.activation }));
    const members = new Set(nodes.map((n) => n.key));
    // Its members' edges by the index, not every edge filtered.
    const edges = readAtlasEdgesAmong(members, 0).filter((e) => e.weight > 0)
      .map((e) => ({ from: e.a, to: e.b, w: e.weight, rel: e.together > 0 ? "changes" : "references" }));
    const events = readAtlasEvents({ limit: 200 }).filter((e) => e.from.includes(c.id) || e.to.includes(c.id));
    return { cluster: c, nodes, edges, events };
  }));

  // Starts in the background; the page polls /knowledge/atlas for progress.
  router.post("/knowledge/atlas/run", handle(() => {
    if (!atlasOn()) throw fail(409, ATLAS_OFF);
    if (atlasRunning()) throw fail(409, "the atlas is learning already");
    runAtlas().catch((e) => console.error(`[atlas] run failed: ${e.message}`));
    return { started: true };
  }));

  // The owner's edits win over the build system's name and the LLM's words; a new
  // name or alias links the facts that already say it.
  router.patch("/knowledge/atlas/node", handle(async (req) => {
    const key = String(req.query.key ?? "");
    const r = nodeRecord(key);
    if (!r.node && !r.description) throw fail(404, `no atlas node ${key}`);
    const body = req.body ?? {};
    for (const field of EDITABLE.filter((f) => f in body)) {
      const v = body[field];
      setAtlasEdit(key, field, field === "aliases" ? (cleanAliases(v).length ? cleanAliases(v) : null) : field === "hidden" ? (v ? true : null) : (String(v ?? "").trim() || null));
    }
    if ("name" in body || "aliases" in body || "hidden" in body) await relinkAtlas();
    else invalidateAtlas();
    return nodeRecord(key);
  }));

  // How the "what else changes" hints did once their work was done.
  router.get("/knowledge/atlas/hints", handle(() => {
    const hints = readScoredAtlasHints();
    const withChange = hints.filter((h) => h.outcome?.changed?.length);
    const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);
    return {
      scored: hints.length, withChange: withChange.length,
      mrr: mean(withChange.map((h) => h.outcome.rr)), recall: mean(withChange.map((h) => h.outcome.recall ?? 0)),
      hints: hints.slice(0, 50),
    };
  }));

  return router;
}
