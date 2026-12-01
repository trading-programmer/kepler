// Where each node of the knowledge graph stands: the force model of the VS Code side bar's Knowledge Net
// (vscode-extension/media/graph.js step()) â€” repulsion, springs by relation, atlas units gathered around their
// cluster's centroid, clusters pushing each other apart â€” run here once per graph version instead of in every page.
// Deterministic (a seeded random per key) and incremental: a graph that keeps most of its nodes starts from the last
// positions, the known nodes nearly pinned, so one new fact does not make the net jump.

// FNV-1a: a key's seed, an edge's bend, a graph's signature.
export function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
// mulberry32: a stream of numbers in [0, 1) from a seed.
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A node's radius as graph.js draws it: atlas units smaller, both growing with their facts.
export const radiusOf = (n) => (n.repo ? Math.min(2.5 + Math.sqrt(n.factCount ?? 0) * 1.3, 12) : Math.min(4 + Math.sqrt(n.factCount ?? 0) * 1.6, 17));

const R = 380;          // the world's scale: graph.js's net radius in a ~1000 px view
const STEPS = 450;      // a cold layout's steps (graph.js cools from heat 1 by 1/450 a step)

// graph: { nodes: [{ key, kind, factCount, repo?, area? }], edges: [{ a, b, w, rel? }] } (the core's knowledge graph);
// prev: Map key â†’ [x, y] of the last layout. aspect: the views' width over height (the centering pulls harder
// vertically, so the net spreads sideways). budgetMs: the time a slice may hold the event loop before it yields.
// â†’ Map key â†’ [x, y], rounded to a tenth.
export async function layoutGraph(graph, { prev = new Map(), aspect = 1.7, budgetMs = 12 } = {}) {
  const areas = [...new Set(graph.nodes.map((n) => n.area).filter(Boolean))].sort();
  const N = graph.nodes.map((n) => ({
    key: n.key, r: radiusOf(n), q: n.repo ? 0.3 : 1, unit: !!n.repo, ai: n.area ? areas.indexOf(n.area) : -1,
    x: 0, y: 0, vx: 0, vy: 0, known: prev.has(n.key),
  }));
  const at = new Map(N.map((n, i) => [n.key, i]));
  const edges = [];
  for (const e of graph.edges) {
    const a = at.get(e.a), b = at.get(e.b);
    if (a != null && b != null && a !== b) edges.push({ a: N[a], b: N[b], w: e.w ?? 1, rel: e.rel ?? null });
  }
  const maxW = edges.reduce((m, e) => Math.max(m, e.w), 1);
  for (const e of edges) {
    const nw = e.w / maxW;
    e.rest = e.rel === "changes" ? 14 + e.a.r + e.b.r : e.rel === "changed" ? 140 : e.rel ? 45 : 90 - nw * 30;
    e.k = e.rel === "changes" ? 0.012 : e.rel === "changed" ? 0.0015 : e.rel ? 0.004 : 0.0035 * (0.5 + nw) * (e.a.unit || e.b.unit ? 0.08 : 1);
  }

  // Where each starts: where it stood; a newcomer beside a known neighbour; else entities around the centre and atlas
  // units in their cluster's sector, as graph.js seeds a first load.
  const near = new Map();
  for (const e of edges) {
    if (e.b.known) near.set(e.a.key, near.get(e.a.key) ?? e.b);
    if (e.a.known) near.set(e.b.key, near.get(e.b.key) ?? e.a);
  }
  for (const n of N) {
    const rnd = seeded(hash(n.key));
    if (n.known) { [n.x, n.y] = prev.get(n.key); continue; }
    const anchor = near.get(n.key);
    if (anchor) {
      const a = rnd() * Math.PI * 2;
      n.x = anchor.x + Math.cos(a) * 40; n.y = anchor.y + Math.sin(a) * 40;
    } else if (n.ai < 0) {
      const a = rnd() * Math.PI * 2, rr = R * (0.4 + 0.6 * rnd());
      n.x = Math.cos(a) * rr; n.y = Math.sin(a) * rr;
    } else {
      const aa = (n.ai / areas.length) * Math.PI * 2;
      n.x = Math.cos(aa) * R * 1.6 + (rnd() - 0.5) * 80; n.y = Math.sin(aa) * R * 1.6 + (rnd() - 0.5) * 80;
    }
  }

  // Mostly known: a short, warm settle in which the known nodes barely move; else the full cool-down.
  const known = N.filter((n) => n.known).length;
  const incremental = N.length > 0 && known >= N.length / 2;
  let heat = incremental ? 0.4 : 1, still = 0;
  const jitter = seeded(hash(`${N.length}:${edges.length}`));
  const kx = 0.0012 / aspect, ky = 0.0012 * aspect;
  const A = areas.length, ax = new Float64Array(A), ay = new Float64Array(A), an = new Float64Array(A), px = new Float64Array(A), py = new Float64Array(A);

  const step = () => {
    for (const n of N) { n.ox = n.x; n.oy = n.y; }
    for (let i = 0; i < N.length; i++) {
      const a = N[i];
      for (let j = i + 1; j < N.length; j++) {
        const b = N[j];
        let dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = jitter() - 0.5; dy = jitter() - 0.5; d2 = 1; }
        const d = Math.sqrt(d2), f = (1900 * a.q * b.q) / d2, fx = (dx / d) * f, fy = (dy / d) * f;
        a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
      }
      a.vx -= a.x * kx;
      a.vy -= a.y * ky;
    }
    for (const e of edges) {
      const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y, d = Math.hypot(dx, dy) || 1, f = (d - e.rest) * e.k;
      const fx = (dx / d) * f, fy = (dy / d) * f;
      e.a.vx += fx; e.a.vy += fy; e.b.vx -= fx; e.b.vy -= fy;
    }
    if (A) {
      ax.fill(0); ay.fill(0); an.fill(0); px.fill(0); py.fill(0);
      for (const n of N) if (n.ai >= 0) { ax[n.ai] += n.x; ay[n.ai] += n.y; an[n.ai]++; }
      for (let i = 0; i < A; i++) { ax[i] /= an[i] || 1; ay[i] /= an[i] || 1; }
      for (let i = 0; i < A; i++) {
        for (let j = i + 1; j < A; j++) {
          const dx = ax[i] - ax[j], dy = ay[i] - ay[j], d2 = Math.max(dx * dx + dy * dy, 100), d = Math.sqrt(d2), f = 40000 / d2;
          px[i] += (dx / d) * f; py[i] += (dy / d) * f; px[j] -= (dx / d) * f; py[j] -= (dy / d) * f;
        }
      }
      for (const n of N) {
        if (n.ai < 0) continue;
        n.vx += (ax[n.ai] - n.x) * 0.008 + px[n.ai];
        n.vy += (ay[n.ai] - n.y) * 0.008 + py[n.ai];
      }
    }
    const cool = Math.min(1, heat * 3);
    let moved = 0;
    for (const n of N) {
      n.vx *= 0.86; n.vy *= 0.86;
      const m = incremental && n.known ? 0.05 : 1;
      n.x += n.vx * cool * m; n.y += n.vy * cool * m;
      moved = Math.max(moved, Math.abs(n.x - n.ox), Math.abs(n.y - n.oy));
    }
    still = moved < 0.05 ? still + 1 : 0;
    heat = still >= 10 ? 0 : Math.max(0, heat - 1 / STEPS);
  };

  let t0 = Date.now();
  while (heat > 0 && N.length > 1) {
    step();
    if (Date.now() - t0 >= budgetMs) { await new Promise((r) => setImmediate(r)); t0 = Date.now(); }
  }
  return new Map(N.map((n) => [n.key, [Math.round(n.x * 10) / 10, Math.round(n.y * 10) / 10]]));
}
