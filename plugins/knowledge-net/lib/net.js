// The net as the station draws it, from the core's knowledge graph (api/knowledge.js knowledgeGraph): nodes with their
// positions, edges by index, each fact as a grain of dust at its most specific node with its trust, and the live
// pulses — which nodes and facts a session's knowledge call or a touched file lights up.
import path from "node:path";
import { hash } from "./layout.js";

export const REL = { changes: 1, references: 2, changed: 3 }; // an edge's relation as a number; 0 = facts in common
export const TRUST = ["plain", "confirmed", "doubtful", "stale"]; // a fact's trust as a number (its index)
const DOUBT = new Set(["pending", "needs-update", "outdated"]);

const tagsOf = (s) => { try { const t = JSON.parse(s ?? "[]"); return Array.isArray(t) ? t : []; } catch { return []; } };
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// A graph's identity for its layout: its nodes and edges, not their fact counts (a fact more moves nothing).
export function graphSig(graph) {
  let h = 2166136261;
  const mix = (s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
  for (const n of graph.nodes) mix(`${n.key}\u0001`);
  for (const e of graph.edges) mix(`${e.a}\u0002${e.b}\u0002${e.rel ?? ""}\u0003`);
  return `${(h >>> 0).toString(36)}.${graph.nodes.length}.${graph.edges.length}`;
}

// What the station trusts a fact as: stale once its validity ran out; doubtful while the evaluator doubts it, a fact
// check is open on it or its check came back false; confirmed when confirmed (a check or the owner) or one of the
// owner's own notes; else plain. f: { source, confirmedAt, evaluation, validUntil }; check: its fact_checks row.
export function trustOf(f, check, now = new Date().toISOString()) {
  if (f.validUntil && f.validUntil <= now) return "stale";
  if (DOUBT.has(f.evaluation)) return "doubtful";
  if (check && (check.state !== "done" || check.answer === "false" || (check.answer == null && check.verdict === "refuted"))) return "doubtful";
  if (f.confirmedAt || f.source === "claude-code") return "confirmed";
  return "plain";
}

// The lookups a net needs, built once per graph: index by key, the atlas units by repo (deepest path first) for a
// touched file, the names a query can mention.
export function indexOf(graph) {
  const index = new Map(graph.nodes.map((n, i) => [n.key, i]));
  const units = new Map(), repos = new Map(), names = [];
  graph.nodes.forEach((n, i) => {
    if (n.kind === "code" && n.repo) {
      const rest = n.key.slice(5), cut = rest.indexOf("/");
      const list = units.get(n.repo.toLowerCase()) ?? [];
      list.push({ key: n.key, path: cut < 0 ? "" : rest.slice(cut + 1).replace(/\/+$/, "").toLowerCase() });
      units.set(n.repo.toLowerCase(), list);
    }
    if (n.kind === "repo") repos.set(String(n.name).toLowerCase(), n.key);
    const name = String(n.name ?? "").toLowerCase().trim();
    if (name.length >= 3 && n.kind !== "code") names.push({ key: n.key, name, i });
    if (n.kind === "code" && name.length >= 4 && !name.includes("/")) names.push({ key: n.key, name, i });
  });
  for (const list of units.values()) list.sort((a, b) => b.path.length - a.path.length);
  names.sort((a, b) => b.name.length - a.name.length);
  return { index, units, repos, names };
}

// Each live fact as [id, the index of its home node, its trust as a number], ids ascending (the page places a node's
// facts in that order, so a new one is added at the edge and the others keep their places). Its home: the most
// specific node it is tagged with (the fewest facts) — the code the atlas links it to counts as a tag. A fact on no
// drawn node is counted, not drawn.
export function factsLayer({ facts, checks, links }, nodes, index, now = new Date().toISOString()) {
  const check = new Map(checks.map((c) => [c.fact, c]));
  const code = new Map();
  for (const l of links) { if (!code.has(l.fact)) code.set(l.fact, []); code.get(l.fact).push(l.node); }
  const out = [], counts = { plain: 0, confirmed: 0, doubtful: 0, stale: 0 };
  const homes = new Map();
  for (const f of facts) {
    let home = -1;
    for (const t of [...tagsOf(f.entities), ...(code.get(f.id) ?? [])]) {
      const i = index.get(t);
      if (i == null) continue;
      if (home < 0 || nodes[i].factCount < nodes[home].factCount || (nodes[i].factCount === nodes[home].factCount && i < home)) home = i;
    }
    const trust = trustOf(f, check.get(f.id), now);
    counts[trust]++;
    if (home < 0) continue;
    out.push([f.id, home, TRUST.indexOf(trust)]);
    homes.set(f.id, home);
  }
  out.sort((a, b) => a[0] - b[0]);
  return { facts: out, counts, total: facts.length, homes };
}

// The swarm's lessons as the page needs them: short, their topic tags (the page puts each by the topic it is about).
export const lessonOf = (l) => ({ id: l.event_id, text: clip(l.content, 320), topics: tagsOf(l.topics), circle: l.circle, at: Number(l.created_at) * 1000, up: l.up ?? 0 });

// The page's payload: the nodes with their places, the edges by index, the facts layer, the swarm's lessons.
export function payload(graph, positions, index, layer, lessons) {
  return {
    nodes: graph.nodes.map((n) => {
      const p = positions.get(n.key) ?? [0, 0];
      return { key: n.key, kind: n.kind, name: n.name, f: n.factCount ?? 0, ...(n.repo && { repo: n.repo, area: n.area ?? null }), x: p[0], y: p[1] };
    }),
    edges: graph.edges.flatMap((e) => {
      const a = index.get(e.a), b = index.get(e.b);
      return a == null || b == null ? [] : [[a, b, Math.round((e.w ?? 1) * 100) / 100, REL[e.rel] ?? 0]];
    }),
    facts: layer.facts, trust: layer.counts, factTotal: layer.total,
    swarm: lessons ? { lessons } : null,
  };
}

// What the page has: a change in the graph, a fact's trust or home, or the lessons means a new payload.
export function payloadSig(graphSigValue, layer, lessons) {
  let h = hash(graphSigValue);
  for (const [id, home, t] of layer.facts) h = Math.imul(h ^ (id * 31 + home * 7 + t), 16777619) >>> 0;
  return `${graphSigValue}-${h.toString(36)}-${lessons ? lessons.length + ":" + (lessons[0]?.id ?? "") : "x"}`;
}

// The atlas unit a file is in (the deepest drawn one) and its repository's node: the repo is the first folder of the
// path that names one the net has.
export function unitsForPath(file, idx) {
  const parts = String(file ?? "").replace(/\\/g, "/").split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const repo = parts[i].toLowerCase();
    if (!idx.units.has(repo) && !idx.repos.has(repo)) continue;
    const rel = parts.slice(i + 1).join("/").toLowerCase();
    const keys = [];
    const unit = (idx.units.get(repo) ?? []).find((u) => !u.path || rel === u.path || rel.startsWith(`${u.path}/`));
    if (unit) keys.push(unit.key);
    if (idx.repos.has(repo)) keys.push(idx.repos.get(repo));
    return keys;
  }
  return [];
}

