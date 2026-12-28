// media/widgets.js — what somebody wants at hand on their orbit, where they put it: music, news, mail, a plugin's own.
// No boxes, words and light (orbit.html .wd). Each has one of three sizes, fixed (s, m, l: 300 px wide, 104, 228 or 476
// high): none grows with what it shows, what is more than its room scrolls in it. A place is kept as the nearest side of
// the stage and how far off it, so it stays where it was meant on another screen. One layout per desk (orbit.js), kept by
// Kepler in data/orbit-host.json with the windows.
//
// KeplerWidgets({ stage, box, tray, ghost, changed, more }) → the widgets:
//   draw(defs)   [{ id, title, html(size), sizes?, open?, empty?, bare?(size) }] — those there are now; empty: nothing to
//                show, seen only while arranging; open: its title leads there; bare: it shows none.
//   load(layout) id → { x: "l"|"c"|"r", dx, y: "t"|"m"|"b", dy, size }; null: the ones to begin with (first)
//   fit({ taken, column, mid })  the stage as it is now: rectangles where none may stand (the question's card, an open pane),
//                beside an open pane the column's free part, { x, y, w, h }: as many as fit stand there instead, and the middle
//                that is Kepler's: one put there stands beside it
//   arrange(on)  the arranging: frames, sizes, the tray; put(id, { size, x, y, away })  one placed by word (orbit:widget)
(() => {
  const WIDTH = 300, HIGH = { s: 104, m: 228, l: 476 }, NAMES = { s: "small", m: "medium", l: "large" };
  const EDGE = 56, GAP = 44, NEAR = 36, SNAP = 14, TOP = 84, LOW = 84; // from the sides, between two, at the least, how near a line pulls, the line at the top, the horizon
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(Math.max(lo, hi), v));
  const meets = (a, b, by = 0) => a.x < b.x + b.w + by && b.x < a.x + a.w + by && a.y < b.y + b.h + by && b.y < a.y + a.h + by;
  // Where one begins that has never been arranged: what most have open all day; at the edges of an ultrawide there is room
  // for more of it.
  const FIRST = { "plugin:wire:wire": { x: "l", dx: EDGE, y: "b", dy: 226, size: "m" }, music: { x: "r", dx: EDGE, y: "b", dy: 226, size: "m" } };
  const at = (x, dy, size = "m") => ({ x, dx: EDGE, y: "t", dy, size });
  const FIRST_WIDE = { "plugin:wire:wire": at("l", 170), "plugin:mail-calendar:mail": at("l", 450), calendar: at("l", 730), music: at("r", 170), news: at("r", 450), oncall: at("r", 730) };

  // Those over each other at one side ([{ y, h }]) moved apart, each as little as it takes, between lo and hi, `gap` between
  // two → their new y in the same order; null: they do not all fit there.
  function stacked(its, lo, hi, gap) {
    const row = its.map((r, i) => ({ i, y: r.y, h: r.h })).sort((a, b) => a.y + a.h / 2 - (b.y + b.h / 2));
    row.forEach((r, k) => { r.y = Math.max(r.y, k ? row[k - 1].y + row[k - 1].h + gap : lo); });
    for (let k = row.length - 1; k >= 0; k--) row[k].y = Math.min(row[k].y, (k === row.length - 1 ? hi : row[k + 1].y - gap) - row[k].h);
    return row[0].y < lo ? null : row.sort((a, b) => a.i - b.i).map((r) => r.y);
  }

  window.KeplerWidgets = function widgets({ stage, box, tray, ghost, changed, more }) {
    let defs = [], layout = null, arranging = false, taken = [], column = null, mid = null, drag = null;
    const els = new Map(); // id → its element
    const W = () => stage.clientWidth, H = () => stage.clientHeight;
    const first = () => (W() >= 3000 ? FIRST_WIDE : FIRST);
    const placed = () => layout ?? first();
    const own = () => (layout ??= structuredClone(first())); // from the first change on it is the owner's
    const def = (id) => defs.find((d) => d.id === id);
    const sizesOf = (d) => d.sizes ?? ["s", "m", "l"];

    // How far down one may stand: in the middle the line to talk to is there, at the sides only the horizon's ends.
    const low = (x) => (x + WIDTH > W() / 2 - 280 && x < W() / 2 + 280 ? 152 : 24);
    function rect(p) {
      const h = HIGH[p.size], w = WIDTH;
      const x = p.x === "l" ? p.dx : p.x === "r" ? W() - p.dx - w : W() / 2 + p.dx - w / 2;
      const y = p.y === "t" ? p.dy : p.y === "b" ? H() - p.dy - h : H() / 2 + p.dy - h / 2;
      return { x: Math.round(clamp(x, 24, W() - w - 24)), y: Math.round(clamp(y, 64, H() - h - low(x))), w, h };
    }
    // Out of Kepler's middle, to the side it is nearer to: beside it, or into the column at the edge where there is no room for both.
    function out(r) {
      if (!mid || !meets(r, mid)) return r;
      const left = r.x + r.w / 2 < W() / 2, edge = left ? EDGE : W() - EDGE - r.w, near = left ? mid.x - r.w - 24 : mid.x + mid.w + 24;
      const to = { ...r, x: Math.round(Math.abs(edge - near) < r.w + NEAR ? edge : near) };
      return meets(to, mid) ? r : to;
    }
    // Where each stands on this stage: as it was put, but those that would lie on each other here — put there on a larger
    // screen — are moved apart, then made smaller, then left out. What was kept does not change by it.
    let seenAt = new Map(); // id → { x, y, w, h, size }, null: no room for it here
    function settle() {
      seenAt = new Map();
      const smaller = (q) => { const all = ["l", "m", "s"].filter((z) => sizesOf(def(q.id)).includes(z)); return all[all.indexOf(q.size) + 1]; };
      const left = new Set(Object.keys(placed()).filter((id) => def(id) && (arranging || !def(id).empty)).map((id) => ({ id, size: placed()[id].size, ...out(rect(placed()[id])) })).sort((a, b) => a.x - b.x || a.y - b.y));
      for (const r of left) if (mid && !arranging && meets(r, mid)) { left.delete(r); seenAt.set(r.id, null); }
      for (const r of left) {
        const side = [...left].filter((q) => q.x < r.x + r.w && r.x < q.x + q.w);
        while (side.some((q, i) => side.some((o, k) => k > i && meets(q, o)))) {
          const ys = stacked(side, 64, H() - low(r.x), NEAR);
          if (ys) { side.forEach((q, i) => { q.y = ys[i]; }); break; }
          if (arranging) break; // the owner sees them as they were put, and sorts them
          const big = side.filter(smaller).sort((a, b) => b.h - a.h)[0];
          if (big) { big.size = smaller(big); big.h = HIGH[big.size]; } else { const q = side.pop(); left.delete(q); seenAt.set(q.id, null); }
        }
        for (const q of side) { left.delete(q); seenAt.set(q.id, q); }
      }
    }
    // The nearest side holds it: a third of the stage each across, its upper and lower part down.
    function anchor(r) {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      const x = cx < W() * 0.36 ? { x: "l", dx: r.x } : cx > W() * 0.64 ? { x: "r", dx: W() - r.x - r.w } : { x: "c", dx: cx - W() / 2 };
      const y = cy < H() * 0.42 ? { y: "t", dy: r.y } : cy > H() * 0.58 ? { y: "b", dy: H() - r.y - r.h } : { y: "m", dy: cy - H() / 2 };
      return { x: x.x, dx: Math.round(x.dx), y: y.y, dy: Math.round(y.dy) };
    }

    function element(id) {
      let el = els.get(id);
      if (el) return el;
      el = document.createElement("section");
      el.className = "wd";
      el.dataset.w = id;
      el.innerHTML = '<div class="wd-h"></div><div class="wd-in"></div><div class="wd-g"></div>';
      el.addEventListener("pointerdown", (e) => { if (arranging && e.button === 0 && !e.target.closest(".wd-g")) { const p = own()[id]; take(e, id, seenAt.get(id) ?? rect(p)); } });
      el.addEventListener("keydown", (e) => {
        const step = { ArrowLeft: [-10, 0], ArrowRight: [10, 0], ArrowUp: [0, -10], ArrowDown: [0, 10] }[e.key];
        if (!arranging || e.target !== el) return;
        if (e.key === "Delete") { e.preventDefault(); away(id); }
        if (!step) return;
        e.preventDefault();
        const r = rect(own()[id]);
        layout[id] = { ...anchor({ ...r, x: r.x + step[0], y: r.y + step[1] }), size: layout[id].size };
        place();
        changed();
      });
      el.querySelector(".wd-g").addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.size) resize(id, b.dataset.size); else away(id);
      });
      box.append(el);
      els.set(id, el);
      return el;
    }
    const painted = new WeakMap();
    const paint = (el, html) => { if (painted.get(el) !== html) { painted.set(el, html); el.innerHTML = html; } };
    const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

    function draw(list) {
      if (list) { defs = list; toColumn(); }
      settle();
      for (const [id, el] of els) if (!placed()[id] || !def(id)) { el.remove(); els.delete(id); }
      for (const id of Object.keys(placed())) {
        const d = def(id);
        if (!d) continue;
        const el = element(id), size = shownSize(id);
        el.dataset.size = size;
        paint(el.children[0], d.bare?.(size) ? "" : `${d.open ? `<button type="button" class="wd-o" data-open="${esc(id)}">${esc(d.title)}</button>` : `<span class="wd-o">${esc(d.title)}</span>`}${d.note ? `<small>${esc(d.note)}</small>` : ""}`);
        el.children[0].hidden = !!d.bare?.(size);
        el.hidden = !!d.empty && !arranging;
        paint(el.children[1], d.empty ? "<p>Nothing now.</p>" : d.html(size));
        paint(el.children[2], sizesOf(d).map((s) => `<button type="button" data-size="${s}"${s === placed()[id].size ? ' class="on"' : ""}>${NAMES[s]}</button>`).join("") + `<button type="button" class="x" aria-label="Take ${esc(d.title)} off the orbit">×</button>`);
        el.setAttribute("aria-label", d.title);
        el.tabIndex = arranging ? 0 : -1;
      }
      place();
      drawTray();
    }
    // Beside an open pane the column has less room: one that does not fit it there stands in it small.
    function shownSize(id) { return (column && !arranging && inColumn.get(id) ? inColumn.get(id) : seenAt.get(id) ?? placed()[id]).size; }
    let inColumn = new Map();
    function toColumn() {
      inColumn = new Map();
      if (!column || arranging) return;
      // The ones at the left first, as they stand from the top; then the others.
      const order = Object.keys(placed()).filter((id) => def(id) && !def(id).empty).sort((a, b) => { const p = rect(placed()[a]), q = rect(placed()[b]); return p.x - q.x || p.y - q.y; });
      const first = order.filter((id) => id === "music"), rest = order.filter((id) => id !== "music"); // music stays, whatever else there is room for
      let left = column.h;
      const chosen = [];
      for (const id of [...first, ...rest]) {
        const size = [placed()[id].size, "m", "s"].find((s) => sizesOf(def(id)).includes(s) && HIGH[s] <= Math.min(left, HIGH.m));
        if (!size) continue;
        chosen.push({ id, size });
        left -= HIGH[size] + 30;
      }
      let y = column.y + column.h;
      for (const c of chosen) { y -= HIGH[c.size]; inColumn.set(c.id, { size: c.size, x: column.x, y }); y -= 30; }
    }
    function place() {
      for (const [id, el] of els) {
        const c = inColumn.get(id), at = seenAt.get(id);
        if (drag?.id === id) continue;
        const r = c ?? at ?? rect(placed()[id]);
        el.style.transform = `translate(${r.x}px, ${r.y}px)`;
        el.style.width = c ? `${Math.min(WIDTH, column.w)}px` : "";
        el.classList.toggle("under", !arranging && !c && (!!column || !at || taken.some((t) => meets(at, t, 12))));
        const inner = el.children[1];
        el.classList.toggle("cut", inner.scrollHeight > inner.clientHeight + 4);
      }
    }
    function fit(now) {
      const was = JSON.stringify([taken, column, mid]);
      ({ taken = [], column = null, mid = null } = now);
      if (now.force || was !== JSON.stringify([taken, column, mid])) toColumn();
      draw();
    }

    // ── arranging ──
    function drawTray() {
      tray.hidden = !arranging;
      if (!arranging) return;
      paint(tray, defs.map((d) => `<button type="button" data-tray="${esc(d.id)}"${placed()[d.id] ? ' class="in"' : ""} aria-pressed="${!!placed()[d.id]}">${esc(d.title)}</button>`).join("") + '<button type="button" data-tray-more>More…</button>');
    }
    // Where one taken from the tray stands first: free of the others, at a side.
    function room(size) {
      const others = Object.entries(placed()).filter(([id]) => def(id)).map(([, p]) => rect(p)), h = HIGH[size];
      for (const x of [EDGE, W() - EDGE - WIDTH, W() / 2 - WIDTH / 2, EDGE + WIDTH + 60, W() - EDGE - 2 * WIDTH - 60]) {
        for (let y = TOP + 40; y <= H() - LOW - h; y += 20) { const r = { x, y, w: WIDTH, h }; if (!others.some((o) => meets(r, o, NEAR))) return r; }
      }
      return { x: W() / 2 - WIDTH / 2, y: H() / 2 - h / 2, w: WIDTH, h };
    }
    function add(id, r = null) {
      const d = def(id), size = sizesOf(d).includes("m") ? "m" : sizesOf(d)[0];
      own()[id] = { ...anchor(r ?? room(size)), size };
      draw();
      changed();
    }
    // One that now stands on others at its side: they make room, as far as the side has it.
    function apart(id) {
      const r = rect(own()[id]), beside = Object.keys(placed()).filter((o) => def(o) && !(o !== id && def(o).empty)).map((o) => ({ id: o, ...rect(placed()[o]) })).filter((q) => q.x < r.x + r.w && r.x < q.x + q.w);
      if (!beside.some((q) => q.id !== id && meets(q, r))) return;
      const ys = stacked(beside, 64, H() - low(r.x), NEAR);
      if (ys) beside.forEach((q, i) => { layout[q.id] = { ...anchor({ ...q, y: ys[i] }), size: layout[q.id].size }; });
    }
    function away(id) { delete own()[id]; draw(); changed(); }
    function resize(id, size) {
      if (own()[id].size === size) return;
      layout[id] = { ...layout[id], size };
      layout[id] = { ...anchor(rect(layout[id])), size };
      apart(id);
      draw();
      changed();
    }
    // The lines it pulls to: the sides, the middle, the others' edges and a gap off them.
    function snap(r, id) {
      const xs = [[EDGE, 0], [W() - EDGE, r.w], [W() / 2, r.w / 2]], ys = [[TOP + 40, 0], [H() - LOW, r.h], [H() / 2, r.h / 2]];
      for (const [o, p] of Object.entries(placed())) {
        if (o === id || !def(o)) continue;
        const q = rect(p);
        xs.push([q.x, 0], [q.x + q.w, r.w]);
        ys.push([q.y, 0], [q.y + q.h, r.h], [q.y + q.h + GAP, 0], [q.y - GAP, r.h]);
      }
      const pull = (at, lines) => { let best = at, d = SNAP; for (const [line, off] of lines) { const k = Math.abs(at + off - line); if (k < d) { d = k; best = line - off; } } return best; };
      return { ...r, x: clamp(pull(r.x, xs), 24, W() - r.w - 24), y: clamp(pull(r.y, ys), 64, H() - r.h - low(r.x)) };
    }
    function take(e, id, r) {
      e.preventDefault();
      const el = element(id), s = stage.getBoundingClientRect();
      drag = { id, el, pid: e.pointerId, dx: e.clientX - s.left - r.x, dy: e.clientY - s.top - r.y, r, moved: false };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", drop);
      window.addEventListener("pointercancel", drop);
    }
    function move(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      const s = stage.getBoundingClientRect(), at = { ...drag.r, x: e.clientX - s.left - drag.dx, y: e.clientY - s.top - drag.dy };
      if (!drag.moved) {
        if (Math.hypot(at.x - drag.r.x, at.y - drag.r.y) < 5) return;
        drag.moved = true;
        drag.el.classList.add("drag");
        document.documentElement.classList.add("dw-busy");
      }
      drag.to = out(snap(at, drag.id));
      drag.el.style.transform = `translate(${at.x}px, ${at.y}px)`;
      ghost.hidden = false;
      Object.assign(ghost.style, { transform: `translate(${drag.to.x - 24}px, ${drag.to.y - 17}px)`, width: `${drag.to.w + 48}px`, height: `${drag.to.h + 34}px` });
    }
    function drop(e) {
      if (!drag || e.pointerId !== drag.pid) return;
      const d = drag;
      drag = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", drop);
      window.removeEventListener("pointercancel", drop);
      ghost.hidden = true;
      d.el.classList.remove("drag");
      document.documentElement.classList.remove("dw-busy");
      if (d.moved && e.type === "pointerup") { layout[d.id] = { ...anchor(d.to), size: layout[d.id].size }; apart(d.id); changed(); }
      draw();
    }
    // A chip of the tray: pressed it goes onto the orbit or off it; pulled out, it comes along.
    tray.addEventListener("pointerdown", (e) => {
      const id = e.target.closest("[data-tray]")?.dataset.tray;
      if (!id || e.button !== 0 || placed()[id]) return;
      const x0 = e.clientX, y0 = e.clientY, pid = e.pointerId;
      const pull = (m) => {
        if (m.pointerId !== pid || Math.hypot(m.clientX - x0, m.clientY - y0) < 8) return;
        end();
        const s = stage.getBoundingClientRect(), d = def(id), size = sizesOf(d).includes("m") ? "m" : sizesOf(d)[0];
        const r = { x: m.clientX - s.left - WIDTH / 2, y: m.clientY - s.top - 30, w: WIDTH, h: HIGH[size] };
        add(id, r);
        pulled = Date.now();
        take(m, id, r);
      };
      const end = () => { window.removeEventListener("pointermove", pull); window.removeEventListener("pointerup", end); window.removeEventListener("pointercancel", end); };
      window.addEventListener("pointermove", pull);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
    let pulled = 0;
    tray.addEventListener("click", (e) => {
      if (Date.now() - pulled < 400) return;
      if (e.target.closest("[data-tray-more]")) { more(); return; }
      const id = e.target.closest("[data-tray]")?.dataset.tray;
      if (id) { if (placed()[id]) away(id); else add(id); }
    });

    return {
      draw, fit,
      load(l) { layout = l ? structuredClone(l) : null; toColumn(); draw(); },
      layout: () => (layout ? structuredClone(layout) : null),
      reset() { layout = null; toColumn(); draw(); changed(); },
      arrange(on) { arranging = on; toColumn(); draw(); },
      get arranging() { return arranging; },
      has: (id) => !!placed()[id],
      rects: () => (arranging ? [] : [...seenAt.values()].filter(Boolean)),
      // By word: put(id, { size: "s"|"m"|"l", x: "l"|"c"|"r", y: "t"|"m"|"b", away: true }) — what is not said stays.
      put(id, { size = null, x = null, y = null, away: off = false } = {}) {
        const d = def(id);
        if (!d) throw new Error(`no widget "${id}" here`);
        if (off) { if (placed()[id]) away(id); return null; }
        if (!placed()[id]) add(id);
        const p = own()[id];
        let beside = false; // asked into the middle, which is Kepler's
        if (size && sizesOf(d).includes(size)) p.size = size;
        if (x || y) {
          const now = rect(p), h = HIGH[p.size], to = { ...now, h };
          if (x) to.x = x === "l" ? EDGE : x === "r" ? W() - EDGE - WIDTH : W() / 2 - WIDTH / 2;
          if (y) to.y = y === "t" ? TOP + 40 : y === "b" ? H() - LOW - h : H() / 2 - h / 2;
          // Not onto another: along the side to the next free place.
          const others = Object.entries(placed()).filter(([o]) => o !== id && def(o)).map(([, q]) => rect(q)), dir = y === "b" ? -20 : 20;
          for (let i = 0, at = to.y; i < 60 && at > 60 && at < H() - h - 20; i++, at += dir) if (!others.some((o) => meets({ ...to, y: at }, o, NEAR))) { to.y = at; break; }
          const there = out(to);
          beside = x === "c" && there.x !== to.x;
          layout[id] = { ...anchor(there), size: p.size };
        }
        apart(id);
        toColumn();
        draw();
        changed();
        return { size: NAMES[p.size], asked: !size || p.size === size, beside, empty: !!d.empty, room: !!seenAt.get(id) || !!d.empty };
      },
      ids: () => defs.map((d) => ({ id: d.id, title: d.title, placed: !!placed()[d.id], size: placed()[d.id]?.size ?? null })),
    };
  };
  window.KeplerWidgets.stacked = stacked;
})();
