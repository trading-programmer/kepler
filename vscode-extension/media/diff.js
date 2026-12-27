// media/diff.js — two texts compared and drawn (the chat's Changes, media/changes.js): patience anchors with Myers between
// them, words inside a changed line, whitespace-only lines quiet, blocks that moved shown as moved, a light syntax
// colouring. compare(before, after, path) → what draw(box, it, { two, expanded, rows }) writes into a box.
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
  const CONTEXT = 3;

  function compare(before, after, path) {
    const A = splitLines(before), B = splitLines(after), lang = langOf(path);
    return { A, B, blocks: blocksOf(diffLines(A, B), A, B), ca: colour(A, lang), cb: colour(B, lang) };
  }
  // two: both sides beside each other; expanded: the unchanged runs opened (their numbers, data-gap); rows: how many lines
  // at most, the rest behind one button (data-rest).
  function draw(box, { A, B, blocks, ca, cb }, { two = false, expanded = new Set(), rows = Infinity } = {}) {
    const digits = String(Math.max(A.length, B.length)).length, out = [];
    box.style.setProperty("--nw", `${Math.max(2, digits) + 1}ch`);
    const pairOf = (b, side, i) => (side === "a" ? b?.pa?.get(i) : b?.pb?.get(i));
    const line = (side, i, b) => {
      const p = pairOf(b, side, i), marks = p?.words ? p.words[side] : null;
      return paint(side === "a" ? A[i] : B[i], side === "a" ? ca[i] : cb[i], marks) || " ";
    };
    const cls = (b, side, i) => `${pairOf(b, side, i)?.ws ? " w" : ""}${(side === "a" ? b.movedA : b.movedB)?.has(i) ? " m" : ""}`;
    const same = (i, j) => out.push(two ? `<div class="r2 c"><i class="lo">${i + 1}</i><code>${line("a", i)}</code><i class="ln">${j + 1}</i><code>${line("b", j)}</code></div>`
      : `<div class="r c"><i class="ln">${j + 1}</i><code>${line("b", j)}</code></div>`);
    const pair = (b, i, j) => out.push(`<div class="r2">${i === undefined ? '<i class="lo x"></i><code class="x"></code>' : `<i class="lo d">${i + 1}</i><code class="d${cls(b, "a", i)}">${line("a", i, b)}</code>`}${
      j === undefined ? '<i class="ln x"></i><code class="x"></code>' : `<i class="ln a">${j + 1}</i><code class="a${cls(b, "b", j)}">${line("b", j, b)}</code>`}</div>`);
    blocks.forEach((b, n) => {
      if (!b.eq) {
        if (two) for (const r of b.rows) pair(b, r.i, r.j);
        else {
          for (const i of b.dels) out.push(`<div class="r d${cls(b, "a", i)}"><i class="ln">${i + 1}</i><code>${line("a", i, b)}</code></div>`);
          for (const j of b.adds) out.push(`<div class="r a${cls(b, "b", j)}"><i class="ln">${j + 1}</i><code>${line("b", j, b)}</code></div>`);
        }
        return;
      }
      const len = b.a1 - b.a0, head = n === 0 ? 0 : CONTEXT, tail = n === blocks.length - 1 ? 0 : CONTEXT, whole = expanded.has(n) || len <= head + tail + 2;
      for (let k = 0; k < (whole ? len : head); k++) same(b.a0 + k, b.b0 + k);
      if (whole) return;
      const at = blocks[n + 1] ? contextOf(B, Math.min(b.b1, B.length - 1)) : "";
      out.push(`<button type="button" class="gap" data-gap="${n}"><span>⋯ ${len - head - tail} unchanged line${len - head - tail === 1 ? "" : "s"}</span>${at ? `<em>${esc(at)}</em>` : ""}</button>`);
      for (let k = len - tail; k < len; k++) same(b.a0 + k, b.b0 + k);
    });
    box.innerHTML = out.slice(0, rows).join("") + (out.length > rows ? `<button type="button" class="gap" data-rest>Show the other ${out.length - rows} lines</button>` : "");
  }

  globalThis.KeplerDiff = { compare, draw, diffLines, diffWords, blocksOf, colour, paint, contextOf };
})();
