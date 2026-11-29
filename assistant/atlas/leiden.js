// Leiden communities (Traag, Waltman & van Eck 2019) for modularity with a
// resolution parameter — the partition leidenalg's RBConfigurationVertexPartition
// finds. Fast local moving, a refinement that only
// merges well-connected parts (so no community falls apart inside), and
// aggregation on the refined partition; two iterations, as leidenalg runs by
// default. `initial` (key → label) starts from an earlier partition: a
// community then only changes when the new evidence outweighs it.

// Mulberry32: a small seeded generator, so a run is reproducible.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(n, random) {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// A graph level: per node its degree (members' degrees summed on aggregated
// levels) and its weighted neighbours, self-loops left out.
function level(n, edgeList, degree) {
  const adj = Array.from({ length: n }, () => new Map());
  for (const [a, b, w] of edgeList) {
    if (a === b) continue;
    adj[a].set(b, (adj[a].get(b) ?? 0) + w);
    adj[b].set(a, (adj[b].get(a) ?? 0) + w);
  }
  return { n, adj: adj.map((m) => [...m]), degree };
}

// Moves nodes to the neighbouring community that gains most, revisiting the
// neighbours of every node that moved, until nothing gains.
function moveNodes(g, comm, gamma, twoM, random) {
  const total = new Float64Array(g.n);
  for (let v = 0; v < g.n; v++) total[comm[v]] += g.degree[v];
  const size = new Int32Array(g.n);
  for (let v = 0; v < g.n; v++) size[comm[v]]++;
  const empty = [];
  for (let c = 0; c < g.n; c++) if (!size[c]) empty.push(c);
  const queue = shuffled(g.n, random), queued = new Uint8Array(g.n).fill(1);
  let moved = false;
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head];
    queued[v] = 0;
    const from = comm[v], k = g.degree[v];
    const links = new Map();
    for (const [u, w] of g.adj[v]) links.set(comm[u], (links.get(comm[u]) ?? 0) + w);
    total[from] -= k;
    size[from]--;
    if (!size[from]) empty.push(from);
    let best = from, gain = (links.get(from) ?? 0) - gamma * k * total[from] / twoM;
    for (const [c, w] of links) {
      if (c === from) continue;
      const g2 = w - gamma * k * total[c] / twoM;
      if (g2 > gain) { gain = g2; best = c; }
    }
    if (gain < 0) best = empty[empty.length - 1];                  // alone (gain 0) beats every loss
    if (!size[best] && best === empty[empty.length - 1]) empty.pop();
    comm[v] = best;
    total[best] += k;
    size[best]++;
    if (best !== from) {
      moved = true;
      for (const [u] of g.adj[v]) if (!queued[u] && comm[u] !== best) { queued[u] = 1; queue.push(u); }
    }
  }
  return moved;
}

// Inside each community, starts from singletons and merges a node that is
// well connected to its community into the refined part it gains most with.
function refine(g, comm, gamma, twoM, random) {
  const refined = Int32Array.from({ length: g.n }, (_, i) => i);
  const members = new Map();
  for (let v = 0; v < g.n; v++) { if (!members.has(comm[v])) members.set(comm[v], []); members.get(comm[v]).push(v); }
  const commTotal = new Map();
  for (let v = 0; v < g.n; v++) commTotal.set(comm[v], (commTotal.get(comm[v]) ?? 0) + g.degree[v]);
  const total = Float64Array.from(g.degree);                   // per refined part
  const external = new Float64Array(g.n);                      // part's weight to the rest of its community
  for (let v = 0; v < g.n; v++) for (const [u, w] of g.adj[v]) if (comm[u] === comm[v]) external[v] += w;
  const singleton = new Uint8Array(g.n).fill(1);
  for (const [c, vs] of members) {
    const K = commTotal.get(c);
    const order = shuffled(vs.length, random).map((i) => vs[i]);
    for (const v of order) {
      if (!singleton[v]) continue;
      const k = g.degree[v];
      if (external[refined[v]] < gamma * k * (K - k) / twoM) continue;
      const links = new Map();
      for (const [u, w] of g.adj[v]) if (comm[u] === c && refined[u] !== refined[v]) links.set(refined[u], (links.get(refined[u]) ?? 0) + w);
      let best = -1, gain = 0;
      for (const [r, w] of links) {
        if (external[r] < gamma * total[r] * (K - total[r]) / twoM) continue;
        const g2 = w - gamma * k * total[r] / twoM;
        if (g2 > gain) { gain = g2; best = r; }
      }
      if (best < 0) continue;
      const own = refined[v];
      let toBest = 0, toRest = 0;
      for (const [u, w] of g.adj[v]) if (comm[u] === c) { if (refined[u] === best) toBest += w; else toRest += w; }
      refined[v] = best;
      total[best] += k;
      total[own] = 0;
      external[best] += external[own] - 2 * toBest;
      external[own] = 0;
      singleton[v] = 0;
      for (const [u] of g.adj[v]) if (refined[u] === best) singleton[u] = 0;
    }
  }
  return refined;
}

