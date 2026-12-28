// The Knowledge Net station: the knowledge net and the code atlas as the neon particle net of the VS Code side bar's
// Knowledge Net (vscode-extension/media/graph.js) — entities and atlas units as glowing nodes, their facts as dust, the
// atlas clusters as clouds — big, with pan and zoom, a side panel for what is clicked, a search that flies to what it
// finds, live pulses where a session searches the net or touches a file, a trust layer and the swarm's lessons at the
// rim. The server lays the net out (server.js), so the page never simulates: it draws only while something changes —
// the camera moving, a hover, a pulse or an arrival fading, new data — and nothing at rest or while hidden.
// Everything under .knet; it talks to its plugin's server only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "knowledge-net";
  const ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M5.5 15.5Q8 11.5 12 11M12 11q3.5-3.6 6.5-4.5M12 11q2.5 4 6 5.5M5.5 15.5q1.5 3 5.5 3.5" opacity=".75"/><circle cx="12" cy="11" r="2.5" fill="currentColor" stroke="none"/><circle cx="5.5" cy="15.5" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="6.5" r="1.6" fill="currentColor" stroke="none"/><circle cx="18" cy="16.5" r="1.4" fill="currentColor" stroke="none"/><circle cx="11" cy="19" r="1.1" fill="currentColor" stroke="none"/></svg>';
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ── the look (graph.js) ──
  const KIND_COLORS = { repo: "#6f8bff", ticket: "#ff5fa0", person: "#c77dff", service: "#9d7bff", pipeline: "#ff6b6b", topic: "#6a5f9e", team: "#d27bf0", code: "#5ec8ff" };
  const GOLD = "255,196,110", HOT = "255,232,214", ICE = "226,240,255", DOUBT = "176,166,204";
  const hexRgb = (hex) => { const v = parseInt(hex.slice(1), 16); return [v >> 16, (v >> 8) & 255, v & 255]; };
  const mixRgb = (a, b, t) => a.map((c, i) => Math.round(c + (b[i] - c) * t));
  const FLOOR_RGB = [[255, 79, 154], [154, 92, 255], [79, 107, 255]];
  const paletteAt = (u) => (u < 0.5 ? mixRgb(FLOOR_RGB[0], FLOOR_RGB[1], u * 2) : mixRgb(FLOOR_RGB[1], FLOOR_RGB[2], u * 2 - 1));
  const FLOOR_LUT = Array.from({ length: 48 }, (_, i) => `rgb(${paletteAt(i / 47)})`);
  const TRUST = ["plain", "confirmed", "doubtful", "stale"];
  const TRUST_LABEL = { confirmed: "confirmed", doubtful: "doubtful", stale: "expired", plain: "unchecked" };
  const REL = [null, "changes", "references", "changed"];
  const DPR_CAP = 1.5;        // the net's backing store at most 1.5 device pixels per pixel
  const PULSE_MS = 1500;      // a lit node or fact fades over this
  const FLY_MS = 700;         // the camera's flight to a search hit
  const ARRIVE_MS = 1400;     // a new swarm lesson flying in
  const GOLDEN = 2.39996323;  // a node's facts on a sunflower spiral
  const RIM_BINS = 48;        // the net's outline, measured in this many directions
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const seeded = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const radiusOf = (n) => (n.repo ? Math.min(2.5 + Math.sqrt(n.f) * 1.3, 12) : Math.min(4 + Math.sqrt(n.f) * 1.6, 17));
  // The Swarm plugin's topic tag (plugins/swarm/lib/sanitize.js): a lesson names its topics so.
  const topicTag = (name) => String(name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const easeOut = (t) => 1 - (1 - t) ** 3;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dateOf = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); };
  const ago = (ms) => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : `${Math.floor(s / 86400)} d`; };
  const count = (n) => (n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

  function sheet(w, h, paint) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.ceil(w)); c.height = Math.max(1, Math.ceil(h));
    paint(c.getContext("2d"));
    return c;
  }
  // A soft radial glow, painted once per colour: far cheaper than shadowBlur.
  const glowSprite = (rgb) => sheet(64, 64, (x) => {
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, `rgba(${rgb},0.9)`); g.addColorStop(0.18, `rgba(${rgb},0.35)`); g.addColorStop(0.5, `rgba(${rgb},0.08)`); g.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  });
  // An atlas cluster's cloud: wide and faint.
  const cloudSprite = (rgb) => sheet(128, 128, (x) => {
    const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, `rgba(${rgb},0.16)`); g.addColorStop(0.45, `rgba(${rgb},0.07)`); g.addColorStop(1, `rgba(${rgb},0)`);
    x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  });
  // A hub's filament burst (graph.js burstSprite), from its own seed so it looks the same on every page.
  function burstSprite(rgb, count, reach, rnd) {
    const s = 1.25;
    return sheet(reach * 2 * s, reach * 2 * s, (x) => {
      x.scale(s, s); x.translate(reach, reach); x.globalCompositeOperation = "lighter";
      for (let i = 0; i < count; i++) {
        const a = rnd() * Math.PI * 2, len = reach * (0.3 + 0.7 * rnd() ** 1.4), bend = (rnd() - 0.5) * 0.8;
        const ex = Math.cos(a) * len, ey = Math.sin(a) * len, qx = Math.cos(a + bend) * len * 0.5, qy = Math.sin(a + bend) * len * 0.5;
        const g = x.createLinearGradient(0, 0, ex, ey);
        g.addColorStop(0, `rgba(${rgb},0.55)`); g.addColorStop(1, `rgba(${rgb},0)`);
        x.strokeStyle = g; x.lineWidth = 0.45;
        x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(qx, qy, ex, ey); x.stroke();
        for (let t = 0.2; t < 1; t += 0.12 + rnd() * 0.18) {
          const u = 1 - t;
          x.fillStyle = `rgba(${rgb},${0.7 * (1 - t)})`;
          x.beginPath(); x.arc(2 * u * t * qx + t * t * ex, 2 * u * t * qy + t * t * ey, 0.5 + rnd() * 0.6, 0, Math.PI * 2); x.fill();
        }
        if (rnd() < 0.3) { x.fillStyle = `rgba(${rgb},0.5)`; x.beginPath(); x.arc(ex, ey, 1.1, 0, Math.PI * 2); x.fill(); }
      }
    });
  }
  // The still ground under the net, painted once per size: the night (graph.js's backdrop), out-of-focus bokeh, the
  // particle floor riding two waves (a frozen moment of graph.js's) and the vignette — one layer, so a frame of the net
  // has no more layers to put together than it needs.
  function paintGround(c, w, h) {
    const x = c.getContext("2d"), rnd = seeded(7);
    const night = x.createLinearGradient(0, 0, 0, h);
    night.addColorStop(0, "#0c0624"); night.addColorStop(0.6, "#060416"); night.addColorStop(1, "#0a0522");
    x.fillStyle = night; x.fillRect(0, 0, w, h);
    for (const [fx, fy, fr, rgb, a] of [[0.15, 0.6, 0.6, "255,70,150", 0.13], [0.5, 0.45, 0.45, "150,80,255", 0.08], [0.88, 0.3, 0.55, "80,100,255", 0.12]]) {
      const wash = x.createRadialGradient(fx * w, fy * h, 0, fx * w, fy * h, fr * Math.max(w, h));
      wash.addColorStop(0, `rgba(${rgb},${a})`); wash.addColorStop(1, `rgba(${rgb},0)`);
      x.fillStyle = wash; x.fillRect(0, 0, w, h);
    }
    x.globalCompositeOperation = "lighter";
    const floor = FLOOR_RGB.map((rgb) => glowSprite(rgb.join(",")));
    for (let i = 0; i < 70; i++) {
      const bx = rnd(), by = rnd() * 0.75, z = 0.15 + rnd() * 0.5, r = 1 + rnd() * 4, ph = rnd() * Math.PI * 2, s = r * (2 + 4 * z);
      x.globalAlpha = (0.18 + 0.35 * z) * (0.6 + 0.4 * Math.sin(ph));
      x.drawImage(floor[Math.min(2, Math.floor(bx * 3))], bx * w - s, by * h - s, s * 2, s * 2);
    }
    const horizon = h * 0.66, rows = 24;
    for (let i = 0; i < rows; i++) {
      const p = i / (rows - 1), y0 = horizon + (h * 1.05 - horizon) * p * p;
      const gap = 4.5 + p * 8, amp = 5 + p * 50, size = 0.8 + p * 1.4, fade = 0.1 + p * 0.6;
      for (let fx = 0; fx < w; fx += gap) {
        const hill = 0.55 + 0.45 * Math.sin(fx * 0.0035 + i * 0.08 + 1.2);
        const wave = Math.sin(fx * 0.009 + i * 0.32) * 0.6 + Math.sin(fx * 0.023 + i * 0.18) * 0.4;
        x.globalAlpha = fade * (0.25 + 0.375 * (wave + 1));
        x.fillStyle = FLOOR_LUT[Math.max(0, Math.min(FLOOR_LUT.length - 1, ((fx / w) * FLOOR_LUT.length) | 0))];
        x.fillRect(fx, y0 - (wave * 0.5 + hill) * amp, size, size);
      }
    }
    x.globalAlpha = 1;
    x.globalCompositeOperation = "source-over";
    const vig = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    vig.addColorStop(0, "rgba(2,1,8,0)"); vig.addColorStop(1, "rgba(2,1,8,0.7)");
    x.fillStyle = vig; x.fillRect(0, 0, w, h);
  }

  K.registerStation({ plugin: PLUGIN, id: "net", title: "Knowledge net", icon: ICON, wide: true, group: "know", mount });

  function readPrefs() { try { return JSON.parse(localStorage.getItem("kepler.knowledgeNet") ?? "{}") ?? {}; } catch { return {}; } }
  function savePrefs(p) { try { localStorage.setItem("kepler.knowledgeNet", JSON.stringify(p)); } catch { /* a page without storage keeps them for now */ } }

  function mount(root, api) {
    const page = Math.random().toString(36).slice(2, 10);
    const prefs = readPrefs();
    const st = { mode: prefs.mode === "linked" ? "linked" : "full", trust: prefs.trust === true, swarm: prefs.swarm !== false, sig: null, loadedAt: 0, loading: false, panel: null, hits: [], hit: 0, q: "", ticks: [] };
    root.innerHTML = `<div class="knet">
      <canvas class="knet-ground" aria-hidden="true"></canvas>
      <canvas class="knet-cv" role="img" aria-label="The knowledge net"></canvas>
      <canvas class="knet-fx" aria-hidden="true"></canvas>
      <div class="knet-hud knet-tl">
        <div class="knet-title">Knowledge Net</div>
        <div class="knet-stats"></div>
        <label class="knet-search"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input class="knet-q" type="search" placeholder="Search entities, facts, code" autocomplete="off" spellcheck="false" aria-label="Search the knowledge net"></label>
        <div class="knet-hits" role="listbox" hidden></div>
      </div>
      <div class="knet-hud knet-tr">
        <div class="knet-seg" role="group" aria-label="Atlas"><button type="button" data-mode="linked">Linked code</button><button type="button" data-mode="full">Full atlas</button></div>
        <button type="button" class="knet-tog" data-layer="trust"><i></i>Trust</button>
        <button type="button" class="knet-tog" data-layer="swarm" hidden><i></i>Swarm</button>
        <div class="knet-legend" hidden></div>
      </div>
      <div class="knet-ticker" aria-live="polite"></div>
      <div class="knet-tip" hidden></div>
      <div class="knet-panel" aria-hidden="true"><button type="button" class="knet-x" data-close aria-label="Close">×</button><div class="knet-pbody"></div></div>
      <div class="knet-note" hidden></div>
    </div>`;
    const el = root.querySelector(".knet"), $ = (s) => el.querySelector(s);
    const cv = $(".knet-cv"), g = cv.getContext("2d"), fx = $(".knet-fx"), q = fx.getContext("2d"), groundCv = $(".knet-ground");
    const stats = $(".knet-stats"), input = $(".knet-q"), hitsEl = $(".knet-hits"), legend = $(".knet-legend"), ticker = $(".knet-ticker");
    const tip = $(".knet-tip"), panel = $(".knet-panel"), pbody = $(".knet-pbody"), noteEl = $(".knet-note");

    const view = { w: 0, h: 0, dpr: 1, hud: null };
    const tf = { x: 0, y: 0, k: 1 };
    let D = null;          // the net as drawn (build)
    let userCam = false;   // the owner moved the camera: a new payload keeps it
    let shown = false, raf = 0, cam = null, hover = null, sel = null, drag = null, pinch = null;
    let ro = null, offPulse = null, offLessons = null, leaseTimer = 0, searchTimer = 0, tickTimer = 0;
    const pointers = new Map(), flashes = new Map(), factFlashes = new Map(), arrivals = new Map(), widths = new Map();
    const sprites = new Map();
    const glowOf = (rgb) => sprites.get(rgb) ?? sprites.set(rgb, glowSprite(rgb)).get(rgb);
    const cloudOf = (rgb) => sprites.get(`c${rgb}`) ?? sprites.set(`c${rgb}`, cloudSprite(rgb)).get(`c${rgb}`);
    const burstOf = (n) => n.burst ?? (n.burst = burstSprite(n.rgb, Math.min(16 + n.deg, 56), n.reach, seeded(hash(n.key))));

    // Frames only on demand: a change asks for one; a frame asks for the next only while something still moves.
    const running = () => shown && api.active() && !document.hidden && view.w > 0;
    const schedule = () => { if (!raf && running()) raf = requestAnimationFrame(frame); };
    const note = (text) => { noteEl.textContent = text; noteEl.hidden = !text; };

    // ── the data: the server's payload → what the frames draw ──
    function build(d) {
      const repos = [...new Set(d.nodes.map((n) => n.repo).filter(Boolean))].sort();
      const repoRgb = new Map(repos.map((r, i) => [r, paletteAt(repos.length > 1 ? i / (repos.length - 1) : 0.5)]));
      const nodes = d.nodes.map((n, i) => {
        const rgbA = n.repo ? repoRgb.get(n.repo) : hexRgb(KIND_COLORS[n.kind] ?? "#8b93a1");
        return { ...n, i, r: radiusOf(n), rgbA, rgb: rgbA.join(","), hi: mixRgb(rgbA, [255, 255, 255], 0.55).join(","), phase: (hash(n.key) / 4294967296) * Math.PI * 2, facts: [], deg: 0, burst: null };
      });
      const byKey = new Map(nodes.map((n) => [n.key, n]));
      const adj = nodes.map(() => new Set()), edgesOf = nodes.map(() => []);
      const edges = d.edges.map(([a, b, w, rel]) => {
        const A = nodes[a], B = nodes[b], bend = ((hash(`${A.key}|${B.key}`) / 4294967296) - 0.5) * 0.35;
        const e = { a: A, b: B, w, rel: REL[rel], cx: (A.x + B.x) / 2 - (B.y - A.y) * bend, cy: (A.y + B.y) / 2 + (B.x - A.x) * bend };
        adj[a].add(b); adj[b].add(a); edgesOf[a].push(e); edgesOf[b].push(e);
        return e;
      });
      const maxW = edges.reduce((m, e) => Math.max(m, e.w), 1);
      const co = edges.filter((e) => !e.rel);
      for (const e of edges) e.nw = e.w / maxW;
      const pathCut = co.map((e) => e.nw).sort((x, y) => y - x)[Math.floor(co.length * 0.05)] ?? 1;
      // Positions never change between payloads: each edge's curve is a Path2D made once, the net's links one path per
      // colour and weight step (graph.js's batches).
      const buckets = new Map(), paths = [];
      for (const e of edges) {
        const rgb = mixRgb(e.a.rgbA, e.b.rgbA, 0.5);
        e.rgb = rgb.join(","); e.hi = mixRgb(rgb, [255, 255, 255], 0.5).join(",");
        e.p = new Path2D(); e.p.moveTo(e.a.x, e.a.y); e.p.quadraticCurveTo(e.cx, e.cy, e.b.x, e.b.y);
        if (!e.rel && e.nw >= pathCut && e.nw > 0.3) { paths.push(e); continue; }
        const step = Math.round(e.nw * 4) / 4, faint = e.rel === "changes" || e.rel === "changed";
        const alpha = faint ? 0.07 : e.rel ? 0.16 : 0.1 + step * 0.3, width = faint ? 0.5 : e.rel ? 0.7 : 0.5 + step * 0.8;
        const key = `${e.rgb}|${alpha}|${width}`;
        if (!buckets.has(key)) buckets.set(key, { style: `rgba(${e.rgb},${alpha})`, width, path: new Path2D() });
        buckets.get(key).path.addPath(e.p);
      }
      for (const n of nodes) n.deg = adj[n.i].size;
      const hubs = [...nodes].sort((x, y) => y.deg - x.deg).slice(0, Math.min(24, Math.ceil(nodes.length * 0.1))).filter((n) => n.deg >= 8);
      for (const n of hubs) n.reach = Math.min(18 + n.r * 3 + n.deg * 1.2, 90);
      // A node's facts on a spiral around it, oldest inside: a new fact lands at the edge, the others keep their places.
      const facts = [], factById = new Map();
      for (const [id, home, t] of d.facts) {
        const n = nodes[home];
        if (!n) continue;
        const j = n.facts.length, a = n.phase + j * GOLDEN, rr = n.r * 1.6 + 2.6 * Math.sqrt(j + 1);
        const f = { id, n, trust: TRUST[t] ?? "plain", x: n.x + Math.cos(a) * rr, y: n.y + Math.sin(a) * rr };
        n.facts.push(f); facts.push(f); factById.set(id, f);
      }
      for (const n of nodes) n.cloud = n.facts.length ? n.r * 1.6 + 2.6 * Math.sqrt(n.facts.length) + 4 : n.r;
      // The atlas clusters: their units' centre and spread, their colour.
      const groups = new Map();
      for (const n of nodes) if (n.area) { if (!groups.has(n.area)) groups.set(n.area, []); groups.get(n.area).push(n); }
      const clusters = [...groups].map(([name, list]) => {
        const x = list.reduce((s, n) => s + n.x, 0) / list.length, y = list.reduce((s, n) => s + n.y, 0) / list.length;
        const spread = Math.sqrt(list.reduce((s, n) => s + (n.x - x) ** 2 + (n.y - y) ** 2, 0) / list.length);
        const rgb = [0, 1, 2].map((c) => Math.round(list.reduce((s, n) => s + n.rgbA[c], 0) / list.length));
        return { name, x, y, r: spread * 1.7 + 40, rgb: rgb.join(","), n: list.length, top: y - spread * 1.2 - 20 };
      });
      // The net's centre and its outline (how far it reaches in each direction): where the swarm's lessons land.
      const cx = nodes.reduce((s, n) => s + n.x, 0) / (nodes.length || 1), cy = nodes.reduce((s, n) => s + n.y, 0) / (nodes.length || 1);
      const bins = new Float64Array(RIM_BINS);
      for (const n of nodes) {
        const b = Math.floor(((Math.atan2(n.y - cy, n.x - cx) + Math.PI) / (Math.PI * 2)) * RIM_BINS) % RIM_BINS;
        bins[b] = Math.max(bins[b], Math.hypot(n.x - cx, n.y - cy) + n.r + (n.cloud ?? 0));
      }
      const rim = Array.from(bins, (_, b) => Math.max(bins[(b + RIM_BINS - 1) % RIM_BINS], bins[b], bins[(b + 1) % RIM_BINS], 80));
      D = { mode: d.mode, nodes, byKey, adj, edgesOf, edges, buckets: [...buckets.values()], paths, hubs, facts, factById, clusters, cx, cy, rim,
        trustCounts: d.trust ?? {}, factTotal: d.factTotal ?? facts.length, swarm: !!d.swarm, lessons: [], lessonById: new Map(), anchors: new Map() };
      for (const n of nodes) if (["topic", "service", "tool"].includes(n.kind)) D.anchors.set(topicTag(n.name), n);
      for (const l of d.swarm?.lessons ?? []) addLesson(l);
      placeLessons();
      if (sel != null) sel = byKey.get(selKey)?.i ?? null;
      hover = null;
      flashes.clear(); factFlashes.clear(); arrivals.clear();
      drawHud(); // and with it a new bitmap
    }
    let selKey = null;
    function addLesson(l) {
      if (D.lessonById.has(l.id)) return null;
      const home = l.topics.map((t) => D.anchors.get(t)).find(Boolean) ?? null;
      const lesson = { ...l, home, x: 0, y: 0, sx: 0, sy: 0 };
      D.lessons.push(lesson); D.lessonById.set(l.id, lesson);
      return lesson;
    }
    // Each lesson just outside the net's outline, in the direction of the node it is about (spread when several are),
    // else where its id falls; it flies in from far out along the same line.
    function placeLessons() {
      const per = new Map();
      for (const l of D.lessons) { const k = l.home?.key ?? ""; if (!per.has(k)) per.set(k, []); per.get(k).push(l); }
      for (const [, list] of per) {
        list.forEach((l, j) => {
          const rnd = seeded(hash(l.id));
          const dir = l.home ? Math.atan2(l.home.y - D.cy, l.home.x - D.cx) : rnd() * Math.PI * 2;
          const a = dir + (j - (list.length - 1) / 2) * 0.06 + (rnd() - 0.5) * 0.03;
          const b = Math.floor(((a + Math.PI * 3) / (Math.PI * 2)) * RIM_BINS) % RIM_BINS, r = D.rim[b] + 30 + rnd() * 40;
          Object.assign(l, { a, x: D.cx + Math.cos(a) * r, y: D.cy + Math.sin(a) * r, sx: D.cx + Math.cos(a) * r * 2.4, sy: D.cy + Math.sin(a) * r * 2.4 });
        });
      }
    }

    function drawHud() {
      if (!D) { stats.textContent = ""; return; }
      const units = D.nodes.filter((n) => n.kind === "code").length;
      stats.textContent = `${count(D.nodes.length - units)} entities · ${count(units)} units · ${count(D.edges.length)} links · ${count(D.factTotal)} facts`;
      for (const b of el.querySelectorAll("[data-mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === st.mode));
      const trustBtn = $('[data-layer="trust"]'), swarmBtn = $('[data-layer="swarm"]');
      trustBtn.setAttribute("aria-pressed", String(st.trust));
      swarmBtn.hidden = !D.swarm;
      swarmBtn.setAttribute("aria-pressed", String(st.swarm));
      swarmBtn.lastChild.textContent = `Swarm · ${D.lessons.length}`;
      const t = D.trustCounts;
      legend.hidden = !st.trust;
      legend.innerHTML = `<span class="knet-l-confirmed"><i></i>confirmed <b>${count(t.confirmed ?? 0)}</b></span><span class="knet-l-doubtful"><i></i>doubtful <b>${count(t.doubtful ?? 0)}</b></span><span class="knet-l-stale"><i></i>expired <b>${count(t.stale ?? 0)}</b></span><span class="knet-l-plain"><i></i>unchecked <b>${count(t.plain ?? 0)}</b></span>`;
      hudChanged();
    }

    async function load() {
      if (st.loading) return;
      st.loading = true;
      if (!D) note("Building the net…");
      try {
        const want = st.mode, d = await api.send("graph", { mode: want, have: D?.mode === want ? st.sig : null });
        st.loadedAt = Date.now();
        if (!d.same && want === st.mode) {
          const switched = !D || D.mode !== d.mode;
          build(d);
          st.sig = d.sig;
          if (switched || !userCam) { userCam = false; fit(false); }
          if (st.panel?.key) openPanel(st.panel.key, { highlight: st.panel.highlight });
        }
        note("");
      } catch (e) {
        note(`The net did not load: ${e.message}`);
      }
      st.loading = false;
      schedule();
    }

    // ── the camera ──
    function fit(animate) {
      if (!D?.nodes.length || !view.w) return;
      const xs = D.nodes.map((n) => n.x).sort((a, b) => a - b), ys = D.nodes.map((n) => n.y).sort((a, b) => a - b);
      const lo = Math.floor(xs.length * 0.03), hi = Math.max(lo, Math.ceil(xs.length * 0.97) - 1);
      const bw = Math.max(xs[hi] - xs[lo], 1), bh = Math.max(ys[hi] - ys[lo], 1);
      const k = clamp(Math.min((view.w * 0.84) / bw, (view.h * 0.7) / bh), 0.08, 2.4);
      const to = { k, x: view.w / 2 - ((xs[lo] + xs[hi]) / 2) * k, y: view.h * 0.47 - ((ys[lo] + ys[hi]) / 2) * k };
      if (animate) tween(to, FLY_MS); else Object.assign(tf, to);
    }
    function tween(to, ms) { cam = { from: { ...tf }, to, t0: performance.now(), ms }; schedule(); }
    function flyTo(n) {
      const free = view.w - (panel.classList.contains("knet-open") ? panel.offsetWidth : 0);
      const k = clamp(Math.max(tf.k, 1.5), 0.08, 2.6), cxs = free > view.w * 0.4 ? free / 2 : view.w / 2;
      userCam = true;
      tween({ k, x: cxs - n.x * k, y: view.h * 0.47 - n.y * k }, FLY_MS);
    }
    function zoomAt(mx, my, k2) {
      k2 = clamp(k2, 0.08, 4);
      tf.x = mx - (mx - tf.x) * (k2 / tf.k);
      tf.y = my - (my - tf.y) * (k2 / tf.k);
      tf.k = k2;
      userCam = true; cam = null;
      schedule();
    }

    // ── a frame: the net from its bitmap, what lights up on a canvas above it ──
    // The net itself — everything but what fades or flies in — is drawn into a bitmap a margin larger than the view: a
    // pan moves the bitmap, a zoom or a flight scales it while it lasts. It is drawn anew when what it shows changes
    // (stamp), when the view outruns its margin, and once a gesture ends (crisp, the names placed anew). What fades or
    // flies in has a canvas of its own above the net, so a pulse leaves the net's canvas as it is; it fades at 30 frames a
    // second, as graph.js animates (a gesture draws as fast as the hand moves).
    const base = { cv: null, stamp: -1, tx: 0, ty: 0, k: 1, M: 0, w: 0, h: 0, vw: 0, vh: 0, dpr: 0 };
    const shownAs = { stamp: -1, x: NaN, y: NaN, k: NaN, w: 0, h: 0, dpr: 0, loose: false }; // what the net's canvas shows
    let stamp = 0, wheelUntil = 0, wheelTimer = 0, waitTimer = 0, fxDrawn = false;
    const dirty = () => { stamp++; schedule(); };
    const hudChanged = () => { view.hud = null; dirty(); };
    const gesturing = (now) => !!(drag?.moved || pinch || cam || now < wheelUntil);
    function frame(now) {
      raf = 0;
      if (!running()) return;
      let busy = false;
      if (cam) {
        const t = Math.min(1, (now - cam.t0) / cam.ms), e = easeInOut(t);
        for (const k of ["x", "y", "k"]) tf[k] = cam.from[k] + (cam.to[k] - cam.from[k]) * e;
        if (t < 1) busy = true; else cam = null;
      }
      for (const [k, t0] of flashes) if (now - t0 >= PULSE_MS) flashes.delete(k); else busy = true;
      for (const [k, t0] of factFlashes) if (now - t0 >= PULSE_MS) factFlashes.delete(k); else busy = true;
      for (const [k, t0] of arrivals) if (now - t0 >= ARRIVE_MS) { arrivals.delete(k); stamp++; } else if (st.swarm) busy = true;
      const { w, h, dpr } = view, moving = gesturing(now);
      const netStale = shownAs.stamp !== stamp || shownAs.x !== tf.x || shownAs.y !== tf.y || shownAs.k !== tf.k || shownAs.w !== w || shownAs.h !== h
        || shownAs.dpr !== dpr || (shownAs.loose && !moving);
      if (netStale) {
        let loose = false;
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 1;
        g.clearRect(0, 0, w, h);
        if (D) {
          const s = tf.k / base.k, ox = tf.x - (base.tx + base.M) * s, oy = tf.y - (base.ty + base.M) * s;
          const same = base.cv && base.stamp === stamp && base.vw === w && base.vh === h && base.dpr === dpr;
          const exact = s === 1 && tf.x === base.tx && tf.y === base.ty;
          const covers = ox <= 0.5 && oy <= 0.5 && ox + base.w * s >= w - 0.5 && oy + base.h * s >= h - 0.5;
          if (same && exact) g.drawImage(base.cv, -base.M, -base.M, base.w, base.h);
          else if (same && moving && covers && s > 0.6 && s < 1.7) {
            // whole device pixels while it only moves: no resampling blur
            const px = s === 1 ? Math.round(ox * dpr) / dpr : ox, py = s === 1 ? Math.round(oy * dpr) / dpr : oy;
            g.drawImage(base.cv, px, py, base.w * s, base.h * s);
            loose = true; // moved or scaled, the names where they were: drawn anew once the gesture ends
          } else {
            paintBase();
            g.drawImage(base.cv, -base.M, -base.M, base.w, base.h);
          }
        }
        Object.assign(shownAs, { stamp, x: tf.x, y: tf.y, k: tf.k, w, h, dpr, loose });
      }
      const focus = D && (hover?.node ?? (sel != null ? D.nodes[sel] : null)), hl = D && st.swarm ? hover?.lesson ?? null : null;
      const fxNow = !!D && (!!focus || !!hl || flashes.size > 0 || factFlashes.size > 0 || (arrivals.size > 0 && st.swarm));
      if (fxNow || fxDrawn) {
        q.setTransform(1, 0, 0, 1, 0, 0);
        q.clearRect(0, 0, fx.width, fx.height);
        if (fxNow) overlay(q, now, focus, hl);
        fxDrawn = fxNow;
      }
      if (!busy) return;
      if (cam) schedule();
      else { clearTimeout(waitTimer); waitTimer = setTimeout(schedule, 31); } // only fading: the next frame in 31 ms
    }

    function paintBase() {
      const { w, h, dpr } = view, M = Math.round(Math.min(320, Math.max(w, h) * 0.25)), bw = w + 2 * M, bh = h + 2 * M;
      base.cv ??= document.createElement("canvas");
      const W = Math.round(bw * dpr), H = Math.round(bh * dpr);
      if (base.cv.width !== W || base.cv.height !== H) { base.cv.width = W; base.cv.height = H; }
      paintNet(base.cv.getContext("2d"), { x: tf.x + M, y: tf.y + M, k: tf.k }, bw, bh, dpr, M);
      Object.assign(base, { stamp, tx: tf.x, ty: tf.y, k: tf.k, M, w: bw, h: bh, vw: w, vh: h, dpr });
    }

    // A world-space view test for the camera v over an area w × h, with a margin for glows.
    const viewTest = (v, w, h) => {
      const k = v.k, m = 40 / k, X0 = -v.x / k - m, Y0 = -v.y / k - m, X1 = (w - v.x) / k + m, Y1 = (h - v.y) / k + m;
      return (x, y, r) => x + r > X0 && x - r < X1 && y + r > Y0 && y - r < Y1;
    };
    // The facts around the given nodes as dust; with the trust layer, as each is trusted: confirmed bright, doubtful
    // hollow and pale, expired faded.
    function dust(g, nodes, k) {
      const dot = 1.5 / k;
      if (!st.trust) {
        g.globalAlpha = 0.55;
        for (const n of nodes) {
          g.fillStyle = `rgb(${n.hi})`;
          for (const f of n.facts) g.fillRect(f.x - dot / 2, f.y - dot / 2, dot, dot);
        }
        return;
      }
      for (const n of nodes) {
        g.fillStyle = `rgb(${n.hi})`;
        g.globalAlpha = 0.4;
        for (const f of n.facts) if (f.trust === "plain") g.fillRect(f.x - dot / 2, f.y - dot / 2, dot, dot);
        g.globalAlpha = 0.12;
        for (const f of n.facts) if (f.trust === "stale") g.fillRect(f.x - dot / 2, f.y - dot / 2, dot, dot);
      }
      const big = 2.2 / k, glow = 6 / k, spark = glowOf(ICE);
      g.fillStyle = `rgb(${ICE})`;
      for (const n of nodes) {
        for (const f of n.facts) {
          if (f.trust !== "confirmed") continue;
          g.globalAlpha = 0.55; g.drawImage(spark, f.x - glow, f.y - glow, glow * 2, glow * 2);
          g.globalAlpha = 1; g.fillRect(f.x - big / 2, f.y - big / 2, big, big);
        }
      }
      g.lineWidth = 0.9 / k;
      g.strokeStyle = `rgb(${DOUBT})`;
      g.globalAlpha = 0.9;
      g.beginPath();
      for (const n of nodes) for (const f of n.facts) if (f.trust === "doubtful") { g.moveTo(f.x + 1.6 / k, f.y); g.arc(f.x, f.y, 1.6 / k, 0, Math.PI * 2); }
      g.stroke();
    }
    // A node: a glow, a ring on the big ones, a dashed ring on the hubs, a core (graph.js's, standing still).
    function drawNode(g, n, k, isFocus) {
      g.globalAlpha = 1;
      const gr = n.r * (isFocus ? 5.5 : 4.2);
      g.drawImage(glowOf(n.rgb), n.x - gr, n.y - gr, gr * 2, gr * 2);
      if (n.r >= 8 || isFocus) {
        g.strokeStyle = `rgba(${n.rgb},0.5)`; g.lineWidth = 0.7 / k;
        g.beginPath(); g.arc(n.x, n.y, n.r * 1.5, 0, Math.PI * 2); g.stroke();
      }
      if (n.reach || isFocus) {
        g.setLineDash([1.5 / k, 3.5 / k]);
        g.strokeStyle = `rgba(${n.rgb},0.4)`;
        g.beginPath(); g.arc(n.x, n.y, n.r * 2.3, 0, Math.PI * 2); g.stroke();
        g.setLineDash([]);
      }
      g.fillStyle = `rgb(${n.rgb})`;
      g.beginPath(); g.arc(n.x, n.y, n.r * 0.45, 0, Math.PI * 2); g.fill();
      if (n.r >= 5 || isFocus) { g.fillStyle = `rgb(${n.hi})`; g.beginPath(); g.arc(n.x, n.y, n.r * 0.22, 0, Math.PI * 2); g.fill(); }
    }

    // The net into the context g (the bitmap's), seen by the camera v ({ x, y, k }) over an area w × h; M: how far that
    // area reaches past the view on each side (the panels the names keep clear of are where the view has them). What
    // the hand points at is the overlay's: a hover never draws the net anew.
    function paintNet(g, v, w, h, dpr, M) {
      const k = v.k, inView = viewTest(v, w, h);
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      g.clearRect(0, 0, w, h);
      g.setTransform(dpr * k, 0, 0, dpr * k, dpr * v.x, dpr * v.y);
      g.globalCompositeOperation = "lighter";
      // the atlas clusters as clouds, the hubs' filament bursts
      for (const c of D.clusters) if (inView(c.x, c.y, c.r)) g.drawImage(cloudOf(c.rgb), c.x - c.r, c.y - c.r, c.r * 2, c.r * 2);
      g.globalAlpha = 0.9;
      for (const n of D.hubs) {
        if (!inView(n.x, n.y, n.reach)) continue;
        g.save(); g.translate(n.x, n.y); g.rotate(n.phase);
        g.drawImage(burstOf(n), -n.reach, -n.reach, n.reach * 2, n.reach * 2);
        g.restore();
      }
      // the links: the batched net, the brightest co-occurrence paths on top
      g.globalAlpha = 1;
      for (const b of D.buckets) { g.strokeStyle = b.style; g.lineWidth = b.width / k; g.stroke(b.path); }
      for (const e of D.paths) {
        g.strokeStyle = `rgba(${e.rgb},0.07)`; g.lineWidth = 5 / k; g.stroke(e.p);
        g.strokeStyle = `rgba(${e.hi},0.55)`; g.lineWidth = 1.1 / k; g.stroke(e.p);
      }
      dust(g, D.nodes.filter((n) => n.facts.length && inView(n.x, n.y, n.cloud)), k);
      for (const n of D.nodes) if (inView(n.x, n.y, n.r * 5)) drawNode(g, n, k, false);
      // the swarm's lessons at the rim, golden, with a faint thread to the node each is about (one flying in is the
      // overlay's until it lands)
      if (st.swarm && D.lessons.length) {
        const s = 13 / k, c = 2.6 / k, gold = glowOf(GOLD);
        g.lineWidth = 0.8 / k;
        g.strokeStyle = `rgb(${GOLD})`;
        g.globalAlpha = 0.12;
        g.beginPath();
        for (const l of D.lessons) if (l.home && !arrivals.has(l.id)) { g.moveTo(l.x, l.y); g.lineTo(l.home.x, l.home.y); }
        g.stroke();
        g.fillStyle = `rgb(${GOLD})`;
        for (const l of D.lessons) {
          if (arrivals.has(l.id) || !inView(l.x, l.y, s)) continue;
          g.globalAlpha = 0.85; g.drawImage(gold, l.x - s, l.y - s, s * 2, s * 2);
          g.globalAlpha = 1; g.fillRect(l.x - c / 2, l.y - c / 2, c, c);
        }
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      labels(g, v, w, h, M);
    }

    // What the hand points at, into the overlay's context: a veil over the net, then the focus — hovered, else
    // selected — with its links, its neighbours and their facts drawn bright on it, and their names; a hovered lesson
    // brighter, with its thread.
    function drawFocus(g, focus, hl) {
      const { w, h, dpr } = view, k = tf.k, inView = viewTest(tf, w, h), selNode = sel != null ? D.nodes[sel] : null;
      const near = focus ? [...D.adj[focus.i]].map((i) => D.nodes[i]) : [];
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      if (focus) { g.fillStyle = "rgba(4,2,14,0.72)"; g.fillRect(0, 0, w, h); }
      g.setTransform(dpr * k, 0, 0, dpr * k, dpr * tf.x, dpr * tf.y);
      g.globalCompositeOperation = "lighter";
      if (focus) {
        for (const e of D.edgesOf[focus.i]) {
          const gr = g.createLinearGradient(e.a.x, e.a.y, e.b.x, e.b.y);
          gr.addColorStop(0, `rgba(${e.a.rgb},0.9)`); gr.addColorStop(1, `rgba(${e.b.rgb},0.9)`);
          g.strokeStyle = gr;
          g.globalAlpha = 1; g.lineWidth = 1.5 / k; g.stroke(e.p);
          g.globalAlpha = 0.18; g.lineWidth = 5 / k; g.stroke(e.p);
        }
        const lit = [...near, focus].filter((n) => inView(n.x, n.y, n.cloud + n.r * 5));
        dust(g, lit.filter((n) => n.facts.length), k);
        for (const n of lit) drawNode(g, n, k, n === focus);
      }
      if (st.swarm) {
        const s = 13 / k, gold = glowOf(GOLD);
        g.lineWidth = 0.8 / k; g.strokeStyle = `rgb(${GOLD})`;
        for (const l of D.lessons) {
          if (arrivals.has(l.id) || !(l === hl || (focus && l.home === focus))) continue;
          if (l.home) { g.globalAlpha = 0.5; g.beginPath(); g.moveTo(l.x, l.y); g.lineTo(l.home.x, l.home.y); g.stroke(); }
          const gs = l === hl ? s * 1.6 : s;
          g.globalAlpha = 1; g.drawImage(gold, l.x - gs, l.y - gs, gs * 2, gs * 2);
        }
      }
      if (selNode) {
        g.globalCompositeOperation = "source-over";
        g.globalAlpha = 0.85; g.strokeStyle = `rgb(${GOLD})`; g.lineWidth = 1.2 / k;
        g.beginPath(); g.arc(selNode.x, selNode.y, selNode.r * 1.5 + 7, 0, Math.PI * 2); g.stroke();
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.globalAlpha = 1;
      if (!focus) return;
      const L = [focus, ...(selNode && selNode !== focus ? [selNode] : []), ...near.sort((a, b) => b.f - a.f)].map((n) => ({
        text: n.name.length > 30 ? `${n.name.slice(0, 29)}…` : n.name, sx: n.x * k + tf.x, sy: (n.y - n.r * 1.5) * k + tf.y - 6,
        size: n === focus ? 11 : 9, color: n === focus || n === selNode ? "rgba(244,238,255,0.96)" : "rgba(204,194,236,0.85)",
      }));
      place(g, L, w, h, hudRects());
    }

    // The canvas above the net's, in the view's own camera: what the hand points at (drawFocus), then what fades or
    // flies — a lit node's hot glow, widening ring and links, a lit fact, a lesson flying in, the lit nodes' names.
    const linksOf = (n) => n.links ?? (n.links = D.edgesOf[n.i].reduce((p, e) => (p.addPath(e.p), p), new Path2D()));
    function overlay(g, now, focus, hl) {
      if (focus || hl) drawFocus(g, focus, hl);
      if (!flashes.size && !factFlashes.size && !(arrivals.size && st.swarm)) return;
      const { w, h, dpr } = view, k = tf.k, inView = viewTest(tf, w, h);
      const fade = (t0) => { const f = 1 - (now - t0) / PULSE_MS; return f > 0 ? f * f : 0; };
      g.setTransform(dpr * k, 0, 0, dpr * k, dpr * tf.x, dpr * tf.y);
      g.globalCompositeOperation = "lighter";
      for (const [i, t0] of flashes) {
        const n = D.nodes[i], f = fade(t0);
        if (!f) continue;
        g.globalAlpha = 0.8 * f; g.strokeStyle = `rgb(${n.hi})`; g.lineWidth = 1.4 / k;
        g.stroke(linksOf(n));
        if (!inView(n.x, n.y, n.r * 12)) continue;
        const s = n.r * (5 + 7 * (1 - Math.sqrt(f)));
        g.globalAlpha = f; g.drawImage(glowOf(HOT), n.x - s, n.y - s, s * 2, s * 2);
        g.globalAlpha = f * 0.9; g.strokeStyle = `rgb(${GOLD})`; g.lineWidth = 1.3 / k;
        g.beginPath(); g.arc(n.x, n.y, n.r * 1.6 + (1 - f) * (26 / k), 0, Math.PI * 2); g.stroke();
      }
      for (const [fct, t0] of factFlashes) {
        const f = fade(t0), s = 9 / k, c = 2.6 / k;
        if (!f || !inView(fct.x, fct.y, s)) continue;
        g.globalAlpha = f; g.drawImage(glowOf(HOT), fct.x - s, fct.y - s, s * 2, s * 2);
        g.fillStyle = "rgb(255,255,255)"; g.fillRect(fct.x - c / 2, fct.y - c / 2, c, c);
      }
      if (st.swarm) {
        const s = 13 / k, c = 2.6 / k, gold = glowOf(GOLD);
        g.fillStyle = `rgb(${GOLD})`;
        for (const [id, t0] of arrivals) {
          const l = D.lessonById.get(id), t = Math.min(1, (now - t0) / ARRIVE_MS), e = easeOut(t);
          if (!l) continue;
          for (let j = 1; j <= 4; j++) {
            const e2 = easeOut(Math.max(0, t - j * 0.035)), tx = l.sx + (l.x - l.sx) * e2, ty = l.sy + (l.y - l.sy) * e2;
            g.globalAlpha = 0.5 * (1 - j / 5); g.fillRect(tx - c / 2, ty - c / 2, c, c);
          }
          const x = l.sx + (l.x - l.sx) * e, y = l.sy + (l.y - l.sy) * e;
          g.globalAlpha = 0.95; g.drawImage(gold, x - s, y - s, s * 2, s * 2);
          g.globalAlpha = 1; g.fillRect(x - c / 2, y - c / 2, c, c);
        }
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.globalCompositeOperation = "source-over";
      g.textAlign = "center";
      g.font = `500 9px "Kepler Mono", ui-monospace, monospace`;
      for (const [i, t0] of flashes) {
        const n = D.nodes[i], f = fade(t0), sx = n.x * k + tf.x, sy = (n.y - n.r * 1.5) * k + tf.y - 6;
        if (!f || sx < 0 || sx > w || sy < 10 || sy > h) continue;
        g.globalAlpha = Math.min(1, f * 1.6); g.fillStyle = `rgb(${GOLD})`;
        g.fillText(n.name.length > 30 ? `${n.name.slice(0, 29)}…` : n.name, sx, sy);
      }
      g.globalAlpha = 1;
    }

    // The names: collected by priority, each placed unless it would cover a placed one or the panels.
    function hudRects() {
      if (!view.hud) {
        const box = el.getBoundingClientRect();
        view.hud = [".knet-tl", ".knet-tr", ".knet-panel.knet-open"].map((s) => el.querySelector(s)).filter((x) => x && !x.hidden).map((x) => {
          const r = x.getBoundingClientRect();
          return { x: r.left - box.left - 6, y: r.top - box.top - 6, w: r.width + 12, h: r.height + 12 };
        }).filter((r) => r.w > 12);
      }
      return view.hud;
    }
    const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    // The net's own names: the big entities, the atlas units once zoomed in, every name close up, the clusters' from afar.
    function labels(g, v, w, h, M) {
      const k = v.k, L = [];
      for (const n of D.nodes) {
        const sx = n.x * k + v.x, sy = (n.y - n.r * 1.5) * k + v.y - 6;
        if (sx < -50 || sx > w + 50 || sy < -20 || sy > h + 20) continue;
        if (!((!n.repo && n.f >= 14) || (n.repo && k >= 1.6) || k >= 2.4)) continue;
        L.push({ text: n.name.length > 30 ? `${n.name.slice(0, 29)}…` : n.name, sx, sy, size: 9, prio: n.f, color: "rgba(204,194,236,0.75)" });
      }
      if (k < 1.3) {
        for (const c of D.clusters) {
          L.push({ text: c.name.length > 34 ? `${c.name.toUpperCase().slice(0, 33)}…` : c.name.toUpperCase(), sx: c.x * k + v.x, sy: c.top * k + v.y, size: 9, prio: 300 + c.n, color: `rgba(${c.rgb},0.7)`, spaced: true });
        }
      }
      L.sort((a, b) => b.prio - a.prio);
      place(g, L, w, h, hudRects().map((r) => ({ ...r, x: r.x + M, y: r.y + M })));
    }
    // Names in the order given, each where it would cover no name placed before and no panel.
    function place(g, L, w, h, hud) {
      const blocked = [...hud];
      g.textAlign = "center";
      for (const l of L) {
        g.font = `${l.spaced ? 600 : 500} ${l.size}px "Kepler Mono", ui-monospace, monospace`;
        const key = `${l.size}|${l.spaced ? 1 : 0}|${l.text}`;
        const tw = widths.get(key) ?? widths.set(key, g.measureText(l.text).width).get(key);
        const box = { x: l.sx - tw / 2 - 3, y: l.sy - l.size - 1, w: tw + 6, h: l.size + 5 };
        if (box.x < 0 || box.x + box.w > w || box.y < 0 || box.y + box.h > h) continue;
        if (blocked.some((b) => overlap(box, b))) continue;
        blocked.push(box);
        // A dark halo keeps a name readable where it crosses the bright nodes and links under it.
        g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = "rgba(7,4,26,0.85)";
        g.strokeText(l.text, l.sx, l.sy);
        g.fillStyle = l.color;
        g.fillText(l.text, l.sx, l.sy);
      }
    }

    // ── the hand: hover, click, pan, zoom, pinch ──
    const toWorld = (mx, my) => ({ x: (mx - tf.x) / tf.k, y: (my - tf.y) / tf.k });
    function thingAt(mx, my) {
      if (!D) return null;
      const p = toWorld(mx, my), slack = 10 / tf.k;
      let best = null, bd = Infinity;
      for (const n of D.nodes) {
        const d = Math.hypot(n.x - p.x, n.y - p.y);
        if (d < n.r + slack && d < bd) { best = { node: n }; bd = d; }
      }
      if (best || !st.swarm) return best;
      for (const l of D.lessons) {
        const d = Math.hypot(l.x - p.x, l.y - p.y);
        if (d < 9 / tf.k && d < bd) { best = { lesson: l }; bd = d; }
      }
      return best;
    }
    let cursor = "", tipSize = null;
    const setCursor = (c) => { if (c !== cursor) cv.style.cursor = cursor = c; };
    function setHover(t, mx, my) {
      const same = (hover?.node ?? hover?.lesson ?? null) === (t?.node ?? t?.lesson ?? null);
      hover = t;
      setCursor(t ? "pointer" : drag?.moved ? "grabbing" : "grab");
      if (!t) { tip.hidden = true; if (!same) schedule(); return; }
      if (!same) {
        if (t.node) {
          const n = t.node, where = n.repo ? [n.repo, n.area].filter(Boolean).join(" · ") : "";
          tip.innerHTML = `<b>${esc(n.name)}</b><span>${esc(n.kind === "code" ? "code unit" : n.kind)} · ${n.f} fact${n.f === 1 ? "" : "s"} · ${n.deg} link${n.deg === 1 ? "" : "s"}</span>${where ? `<span>${esc(where)}</span>` : ""}`;
        } else {
          const l = t.lesson;
          tip.innerHTML = `<b>From the swarm${l.circle === "team" ? " · team" : ""}</b><p>${esc(l.text)}</p><span>${esc(l.topics.join(", "))} · ${ago(l.at)}${l.up ? ` · confirmed by ${l.up}` : ""}</span>`;
        }
        tip.hidden = false;
        tipSize = null;
        schedule();
      }
      tipSize ??= [tip.offsetWidth, tip.offsetHeight];
      const [tw, th] = tipSize;
      tip.style.transform = `translate(${Math.round(mx + 16 + tw > view.w ? mx - tw - 12 : mx + 16)}px, ${Math.round(my + 16 + th > view.h ? my - th - 10 : my + 14)}px)`;
    }
    const pt = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener("pointerdown", (e) => {
      if (e.button > 0) return;
      try { cv.setPointerCapture(e.pointerId); } catch { /* a pointer the browser does not know (a synthetic one) */ }
      const p = pt(e);
      pointers.set(e.pointerId, p);
      cam = null;
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, k: tf.k };
        drag = null;
      } else drag = { x0: p.x, y0: p.y, x: p.x, y: p.y, moved: false };
    });
    cv.addEventListener("pointermove", (e) => {
      const p = pt(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, p);
      if (pinch && pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, pinch.k * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
        return;
      }
      if (drag && pointers.has(e.pointerId)) {
        if (!drag.moved && Math.hypot(p.x - drag.x0, p.y - drag.y0) < 4) return;
        if (!drag.moved) { drag.moved = true; setHover(null); setCursor("grabbing"); }
        tf.x += p.x - drag.x; tf.y += p.y - drag.y;
        drag.x = p.x; drag.y = p.y;
        userCam = true;
        schedule();
        return;
      }
      if (e.pointerType === "mouse") setHover(thingAt(p.x, p.y), p.x, p.y);
    });
    const release = (e) => {
      const was = drag;
      pointers.delete(e.pointerId);
      if (pinch) { if (pointers.size < 2) pinch = null; drag = null; schedule(); return; }
      drag = null;
      setCursor(hover ? "pointer" : "grab");
      if (was?.moved) schedule(); // the pan ended: drawn crisp, the names placed anew
      if (was && !was.moved && e.type === "pointerup") click(pt(e));
    };
    cv.addEventListener("pointerup", release);
    cv.addEventListener("pointercancel", release);
    cv.addEventListener("pointerleave", () => { if (!drag) setHover(null); });
    cv.addEventListener("wheel", (e) => {
      e.preventDefault();
      const p = pt(e);
      wheelUntil = performance.now() + 160;
      clearTimeout(wheelTimer);
      wheelTimer = setTimeout(schedule, 180); // the zoom settled: drawn crisp
      zoomAt(p.x, p.y, tf.k * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015)));
    }, { passive: false });
    cv.addEventListener("dblclick", () => { userCam = false; fit(true); });
    function click(p) {
      const t = thingAt(p.x, p.y);
      if (t?.node) return select(t.node, { fly: false });
      if (t?.lesson) return showLesson(t.lesson);
      sel = null; selKey = null;
      closePanel();
    }

    // ── the side panel ──
    function select(n, { fly = true, highlight = null } = {}) {
      sel = n.i; selKey = n.key;
      openPanel(n.key, { highlight }); // opens at once: the flight centres the node beside it
      if (fly) flyTo(n);
      schedule();
    }
    async function openPanel(key, { highlight = null } = {}) {
      st.panel = { key, highlight, data: st.panel?.key === key ? st.panel.data : null };
      panel.classList.add("knet-open");
      panel.setAttribute("aria-hidden", "false");
      hudChanged();
      drawPanel();
      try {
        const data = await api.send("entity", { key, mode: st.mode });
        if (st.panel?.key !== key) return;
        st.panel.data = data;
      } catch (e) {
        if (st.panel?.key !== key) return;
        st.panel.error = e.message;
      }
      drawPanel();
    }
    function closePanel() {
      st.panel = null;
      panel.classList.remove("knet-open");
      panel.setAttribute("aria-hidden", "true");
      hudChanged();
    }
    function drawPanel() {
      const p = st.panel;
      if (!p) return;
      if (p.lesson) {
        const l = p.lesson;
        pbody.innerHTML = `<div class="knet-kind" style="--knet-c: rgb(${GOLD})">swarm lesson${l.circle === "team" ? " · team" : ""}</div>
          <h2>${esc(l.topics.join(", ") || "A lesson")}</h2><div class="knet-sub">${esc(dateOf(new Date(l.at).toISOString()))}${l.up ? ` · confirmed by ${l.up}` : ""}</div>
          <div class="knet-fact knet-t-swarm"><p>${esc(l.text)}</p></div>
          ${l.home ? `<div class="knet-sec">About</div><div class="knet-chips"><button type="button" class="knet-chip" data-fly="${esc(l.home.key)}">${esc(l.home.name)}</button></div>` : '<p class="knet-quiet">No node in your net carries its topic.</p>'}
          <p class="knet-quiet">Another Kepler's words, unverified. The Swarm station has the rest.</p>`;
        return;
      }
      const n = D?.byKey.get(p.key), d = p.data;
      const name = d?.name ?? n?.name ?? p.key, kind = d?.kind ?? n?.kind ?? "", c = n ? `rgb(${n.rgb})` : "var(--mute)";
      const where = [d?.repo ?? n?.repo, d?.area ?? n?.area].filter(Boolean).join(" · ");
      const head = `<div class="knet-kind" style="--knet-c: ${c}">${esc(kind === "code" ? "code unit" : kind)}</div><h2>${esc(name)}</h2>
        <div class="knet-sub">${where ? `${esc(where)} · ` : ""}${d ? `${d.facts.length} fact${d.facts.length === 1 ? "" : "s"}` : n ? `${n.f} facts` : ""}${n ? ` · ${n.deg} links` : ""}</div>`;
      if (!d) { pbody.innerHTML = `${head}${p.error ? `<p class="knet-err">${esc(p.error)}</p>` : '<p class="knet-quiet">Reading its facts…</p>'}`; return; }
      const t = d.trust;
      const tally = `<div class="knet-tally">${["confirmed", "doubtful", "stale", "plain"].filter((x) => t[x]).map((x) => `<span class="knet-t-${x}"><i></i>${t[x]} ${TRUST_LABEL[x]}</span>`).join("")}</div>`;
      const facts = d.facts.map((f) => `<div class="knet-fact knet-t-${f.trust}${f.id === p.highlight ? " knet-hl" : ""}" data-fact="${f.id}">
          <div class="knet-meta"><i></i>${esc(f.source ?? "?")} · ${esc(dateOf(f.createdAt))} · ${esc(TRUST_LABEL[f.trust])}</div><p>${esc(f.text)}</p></div>`).join("")
        || '<p class="knet-quiet">No live facts.</p>';
      const units = d.units.length ? `<div class="knet-sec">Code</div><div class="knet-units">${d.units.map((u) => `<button type="button" class="knet-unit"${u.inNet ? ` data-fly="${esc(u.key)}"` : ` disabled title="Not drawn in this view"`}>
          <b>${esc(u.name)}</b><span>${esc(u.repo ?? "")}${u.facts ? ` · ${u.facts} fact${u.facts === 1 ? "" : "s"}` : ""}</span></button>`).join("")}</div>` : "";
      const nb = d.neighbours.length ? `<div class="knet-sec">Beside it</div><div class="knet-chips">${d.neighbours.map((x) => `<button type="button" class="knet-chip" data-fly="${esc(x.key)}" style="--knet-c: ${esc(KIND_COLORS[x.kind] ?? "#8b93a1")}">${esc(x.name)}</button>`).join("")}</div>` : "";
      pbody.innerHTML = `${head}${tally}${units}${nb}<div class="knet-sec">Facts</div><div class="knet-facts">${facts}</div>`;
      pbody.querySelector(".knet-hl")?.scrollIntoView({ block: "center" });
    }
    function showLesson(l) {
      sel = null; selKey = null;
      st.panel = { lesson: l };
      panel.classList.add("knet-open");
      panel.setAttribute("aria-hidden", "false");
      hudChanged();
      drawPanel();
    }
    panel.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b?.hasAttribute("data-close")) { sel = null; selKey = null; closePanel(); return; }
      if (b?.dataset.fly) { const n = D?.byKey.get(b.dataset.fly); if (n) select(n); return; }
      const f = e.target.closest(".knet-fact");
      if (f && !getSelection()?.toString()) f.classList.toggle("knet-full");
    });

    // ── the search ──
    function drawHits() {
      hitsEl.hidden = !st.hits.length && !st.q;
      if (hitsEl.hidden) { hudChanged(); return; }
      hitsEl.innerHTML = st.hits.length ? st.hits.map((h, i) => `<button type="button" class="knet-hit knet-h-${h.type}" role="option" aria-selected="${i === st.hit}" data-hit="${i}">
          <i></i><b>${esc(h.label)}</b><span>${esc(h.sub)}</span></button>`).join("")
        : `<div class="knet-quiet">${st.searching ? "Searching…" : "Nothing found."}</div>`;
      hudChanged();
    }
    function go(h) {
      const n = h && D?.byKey.get(h.key);
      if (!n) return;
      st.hits = []; drawHits(); hitsEl.hidden = true;
      select(n, { fly: true, highlight: h.factId ?? null });
    }
    input.addEventListener("input", () => {
      st.q = input.value.trim();
      clearTimeout(searchTimer);
      if (!st.q) { st.hits = []; drawHits(); return; }
      st.searching = true;
      searchTimer = setTimeout(async () => {
        const q = st.q;
        try {
          const r = await api.send("search", { q, mode: st.mode });
          if (q !== st.q) return;
          st.hits = r.hits.filter((h) => D?.byKey.has(h.key)); st.hit = 0;
        } catch (e) { st.hits = []; note(`Search failed: ${e.message}`); }
        st.searching = false;
        drawHits();
      }, 160);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!st.hits.length) return;
        e.preventDefault();
        st.hit = (st.hit + (e.key === "ArrowDown" ? 1 : -1) + st.hits.length) % st.hits.length;
        drawHits();
      } else if (e.key === "Enter") {
        e.preventDefault();
        go(st.hits[st.hit] ?? st.hits[0]);
      }
    });
    hitsEl.addEventListener("click", (e) => { const b = e.target.closest("[data-hit]"); if (b) go(st.hits[Number(b.dataset.hit)]); });

    // ── the layers and the atlas mode ──
    el.querySelector(".knet-tr").addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.mode && b.dataset.mode !== st.mode) {
        st.mode = b.dataset.mode; st.sig = null;
        savePrefs({ mode: st.mode, trust: st.trust, swarm: st.swarm });
        drawHud(); load();
        return;
      }
      if (b.dataset.layer === "trust") st.trust = !st.trust;
      else if (b.dataset.layer === "swarm") st.swarm = !st.swarm;
      else return;
      savePrefs({ mode: st.mode, trust: st.trust, swarm: st.swarm });
      drawHud();
    });

    // ── the live pulses (server.js broadcasts them while a page watches) ──
    function onPulse(m) {
      if (!D || !running()) return;
      const now = performance.now();
      for (const p of m?.pulses ?? []) {
        let lit = 0;
        for (const key of p.keys ?? []) { const n = D.byKey.get(key); if (n) { flashes.set(n.i, now); lit++; } }
        for (const id of p.facts ?? []) { const f = D.factById.get(id); if (f) { factFlashes.set(f, now); flashes.set(f.n.i, now); lit++; } }
        tick(p, lit);
      }
      schedule();
    }
    function onLessons(m) {
      if (!D?.swarm) return;
      const now = performance.now(), fresh = (m?.lessons ?? []).map(addLesson).filter(Boolean);
      if (!fresh.length) return;
      placeLessons();
      if (running()) for (const l of fresh) arrivals.set(l.id, now);
      drawHud(); // the new ones into the net's bitmap (one flying in joins it once it lands)
      for (const l of fresh) tick({ source: "swarm", label: `lesson · ${l.topics.join(", ")}`, who: l.circle === "team" ? "team" : "swarm", at: new Date().toISOString() }, 1);
      schedule();
    }
    function tick(p, lit) {
      st.ticks.unshift({ ...p, lit, seen: Date.now() });
      st.ticks.length = Math.min(st.ticks.length, 5);
      drawTicks();
    }
    function drawTicks() {
      clearTimeout(tickTimer);
      const keep = 40_000, now = Date.now();
      st.ticks = st.ticks.filter((t) => now - t.seen < keep);
      ticker.innerHTML = st.ticks.map((t) => `<div class="knet-tick knet-s-${esc(t.source)}${t.lit ? "" : " knet-dark"}"><i></i>${t.who ? `<b>${esc(t.who)}</b>` : ""}<span>${esc(t.label)}</span></div>`).join("");
      if (st.ticks.length && shown) tickTimer = setTimeout(drawTicks, keep - (now - st.ticks.at(-1).seen) + 50);
    }

    // ── shown and hidden ──
    function resize() {
      const r = el.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height);
      if (!w || !h) return;
      const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
      if (w === view.w && h === view.h && dpr === view.dpr && cv.width) return;
      if (view.w && D) { tf.x += (w - view.w) / 2; tf.y += (h - view.h) / 2; }
      Object.assign(view, { w, h, dpr, hud: null });
      cv.width = fx.width = Math.round(w * dpr); cv.height = fx.height = Math.round(h * dpr);
      shownAs.stamp = -1; fxDrawn = false; // both canvases came back empty
      groundCv.width = w; groundCv.height = h;
      paintGround(groundCv, w, h);
      if (D && !userCam) fit(false);
      schedule();
    }
    const lease = () => api.send("watch", { page, on: true }).catch(() => { /* the server restarts: the next lease */ });
    const onVisible = () => { if (!document.hidden && shown) { lease(); schedule(); } };

    // The names were measured in a fallback font until the orbit's own loaded.
    document.fonts?.ready.then(() => { widths.clear(); dirty(); });
    note("Building the net…");
    return {
      render() {
        shown = true;
        if (!ro) { ro = new ResizeObserver(resize); ro.observe(el); }
        offPulse ??= api.on("pulse", onPulse);
        offLessons ??= api.on("lessons", onLessons);
        document.addEventListener("visibilitychange", onVisible);
        lease();
        clearInterval(leaseTimer);
        // While it shows: the lease renewed, the net looked at again each minute (unchanged, the server says so).
        leaseTimer = setInterval(() => {
          if (!running()) return;
          lease();
          if (Date.now() - st.loadedAt > 60_000) load();
        }, 20_000);
        if (!D || Date.now() - st.loadedAt > 60_000) load();
        resize();
        drawTicks();
        schedule();
      },
      escape() {
        if (!hitsEl.hidden) { st.hits = []; hitsEl.hidden = true; hudChanged(); return true; }
        if (st.panel) { sel = null; selKey = null; closePanel(); return true; }
        if (input.value) { input.value = ""; st.q = ""; return true; }
        return false;
      },
      // Hidden: no frame, no timer, no lease, no listener; the canvases' memory and the sprites freed. The data stays,
      // so the next opening draws at once.
      close() {
        shown = false;
        cancelAnimationFrame(raf); raf = 0;
        clearInterval(leaseTimer); clearTimeout(searchTimer); clearTimeout(tickTimer); clearTimeout(wheelTimer); clearTimeout(waitTimer);
        ro?.disconnect(); ro = null;
        offPulse?.(); offLessons?.(); offPulse = offLessons = null;
        document.removeEventListener("visibilitychange", onVisible);
        api.send("watch", { page, on: false }).catch(() => {});
        cam = null; drag = null; pinch = null; pointers.clear(); hover = null; tip.hidden = true;
        flashes.clear(); factFlashes.clear(); arrivals.clear();
        cv.width = cv.height = fx.width = fx.height = 0; groundCv.width = groundCv.height = 0;
        if (base.cv) base.cv.width = base.cv.height = 0;
        base.cv = null; base.stamp = -1;
        view.w = view.h = 0;
        sprites.clear(); widths.clear();
        for (const n of D?.hubs ?? []) n.burst = null;
      },
    };
  }
})();
