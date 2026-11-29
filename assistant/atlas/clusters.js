// Clusters over time: every run clusters warm-started from the last run's
// partition, so a cluster only changes when the new evidence outweighs it
// (hysteresis: far less churn from month to month, at no cost to prediction). Clusters of consecutive runs are the same when their
// mass-weighted Jaccard overlap over the nodes both runs know is MATCH or more
// (Greene et al. 2010); a cluster keeps the id of its best match if it is
// that one's best match too. One cluster matching several of the next run is
// a split, several matching one a merge; no match before is a birth, none
// after a death.

import { leiden } from "./leiden.js";

export const RESOLUTION = 1.0;
export const MATCH = 0.3;       // Jaccard overlap (by mass) that makes two runs' clusters the same one
export const MIN_SIZE = 5;      // smaller clusters make no events
export const SECONDARY = 0.25;  // a bridge belongs to every cluster drawing this share of its edge weight
// A topic must carry at least this share of a cluster's activation, so one
// member's odd word doesn't name the whole cluster.
const TOPIC_MIN_SHARE = 0.03;

// Groups (arrays of keys) → their ids and the events since `prev` ([[id, Set]]),
// new ids drawn from `fresh()`.
export function follow(prev, groups, mass, fresh) {
  if (!prev?.length) return { ids: groups.map(() => fresh()), events: [] };
  const before = new Map(), size = new Map();
  for (const [pid, g] of prev) { size.set(pid, g.size); for (const n of g) before.set(n, pid); }
  const now = new Set(groups.flat());
  // Overlap counts the nodes both runs know: newcomers don't cost a growing cluster its identity.
  const oldMass = new Map(prev.map(([pid, g]) => [pid, [...g].filter((n) => now.has(n)).reduce((s, n) => s + mass(n), 0)]));
  const newMass = groups.map((g) => g.filter((n) => before.has(n)).reduce((s, n) => s + mass(n), 0));
  const common = new Map();
  groups.forEach((g, i) => { for (const n of g) if (before.has(n)) { const k = `${before.get(n)}\0${i}`; common.set(k, (common.get(k) ?? 0) + mass(n)); } });
  const matches = [...common].map(([k, c]) => { const [p, i] = k.split("\0"); return [Number(p), Number(i), c / (oldMass.get(Number(p)) + newMass[Number(i)] - c)]; })
    .filter(([, , j]) => j >= MATCH).sort((a, b) => b[2] - a[2]);
  const bestNew = new Map(), bestOld = new Map();
  for (const [p, i] of matches) { if (!bestNew.has(p)) bestNew.set(p, i); if (!bestOld.has(i)) bestOld.set(i, p); }
  const ids = groups.map((_, i) => (bestOld.has(i) && bestNew.get(bestOld.get(i)) === i ? bestOld.get(i) : fresh()));
  const events = [];
  for (const [pid] of prev) {
    if (size.get(pid) < MIN_SIZE) continue;
    const to = matches.filter(([p, i]) => p === pid && groups[i].length >= MIN_SIZE).map(([, i]) => ids[i]);
    if (to.length >= 2) events.push({ kind: "split", from: [pid], to });
    else if (!to.length) events.push({ kind: "died", from: [pid], to: [] });
  }
  groups.forEach((g, i) => {
    if (g.length < MIN_SIZE) return;
    const came = matches.filter(([p, j]) => j === i && size.get(p) >= MIN_SIZE).map(([p]) => p);
    if (!came.length) events.push({ kind: "born", from: [], to: [ids[i]] });
    else if (came.length >= 2) events.push({ kind: "merged", from: came, to: [ids[i]] });
  });
  return { ids, events };
}

// Nodes whose edge weight leads to several clusters: key → { strength, shares: { id: share } }.
export function bridges(edges, cluster) {
  const weight = new Map();
  const add = (n, c, w) => { if (!weight.has(n)) weight.set(n, new Map()); weight.get(n).set(c, (weight.get(n).get(c) ?? 0) + w); };
  for (const [p, w] of edges) { const [a, b] = p.split("|"); add(a, cluster.get(b), w); add(b, cluster.get(a), w); }
  const out = new Map();
  for (const [n, by] of weight) {
    const strength = [...by.values()].reduce((s, w) => s + w, 0);
    const shares = Object.fromEntries([...by].filter(([, w]) => w / strength >= SECONDARY).map(([c, w]) => [c, w / strength]));
    if (Object.keys(shares).length >= 2) out.set(n, { strength, shares });
  }
  return out;
}

// The words of a name: "Acme.Billing.Invoices.Export / Renderer" → Acme,
// Billing, Invoices, Export, Renderer. The atlas' own additions in
// parentheses don't count, nor do short lower-case glue words (and, src, lib).
export function words(name) {
  return new Set(String(name).replace(/\([^)]*\)/g, " ").split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 2 && !/^\d+$/.test(w) && !(w.length <= 3 && w === w.toLowerCase())));
}

// Per cluster the three words that carry much of its activation and are rare
// across all clustered names (class-based TF-IDF: share × log(1 + A / f), A
// = average cluster size, f = names containing the word). No word list:
// a company prefix or "src" stands in hundreds of names and sinks by itself.
export function topics(clusters, name, mass) {
  const freq = new Map(), shares = [];
  for (const members of clusters) {
    const share = new Map(), spelling = new Map();
    const total = members.reduce((s, n) => s + mass(n), 0);
    for (const n of members) {
      for (const w of words(name(n))) {
        const l = w.toLowerCase();
        share.set(l, (share.get(l) ?? 0) + mass(n) / total);
        if (!spelling.has(l)) spelling.set(l, w);
        freq.set(l, (freq.get(l) ?? 0) + 1);
      }
    }
    shares.push({ share, spelling });
  }
  const avg = clusters.reduce((s, m) => s + m.length, 0) / clusters.length;
  return shares.map(({ share, spelling }) => [...share].filter(([, s]) => s >= TOPIC_MIN_SHARE)
    .map(([w, s]) => [w, s * Math.log(1 + avg / freq.get(w))]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w]) => spelling.get(w)));
}

// One run: the partition warm-started from `prev` ([[id, Set of keys]]), the
// ids and events against it, the bridges. `mass(key)`: 1 + activation.
export function clusterRun(edges, prev, mass, fresh, { seed = 7 } = {}) {
  const nodes = [...new Set([...edges.keys()].flatMap((p) => p.split("|")))].sort();
  const initial = prev?.length ? new Map(prev.flatMap(([id, g]) => [...g].map((k) => [k, id]))) : null;
  const groups = leiden(nodes, edges, { resolution: RESOLUTION, seed, initial });
  const { ids, events } = follow(prev, groups, mass, fresh);
  const cluster = new Map(groups.flatMap((g, i) => g.map((k) => [k, ids[i]])));
  return { groups, ids, events, cluster, bridges: bridges(edges, cluster) };
}