const dense = (labels) => { const m = new Map(); return Int32Array.from(labels, (l) => m.has(l) ? m.get(l) : (m.set(l, m.size), m.size - 1)); };

function once(base, start, gamma, twoM, random) {
  let g = base, comm = Int32Array.from(start);
  let mapTo = Int32Array.from({ length: base.n }, (_, i) => i);   // base node → node on this level
  while (true) {
    moveNodes(g, comm, gamma, twoM, random);
    comm = dense(comm);
    const parts = new Set(comm).size;
    if (parts === g.n) break;
    const refined = dense(refine(g, comm, gamma, twoM, random));
    const n = new Set(refined).size;
    if (n === g.n) break;                                          // nothing to aggregate: settled
    const degree = new Float64Array(n), next = new Int32Array(n);
    for (let v = 0; v < g.n; v++) { degree[refined[v]] += g.degree[v]; next[refined[v]] = comm[v]; }
    const edgeList = [];
    for (let v = 0; v < g.n; v++) for (const [u, w] of g.adj[v]) if (v < u && refined[u] !== refined[v]) edgeList.push([refined[v], refined[u], w]);
    mapTo = mapTo.map((x) => refined[x]);
    g = level(n, edgeList, degree);
    comm = next;
  }
  return dense(mapTo.map((x) => comm[x]));
}

// Communities over all `nodes` (keys) on `edges` (Map "a|b" → weight), biggest first.
export function leiden(nodes, edges, { resolution = 1.0, seed = 7, initial = null, iterations = 2 } = {}) {
  const index = new Map(nodes.map((k, i) => [k, i]));
  const edgeList = [], degree = new Float64Array(nodes.length);
  for (const [p, w] of edges) {
    const [a, b] = p.split("|").map((k) => index.get(k));
    edgeList.push([a, b, w]);
    degree[a] += w;
    degree[b] += w;
  }
  const twoM = degree.reduce((s, d) => s + d, 0);
  const base = level(nodes.length, edgeList, degree);
  const random = rng(seed);
  let comm = initial ? dense(nodes.map((k) => (initial.has(k) ? `c${initial.get(k)}` : `n${k}`))) : Int32Array.from({ length: nodes.length }, (_, i) => i);
  for (let i = 0; i < iterations; i++) comm = once(base, comm, resolution, twoM, random);
  const groups = new Map();
  nodes.forEach((k, i) => { if (!groups.has(comm[i])) groups.set(comm[i], []); groups.get(comm[i]).push(k); });
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

// Newman's modularity of a partition (with resolution), as igraph computes it.
export function modularity(edges, groups, resolution = 1.0) {
  const of = new Map();
  groups.forEach((g, i) => g.forEach((k) => of.set(k, i)));
  const inside = new Float64Array(groups.length), total = new Float64Array(groups.length);
  let twoM = 0;
  for (const [p, w] of edges) {
    const [a, b] = p.split("|");
    total[of.get(a)] += w;
    total[of.get(b)] += w;
    if (of.get(a) === of.get(b)) inside[of.get(a)] += 2 * w;
    twoM += 2 * w;
  }
  let q = 0;
  for (let c = 0; c < groups.length; c++) q += inside[c] - resolution * total[c] * total[c] / twoM;
  return q / twoM;
}

// Normalised mutual information of two partitions over the nodes both hold
// (Danon et al. 2005, as igraph's compare_communities "nmi").
export function nmi(groupsA, groupsB) {
  const a = new Map(), b = new Map();
  groupsA.forEach((g, i) => g.forEach((k) => a.set(k, i)));
  groupsB.forEach((g, i) => g.forEach((k) => b.set(k, i)));
  const keys = [...a.keys()].filter((k) => b.has(k));
  const n = keys.length, joint = new Map(), ca = new Map(), cb = new Map();
  for (const k of keys) {
    const x = a.get(k), y = b.get(k);
    joint.set(`${x}|${y}`, (joint.get(`${x}|${y}`) ?? 0) + 1);
    ca.set(x, (ca.get(x) ?? 0) + 1);
    cb.set(y, (cb.get(y) ?? 0) + 1);
  }
  const h = (m) => -[...m.values()].reduce((s, c) => s + (c / n) * Math.log(c / n), 0);
  let mi = 0;
  for (const [xy, c] of joint) { const [x, y] = xy.split("|").map(Number); mi += (c / n) * Math.log((c * n) / (ca.get(x) * cb.get(y))); }
  const hs = h(ca) + h(cb);
  return hs ? (2 * mi) / hs : 1;
}
