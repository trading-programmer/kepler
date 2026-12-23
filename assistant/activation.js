// Spreading activation over the knowledge net. What a question names lights
// up; the light spreads to what it is connected with — entities tagged on the
// same facts, code the facts are about, code that changes with it or references
// it, the tickets and people that changed it (the atlas) — and the facts
// where several lit-up entities meet come back as associative recall: the
// incident behind a module, the ticket behind an incident, the gotcha next
// door. Semantic search finds facts that sound like the question; this finds
// facts that belong to what the question is about. Deterministic, no LLM; the
// graph is rebuilt from the DB only when the net changed (knowledgeNetVersion:
// facts, entities, the atlas) — rebuilt a minute after each use, it read all
// 211k atlas edges again, ~2 s of the loop. And then a slice at a time (graphReady): in one go it held the server for 5 s,
// and a voice it lent another Kepler fell silent in the middle of an answer.

import { readFactGraphRows, readEntities, atlasEdgeWeightPages, readAtlasChangedWeights, readAtlasRelations, knowledgeNetVersion } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { nodesInText } from "./atlas/index.js";
import { deriveEntities, similarityToQuery } from "./memoryStore.js";
import { peopleInText } from "./people.js";

const DECAY = 0.6;           // share of its activation a node passes on per hop
const HOPS = 2;
const HALF_LIFE_DAYS = 30;   // recency weight of a returned fact, from its last use
const NAME_KINDS = new Set(["service", "topic", "pipeline", "person"]);

const SLICE_MS = 20;         // the graph is built for so long at a time, then whatever waits has its turn

let graph = null, coming = null;

// How fresh a fact is: half of its weight fades every HALF_LIFE_DAYS down to half, counted from its last use — noted,
// recalled or confirmed. What keeps being recalled stays fresh, what nobody recalls fades ("what fires together, wires
// together"); the age since it was noted alone would sink a fact recalled every day like one nobody read.
export function freshness(f, now = Date.now()) {
  const lastUse = Math.max(...[f.createdAt, f.lastRecalledAt, f.confirmedAt].filter(Boolean).map((d) => new Date(d).getTime()));
  return 0.5 + 0.5 * Math.pow(0.5, (now - lastUse) / 86_400_000 / HALF_LIFE_DAYS);
}

const words = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9äöüß]+/).filter(Boolean);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Yields where it may pause; returns the graph.
function* graphSteps() {
  const rows = readFactGraphRows();
  const pair = new Map();
  const facts = new Map();
  const byId = new Map();
  const link = (a, b, w) => {
    if (!pair.has(a)) pair.set(a, new Map());
    pair.get(a).set(b, (pair.get(a).get(b) ?? 0) + w);
  };
  let n = 0;
  for (const f of rows) {
    if (++n % 500 === 0) yield;
    const keys = [...new Set(f.entities)];
    f.entities = keys;
    byId.set(f.id, f);
    for (const k of keys) {
      if (!facts.has(k)) facts.set(k, []);
      facts.get(k).push(f);
    }
    // A fact naming two things ties them; an overview naming ten ties each
    // pair only a little (1/(k-1) per pair).
    const w = 1 / Math.max(1, keys.length - 1);
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) { link(keys[i], keys[j], w); link(keys[j], keys[i], w); }
  }
  // The atlas: code that changes together or references each other (its edge
  // weight, at most 1), code a ticket or a person changed (fading with age),
  // and a typed relation, each like a fact about exactly those two.
  if (getConfig().atlas?.recallEdges !== false) {
    for (const page of atlasEdgeWeightPages()) {
      for (const [a, b, weight] of page) { const w = Math.min(1, weight); link(a, b, w); link(b, a, w); }
      yield;
    }
    for (const [entity, node, weight] of readAtlasChangedWeights()) { const w = Math.min(1, weight); link(entity, node, w); link(node, entity, w); }
  }
  for (const r of readAtlasRelations()) { link(r.a, r.b, 1); link(r.b, r.a, 1); }
  // The fan effect: a node splits what it passes on over its edges by weight,
  // so a hub hands each neighbour only a sliver.
  const adj = new Map();
  for (const [a, nbrs] of pair) {
    if (++n % 500 === 0) yield;
    const total = [...nbrs.values()].reduce((n, w) => n + w, 0);
    adj.set(a, new Map([...nbrs].map(([b, w]) => [b, w / total])));
  }
  // Named entities a question can mention in prose ("Service Fabric",
  // "session-from-token"). One word needs 5+ letters; tickets, repos and
  // code has its own matcher (the atlas).
  const byNorm = new Map();
  for (const e of readEntities({ kind: null, limit: 5000 })) {
    if (!NAME_KINDS.has(e.kind) || e.factCount < 2) continue;
    const ws = words(e.name);
    if (!ws.length || (ws.length === 1 && ws[0].length < 5)) continue;
    byNorm.set(ws.join(" "), e.key);
  }
  const alts = [...byNorm.keys()].sort((a, b) => b.length - a.length).map((n) => n.split(" ").map(escape).join("[^a-z0-9äöüß]{0,3}"));
  const nameRe = alts.length ? new RegExp(`(?<![a-z0-9äöüß])(?:${alts.join("|")})(?![a-z0-9äöüß])`, "g") : null;
  return { at: Date.now(), adj, facts, byId, nameRe, byNorm };
}