// The nodes a text names: an entity's name (or a unit's one-word name) as a whole word, the longest first; where a
// longer name was found, the shorter ones inside it are not ("billing-api" is no mention of "billing").
export function namesIn(text, idx, max = 12) {
  const t = ` ${String(text ?? "").toLowerCase()} `;
  const found = [], spans = [];
  for (const n of idx.names) {
    if (found.length >= max) break;
    for (let at = t.indexOf(n.name); at >= 0; at = t.indexOf(n.name, at + 1)) {
      const end = at + n.name.length;
      if (/[a-z0-9]/.test(t[at - 1]) || /[a-z0-9]/.test(t[end]) || spans.some(([a, b]) => at < b && end > a)) continue;
      spans.push([at, end]);
      found.push(n.key);
      break;
    }
  }
  return found;
}

// One knowledge_calls row (a session's call of the knowledge MCP server, or a session's start notes) as a pulse:
// { source, label, who, at, keys: node keys, facts: fact ids }.
export function pulseOfCall(c, idx) {
  let input = {};
  try { input = JSON.parse(c.input ?? "{}") ?? {}; } catch { /* a broken row lights nothing */ }
  const who = c.cwd ? path.basename(String(c.cwd).replace(/\\/g, "/")) : null;
  const base = { source: "search", who, at: c.ts, keys: [], facts: [] };
  switch (c.tool) {
    case "knowledge_search": return { ...base, label: `knowledge_search · ${clip(input.query, 80)}`, keys: namesIn(input.query, idx) };
    case "knowledge_entity": {
      const key = String(input.key ?? "").trim();
      return { ...base, label: `knowledge_entity · ${clip(key, 80)}`, keys: idx.index.has(key) ? [key] : namesIn(key.replace(/^[a-z]+:/, ""), idx) };
    }
    case "atlas_lookup": return { ...base, source: "atlas", label: `atlas_lookup · ${clip(input.query, 80)}`, keys: namesIn(input.query, idx) };
    case "atlas_changes_with": {
      const paths = (Array.isArray(input.paths) ? input.paths : []).map(String);
      const abs = (p) => (/^([a-z]:)?[\\/]/i.test(p) || !c.cwd ? p : `${c.cwd}/${p}`);
      return { ...base, source: "atlas", label: `atlas_changes_with · ${clip(paths.join(", "), 80)}`, keys: [...new Set(paths.flatMap((p) => unitsForPath(abs(p), idx)))] };
    }
    case "session-start": {
      const facts = (Array.isArray(input.facts) ? input.facts : []).map((f) => f?.id).filter((id) => Number.isInteger(id));
      return { ...base, source: "notes", label: `session start · ${clip(input.task, 80)}`, facts };
    }
    default: return null;
  }
}

// A session's file touch (the deck's reads and edits) as a pulse.
export function pulseOfFile({ path: file, tool, repo, at, edit }, idx) {
  const keys = unitsForPath(file, idx);
  if (!keys.length) return null;
  const parts = String(file).replace(/\\/g, "/").split("/");
  return { source: edit ? "edit" : "read", label: `${edit ? "edit" : String(tool ?? "read").toLowerCase()} · ${parts.slice(-2).join("/")}`, who: repo ?? null, at, keys, facts: [] };
}
