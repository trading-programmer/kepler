// media/diff.js — what a session's round changed, over its chat ("I press a button and the diff of all
// files of the last or the running round shows — better than anything GitHub or Anthropic have"). The data is git's:
// the working tree kept as a tree at the round's start and end (assistant/roundSnapshot.js), so a command's files, a
// deletion and Claude's own commits are in it; which of Claude's steps made a file (and the owner's words before it) comes from
// the chat (assistant/sessionHost.js roundFiles). The diff itself is drawn here: patience anchors with Myers between them,
// words inside a changed line, whitespace-only lines quiet, blocks that moved shown as moved, a light syntax colouring.
// Split or unified by the width it has, a scrubber over the session's rounds (a click, shift for a range), the change
// map at its edge, the keys of a reviewer (j k hunks, n p files, [ ] rounds, v viewed, o open, s split, w whitespace).
// Additions in ice, removals in a ghosted amber: red is the theme's for errors only.
//   Map, the first view (m): the session map (media/sessionMap.js) — the areas the session works on, live, and after a
// round its changes by intent, an intent's hunks drawn here (codeFor). Files, a view beside Story and Tree: the round's files as tiles in their folders — sized by the lines they
// changed, changed ice, new white, only read an outline, what usually changes with them but was not touched (the atlas)
// dashed — and the picked one's diff beside it, drawn as the cards are. Over every view the lanes: the session's steps
// and each sub-agent's in the order they came, by kind; a tick picks its file. Only what the round touched is on the map,
// never the whole repo. Nothing runs at rest: live, it follows the reload after a step; the motion is CSS's.
//   Docked beside the chat ("rechts neben dem session window angedockt … live beides gleichzeitig"):
// the chat's element turns into two columns — the chat, a splitter, the diff — so the turn and what it changes stay in
// sight together. In the orbit the chat widens to its column for it; on the cockpit's desk its window grows by the
// diff's width (a "kepler:dock" event the orbit hears). Where the chat has no room for both (a phone, a narrow tab), the
// diff lies over its log as before.
//   mount({ chat, log, post, touch, ours, jump, onShow }) — chat: the chat's element; log: its log (the overlay covers
// it, head and composer stay in reach); post: to its host (orbitHost sessionBridge: rounds, roundFiles, roundFile,
// openFile); jump(itemId): to a step in the chat. The chat hands it the host's answers (onMessage) and its items
// (onItem).
(() => {
  "use strict";

  // ── The diff (pure) ──────────────────────────────────────────────────────────────────────────────────────────
  // Lines unique to both sides anchor (patience); between anchors, Myers; a region too different to be worth it is
  // all removed and all added. Each op: [0 equal | -1 removed | 1 added, line in a, line in b].
  const MAX_D = 1500;
  function diffLines(A, B, key = (s) => s) {
    const ids = new Map();
    const id = (s) => { const k = key(s); let v = ids.get(k); if (v === undefined) { v = ids.size; ids.set(k, v); } return v; };
    const a = A.map(id), b = B.map(id), out = [];
    range(a, 0, a.length, b, 0, b.length, out);
    return out;
  }
  function range(a, a0, a1, b, b0, b1, out) {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([0, a0++, b0++]);
    const tail = [];
    while (a1 > a0 && b1 > b0 && a[a1 - 1] === b[b1 - 1]) tail.push([0, --a1, --b1]);
    if (a0 === a1) for (let j = b0; j < b1; j++) out.push([1, -1, j]);
    else if (b0 === b1) for (let i = a0; i < a1; i++) out.push([-1, i, -1]);
    else {
      const anchors = uniqueLcs(a, a0, a1, b, b0, b1);
      if (anchors.length) {
        let pa = a0, pb = b0;
        for (const [i, j] of anchors) { range(a, pa, i, b, pb, j, out); out.push([0, i, j]); pa = i + 1; pb = j + 1; }
        range(a, pa, a1, b, pb, b1, out);
      } else myers(a, a0, a1, b, b0, b1, out);
    }
    for (let k = tail.length - 1; k >= 0; k--) out.push(tail[k]);
  }
  function uniqueLcs(a, a0, a1, b, b0, b1) {
    const ca = new Map(), cb = new Map();
    for (let i = a0; i < a1; i++) ca.set(a[i], ca.has(a[i]) ? -1 : i);
    for (let j = b0; j < b1; j++) cb.set(b[j], cb.has(b[j]) ? -1 : j);
    const pairs = [];
    for (const [v, i] of ca) { if (i < 0) continue; const j = cb.get(v); if (j !== undefined && j >= 0) pairs.push([i, j]); }
    pairs.sort((x, y) => x[0] - y[0]);
    const tails = [], prev = new Array(pairs.length);
    for (let k = 0; k < pairs.length; k++) {
      const j = pairs[k][1];
      let lo = 0, hi = tails.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]][1] < j) lo = mid + 1; else hi = mid; }
      prev[k] = lo > 0 ? tails[lo - 1] : -1;
      tails[lo] = k;
    }
    const res = [];
    for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) res.push(pairs[k]);
    return res.reverse();
  }
  function myers(a, a0, a1, b, b0, b1, out) {
    const n = a1 - a0, m = b1 - b0, max = n + m, off = max + 1, limit = Math.min(max, MAX_D);
    const V = new Int32Array(2 * max + 3), trace = [];
    let end = -1;
    outer: for (let d = 0; d <= limit; d++) {
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[a0 + x] === b[b0 + y]) { x++; y++; }
        V[off + k] = x;
        if (x >= n && y >= m) { end = d; break outer; }
      }
      trace.push(V.slice(off - d, off + d + 1));
    }
    if (end < 0) {
      for (let i = a0; i < a1; i++) out.push([-1, i, -1]);
      for (let j = b0; j < b1; j++) out.push([1, -1, j]);
      return;
    }
    const ops = [];
    let x = n, y = m;
    for (let d = end; d > 0; d--) {
      const w = trace[d - 1], get = (k) => w[k + d - 1], k = x - y;
      const pk = k === -d || (k !== d && get(k - 1) < get(k + 1)) ? k + 1 : k - 1;
      const px = get(pk), py = px - pk;
      while (x > px && y > py) ops.push([0, a0 + --x, b0 + --y]);
      if (x === px) ops.push([1, -1, b0 + --y]);
      else ops.push([-1, a0 + --x, -1]);
    }
    while (x > 0 && y > 0) ops.push([0, a0 + --x, b0 + --y]);
    for (let i = ops.length - 1; i >= 0; i--) out.push(ops[i]);
  }

  // Words inside a changed line: the char ranges each side changed; null when most of it did (the line says enough).
  const TOKEN = /[A-Za-z0-9_$]+|\s+|[^A-Za-z0-9_$\s]/g;
  function diffWords(x, y) {
    const tx = x.match(TOKEN) ?? [], ty = y.match(TOKEN) ?? [];
    if (tx.length * ty.length > 250_000) return null;
    const ops = diffLines(tx, ty), ra = [], rb = [];
    let pa = 0, pb = 0, same = 0;
    const posA = [], posB = [];
    for (const t of tx) { posA.push(pa); pa += t.length; }
    for (const t of ty) { posB.push(pb); pb += t.length; }
    const add = (r, s, e) => { if (r.length && r[r.length - 1][1] === s) r[r.length - 1][1] = e; else r.push([s, e]); };
    for (const [t, i, j] of ops) {
      if (t === 0) same += tx[i].trim() ? tx[i].length : 0;
      else if (t < 0) add(ra, posA[i], posA[i] + tx[i].length);
      else add(rb, posB[j], posB[j] + ty[j].length);
    }
    const size = Math.max(x.replace(/\s+/g, "").length, y.replace(/\s+/g, "").length, 1);
    return same / size < 0.3 ? null : { a: ra, b: rb };
  }
  const squash = (s) => s.replace(/\s+/g, " ").trim();
  const similar = (x, y) => {
    const a = new Set(x.match(/[A-Za-z0-9_$]+/g) ?? []), b = y.match(/[A-Za-z0-9_$]+/g) ?? [];
    if (!a.size || !b.length) return squash(x) === squash(y) ? 1 : 0;
    return b.filter((w) => a.has(w)).length / Math.max(a.size, b.length);
  };

  // The file's blocks: equal runs and changes ({ dels, adds } line numbers), with what moved and what changed only in
  // its whitespace marked.
  function blocksOf(ops, A, B) {
    const blocks = [];
    let cur = null;
    for (const [t, i, j] of ops) {
      if (t === 0) {
        if (cur?.eq) { cur.a1 = i + 1; cur.b1 = j + 1; } else { cur = { eq: true, a0: i, a1: i + 1, b0: j, b1: j + 1 }; blocks.push(cur); }
      } else {
        if (!cur || cur.eq) { cur = { eq: false, dels: [], adds: [] }; blocks.push(cur); }
        (t < 0 ? cur.dels : cur.adds).push(t < 0 ? i : j);
      }
    }
    // Inside a change, each removed line with the added one it became — in order, the most alike within the next few
    // (their words marked, or whitespace alone) — and the rows of the split view: a pair on one row, the lines between
    // side by side.
    for (const c of blocks) {
      if (c.eq) continue;
      c.pa = new Map();
      c.pb = new Map();
      const rows = [];
      let q0 = 0;
      for (const i of c.dels) {
        let best = -1, top = 0.34;
        for (let q = q0; q < c.adds.length && q < q0 + 8; q++) {
          const y = B[c.adds[q]], sim = squash(A[i]) === squash(y) ? 2 : similar(A[i], y);
          if (sim > top) { best = q; top = sim; }
        }
        if (best < 0) { rows.push({ i }); continue; }
        for (let q = q0; q < best; q++) rows.push({ j: c.adds[q] });
        const j = c.adds[best], p = top === 2 ? { ws: true } : { words: diffWords(A[i], B[j]) };
        c.pa.set(i, p);
        c.pb.set(j, p);
        rows.push({ i, j });
        q0 = best + 1;
      }
      for (let q = q0; q < c.adds.length; q++) rows.push({ j: c.adds[q] });
      // A run of lone removed lines next to a run of lone added ones share their rows.
      c.rows = [];
      for (let k = 0; k < rows.length; ) {
        if (rows[k].i !== undefined && rows[k].j !== undefined) { c.rows.push(rows[k++]); continue; }
        const left = [], right = [];
        while (k < rows.length && (rows[k].i === undefined || rows[k].j === undefined)) { if (rows[k].i !== undefined) left.push(rows[k].i); else right.push(rows[k].j); k++; }
        for (let n = 0; n < Math.max(left.length, right.length); n++) c.rows.push({ i: left[n], j: right[n] });
      }
    }
    markMoves(blocks, A, B);
    return blocks;
  }
  // A run of 3+ meaningful lines removed in one place and added in another, as they were: a move, not two changes.
  const meaningful = (s) => squash(s).replace(/[{}()[\];,]/g, "").length >= 4;
  function markMoves(blocks, A, B) {
    const added = new Map(), isAdd = new Set(), isDel = new Set();
    for (const c of blocks) if (!c.eq) { for (const j of c.adds) { isAdd.add(j); if (meaningful(B[j])) { const k = squash(B[j]); if (!added.has(k)) added.set(k, []); added.get(k).push(j); } } for (const i of c.dels) isDel.add(i); }
    const movedA = new Map(), movedB = new Map();
    for (const c of blocks) {
      if (c.eq) continue;
      for (let s = 0; s < c.dels.length; s++) {
        const i = c.dels[s];
        if (movedA.has(i) || !meaningful(A[i])) continue;
        let best = null;
        for (const j of added.get(squash(A[i])) ?? []) {
          if (movedB.has(j)) continue;
          let L = 0;
          while (isDel.has(i + L) && isAdd.has(j + L) && !movedA.has(i + L) && !movedB.has(j + L) && squash(A[i + L]) === squash(B[j + L])) L++;
          if (L >= 3 && (!best || L > best.L)) best = { j, L };
        }
        if (!best) continue;
        for (let k = 0; k < best.L; k++) { movedA.set(i + k, best.j + k); movedB.set(best.j + k, i + k); }
      }
    }
    for (const c of blocks) if (!c.eq) { c.movedA = movedA; c.movedB = movedB; }
  }

  // ── Colouring (light: comments, strings, numbers, keywords — enough to read by) ─────────────────────────────────
  const KW = new Set(("abstract and as async await break case catch class const continue data def default defer delete do elif else enum export " +
    "extends false final finally fn for foreach from func function get go if impl implements import in instanceof interface internal is lambda let " +
    "locals match module mut namespace new nil none None not null object of or output override package pass private protected provider pub public raise " +
    "readonly record resource return sealed select self set static struct super switch terraform this throw throws trait true True False try type typeof " +
    "undefined use using val var variable virtual void when where while with yield").split(" "));
  const LANG = {
    c: { line: ["//"], block: [["/*", "*/"]], str: ["\"", "'", "`"], multi: "`" },
    hash: { line: ["#"], block: [], str: ["\"", "'"] },
    hcl: { line: ["#", "//"], block: [["/*", "*/"]], str: ["\""] },
    py: { line: ["#"], block: [["\"\"\"", "\"\"\""], ["'''", "'''"]], str: ["\"", "'"] },
    ps: { line: ["#"], block: [["<#", "#>"]], str: ["\"", "'"] },
    sql: { line: ["--"], block: [["/*", "*/"]], str: ["'"] },
    markup: { line: [], block: [["<!--", "-->"]], str: ["\"", "'"], tags: true },
    md: { line: [], block: [["```", "```"]], str: ["`"], md: true },
    plain: { line: [], block: [], str: [] },
  };
  const EXT = {};
  for (const e of "js mjs cjs jsx ts tsx cs java go rs kt kts swift c h cpp hpp cc css scss less json jsonc groovy gradle dart scala php jsx vue razor cshtml".split(" ")) EXT[e] = "c";
  for (const e of "sh bash zsh yml yaml toml ini conf cfg env rb pl r dockerfile gitignore gitattributes editorconfig properties".split(" ")) EXT[e] = "hash";
  for (const e of "tf tfvars hcl".split(" ")) EXT[e] = "hcl";
  for (const e of "ps1 psm1 psd1".split(" ")) EXT[e] = "ps";
  for (const e of "html htm xml svg xaml csproj fsproj props targets config resx plist".split(" ")) EXT[e] = "markup";
  EXT.py = "py"; EXT.sql = "sql"; EXT.md = "md"; EXT.markdown = "md";
  const langOf = (file) => { const b = file.split(/[\\/]/).pop().toLowerCase(); return LANG[EXT[b.includes(".") ? b.split(".").pop() : b] ?? "plain"]; };

  // Each line's tokens [start, end, class] (k keyword, s string, c comment, n number, f a call, t a type, a an
  // attribute), a block comment or a template string carried over the line's end.
  function colour(lines, lang) {
    const out = [];
    let open = null; // the end of a block or a multi-line string we are in
    for (const line of lines) {
      const toks = [];
      let p = 0;
      if (line.length > 2000) { out.push(toks); continue; }
      if (open) {
        const e = line.indexOf(open.end);
        if (e < 0) { toks.push([0, line.length, open.cls]); out.push(toks); continue; }
        toks.push([0, e + open.end.length, open.cls]);
        p = e + open.end.length;
        open = null;
      }
      if (lang.md && /^\s{0,3}#{1,6}\s/.test(line)) { out.push([[0, line.length, "k"]]); continue; }
      while (p < line.length) {
        const ch = line[p], rest = line.slice(p);
        if (lang.line.some((l) => rest.startsWith(l))) { toks.push([p, line.length, "c"]); break; }
        const blk = lang.block.find(([s]) => rest.startsWith(s));
        if (blk) {
          const e = line.indexOf(blk[1], p + blk[0].length);
          const cls = lang.md || blk[0] === "\"\"\"" || blk[0] === "'''" ? "s" : "c";
          if (e < 0) { toks.push([p, line.length, cls]); open = { end: blk[1], cls }; break; }
          toks.push([p, e + blk[1].length, cls]);
          p = e + blk[1].length;
          continue;
        }
        if (lang.str.includes(ch)) {
          let e = p + 1;
          while (e < line.length && line[e] !== ch) e += line[e] === "\\" && !lang.md ? 2 : 1;
          if (e >= line.length && ch === lang.multi) { toks.push([p, line.length, "s"]); open = { end: ch, cls: "s" }; break; }
          toks.push([p, Math.min(e + 1, line.length), "s"]);
          p = Math.min(e + 1, line.length);
          continue;
        }
        if (lang.tags && ch === "<") {
          const m = /^<\/?[\w:.-]+/.exec(rest);
          if (m) { toks.push([p, p + m[0].length, "k"]); p += m[0].length; continue; }
        }
        if (/[0-9]/.test(ch) && !/[\w$]/.test(line[p - 1] ?? "")) {
          const m = /^(0x[0-9a-f]+|\d[\d_]*(\.\d+)?(e[+-]?\d+)?)/i.exec(rest);
          toks.push([p, p + m[0].length, "n"]);
          p += m[0].length;
          continue;
        }
        if (/[A-Za-z_$@]/.test(ch)) {
          const m = /^[@A-Za-z_$][\w$-]*/.exec(rest);
          let w = m[0];
          if (!lang.tags && !lang.md) w = w.replace(/-.*$/, "");
          const next = line[p + w.length];
          if (lang.tags && next === "=") toks.push([p, p + w.length, "a"]);
          else if (!lang.md && !lang.tags && KW.has(w)) toks.push([p, p + w.length, "k"]);
          else if (!lang.md && !lang.tags && next === "(") toks.push([p, p + w.length, "f"]);
          else if (!lang.md && !lang.tags && /^[A-Z][a-z]/.test(w)) toks.push([p, p + w.length, "t"]);
          p += w.length;
          continue;
        }
        p++;
      }
      out.push(toks);
    }
    return out;
  }
  const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" };
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ESC[c]);
  // A line as HTML: its colours, the words that changed marked.
  function paint(text, toks, marks) {
    if (!text) return "";
    const n = text.length, cls = new Array(n).fill(""), mk = new Uint8Array(n);
    for (const [s, e, c] of toks ?? []) for (let i = s; i < e && i < n; i++) cls[i] = c;
    for (const [s, e] of marks ?? []) for (let i = s; i < e && i < n; i++) mk[i] = 1;
    let html = "", i = 0;
    while (i < n) {
      let j = i + 1;
      while (j < n && cls[j] === cls[i] && mk[j] === mk[i]) j++;
      let piece = esc(text.slice(i, j));
      if (cls[i]) piece = `<span class="t${cls[i]}">${piece}</span>`;
      if (mk[i]) piece = `<mark>${piece}</mark>`;
      html += piece;
      i = j;
    }
    return html;
  }

  // The declaration a hunk sits in, from the lines above it (for its head).
  const DECL = /^\s*(export\s+)?(default\s+)?(async\s+)?(function\*?|class|def|func|fn|interface|enum|struct|impl|trait|module|resource|data|variable|output|namespace|public|private|protected|internal|static|override)\b|^\s*(export\s+)?(const|let|var)\s+[\w$]+\s*=\s*(async\s*)?(\(|function|[\w$]+\s*=>)|^\s*(async\s+)?[\w$.]+\s*\([^)]*\)\s*\{\s*$|^#{1,6}\s|^\s*[\w-]+:\s*$/;
  function contextOf(lines, at) {
    const here = /^\s*/.exec(lines[at] ?? "")[0].length;
    for (let i = at - 1; i >= 0 && i > at - 400; i--) {
      const l = lines[i];
      if (!l.trim() || !DECL.test(l)) continue;
      if (/^\s*/.exec(l)[0].length <= here || /^#{1,6}\s/.test(l)) return l.trim().slice(0, 90);
    }
    return "";
  }

  const splitLines = (t) => { if (t == null) return []; const ls = t.replace(/\r\n/g, "\n").split("\n"); if (ls[ls.length - 1] === "") ls.pop(); return ls; };
  // Docked: the diff's width at first, the least either side keeps, the splitter between them.
  const DOCK_W = 900, DOCK_DIFF_MIN = 520, DOCK_CHAT_MIN = 380, DOCK_SPLIT = 6;
  const GENERATED = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Cargo\.lock|poetry\.lock|go\.sum|packages\.lock\.json)$|\.min\.(js|css)$|(^|\/)(dist|build|out|bin|obj)\//i;
  const CONTEXT = 3;

  // ── The viewer ───────────────────────────────────────────────────────────────────────────────────────────────
  function mount({ chat, log, post, touch = false, ours = () => true, jump = () => {}, onShow = () => {}, items = () => [], cwd = () => null, askAbout = () => {}, name = () => "The assistant" }) {
    const el = document.createElement("section");
    el.className = touch ? "dx touch" : "dx";
    el.hidden = true;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "What the round changed");
    el.innerHTML = `
      <header class="dx-top">
        <div class="dx-title"><span class="dx-glyph" aria-hidden="true">Δ</span><b class="dx-name">Round</b><span class="dx-live" hidden>live</span><span class="dx-sum"></span></div>
        <div class="dx-tools">
          <div class="dx-seg" role="radiogroup" aria-label="Layout"><button type="button" data-mode="split" role="radio">Split</button><button type="button" data-mode="unified" role="radio">Unified</button></div>
          <button type="button" class="dx-tog" data-tog="ws" aria-pressed="false" title="Hide changes in whitespace alone (w)">Hide ws</button>
          <div class="dx-seg dx-views" role="radiogroup" aria-label="View"><button type="button" data-order="areas" role="radio" title="The session's map: where it works, live; after a round, its changes by what they were for (m)">Map</button><button type="button" data-order="story" role="radio" title="In the order Claude changed them">Story</button><button type="button" data-order="tree" role="radio" title="As a tree">Tree</button><button type="button" data-order="map" role="radio" title="The round's files as tiles: what it changed, read and may have missed">Files</button></div>
          <button type="button" class="dx-x" title="Close (Esc)" aria-label="Close">×</button>
        </div>
      </header>
      <div class="dx-rail"><button type="button" class="dx-step" data-step="-1" title="Round before ([)" aria-label="Round before">‹</button><div class="dx-bars" role="listbox" aria-label="Rounds"></div><button type="button" class="dx-step" data-step="1" title="Round after (])" aria-label="Round after">›</button><button type="button" class="dx-all" title="Every round kept, as one (a)">All</button></div>
      <div class="dx-ask"><span class="dx-q" aria-hidden="true">❯</span><span class="dx-prompt"></span><span class="dx-when"></span></div>
      <div class="dx-lanes" role="group" aria-label="Steps by who made them"></div>
      <div class="dx-body">
        <div class="dx-areas"></div>
        <nav class="dx-files" aria-label="Files"></nav>
        <div class="dx-plan"><div class="dx-legend"></div><div class="dx-boxes" role="group" aria-label="The round's files by folder"></div><div class="dx-notyet"></div></div>
        <main class="dx-main" tabindex="-1"><div class="dx-mnote" hidden></div><div class="dx-cards"></div></main>
        <div class="dx-map" aria-hidden="true"><div class="dx-marks"></div><div class="dx-thumb"></div></div>
      </div>
      <footer class="dx-keys"><span><b>m</b> map</span><span><b>j</b><b>k</b> hunk</span><span><b>n</b><b>p</b> file</span><span><b>[</b><b>]</b> round</span><span><b>v</b> viewed</span><span><b>o</b> open</span><span><b>s</b> split</span><span><b>w</b> whitespace</span><span><b>Esc</b> close</span></footer>`;
    chat.append(el);
    const $ = (s) => el.querySelector(s);
    const bars = $(".dx-bars"), nav = $(".dx-files"), main = $(".dx-main"), cards = $(".dx-cards"), marksEl = $(".dx-marks"), thumb = $(".dx-thumb");
    const lanesEl = $(".dx-lanes"), boxesEl = $(".dx-boxes"), legendEl = $(".dx-legend"), notyetEl = $(".dx-notyet"), noteEl = $(".dx-mnote");

    let key = null, rounds = [], from = null, to = null, anchor = null, data = null, reqN = 0, want = {};
    // dockW: the docked diff's width in px, as the owner last dragged the splitter.
    let mode = touch ? "unified" : "auto", ws = false, order = "areas", dockW = DOCK_W;
    try { const p = JSON.parse(localStorage.getItem("kepler.diff") ?? "{}"); if (!touch && p.mode) mode = p.mode; ws = !!p.ws; if (p.order) order = p.order; if (p.dockW > 0) dockW = p.dockW; } catch {}
    // The map: the file picked (its absolute path), the list view m goes back to.
    let picked = null, listOrder = order === "map" || order === "areas" ? "story" : order;
    el.classList.toggle("dx-vmap", order === "map");
    el.classList.toggle("dx-vareas", order === "areas");
    // The session map (media/sessionMap.js): drawn in its own box; an intent's hunks come from this viewer (codeFor).
    const codeWait = new Map(); // file → the resolves waiting for its sides
    const areas = globalThis.KeplerSessionMap.mount({ host: $(".dx-areas"), post, items, cwd, code: (file, steps, box) => codeFor(file, steps, box), askAbout, name });
    new ResizeObserver(() => areas.resized()).observe($(".dx-areas"));
    const keepPrefs = () => { try { localStorage.setItem("kepler.diff", JSON.stringify({ mode, ws, order, dockW })); } catch {} };
    const files = new Map(); // file → { meta, data (its sides), model, open, viewed, el, b }
    const viewed = new Set(); // "file@b": seen as it is now
    let refreshTimer = 0, fresh = new Set();

    // ── docked beside the chat, or over its log ──
    const splitter = document.createElement("div");
    splitter.className = "dx-split";
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "vertical");
    splitter.title = "Drag: the chat's and the diff's width";
    chat.append(splitter);
    let docked = false, grown = 0;
    // The diff's width for a chat this wide: the owner's, within what leaves the chat its reading room.
    const fitW = (total) => Math.round(Math.max(DOCK_DIFF_MIN, Math.min(dockW, total - DOCK_CHAT_MIN - DOCK_SPLIT)));
    function setW(w) { chat.style.setProperty("--dx-w", `${w}px`); }
    function dock() {
      if (touch) return false;
      chat.classList.add("dx-docked");
      grown = dockW + DOCK_SPLIT;
      chat.dispatchEvent(new CustomEvent("kepler:dock", { bubbles: true, detail: { on: true, width: grown } }));
      const total = chat.clientWidth;
      if (total < DOCK_CHAT_MIN + DOCK_DIFF_MIN + DOCK_SPLIT) { undock(); return false; }
      setW(fitW(total));
      el.style.top = el.style.height = "";
      return (docked = true);
    }
    function undock() {
      chat.classList.remove("dx-docked");
      chat.style.removeProperty("--dx-w");
      if (grown) chat.dispatchEvent(new CustomEvent("kepler:dock", { bubbles: true, detail: { on: false, width: grown } }));
      grown = 0;
      docked = false;
    }
    // The splitter: the diff's width follows the pointer, kept when let go.
    splitter.addEventListener("pointerdown", (e) => {
      if (!docked || e.button !== 0) return;
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("drag");
      const move = (m) => { const r = chat.getBoundingClientRect(); dockW = Math.round(r.right - m.clientX - DOCK_SPLIT / 2); setW(fitW(r.width)); };
      const up = () => {
        splitter.removeEventListener("pointermove", move);
        splitter.classList.remove("drag");
        dockW = fitW(chat.clientWidth);
        keepPrefs();
        redrawCode();
      };
      splitter.addEventListener("pointermove", move);
      splitter.addEventListener("pointerup", up, { once: true });
      splitter.addEventListener("pointercancel", up, { once: true });
    });

    // Over the log: its place and height. Docked: its column; one the chat grew too narrow for goes over the log.
    function fit() {
      if (docked) {
        if (chat.clientWidth < DOCK_CHAT_MIN + DOCK_DIFF_MIN + DOCK_SPLIT) undock();
        else { setW(fitW(chat.clientWidth)); return; }
      }
      el.style.top = `${log.offsetTop}px`;
      el.style.height = `${log.offsetHeight}px`;
    }
    new ResizeObserver(() => { if (!el.hidden) { fit(); layout(); } }).observe(log);
    new ResizeObserver(() => { if (!el.hidden) layout(); }).observe(main);

    const ask = (type, extra = {}) => { const req = ++reqN; want[type === "roundFile" ? `f:${extra.file}` : type] = req; post({ type, req, ...extra }); return req; };
    const split = () => !touch && (mode === "split" || (mode === "auto" && main.clientWidth >= 1080));

    // ── open, close, the range ──
    function open() {
      if (!key) return;
      el.hidden = false;
      if (!dock()) fit();
      el.classList.remove("enter");
      void el.offsetWidth;
      el.classList.add("enter");
      ask("rounds");
      if (order === "areas") areas.show();
      if (!data) cards.innerHTML = `<div class="dx-empty">Reading the rounds…</div>`;
      main.focus({ preventScroll: true });
      onShow(true);
    }
    function close() {
      if (el.hidden) return;
      el.hidden = true;
      areas.hide();
      if (docked) undock();
      clearTimeout(refreshTimer);
      onShow(false);
    }
    function pick(f, t = f) {
      from = Math.min(f, t);
      to = Math.max(f, t);
      drawBars();
      load();
    }
    function load() {
      if (from == null) return;
      ask("roundFiles", { from, to });
    }
    const running = () => rounds.find((r) => r.running);

    // ── the scrubber ──
    function drawBars() {
      if (!rounds.length) { bars.innerHTML = `<span class="dx-none">No round kept yet — the next prompt starts one.</span>`; return; }
      const shown = data?.live && data.from === data.to ? { files: data.files.length, adds: data.files.reduce((n, f) => n + (f.adds ?? 0), 0), dels: data.files.reduce((n, f) => n + (f.dels ?? 0), 0) } : null;
      const statsOf = (r) => r.stats ?? (r.running && shown && data.from === r.n ? shown : null);
      const size = (r) => { const s = statsOf(r); return s ? s.adds + s.dels : 0; };
      const top = Math.max(1, ...rounds.map(size));
      bars.innerHTML = rounds.map((r) => {
        const s = statsOf(r), total = size(r), h = total ? 18 + 82 * Math.sqrt(total / top) : 8;
        const addH = total ? (s.adds / total) * 100 : 0;
        const on = r.n >= from && r.n <= to;
        const tip = `Round ${r.n} · ${r.prompt || "(no words)"}${s ? ` · ${s.files} file${s.files === 1 ? "" : "s"} +${s.adds} −${s.dels}` : r.running ? " · running" : ""} · ${time(r.startedAt)}`;
        return `<button type="button" class="dx-bar${on ? " on" : ""}${r.running ? " run" : ""}${s && !s.files ? " empty" : ""}" data-n="${r.n}" role="option" aria-selected="${on}" title="${esc(tip)}"><i style="height:${h}%"><u style="height:${addH}%"></u></i></button>`;
      }).join("");
      bars.querySelector(".dx-bar.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    bars.addEventListener("click", (e) => {
      const b = e.target.closest(".dx-bar");
      if (!b) return;
      const n = Number(b.dataset.n);
      if (e.shiftKey && anchor != null) pick(anchor, n);
      else { anchor = n; pick(n); }
    });
    function step(d) {
      if (!rounds.length) return;
      const ns = rounds.map((r) => r.n), at = ns.indexOf(d < 0 ? from : to), next = ns[Math.max(0, Math.min(ns.length - 1, at + d))];
      anchor = next;
      pick(next);
    }
    el.querySelectorAll(".dx-step").forEach((b) => b.addEventListener("click", () => step(Number(b.dataset.step))));
    $(".dx-all").addEventListener("click", () => { if (rounds.length) { anchor = rounds[0].n; pick(rounds[0].n, rounds.at(-1).n); } });

    // ── the head ──
    const time = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
    const took = (a, b) => { const s = Math.max(0, Math.round(((b ? Date.parse(b) : Date.now()) - Date.parse(a)) / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
    function drawHead() {
      const all = rounds.length && from === rounds[0].n && to === rounds.at(-1).n && from !== to;
      $(".dx-name").textContent = from == null ? "Round" : all ? `All rounds · ${from}–${to}` : from === to ? `Round ${from}` : `Rounds ${from}–${to}`;
      $(".dx-live").hidden = !data?.live;
      if (!data) { $(".dx-sum").innerHTML = ""; return; }
      const fs = data.files, adds = fs.reduce((n, f) => n + (f.adds ?? 0), 0), dels = fs.reduce((n, f) => n + (f.dels ?? 0), 0);
      const seen = fs.filter((f) => viewed.has(`${f.file}@${f.b}`)).length;
      const commits = data.commits.length ? `<span class="dx-commits" title="${esc(data.commits.map((c) => `${c.sha} ${c.subject}`).join("\n"))}">${data.commits.length} commit${data.commits.length === 1 ? "" : "s"}</span>` : "";
      $(".dx-sum").innerHTML = `<span>${fs.length} file${fs.length === 1 ? "" : "s"}</span><span class="dx-n a">+${adds}</span><span class="dx-n d">−${dels}</span>${commits}${fs.length ? `<span class="dx-seen" title="Files you marked viewed (v)">${seen}/${fs.length} viewed</span>` : ""}${data.errors?.length ? `<span class="dx-err" title="${esc(data.errors.join("\n"))}">snapshot failed</span>` : ""}`;
      const rs = data.rounds ?? [], first = rs[0], last = rs.at(-1);
      $(".dx-prompt").textContent = first ? (first.prompt || "(a prompt without words)") + (rs.length > 1 ? `  … and ${rs.length - 1} more` : "") : "";
      $(".dx-prompt").title = rs.map((r) => `#${r.n} ${r.prompt}`).join("\n");
      $(".dx-when").textContent = first ? `${time(first.startedAt)} · ${last.endedAt ? took(first.startedAt, last.endedAt) : `running ${took(first.startedAt)}`}` : "";
      el.querySelectorAll("[data-mode]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.mode === (split() ? "split" : "unified"))));
      el.querySelectorAll("[data-order]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.order === order)));
      $('[data-tog="ws"]').setAttribute("aria-pressed", String(ws));
    }

    // ── the files ──
    const parts = (p) => { const s = p.replace(/\\/g, "/"), i = s.lastIndexOf("/"); return { dir: i >= 0 ? s.slice(0, i + 1) : "", name: i >= 0 ? s.slice(i + 1) : s }; };
    const STATUS = { A: ["new", "added"], D: ["del", "deleted"], R: ["ren", "renamed"], C: ["copy", "copied"], T: ["type", "type changed"], M: ["mod", "modified"] };
    function bar(f) {
      if (f.adds == null) return `<span class="dx-bin">binary</span>`;
      const t = f.adds + f.dels, n = t ? Math.max(1, Math.round((f.adds / t) * 5)) : 0;
      return `<span class="dx-n a">+${f.adds}</span><span class="dx-n d">−${f.dels}</span><span class="dx-pips" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => `<i class="${!t ? "" : i < n && f.adds ? "a" : "d"}"></i>`).join("")}</span>`;
    }
    const groupOf = (f) => (f.by === "edit" ? "edit" : f.by === "agent" ? "agent" : "other");
    function sorted() {
      const fs = [...data.files];
      if (order === "tree") fs.sort((a, b) => (a.repo ?? "~").localeCompare(b.repo ?? "~") || a.path.localeCompare(b.path));
      return fs;
    }
    const NAV_GROUP = { edit: () => "Claude's edits", agent: () => "Sub-agent", other: (d) => (d.commands ? "Command or outside" : "Outside the session") };
    function groupName(g) {
      if (g === "edit") return "Claude's edits";
      if (g === "agent") return "A sub-agent's edits";
      return data.commands ? "Changed otherwise — by a command, or outside the session" : "Changed outside the session — no command ran";
    }
    function drawFiles() {
      if (!data.files.length) {
        nav.innerHTML = "";
        cards.innerHTML = `<div class="dx-empty">${data.live ? "Nothing changed yet in this round." : "This round changed no file."}${data.commits.length ? ` It made ${data.commits.length} commit${data.commits.length === 1 ? "" : "s"} of what was there.` : ""}</div>`;
        files.clear();
        layout();
        return;
      }
      const repos = new Set(data.files.map((f) => f.repo));
      const fs = sorted();
      let navHtml = "", cardHtml = "", group = null;
      for (const f of fs) {
        const g = order === "story" ? groupOf(f) : null;
        if (g !== group) { group = g; if (g) { navHtml += `<div class="dx-g" title="${esc(groupName(g))}">${esc(NAV_GROUP[g](data))}</div>`; cardHtml += `<div class="dx-gh">${esc(groupName(g))}</div>`; } }
        const { dir, name } = parts(f.path), st = STATUS[f.status] ?? STATUS.M;
        const where = repos.size > 1 || !f.repo ? `<span class="dx-repo">${esc(f.repo ?? "outside a repo")}</span>` : "";
        const tag = f.steps.length ? f.steps.map((s) => `<button type="button" class="dx-stepn" data-jump="${esc(s.id)}" title="${esc(`Step ${s.step}: ${s.tool}${s.why ? ` — ${s.why}` : ""}`)}">#${s.step}</button>`).join("")
          : f.by === "agent" ? `<span class="dx-by">${esc(laneOf(f.agent)?.name ?? "sub-agent")}</span>` : `<span class="dx-by" title="${esc(groupName("other"))}">${data.commands ? "command?" : "outside"}</span>`;
        const done = viewed.has(`${f.file}@${f.b}`);
        navHtml += `<button type="button" class="dx-nf${done ? " seen" : ""}" data-file="${esc(f.file)}" title="${esc(f.path)}"><i class="dx-st ${f.status}">${st[0]}</i><span class="dx-nn">${esc(name)}</span><span class="dx-nd"><bdi>${esc(dir)}</bdi></span><span class="dx-nb">${f.adds == null ? "bin" : `+${f.adds} −${f.dels}`}</span></button>`;
        const why = f.steps.find((s) => s.why);
        cardHtml += `<article class="dx-file${done ? " seen" : ""}" data-file="${esc(f.file)}">
          <header class="dx-fh"><button type="button" class="dx-fold" aria-label="Fold" aria-expanded="true">▾</button><i class="dx-st ${f.status}" title="${st[1]}">${st[0]}</i>
            <span class="dx-path" title="${esc(f.file)}">${where}<span class="dir"><bdi>${esc(dir)}</bdi></span><b>${esc(name)}</b>${f.from ? `<span class="dx-from">← ${esc(parts(f.from).name)}</span>` : ""}</span>
            <span class="dx-stat">${bar(f)}</span><span class="dx-tags">${tag}</span>
            <button type="button" class="dx-open" ${f.status === "D" || touch ? "disabled" : ""} title="Open in VS Code (o)">Open</button>
            <label class="dx-viewed" title="Viewed (v)"><input type="checkbox" ${done ? "checked" : ""}><span>Viewed</span></label></header>
          ${why ? `<button type="button" class="dx-why" data-jump="${esc(why.id)}" title="To this step in the chat"><span class="dx-wq">“</span>${esc(why.why)}<span class="dx-ws">step ${why.step}</span></button>` : ""}
          <div class="dx-code"><div class="dx-wait">…</div></div></article>`;
      }
      nav.innerHTML = navHtml;
      cards.innerHTML = cardHtml;
      const old = new Map(files);
      files.clear();
      for (const f of fs) {
        const was = old.get(f.file), node = cards.querySelector(`.dx-file[data-file="${CSS.escape(f.file)}"]`);
        const keep = was && was.meta.b === f.b && was.meta.a === f.a && was.data;
        const generated = GENERATED.test(f.path.replace(/\\/g, "/"));
        const folded = viewed.has(`${f.file}@${f.b}`) || generated || (f.by === "other" && !data.commands) || !!(was?.folded && keep);
        files.set(f.file, { meta: f, el: node, data: keep ? was.data : null, model: keep ? was.model : null, folded, generated, asked: false, expanded: keep ? was.expanded : new Set() });
        if (el.dataset.live && !keep) fresh.add(f.file); // changed since the last look at the running round
        if (generated) node.querySelector(".dx-tags").insertAdjacentHTML("beforeend", `<span class="dx-by" title="A lock file or build output: folded">generated</span>`);
        setFold(f.file, folded, true);
      }
      for (const f of fresh) { const x = files.get(f); if (x) { x.el.classList.remove("fresh"); void x.el.offsetWidth; x.el.classList.add("fresh"); } }
      fresh.clear();
      watch();
      layout();
    }
    function setFold(file, folded, quiet = false) {
      const x = files.get(file);
      if (!x) return;
      x.folded = !!folded;
      x.el.classList.toggle("folded", x.folded);
      x.el.querySelector(".dx-fold").setAttribute("aria-expanded", String(!folded));
      if (!folded) { if (x.data) drawCode(x); else if (!quiet || isNear(x.el)) fetchFile(x); }
      if (!quiet) layout();
    }
    function fetchFile(x) {
      if (x.asked) return;
      x.asked = true;
      ask("roundFile", { from, to, file: x.meta.file });
    }
    // An intent's hunks of a file into box (the map's overlay): its sides read first if they are not here yet.
    async function codeFor(file, steps, box) {
      const x = files.get(file);
      if (!x) throw new Error("This file is not in the round the viewer shows.");
      if (!x.data) await new Promise((done) => { codeWait.set(file, [...(codeWait.get(file) ?? []), done]); fetchFile(x); });
      drawCode(x, { box, only: steps?.length ? new Set(steps) : null });
    }
    // Asked for as it comes near the view: a round of 80 files reads the ones looked at (a card the map hides, none).
    const near = new IntersectionObserver((es) => { for (const e of es) if (e.isIntersecting) { const x = files.get(e.target.dataset.file); if (x && !x.folded && !x.data) fetchFile(x); } }, { root: main, rootMargin: "800px 0px" });
    const isNear = (node) => { if (!node.offsetParent) return false; const r = node.getBoundingClientRect(), m = main.getBoundingClientRect(); return r.top < m.bottom + 800 && r.bottom > m.top - 800; };
    function watch() { near.disconnect(); for (const x of files.values()) near.observe(x.el); }

    // ── one file's code ──
    function modelOf(x) {
      const d = x.data, A = splitLines(d.before), B = splitLines(d.after);
      const ops = diffLines(A, B, ws ? squash : undefined);
      const lang = langOf(x.meta.path);
      return { A, B, blocks: blocksOf(ops, A, B), ca: colour(A, lang), cb: colour(B, lang) };
    }
    // Which of Claude's steps made a hunk: the first meaningful line of a step's new text found among its added lines; a
    // Write, every hunk no other step claims.
    function stepsOf(x, adds) {
      const out = [], text = adds.map((j) => x.model.B[j]).join("\n");
      for (const s of x.data.steps ?? []) {
        if (!s.texts) continue;
        if (s.texts.some((t) => { const l = t.split("\n").map((y) => y.trim()).find((y) => y.length >= 3); return l && text.includes(l); })) out.push(s);
      }
      if (!out.length) { const w = (x.data.steps ?? []).filter((s) => !s.texts); out.push(...w); }
      return out;
    }
    // opts.box: drawn there instead of its card (the map's overlay); opts.only: only the hunks those steps made, with their
    // context — the others one line each ("other changes"); none of its hunks theirs (a Write's whole file): all of them.
    function drawCode(x, opts = {}) {
      const box = opts.box ?? x.el.querySelector(".dx-code");
      const d = x.data;
      if (d.error) { box.innerHTML = `<div class="dx-wait err">${esc(d.error)}</div>`; return; }
      if (d.binary || d.large) { box.innerHTML = `<div class="dx-wait">${d.binary ? "A binary file" : "Too large to show"} · ${fmtSize(d.size.a)} → ${fmtSize(d.size.b)}</div>`; return; }
      x.model ??= modelOf(x);
      const two = split(), { A, B, blocks, ca, cb } = x.model;
      const digits = String(Math.max(A.length, B.length)).length;
      box.style.setProperty("--nw", `${Math.max(2, digits) + 1}ch`);
      box.classList.toggle("split", two);
      let html = "";
      const row = two ? splitRow : uniRow;
      let keep = opts.only ? blocks.map((b) => !b.eq && stepsOf(x, b.adds).some((st) => opts.only.has(st.id))) : null;
      if (keep && !keep.some(Boolean)) keep = null;
      let skipped = false;
      blocks.forEach((b, bi) => {
        if (keep && b.eq) {
          const len = b.a1 - b.a0, from = keep[bi - 1] ? Math.min(CONTEXT, len) : 0, back = keep[bi + 1] ? Math.min(CONTEXT, len - from) : 0;
          for (let k = 0; k < from; k++) html += row("c", b.a0 + k, b.b0 + k);
          for (let k = len - back; k < len; k++) html += row("c", b.a0 + k, b.b0 + k);
          return;
        }
        if (keep && !keep[bi]) { if (!skipped) html += `<div class="dx-other">⋯ other changes in this file, not this intent's</div>`; skipped = true; return; }
        skipped = false;
        if (b.eq) {
          const len = b.a1 - b.a0, first = bi === 0, last = bi === blocks.length - 1;
          const head = first ? 0 : CONTEXT, tail = last ? 0 : CONTEXT;
          if (x.expanded.has(bi) || len <= head + tail + 2) { for (let k = 0; k < len; k++) html += row("c", b.a0 + k, b.b0 + k); return; }
          for (let k = 0; k < head; k++) html += row("c", b.a0 + k, b.b0 + k);
          html += `<button type="button" class="dx-gap" data-gap="${bi}">⋯ ${len - head - tail} unchanged line${len - head - tail === 1 ? "" : "s"}</button>`;
          for (let k = len - tail; k < len; k++) html += row("c", b.a0 + k, b.b0 + k);
          return;
        }
        const at = b.adds[0] ?? (blocks[bi - 1]?.b1 ?? 0);
        const ctx = contextOf(B, Math.min(at, B.length - 1));
        const steps = stepsOf(x, b.adds);
        html += `<div class="dx-hh" data-hunk><span class="dx-hl">−${(b.dels[0] ?? blocks[bi - 1]?.a1 ?? 0) + 1} +${at + 1}</span>${ctx ? `<span class="dx-fn">${esc(ctx)}</span>` : ""}${steps.map((s) => `<button type="button" class="dx-stepn" data-jump="${esc(s.id)}" title="${esc(`Step ${s.step}: ${s.tool}${s.why ? ` — ${s.why}` : ""}`)}">#${s.step}</button>`).join("")}</div>`;
        if (two) for (const r of b.rows) html += pairRow(b, r.i, r.j);
        else {
          for (const i of b.dels) html += uniRow("d", i, -1, b);
          for (const j of b.adds) html += uniRow("a", -1, j, b);
        }
      });
      box.innerHTML = html;

      function pairOf(b, side, i) { return side === "a" ? b?.pa?.get(i) : b?.pb?.get(i); }
      function lineHtml(side, i, b) {
        const text = side === "a" ? A[i] : B[i], toks = side === "a" ? ca[i] : cb[i];
        const p = pairOf(b, side, i), marks = p?.words ? (side === "a" ? p.words.a : p.words.b) : null;
        return paint(text, toks, marks) || " ";
      }
      function moved(b, side, i) {
        const m = side === "a" ? b?.movedA?.get(i) : b?.movedB?.get(i);
        return m === undefined ? "" : side === "a" ? ` m" data-to="${m + 1}` : ` m" data-from="${m + 1}`;
      }
      function uniRow(kind, i, j, b) {
        const ws1 = pairOf(b, kind === "d" ? "a" : "b", kind === "d" ? i : j)?.ws ? " w" : "";
        if (kind === "c") return `<div class="r c"><i class="lo">${i + 1}</i><i class="ln">${j + 1}</i><i class="g"> </i><code>${lineHtml("b", j)}</code></div>`;
        if (kind === "d") return `<div class="r d${ws1}${moved(b, "a", i)}"><i class="lo">${i + 1}</i><i class="ln"></i><i class="g">−</i><code>${lineHtml("a", i, b)}</code></div>`;
        return `<div class="r a${ws1}${moved(b, "b", j)}"><i class="lo"></i><i class="ln">${j + 1}</i><i class="g">+</i><code>${lineHtml("b", j, b)}</code></div>`;
      }
      function splitRow(kind, i, j) {
        return `<div class="r2 c"><i class="lo">${i + 1}</i><code>${lineHtml("a", i)}</code><i class="ln">${j + 1}</i><code>${lineHtml("b", j)}</code></div>`;
      }
      function pairRow(b, i, j) {
        const w = (i !== undefined && pairOf(b, "a", i)?.ws) || (j !== undefined && pairOf(b, "b", j)?.ws) ? " w" : "";
        const left = i === undefined ? `<i class="lo x"></i><code class="x"></code>` : `<i class="lo d">${i + 1}</i><code class="d${w}${moved(b, "a", i)}">${lineHtml("a", i, b)}</code>`;
        const right = j === undefined ? `<i class="ln x"></i><code class="x"></code>` : `<i class="ln a">${j + 1}</i><code class="a${w}${moved(b, "b", j)}">${lineHtml("b", j, b)}</code>`;
        return `<div class="r2">${left}${right}</div>`;
      }
    }
    const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);
    // The cards in view: the open ones, or on the map the one picked (open or folded).
    const shows = (x) => (order === "map" ? x.meta.file === picked : !x.folded);
    function redrawCode() { for (const x of files.values()) if (x.data && shows(x)) { x.model = null; drawCode(x); } layout(); }

    // ── the map at the edge, the hunk and file under the eye ──
    let layoutFrame = 0;
    function layout() {
      if (layoutFrame || el.hidden) return;
      layoutFrame = requestAnimationFrame(() => {
        layoutFrame = 0;
        const H = cards.scrollHeight || 1;
        let html = "";
        for (const x of files.values()) {
          if (!shows(x) || !x.data) continue;
          for (const r of x.el.querySelectorAll(".r.a, .r.d, .r2 code.a, .r2 code.d")) {
            const row = r.tagName === "CODE" ? r.parentElement : r;
            const top = (x.el.offsetTop + row.offsetTop) / H * 100;
            html += `<i class="${r.classList.contains("a") ? "a" : "d"}" style="top:${top.toFixed(2)}%"></i>`;
          }
        }
        marksEl.innerHTML = html;
        scrolled();
      });
    }
    function scrolled() {
      const H = cards.scrollHeight || 1;
      thumb.style.transform = `translateY(${(main.scrollTop / H) * main.clientHeight}px)`;
      thumb.style.height = `${Math.min(100, (main.clientHeight / H) * 100)}%`;
      const cur = current();
      for (const b of nav.querySelectorAll(".dx-nf")) b.classList.toggle("cur", b.dataset.file === cur?.meta.file);
    }
    main.addEventListener("scroll", scrolled, { passive: true });
    $(".dx-map").addEventListener("pointerdown", (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      main.scrollTo({ top: ((e.clientY - r.top) / r.height) * cards.scrollHeight - main.clientHeight / 2 });
    });
    function current() {
      if (order === "map") return (picked && files.get(picked)) ?? null;
      const top = main.getBoundingClientRect().top + 40;
      let best = null;
      for (const x of files.values()) { if (x.el.getBoundingClientRect().top <= top) best = x; else break; }
      return best ?? files.values().next().value ?? null;
    }
    function toHunk(d) {
      const hs = [...cards.querySelectorAll(order === "map" ? ".dx-file.dx-picked [data-hunk]" : ".dx-file:not(.folded) [data-hunk]")];
      const top = main.getBoundingClientRect().top + 2;
      const at = d > 0 ? hs.find((h) => h.getBoundingClientRect().top > top + 4) : hs.reverse().find((h) => h.getBoundingClientRect().top < top - 4);
      at?.scrollIntoView({ block: "start" });
    }
    function toFile(d) {
      if (order === "map") { stepPick(d); return; }
      const xs = [...files.values()], cur = current(), i = xs.indexOf(cur);
      const top = main.getBoundingClientRect().top + 2;
      const at = d > 0 ? xs[i + 1] : cur && cur.el.getBoundingClientRect().top < top - 4 ? cur : xs[i - 1];
      at?.el.scrollIntoView({ block: "start" });
    }
    function toggleViewed(x) {
      if (!x) return;
      const k = `${x.meta.file}@${x.meta.b}`, on = !viewed.has(k);
      if (on) viewed.add(k); else viewed.delete(k);
      x.el.classList.toggle("seen", on);
      x.el.querySelector(".dx-viewed input").checked = on;
      nav.querySelector(`.dx-nf[data-file="${CSS.escape(x.meta.file)}"]`)?.classList.toggle("seen", on);
      tileEls.get(x.meta.file)?.classList.toggle("seen", on);
      setFold(x.meta.file, on);
      // On the map the next changed file not viewed yet is picked; in the list the next open card comes into view.
      if (on && order === "map") { const next = mapOrder.slice(mapOrder.indexOf(x.meta.file) + 1).find((f) => files.has(f) && !viewed.has(`${f}@${files.get(f).meta.b}`)); if (next) pickFile(next); }
      else if (on) { const xs = [...files.values()], next = xs.slice(xs.indexOf(x) + 1).find((y) => !y.folded); (next ?? x).el.scrollIntoView({ block: "start" }); }
      drawHead();
    }
    function openFile(x) {
      if (order === "map" && !x && picked && !touch) { if (mapModel().get(picked)?.openable) post({ type: "openFile", path: picked, line: null }); return; }
      if (!x || x.meta.status === "D" || touch) return;
      const top = main.getBoundingClientRect().top;
      const h = [...x.el.querySelectorAll("[data-hunk]")].find((n) => n.getBoundingClientRect().bottom > top);
      const line = h ? Number(/\+(\d+)/.exec(h.querySelector(".dx-hl").textContent)?.[1]) : null;
      post({ type: "openFile", path: x.meta.file, line: line || null });
    }

    // ── the map and the lanes ──
    // Each hand its colour: the session's own ice, its sub-agents' in turn (a sub-agent's dot on a tile, its start's tick).
    const LANE_C = ["var(--ice)", "var(--dx-ag1)", "var(--dx-ag2)", "var(--dx-ag3)", "var(--dx-ag4)", "var(--dx-ag5)"];
    const KIND_WORD = { read: "Read", search: "Searched", edit: "Edited", new: "Made", bash: "Ran", agent: "Started", web: "Fetched", other: "Used" };
    const STATE_WORD = { working: "working", quiet: "quiet", done: "done", failed: "failed", stopped: "stopped", waits: "waits for you" };
    const tileEls = new Map(), boxEls = new Map(), laneEls = new Map(); // kept from draw to draw: a class that changes moves
    let tilesModel = null, mapOrder = [], stepsById = new Map();
    function laneOf(id) { return id ? (data?.lanes ?? []).find((l) => l.id === id) ?? null : null; }
    const laneLabel = (l) => (l.id === "main" ? l.name : `Agent · ${l.name}`);
    function laneColor(id) { const i = (data?.lanes ?? []).findIndex((l) => l.id === id); return i === 0 ? LANE_C[0] : LANE_C[1 + (Math.max(0, i - 1) % 5)]; }
    // Into its place among a parent's children, moved only when it is not there (a move restarts what it animates).
    const at = (parent, node, i) => { if (parent.children[i] !== node) parent.insertBefore(node, parent.children[i] ?? null); };

    // The tiles by file: what changed (as the diff has it), then what was only read, then what usually changes too.
    function mapModel() {
      if (tilesModel) return tilesModel;
      tilesModel = new Map();
      for (const f of data?.files ?? []) tilesModel.set(f.file, {
        file: f.file, path: f.path, repo: f.repo, ...parts(f.path), kind: f.status === "A" ? "new" : f.status === "D" ? "del" : "edit",
        w: (f.adds ?? 0) + (f.dels ?? 0), stat: f.adds == null ? "bin" : `+${f.adds} −${f.dels}`, agent: f.agent ?? null, openable: f.status !== "D", f,
      });
      for (const r of data?.reads ?? []) if (!tilesModel.has(r.file)) tilesModel.set(r.file, { file: r.file, path: r.path, repo: r.repo, ...parts(r.path), kind: "read", w: 0, stat: "", agent: r.lanes.find((l) => l !== "main") ?? null, openable: true, r });
      for (const h of data?.hints ?? []) if (!tilesModel.has(h.file)) {
        const p = parts(h.path); // a unit spanning a folder: its folder's name, in the folder above it
        tilesModel.set(h.file, { file: h.file, path: h.path, repo: h.repo, dir: p.dir, name: h.kind === "dir" ? `${p.name}/` : p.name, kind: "hint", w: 0, stat: `${Math.round(h.share * 100)}%`, agent: null, openable: h.kind === "file", h });
      }
      return tilesModel;
    }
    // A tile's width: its name and numbers, or more by the lines it changed.
    const tileW = (t) => Math.round(Math.min(260, Math.max(22 + 6.4 * t.name.length + (t.stat ? 6 * t.stat.length + 6 : 0), t.w ? 56 + 14 * Math.sqrt(t.w) : 0)));
    function tileTip(t) {
      if (t.kind === "read") return `${t.path} — read, not changed`;
      if (t.kind === "hint") return `${t.path} — not touched; changes with ${t.h.with ?? "these files"} ${Math.round(t.h.share * 100)} % of the time`;
      const by = t.f.steps.length ? ` · step ${t.f.steps.map((s) => `#${s.step}`).join(" ")}` : t.agent ? ` · ${laneLabel(laneOf(t.agent) ?? { name: "a sub-agent" })}` : "";
      return `${t.path} — ${(STATUS[t.f.status] ?? STATUS.M)[1]} ${t.stat}${by}`;
    }

    // The map: a box per folder, sized by what lies in it (row-packed, the largest first), a tile per file. Only what the
    // round touched and what it may have missed: a large repo stays as readable as a small one.
    function drawPlan() {
      if (order !== "map" || !data) return;
      const tiles = [...mapModel().values()];
      if (!picked || !mapModel().has(picked)) picked = data.files[0]?.file ?? null;
      const many = new Set(tiles.map((t) => t.repo)).size > 1;
      const groups = new Map();
      for (const t of tiles) {
        const k = `${t.repo ?? ""}\0${t.dir}`;
        if (!groups.has(k)) groups.set(k, { k, repo: t.repo, dir: t.dir, tiles: [], weight: 0 });
        const g = groups.get(k);
        g.tiles.push(t);
        g.weight += 1 + Math.sqrt(t.w);
      }
      const gs = [...groups.values()].sort((a, b) => (a.repo ?? "\uffff").localeCompare(b.repo ?? "\uffff") || b.weight - a.weight || a.dir.localeCompare(b.dir));
      mapOrder = gs.flatMap((g) => g.tiles.map((t) => t.file));
      boxesEl.querySelector(":scope > .dx-empty")?.remove();
      gs.forEach((g, gi) => {
        let box = boxEls.get(g.k);
        if (!box) { box = document.createElement("div"); box.className = "dx-box"; box.innerHTML = `<b class="dx-boxn"><bdi></bdi></b>`; boxEls.set(g.k, box); }
        const label = `${many || !g.repo ? `${g.repo ?? "outside a repo"} · ` : ""}${g.dir.replace(/\/$/, "") || "(root)"}`;
        box.firstChild.firstChild.textContent = label;
        box.firstChild.title = label;
        const widths = g.tiles.map(tileW), rows = Math.max(1, Math.round(Math.sqrt(g.tiles.length) * 0.7));
        const basis = Math.round(Math.min(520, Math.max(150, widths.reduce((s, w) => s + w + 5, 0) / rows + 16)));
        box.style.flex = `${basis} 1 ${basis}px`;
        g.tiles.forEach((t, ti) => {
          let tile = tileEls.get(t.file);
          if (!tile) { tile = document.createElement("button"); tile.type = "button"; tile.dataset.pick = t.file; tileEls.set(t.file, tile); }
          tile.className = `dx-tile dx-is-${t.kind}${t.file === picked ? " on" : ""}${t.f && viewed.has(`${t.file}@${t.f.b}`) ? " seen" : ""}`;
          tile.style.setProperty("--w", `${widths[ti]}px`);
          tile.title = tileTip(t);
          const html = `<span class="dx-tn">${esc(t.name)}</span>${t.stat ? `<small>${esc(t.stat)}</small>` : ""}${t.agent ? `<i class="dx-dot" style="--c:${laneColor(t.agent)}"></i>` : ""}`;
          if (tile.dataset.html !== html) { tile.innerHTML = html; tile.dataset.html = html; }
          at(box, tile, ti + 1);
        });
        at(boxesEl, box, gi);
      });
      for (const [k, b] of boxEls) if (!groups.has(k)) { b.remove(); boxEls.delete(k); }
      for (const [f, t] of tileEls) if (!mapModel().has(f)) { t.remove(); tileEls.delete(f); }
      if (!tiles.length) boxesEl.innerHTML = `<div class="dx-empty">${data.live ? "Nothing touched yet in this round." : "This round touched no file."}</div>`;
      const has = new Set(tiles.map((t) => t.kind));
      legendEl.innerHTML = [["edit", "changed"], ["new", "new"], ["del", "deleted"], ["read", "read only"], ["hint", "usually changes too"]]
        .filter(([k]) => has.has(k)).map(([k, w]) => `<span><i class="dx-sw dx-is-${k}"></i>${w}</span>`).join("");
      const hints = data.hints ?? [];
      notyetEl.innerHTML = hints.length ? `<span class="dx-k">Not touched yet</span>${hints.map((h) => `<span><button type="button" data-pick="${esc(h.file)}" title="${esc(`Changes with ${h.with ?? "these files"} ${Math.round(h.share * 100)} % of the time`)}">${esc(h.path)}${h.kind === "dir" ? "/" : ""}</button> ${Math.round(h.share * 100)} %</span>`).join("")}` : "";
      showPick();
    }

    // The picked file beside the map: a changed one's card, drawn as in the list; else what the map knows of it.
    function showPick() {
      if (order !== "map") return;
      const x = picked ? files.get(picked) : null;
      for (const y of files.values()) y.el.classList.toggle("dx-picked", y === x);
      for (const [f, tile] of tileEls) tile.classList.toggle("on", f === picked);
      for (const tk of lanesEl.querySelectorAll(".dx-tick")) tk.classList.toggle("on", !!picked && stepsById.get(tk.dataset.tick)?.file === picked);
      noteEl.hidden = !!x;
      if (x) { if (x.data) drawCode(x); else fetchFile(x); main.scrollTop = 0; layout(); return; }
      noteEl.innerHTML = noteHtml(picked ? mapModel().get(picked) : null);
      layout();
    }
    function noteHtml(t) {
      if (!t) return `<p>The map shows only what this round touched, by folder: a large repository stays as readable as a small one. <b>Click a tile</b> for its diff; a dashed one usually changes with these files but was not touched.</p>`;
      const open = t.openable && !touch ? `<button type="button" class="dx-open dx-mopen" title="Open in VS Code (o)">Open file</button>` : "";
      const head = (cls, word) => `<div class="dx-mhead"><span class="dx-mtag dx-is-${cls}">${word}</span><span class="dx-path" title="${esc(t.file)}">${t.repo ? `<span class="dx-repo">${esc(t.repo)}</span>` : ""}<span class="dir"><bdi>${esc(t.dir)}</bdi></span><b>${esc(t.name)}</b></span></div>`;
      if (t.kind === "read") {
        const who = t.r.lanes.map((id) => (laneOf(id) ? laneLabel(laneOf(id)) : "A sub-agent")).join(", ");
        return `${head("read", "read only")}<p><b>Read, not changed.</b> ${esc(who)} read it in this round.</p>${open}`;
      }
      const h = t.h;
      return `${head("hint", "usually changes too")}<p><b>Not touched in this round.</b> It changes with <code>${esc(h.with ?? "these files")}</code> ${Math.round(h.share * 100)} % of the time (${h.support} changes in the history).${h.kind === "dir" ? ` A part of the repo: ${esc(h.name)}.` : ""}</p>${open}`;
    }
    function pickFile(file) {
      if (!mapModel().has(file)) return;
      picked = file;
      showPick();
    }
    function stepPick(d) {
      if (!mapOrder.length) return;
      const i = mapOrder.indexOf(picked), next = mapOrder[i < 0 ? 0 : Math.max(0, Math.min(mapOrder.length - 1, i + d))];
      pickFile(next);
      tileEls.get(next)?.scrollIntoView({ block: "nearest" });
    }
    function setView(o) {
      if (!["areas", "story", "tree", "map"].includes(o) || o === order) return;
      if (o !== "map" && o !== "areas") listOrder = o;
      order = o;
      keepPrefs();
      el.classList.toggle("dx-vmap", order === "map");
      el.classList.toggle("dx-vareas", order === "areas");
      if (order === "areas" && !el.hidden) areas.show(); else areas.hide();
      if (order !== "map") noteEl.hidden = true;
      drawHead();
      if (data) { drawFiles(); drawLanes(); drawPlan(); }
    }

    // The lanes: a row per hand — the session, each sub-agent it started —, a tick per step at its place in the round's
    // order (all lanes on one axis), coloured by kind; the hand's state at the end.
    function drawLanes() {
      const ls = data?.lanes ?? [];
      stepsById = new Map(ls.flatMap((l) => l.steps.map((s) => [s.id, s])));
      if (!ls.some((l) => l.steps.length || l.earlier)) { lanesEl.innerHTML = ""; laneEls.clear(); return; }
      const n = Math.max(1, ...ls.flatMap((l) => l.steps.map((s) => s.i + 1)));
      ls.forEach((l, li) => {
        let row = laneEls.get(l.id);
        if (!row) {
          row = document.createElement("div");
          row.className = "dx-lane";
          row.innerHTML = `<span class="dx-lname"><i></i><span></span><em></em></span><div class="dx-track"></div><span class="dx-lstate"></span>`;
          row.ticks = new Map();
          laneEls.set(l.id, row);
        }
        const label = laneLabel(l), name = row.firstChild;
        row.style.setProperty("--c", laneColor(l.id));
        name.children[1].textContent = label;
        name.title = l.type && l.id !== "main" ? `${label} (${l.type})` : label;
        name.children[2].textContent = l.earlier ? `+${l.earlier} before` : "";
        const state = row.lastChild;
        state.className = `dx-lstate dx-is-${l.state}`;
        state.textContent = STATE_WORD[l.state] ?? l.state;
        const track = row.children[1];
        track.style.setProperty("--n", n);
        const now = new Set();
        for (const s of l.steps) {
          let tick = row.ticks.get(s.id);
          if (!tick) { tick = document.createElement("button"); tick.type = "button"; tick.dataset.tick = s.id; row.ticks.set(s.id, tick); track.append(tick); }
          now.add(s.id);
          tick.className = `dx-tick dx-is-${s.kind}${s.error ? " dx-is-err" : ""}${order === "map" && picked && s.file === picked ? " on" : ""}`;
          tick.style.setProperty("--i", s.i);
          if (s.kind === "agent") tick.style.setProperty("--c", laneColor(s.id));
          tick.title = `${KIND_WORD[s.kind] ?? "Used"} ${s.label}${s.step ? ` · step #${s.step}` : ""}${s.error ? " · failed" : ""}`;
        }
        for (const [id, tick] of row.ticks) if (!now.has(id)) { tick.remove(); row.ticks.delete(id); }
        at(lanesEl, row, li);
      });
      for (const [id, row] of laneEls) if (!ls.some((l) => l.id === id)) { row.remove(); laneEls.delete(id); }
    }
    // A tick: its file — picked on the map, its card in the list — and in Story its step in the chat, as a step's number
    // goes there; a step with no file on the map or in the list goes to the chat in every view.
    function tickTo(id) {
      const s = stepsById.get(id);
      if (!s) return;
      if (order === "map" && s.file && mapModel().has(s.file)) { pickFile(s.file); tileEls.get(s.file)?.scrollIntoView({ block: "nearest" }); return; }
      const x = s.file ? files.get(s.file) : null;
      if (x && order !== "map") { if (x.folded) setFold(x.meta.file, false); x.el.scrollIntoView({ block: "start" }); }
      if (order === "story" || !x) { if (!docked) close(); jump(s.jump); }
    }

    // ── what the owner does ──
    el.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest(".dx-x")) { close(); return; }
      const j = t.closest("[data-jump]");
      if (j) { if (!docked) close(); jump(j.dataset.jump); return; } // docked, the chat beside it goes there
      const m = t.closest("[data-mode]");
      if (m) { mode = m.dataset.mode; keepPrefs(); drawHead(); redrawCode(); return; }
      const tog = t.closest("[data-tog]");
      if (tog?.dataset.tog === "ws") { ws = !ws; keepPrefs(); drawHead(); redrawCode(); return; }
      const ov = t.closest("[data-order]");
      if (ov) { setView(ov.dataset.order); return; }
      const tile = t.closest("[data-pick]");
      if (tile) { pickFile(tile.dataset.pick); if (tile.closest(".dx-notyet")) tileEls.get(tile.dataset.pick)?.scrollIntoView({ block: "nearest" }); return; }
      const tick = t.closest(".dx-tick");
      if (tick) { tickTo(tick.dataset.tick); return; }
      if (t.closest(".dx-mopen")) { openFile(null); return; }
      const nf = t.closest(".dx-nf");
      if (nf) { const x = files.get(nf.dataset.file); if (x) { if (x.folded) setFold(x.meta.file, false); x.el.scrollIntoView({ block: "start" }); } return; }
      const card = t.closest(".dx-file"), x = card && files.get(card.dataset.file);
      if (!x) return;
      if (order !== "map" && (t.closest(".dx-fold") || (t.closest(".dx-fh") && !t.closest("button, label, input")))) { setFold(x.meta.file, !x.folded); return; }
      if (t.closest(".dx-open")) { openFile(x); return; }
      const gap = t.closest(".dx-gap");
      if (gap) { x.expanded.add(Number(gap.dataset.gap)); drawCode(x); layout(); return; }
    });
    el.addEventListener("change", (e) => { const card = e.target.closest(".dx-viewed") && e.target.closest(".dx-file"); if (card) { e.target.checked = !e.target.checked; toggleViewed(files.get(card.dataset.file)); } });
    // A moved line says where it went or came from on hover; a click goes there.
    el.addEventListener("mouseover", (e) => {
      const m = e.target.closest(".m");
      if (m && !m.title) m.title = m.dataset.to ? `Moved to line ${m.dataset.to}` : `Moved here from line ${m.dataset.from}`;
    });
    document.addEventListener("keydown", (e) => {
      if (el.hidden || e.ctrlKey || e.metaKey || e.altKey) return;
      if (!ours(document.activeElement) && !el.contains(document.activeElement)) return;
      if (e.target.closest?.("input:not([type=checkbox]), textarea, [contenteditable]")) return;
      if (order === "areas" && areas.key(e)) { e.preventDefault(); e.stopPropagation(); return; }
      if (order === "areas" && !["[", "]", "a", "m"].includes(e.key)) return; // the file keys are the lists'
      const k = e.key, hit = {
        j: () => toHunk(1), k: () => toHunk(-1), n: () => toFile(1), p: () => toFile(-1), "[": () => step(-1), "]": () => step(1),
        v: () => toggleViewed(current()), o: () => openFile(current()), a: () => $(".dx-all").click(), m: () => setView(order === "areas" ? listOrder : "areas"),
        s: () => { mode = split() ? "unified" : "split"; keepPrefs(); drawHead(); redrawCode(); },
        w: () => { ws = !ws; keepPrefs(); drawHead(); redrawCode(); },
      }[k];
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      hit();
    });

    // ── what comes from the host ──
    function onMessage(m) {
      const d = m.data;
      if (!d || d.key !== key) return;
      if (m.type === "sessionMap" || m.type === "roundReview" || m.type === "reviewOk") { areas.onMessage(m); return; }
      if (m.type === "round") {
        // A round began or ended (or its numbers came): the list again; one that began while the owner watches the last
        // follows it.
        if (!el.hidden) ask("rounds");
        return;
      }
      if (m.type === "rounds") {
        if (m.req !== want.rounds) return;
        if (d.error) { cards.innerHTML = `<div class="dx-empty err">${esc(d.error)}</div>`; return; }
        const before = rounds;
        rounds = d.rounds;
        const last = rounds.at(-1);
        const followed = from == null || (before.length && to === before.at(-1).n && from === to && last && last.n !== to);
        if (!rounds.length) { from = to = null; data = null; drawBars(); drawHead(); cards.innerHTML = `<div class="dx-empty">No round kept yet. Each prompt from now on starts one: everything it changes shows here.</div>`; nav.innerHTML = ""; return; }
        if (followed) { const r = running() ?? last; anchor = r.n; pick(r.n); }
        else { drawBars(); if (data?.live || running()) load(); }
        return;
      }
      if (m.type === "roundFiles") {
        if (m.req !== want.roundFiles) return;
        if (d.error) { cards.innerHTML = `<div class="dx-empty err">${esc(d.error)}</div>`; return; }
        if (d.from !== from || d.to !== to) return;
        const same = data && data.from === d.from && data.to === d.to;
        el.dataset.live = same ? "1" : "";
        if (!same) picked = null; // another range: its own first file
        data = d;
        tilesModel = null;
        areas.setRange(d.from, d.to, d.live, { start: rounds.find((r) => r.n === d.from)?.promptId ?? null, end: rounds.find((r) => r.n === d.to + 1)?.promptId ?? null });
        drawHead();
        drawFiles();
        drawLanes();
        drawPlan();
        if (d.live) drawBars();
        el.dataset.live = "";
        return;
      }
      if (m.type === "roundFile") {
        const x = d.file ? files.get(d.file) : [...files.values()].find((y) => m.req === want[`f:${y.meta.file}`]);
        if (!x || m.req !== want[`f:${x.meta.file}`]) return;
        x.asked = false;
        x.data = d.error ? { error: d.error } : d;
        x.model = null;
        if (shows(x)) { drawCode(x); layout(); }
        for (const done of codeWait.get(x.meta.file) ?? []) done();
        codeWait.delete(x.meta.file);
      }
    }
    // A step of the running round ended — the session's own, or a sub-agent's (its Agent call's item carries its calls) —,
    // or a question for the owner came or went (the lanes' "waits for you"): what it changed comes in a moment (a burst of
    // edits is read once).
    function onItem(item) {
      if (!el.hidden) areas.onItem(item);
      if (el.hidden || !data?.live) return;
      const last = item.agent?.calls?.at(-1);
      const ended = item.kind === "ask" || (item.kind === "tool" && (item.state !== "running" || (last && last.state !== "running")));
      if (!ended) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(load, 1200);
    }
    function setKey(k) {
      if (k === key) return;
      key = k;
      areas.setKey(k);
      codeWait.clear();
      rounds = []; from = to = anchor = data = tilesModel = picked = null; files.clear(); viewed.clear(); tileEls.clear(); boxEls.clear(); laneEls.clear(); mapOrder = [];
      nav.innerHTML = ""; cards.innerHTML = ""; marksEl.innerHTML = ""; boxesEl.innerHTML = ""; lanesEl.innerHTML = ""; legendEl.innerHTML = ""; notyetEl.innerHTML = ""; noteEl.hidden = true;
      close();
    }

    // Esc is the viewer's over the log, docked only from inside it (from the composer it still stops a turn).
    const takesEscape = () => !el.hidden && (!docked || el.contains(document.activeElement));
    // Esc over the map's overlay closes the overlay, not the viewer.
    const closeTop = () => { if (order === "areas" && areas.closeOverlay()) return; close(); };
    return { open, close: closeTop, toggle: () => (el.hidden ? open() : close()), isOpen: () => !el.hidden, takesEscape, onMessage, onItem, setKey };
  }

  globalThis.KeplerDiff = { mount, diffLines, diffWords, blocksOf, colour, paint, contextOf };
})();