function current() {
  const v = knowledgeNetVersion();
  if (graph?.version === v) return graph;
  const steps = graphSteps();
  for (let s = steps.next(); ; s = steps.next()) if (s.done) return (graph = { ...s.value, version: v });
}
// The graph of now, built without holding the server: awaited before a recall, whose own steps are synchronous.
export function graphReady() {
  if (graph?.version === knowledgeNetVersion()) return Promise.resolve();
  return coming ??= (async () => {
    const v = knowledgeNetVersion(), steps = graphSteps();
    for (let since = Date.now(); ;) {
      const s = steps.next();
      if (s.done) { graph = { ...s.value, version: v }; return; }
      if (Date.now() - since > SLICE_MS) { await new Promise((r) => { setImmediate(r); }); since = Date.now(); }
    }
  })().finally(() => { coming = null; });
}

// Entity keys a text names: tickets and repos, code (by path, name or alias),
// named services/topics/pipelines/people. Only keys the net knows.
export function seedsFromText(text) {
  const g = current();
  const found = new Set([...deriveEntities(text), ...nodesInText(text), ...peopleInText(text)]);
  if (g.nameRe) {
    for (const m of String(text).toLowerCase().matchAll(g.nameRe)) {
      const key = g.byNorm.get(words(m[0]).join(" "));
      if (key) found.add(key);
    }
  }
  return [...found].filter((k) => g.adj.has(k) || g.facts.has(k));
}

// The entity tags of known facts — semantic hits make good seeds: they find
// the way in, activation finds what belongs to it.
export function seedsFromFacts(ids) {
  const g = current();
  return [...new Set(ids.flatMap((id) => g.byId.get(id)?.entities ?? []))];
}

// Facts associated with the seed entities, strongest first. A fact scores by
// the activation of every entity it carries — weighted down for entities with
// many facts (a repo tag says little), for broad facts that carry many tags,
// and for age. mode "own": only facts tagged with a seed (its history);
// "associated": only facts reached through neighbours; "all": both.
// `path` says through which entities a fact was reached.
export function relatedFacts({ seeds, exclude = new Set(), limit = 5, mode = "all" }) {
  const g = current();
  if (!seeds.length) return [];
  const act = new Map(seeds.map((k) => [k, 1]));
  const via = new Map();
  const best = new Map();
  let frontier = new Map(act);
  for (let hop = 0; hop < HOPS; hop++) {
    const next = new Map();
    for (const [k, a] of frontier) {
      for (const [n, w] of g.adj.get(k) ?? []) {
        const give = a * w * DECAY;
        next.set(n, (next.get(n) ?? 0) + give);
        if (!act.has(n) && give > (best.get(n) ?? 0)) { best.set(n, give); via.set(n, k); }
      }
    }
    for (const [n, a] of next) if (!seeds.includes(n)) act.set(n, (act.get(n) ?? 0) + a);
    frontier = next;
  }

  const idf = (k) => 1 / Math.log2(2 + (g.facts.get(k)?.length ?? 0));
  const seedSet = new Set(seeds);
  const now = Date.now();
  const scored = new Map();
  for (const [k] of act) {
    for (const f of g.facts.get(k) ?? []) {
      if (exclude.has(f.id) || scored.has(f.id)) continue;
      const own = f.entities.some((e) => seedSet.has(e));
      if ((mode === "own" && !own) || (mode === "associated" && own)) continue;
      let score = 0, top = null, topShare = 0;
      for (const e of f.entities) {
        const share = (act.get(e) ?? 0) * idf(e);
        score += share;
        if (share > topShare) { topShare = share; top = e; }
      }
      score *= freshness(f, now) / Math.sqrt(f.entities.length);
      scored.set(f.id, { ...f, score, reachedVia: top });
    }
  }
  const pathTo = (k) => {
    const chain = [k];
    while (via.has(chain[chain.length - 1]) && chain.length < HOPS + 1) chain.push(via.get(chain[chain.length - 1]));
    return chain.join(" ← ");
  };
  return [...scored.values()].sort((a, b) => b.score - a.score).slice(0, limit)
    .map((f) => ({ id: f.id, content: f.content, createdAt: f.createdAt, score: f.score, path: pathTo(f.reachedVia) }));
}

// Associative recall for a question: activation proposes what belongs to the
// seeds structurally, similarity to the question decides what of it is
// relevant — the graph alone drags in whatever sits next to a hub. Nothing
// comes back when the embedding API is down (unfiltered neighbours are noise).
export async function associate({ query, seeds, exclude = new Set(), limit = 3, mode = "all" }) {
  // Switch for A/B measurement (the work-question eval's --no-activation).
  if (getConfig().memory?.activation === false) return [];
  await graphReady();
  const candidates = relatedFacts({ seeds, exclude, limit: limit * 6, mode });
  if (!candidates.length) return [];
  const sims = await similarityToQuery(query, candidates.map((f) => f.id));
  if (!sims) return [];
  // Lower than plain recall's bar: these candidates already belong to the
  // question structurally, and German questions score lower against English facts.
  const minSim = 0.25;
  const top = Math.max(...candidates.map((f) => f.score));
  return candidates
    .map((f) => ({ ...f, sim: sims.get(f.id) ?? 0 }))
    .filter((f) => f.sim >= minSim)
    .map((f) => ({ ...f, rank: f.sim * (0.5 + 0.5 * f.score / top) }))
    .sort((a, b) => b.rank - a.rank)
    .slice(0, limit);
}

export function formatRelated(facts, heading = "Related — reached through the knowledge net") {
  if (!facts.length) return "";
  return `## ${heading}\n` + facts.map((f) => `- [${String(f.createdAt).slice(0, 10)}] ${f.content.length > 400 ? f.content.slice(0, 399) + "…" : f.content} (via ${f.path})`).join("\n");
}
