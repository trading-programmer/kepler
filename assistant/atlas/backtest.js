// Does the atlas predict how the code changes? "I touch A — what else will
// have to change?" For every unit of work of a test month and every unit A in
// it that the earlier world knows, all other known units are ranked by P(B|A),
// then anatomy, then popularity; the units that really changed with A are the
// relevant ones. Scored by recall@10 and MRR. Rolling origin: each test month
// learns from the whole history before it. The baseline to beat is "same
// build unit".

import { adjacency, conditional, edges, learn, MAX_NODES } from "./learn.js";

export const K = 10;
const DEPTH = 200;

// The first day of the month `n` months after the one `iso` falls in.
export function month(iso, n = 0) {
  const m = Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1 + n;
  return `${Math.floor(m / 12)}-${String((m % 12) + 1).padStart(2, "0")}-01`;
}

// [test start, test end] per month from `firstTest` to `end`.
export function folds(firstTest, end) {
  const out = [];
  for (let t = month(firstTest); t < end; t = month(t, 1)) out.push([t, month(t, 1) < end ? month(t, 1) : end]);
  return out;
}

// [test start, test end] per 7 days from `firstTest` to `end`: the partner rule's replay. A month's origin
// knows nothing of a repo begun in that month, so none of its changes would count; week by week they
// count from its second week on.
const WEEK = 7 * 86_400_000;
export function weeks(firstTest, end) {
  const out = [], last = Date.parse(`${end}T00:00:00Z`);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  for (let t = Date.parse(`${firstTest}T00:00:00Z`); t < last; t += WEEK) out.push([iso(t), iso(Math.min(t + WEEK, last))]);
  return out;
}

function score(ranking, relevant) {
  let hits = 0;
  for (const n of ranking.slice(0, K)) if (relevant.has(n)) hits++;
  const i = ranking.findIndex((n) => relevant.has(n));
  return [hits / Math.min(relevant.size, K), i < 0 ? 0 : 1 / (i + 1)];
}

// [recall@10, reciprocal rank] per query of the units of work `test`, the
// world learned from `units`/`sits` up to `until` with `anatomy` (Map "a|b").
export function evaluate(world, { units, sits, test, since, until, anatomy }) {
  const L = learn(world, since, until, { units, sits });
  const order = (k) => world.order(k);
  const known = new Set(L.act.keys());
  for (const p of anatomy.keys()) for (const k of p.split("|")) known.add(k);
  const popular = [...known].sort((a, b) => (L.act.get(b) ?? 0) - (L.act.get(a) ?? 0) || (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0)).slice(0, DEPTH);
  const cond = conditional(L.act, L.together, order), anat = adjacency(anatomy, (w) => w, order);
  const rank = (q) => {
    const out = [], seen = new Set([q]);
    for (const adj of [cond, anat]) for (const [, n] of (adj.get(q) ?? []).slice(0, DEPTH)) if (!seen.has(n)) { seen.add(n); out.push(n); }
    for (const n of popular) if (!seen.has(n)) out.push(n);
    return out;
  };
  const scores = [];
  for (const t of test) {
    const nodes = [...t.nodes].filter((n) => known.has(n));
    if (t.nodes.size > MAX_NODES || nodes.length < 2) continue;
    for (const q of nodes) scores.push(score(rank(q), new Set(nodes.filter((n) => n !== q))));
  }
  return { scores, learned: L, edges: edges(L.learned, anatomy) };
}
