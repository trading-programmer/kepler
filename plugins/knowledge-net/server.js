// The Knowledge Net station's server side: the net as the station draws it — the core's cached knowledge graph
// (api/knowledge.js knowledgeGraph, built in a worker), laid out here once per graph version and kept in the plugin's
// table so the net stands still across restarts and pages; the facts with their trust; an entity's facts and code for
// the side panel; the search. And the live pulses while a page shows the station (a lease the page renews): the
// deck's file touches as they happen (assistant/deck.js onDeckChange, in process), the knowledge calls and the
// recalled facts read every few seconds (knowledge_calls by id, memories.last_recalled_at), new swarm lessons —
// broadcast to the orbit pages. Nobody watching: no timer, no listener.
import { layoutGraph } from "./lib/layout.js";
import { graphSig, indexOf, factsLayer, payload, payloadSig, lessonOf, trustOf, pulseOfCall, pulseOfFile } from "./lib/net.js";
import { rank, factTerms } from "./lib/search.js";
import { createReads } from "./lib/reads.js";

const LAYOUT_V1 = "CREATE TABLE IF NOT EXISTS knowledge_net_layout (mode TEXT PRIMARY KEY, sig TEXT NOT NULL, positions TEXT NOT NULL, at TEXT NOT NULL)";
const WATCH_MS = 45_000;  // a page's lease: it renews every 20 s while the station shows
const POLL_MS = 3_000;    // the knowledge calls, the recalls, the lessons while watched
const FLUSH_MS = 250;     // a burst of file reads goes out as one broadcast
const LAYER_MS = 20_000;  // the facts layer a search maps its hits with, reused this long
const modeOf = (m) => (m === "linked" ? "linked" : "full");
const clip = (s, n) => { const t = String(s ?? "").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export default async function activate(ctx) {
  await ctx.migrate(1, LAYOUT_V1);
  let reads = null;
  const R = async () => (reads ??= createReads(await ctx.db()));

  // ── the net per atlas mode (linked: the code facts are about; full: every clustered unit) ──
  const nets = new Map(), laying = new Map();
  async function netOf(mode) {
    const { knowledgeGraph } = await ctx.import("api/knowledge.js");
    const graph = await knowledgeGraph(mode);
    const sig = graphSig(graph);
    const kept = nets.get(mode);
    if (kept?.sig === sig) {
      if (kept.graph !== graph) Object.assign(kept, { graph, idx: indexOf(graph) }); // fact counts, names: no new layout
      return kept;
    }
    if (laying.has(mode)) return laying.get(mode);
    const job = (async () => {
      const db = await ctx.db();
      const row = db.prepare("SELECT sig, positions FROM knowledge_net_layout WHERE mode = ?").get(mode);
      const stored = row ? new Map(Object.entries(JSON.parse(row.positions))) : new Map();
      let positions = stored;
      if (row?.sig !== sig) {
        const t0 = Date.now();
        positions = await layoutGraph(graph, { prev: kept?.positions ?? stored });
        db.prepare("INSERT OR REPLACE INTO knowledge_net_layout (mode, sig, positions, at) VALUES (?, ?, ?, ?)")
          .run(mode, sig, JSON.stringify(Object.fromEntries(positions)), new Date().toISOString());
        ctx.log.info(`${mode} net laid out: ${graph.nodes.length} nodes, ${graph.edges.length} edges, ${Date.now() - t0} ms`);
      }
      const net = { mode, sig, graph, positions, idx: indexOf(graph) };
      nets.set(mode, net);
      return net;
    })().finally(() => laying.delete(mode));
    laying.set(mode, job);
    return job;
  }

  const layers = new Map(); // mode → { at, sig, layer }
  async function layerOf(net, fresh = false) {
    const kept = layers.get(net.mode);
    if (!fresh && kept?.sig === net.sig && Date.now() - kept.at < LAYER_MS) return kept.layer;
    const r = await R();
    const layer = factsLayer({ facts: r.facts(), checks: r.checks(), links: r.links() }, net.graph.nodes, net.idx.index);
    layers.set(net.mode, { at: Date.now(), sig: net.sig, layer });
    return layer;
  }
  const lessonsNow = async () => { const r = await R(); return r.hasSwarm() ? r.lessons().map(lessonOf) : null; };

  // The net with its facts and lessons; have: the payload the page holds (unchanged → { same }).
  ctx.orbit.on("graph", async (d) => {
    const net = await netOf(modeOf(d?.mode));
    const layer = await layerOf(net, true), lessons = await lessonsNow();
    const sig = payloadSig(net.sig, layer, lessons);
    if (d?.have === sig) return { same: true, sig };
    return { sig, mode: net.mode, ...payload(net.graph, net.positions, net.idx.index, layer, lessons) };
  });

  // The side panel: a node's facts (text, source, date, trust) and its code — for an entity the units its facts are
  // linked to and its code neighbours in the net, for a unit its neighbours — and the entities beside it.
  ctx.orbit.on("entity", async (d) => {
    const key = String(d?.key ?? "");
    if (!key) throw new Error("entity: a node's key");
    const net = await netOf(modeOf(d?.mode));
    const r = await R();
    const i = net.idx.index.get(key), node = i == null ? null : net.graph.nodes[i], isUnit = key.startsWith("code:");
    const rows = isUnit ? r.factsOfUnit(key) : r.factsOfEntity(key);
    const ids = rows.map((f) => f.id), checks = new Map(r.checksOf(ids).map((c) => [c.fact, c])), now = new Date().toISOString();
    const trust = { plain: 0, confirmed: 0, doubtful: 0, stale: 0 };
    const facts = rows.map((f) => {
      const t = trustOf(f, checks.get(f.id), now);
      trust[t]++;
      return { id: f.id, text: clip(f.content, 1200), source: f.source ?? null, createdAt: f.createdAt, trust: t };
    });
    const near = new Map();
    if (i != null) {
      for (const e of net.graph.edges) {
        const other = e.a === key ? e.b : e.b === key ? e.a : null;
        if (other != null && (near.get(other) ?? -1) < (e.w ?? 0)) near.set(other, e.w ?? 0);
      }
    }
    const nodeOf = (k) => { const j = net.idx.index.get(k); return j == null ? null : net.graph.nodes[j]; };
    const units = new Map();
    if (!isUnit) for (const u of r.unitsOfFacts(ids)) units.set(u.node, u.facts);
    for (const [k] of [...near].sort((a, b) => b[1] - a[1])) if (k.startsWith("code:") && !units.has(k)) units.set(k, 0);
    const unitView = ([k, n]) => {
      const u = nodeOf(k), parts = k.slice(5).split("/").filter(Boolean);
      return { key: k, name: u?.name ?? parts.slice(-2).join("/"), repo: u?.repo ?? parts[0] ?? null, facts: n, inNet: !!u };
    };
    return {
      key, kind: node?.kind ?? key.split(":")[0], name: node?.name ?? key.replace(/^[a-z]+:/, ""), repo: node?.repo ?? null, area: node?.area ?? null,
      inNet: !!node, facts, trust,
      units: [...units].slice(0, 16).map(unitView),
      neighbours: [...near].filter(([k]) => !k.startsWith("code:")).sort((a, b) => b[1] - a[1]).slice(0, 12)
        .map(([k]) => ({ key: k, name: nodeOf(k)?.name ?? k, kind: nodeOf(k)?.kind ?? k.split(":")[0] })),
    };
  });

  // Forgiving over the drawn names and the facts' words; each hit says where to fly.
  ctx.orbit.on("search", async (d) => {
    const q = String(d?.q ?? "").trim().slice(0, 200);
    if (!q) return { q, hits: [] };
    const net = await netOf(modeOf(d?.mode));
    const r = await R();
    const layer = await layerOf(net);
    return { q, hits: rank(q, net.graph.nodes, r.factsWith(factTerms(q)), layer.homes) };
  });

  // ── the live pulses, while a page shows the station ──
  const leases = new Map(); // page → its lease's end
  let watch = null;         // { timer, offDeck, cursor, seen, queue, flushTimer } while some page watches
  const watching = () => {
    const now = Date.now();
    for (const [p, until] of leases) if (until < now) leases.delete(p);
    return leases.size > 0;
  };
  // A pulse's node keys across the nets the pages have (a page may show either atlas mode); facts are the page's to map.
  const empty = indexOf({ nodes: [], edges: [] });
  const across = (make) => {
    let out = null;
    for (const idx of nets.size ? [...nets.values()].map((n) => n.idx) : [empty]) {
      const p = make(idx);
      if (!p) continue;
      if (!out) out = p; else out.keys = [...new Set([...out.keys, ...p.keys])];
    }
    return out;
  };
  function queue(w, p) {
    if (!p || (!p.keys.length && !p.facts.length)) return;
    w.queue.push(p);
    w.flushTimer ??= setTimeout(() => {
      w.flushTimer = null;
      const pulses = w.queue.splice(0, 40);
      if (watch === w && pulses.length) ctx.orbit.broadcast("pulse", { pulses }).catch((e) => ctx.log.warn(`pulse not sent: ${e.message}`));
    }, FLUSH_MS);
  }
  // A session's reads and edits since the last look (the deck keeps each session's last few, each with its time).
  const newest = (s) => [...(s.reads ?? []), ...(s.edits ?? [])].reduce((m, x) => (x.at > m ? x.at : m), "");
  function touched(w, sessions) {
    for (const s of sessions) {
      const since = w.seen.get(s.id) ?? "";
      for (const [list, edit] of [[s.reads, false], [s.edits, true]]) {
        for (const x of list ?? []) {
          if (x.path && x.at > since) queue(w, across((idx) => pulseOfFile({ path: x.path, tool: x.tool, repo: s.repo, at: x.at, edit }, idx)));
        }
      }
      w.seen.set(s.id, newest(s) || since);
    }
  }
  async function poll(w) {
    if (watch !== w) return;
    if (!watching()) return stopWatch();
    const r = await R();
    const calls = r.callsAfter(w.cursor.call);
    if (calls.length) w.cursor.call = calls.at(-1).id;
    const pulses = calls.map((c) => across((idx) => pulseOfCall(c, idx))).filter(Boolean);
    const recalled = r.recalledAfter(w.cursor.recalled);
    if (recalled.length) {
      w.cursor.recalled = recalled.at(-1).at;
      const ids = recalled.map((x) => x.id), search = pulses.findLast((p) => p.source === "search");
      // The facts a session's knowledge_search returned are recalled with its call: they light up with it.
      if (search) search.facts = [...new Set([...search.facts, ...ids])];
      else pulses.push({ source: "recall", label: `recalled · ${ids.length} fact${ids.length === 1 ? "" : "s"}`, who: null, at: recalled.at(-1).at, keys: [], facts: ids });
    }
    for (const p of pulses) queue(w, p);
    if (r.hasSwarm()) {
      const lessons = r.lessonsAfter(w.cursor.lesson);
      if (lessons.length) {
        w.cursor.lesson = lessons.at(-1).received_at;
        ctx.orbit.broadcast("lessons", { lessons: lessons.map(lessonOf) }).catch((e) => ctx.log.warn(`lessons not sent: ${e.message}`));
      }
    }
  }
  async function startWatch() {
    if (watch) return;
    const w = watch = { queue: [], seen: new Map(), cursor: null, timer: null, offDeck: null, flushTimer: null };
    const r = await R();
    const now = new Date().toISOString();
    w.cursor = { call: r.lastCallId(), recalled: now, lesson: now };
    let deck = null;
    try { deck = await ctx.import("assistant/deck.js"); } catch (e) { ctx.log.warn(`no file pulses: ${e.message}`); }
    if (watch !== w) return; // left while it started
    w.timer = setInterval(() => poll(w).catch((e) => ctx.log.warn(`pulses not read: ${e.message}`)), POLL_MS);
    w.timer.unref?.();
    if (deck) {
      for (const s of deck.deckState()) w.seen.set(s.id, newest(s));
      w.offDeck = deck.onDeckChange((ev) => { if (ev === "session" && watch === w) touched(w, deck.deckState()); });
    }
  }
  function stopWatch() {
    const w = watch;
    if (!w) return;
    watch = null;
    clearInterval(w.timer);
    clearTimeout(w.flushTimer);
    w.offDeck?.();
  }
  ctx.orbit.on("watch", async (d) => {
    const page = String(d?.page ?? "").slice(0, 64) || "page";
    if (d?.on === false) leases.delete(page); else leases.set(page, Date.now() + WATCH_MS);
    if (watching()) await startWatch(); else stopWatch();
    return { watching: !!watch };
  });
  ctx.onStop(() => { leases.clear(); stopWatch(); });
}
