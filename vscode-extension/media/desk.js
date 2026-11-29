// media/desk.js — the orbit as a desk ("like a huge desktop"): on the ultrawide every panel is a window of its own, on
// a desktop screen the chats, the stations and the widgets taken out of the column. A window moves by its head (a press
// that travels 5 px; a press alone is still its click), is sized at its edges and corners, comes to the front with any
// press in it, and snaps to the stage's edges, to the orbit's middle (`area`) and to its neighbours' (Alt held: free).
// Maximized it fills the middle, and keeps the place it had to go back to; moved or sized, it is a window again.
// orbit.js says which windows there are and where each stands at first (its home), and keeps the layout (Kepler's
// data/orbit-host.json): every window's place and size, and which lies on top. A window keeps the place it was given;
// a stage too small for it shows it moved in, its place unchanged. Off (outside the desk), or hidden, every window has
// its own styles back.
(() => {
  const GAP = 10; // between windows, and from the stage's edges, when one snaps
  const SNAP = 8; // how near an edge pulls
  const TRAVEL = 5; // a press that moves less is a click
  const EDGES = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  // Kept in whole pixels (a size left open stays null).
  const whole = (r) => ({ ...r, x: Math.round(r.x), y: Math.round(r.y), w: r.w == null ? null : Math.round(r.w), h: r.h == null ? null : Math.round(r.h) });

  // changed: the layout moved (a window placed, sized, brought to the front) — orbit.js keeps it. area(): the orbit's
  // middle on the stage, { x, y, w, h } — what a maximized window fills.
  window.KeplerDesk = function desk({ stage, changed, area }) {
    // id → { el, handle, min: [w, h], axis, layer, home, placed, shown }
    //   handle: where a press moves it (a selector in it; null: anywhere in it); axis "x": a band the stage's height,
    //   moved and sized sideways only; layer: a fixed z-index (not brought to the front); home: its first place
    //   { x, y, w, h } (w or h null: its own size); placed(rect): told where it shows now (null: the desk is off).
    const items = new Map();
    let rects = {}; // id → { x, y, w, h, z, max? }: its place as kept; max: maximized, the place it had before
    let on = false, topZ = 0, swallowUntil = 0, gesture = null;

    const W = () => stage.clientWidth, H = () => stage.clientHeight;
    // Where it shows now, on the stage (its own size where the kept one leaves it open).
    function live(id) {
      const it = items.get(id);
      if (!it?.shown || !it.el.isConnected) return null;
      const s = stage.getBoundingClientRect(), b = it.el.getBoundingClientRect();
      if (!b.width && !b.height) return null;
      return { x: b.left - s.left, y: b.top - s.top, w: b.width, h: b.height };
    }

    // The orbit's middle, less the gap a snapped window keeps.
    function middle() {
      const a = area?.() ?? { x: 0, y: 0, w: W(), h: H() };
      return { x: a.x + GAP, y: a.y + GAP, w: Math.max(0, a.w - 2 * GAP), h: Math.max(0, a.h - 2 * GAP) };
    }
    function apply(id) {
      const it = items.get(id), r = rects[id], s = it.el.style;
      if (r.max) Object.assign(r, whole(middle())); // the middle as it is now: the stage or the column may have changed
      it.el.classList.toggle("dw-max", !!r.max);
      if (it.axis === "x") {
        const w = Math.min(Math.max(r.w, it.min[0]), W()), x = clamp(r.x, 0, W() - w);
        s.left = `${Math.round(x)}px`;
        s.width = `${Math.round(w)}px`;
        it.placed?.({ x, y: 0, w, h: H() });
        return;
      }
      s.width = r.w == null ? "" : `${Math.round(Math.min(r.w, W()))}px`;
      s.height = r.h == null ? "" : `${Math.round(Math.min(r.h, H()))}px`;
      const w = r.w == null ? it.el.offsetWidth : Math.min(r.w, W()), h = r.h == null ? it.el.offsetHeight : Math.min(r.h, H());
      s.left = `${Math.round(clamp(r.x, 0, W() - w))}px`;
      s.top = `${Math.round(clamp(r.y, 0, H() - h))}px`;
      s.zIndex = String(it.layer ?? 10 + r.z);
      it.placed?.({ x: r.x, y: r.y, w, h });
    }
    function unapply(id) {
      const it = items.get(id), s = it.el.style;
      s.left = s.top = s.width = s.height = s.zIndex = "";
      it.el.classList.remove("dw-max");
      it.placed?.(null);
    }
    // Its place as kept, else its home (taken then: it stays where it first stood, whatever comes after).
    function place(id) {
      const it = items.get(id);
      if (!on || !it?.shown || !it.el.isConnected) return;
      if (!rects[id]) {
        rects[id] = whole({ ...it.home(), z: it.layer != null ? 0 : ++topZ });
        changed();
      }
      apply(id);
    }

    // The lines a window's edge snaps to on one axis, for a window spanning pos … pos + len on the other: the stage's
    // edges, and the edges of the windows beside it — flush with one (aligned) or a gap off it.
    function lines(id, axis, pos, len) {
      const m = middle();
      const out = [GAP, (axis === "x" ? W() : H()) - GAP, ...(axis === "x" ? [m.x, m.x + m.w] : [m.y, m.y + m.h])];
      for (const oid of items.keys()) {
        if (oid === id) continue;
        const r = live(oid);
        if (!r) continue;
        const [a, al, b, bl] = axis === "x" ? [r.x, r.w, r.y, r.h] : [r.y, r.h, r.x, r.w];
        if (b > pos + len + GAP + SNAP || b + bl < pos - GAP - SNAP) continue;
        out.push(a, a + al, a - GAP, a + al + GAP);
      }
      return out;
    }
    // The shift that puts the nearest of its edges on a line, within SNAP; else none.
    function pull(edges, cands) {
      let best = 0, bd = SNAP + 1;
      for (const e of edges) for (const c of cands) { const d = c - e; if (Math.abs(d) < bd) { bd = Math.abs(d); best = d; } }
      return bd <= SNAP ? best : 0;
    }
    function moved(g, dx, dy, snap) {
      const { r0, id, it } = g;
      let x = r0.x + dx, y = it.axis === "x" ? 0 : r0.y + dy;
      if (snap) {
        x += pull([x, x + r0.w], lines(id, "x", y, r0.h));
        if (it.axis !== "x") y += pull([y, y + r0.h], lines(id, "y", x, r0.w));
      }
      return { ...rects[id], x: clamp(x, 0, W() - r0.w), y: clamp(y, 0, H() - r0.h) };
    }
    function sized(g, dx, dy, snap) {
      const { r0, id, it, dir } = g, [mw, mh] = it.min;
      let { x, y, w, h } = r0;
      if (dir.includes("e")) {
        let right = x + w + dx;
        if (snap) right += pull([right], lines(id, "x", y, h));
        w = clamp(right - x, mw, W() - x);
      }
      if (dir.includes("w")) {
        let left = x + dx;
        if (snap) left += pull([left], lines(id, "x", y, h));
        left = clamp(left, 0, x + w - mw);
        w = x + w - left;
        x = left;
      }
      if (dir.includes("s")) {
        let bottom = y + h + dy;
        if (snap) bottom += pull([bottom], lines(id, "y", x, w));
        h = clamp(bottom - y, mh, H() - y);
      }
      if (dir.includes("n")) {
        let top = y + dy;
        if (snap) top += pull([top], lines(id, "y", x, w));
        top = clamp(top, 0, y + h - mh);
        h = y + h - top;
        y = top;
      }
      // An edge not touched keeps the size as kept: a widget sized sideways still grows with what it shows.
      const k = rects[id];
      return { ...k, x, y, w: /[ew]/.test(dir) ? w : k.w, h: it.axis === "x" ? null : /[ns]/.test(dir) ? h : k.h };
    }

    function press(e, id) {
      const it = items.get(id);
      if (!on || e.button !== 0 || gesture || !it.shown) return; // not shown: a widget back in its column
      front(id);
      const edge = e.target.closest?.(".dw-rs");
      const dir = edge?.parentElement === it.el ? edge.dataset.dir : null;
      if (!dir) {
        if (it.handle && !e.target.closest?.(it.handle)) return;
        if (e.target.closest?.("input, textarea, select, [contenteditable='true'], .dw-rs")) return;
      } else e.preventDefault();
      const r0 = live(id);
      if (!r0) return;
      gesture = { id, it, dir, pid: e.pointerId, x0: e.clientX, y0: e.clientY, r0, moved: false };
      if (dir) begin();
      window.addEventListener("pointermove", track);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    }
    function begin() {
      const g = gesture;
      g.moved = true;
      // A maximized window moved or sized is a window again; moved by its head it takes back its old size, under the
      // pointer where it was in the head.
      const r = rects[g.id];
      if (r?.max) {
        const back = r.max;
        delete r.max;
        g.it.el.classList.remove("dw-max");
        if (!g.dir && back.w != null) {
          const share = (g.x0 - stage.getBoundingClientRect().left - g.r0.x) / Math.max(1, g.r0.w);
          g.r0 = { ...g.r0, w: back.w, h: back.h ?? g.r0.h, x: g.r0.x + share * (g.r0.w - back.w) };
          Object.assign(r, whole({ ...r, w: back.w, h: back.h }));
        }
      }
      try { g.it.el.setPointerCapture(g.pid); } catch { /* the pointer is gone already */ }
      g.it.el.classList.add(g.dir ? "dw-sizing" : "dw-moving");
      document.documentElement.classList.add("dw-busy"); // no text selected on the way, the cursor kept
    }
    function track(e) {
      const g = gesture;
      if (!g || e.pointerId !== g.pid) return;
      const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
      if (!g.moved) {
        if (Math.hypot(dx, dy) < TRAVEL) return;
        begin();
      }
      rects[g.id] = whole(g.dir ? sized(g, dx, dy, !e.altKey) : moved(g, dx, dy, !e.altKey));
      apply(g.id);
    }
    function end(e) {
      const g = gesture;
      if (!g || e.pointerId !== g.pid) return;
      gesture = null;
      window.removeEventListener("pointermove", track);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      if (!g.moved) return;
      g.it.el.classList.remove("dw-moving", "dw-sizing");
      document.documentElement.classList.remove("dw-busy");
      swallowUntil = Date.now() + 300; // the click that ends a move or a sizing opens nothing
      changed();
    }
    window.addEventListener("click", (e) => { if (Date.now() < swallowUntil) { swallowUntil = 0; e.stopPropagation(); e.preventDefault(); } }, true);

    // Maximized: it fills the orbit's middle, on top; again: back where it stood before.
    function maximize(id) {
      const it = items.get(id), r = rects[id];
      if (!on || !it?.shown || !r || !it.max) return;
      if (r.max) { const back = r.max; delete r.max; Object.assign(r, back); }
      else r.max = { x: r.x, y: r.y, w: r.w, h: r.h };
      apply(id);
      front(id);
      changed();
    }
    // On top of the others; the order is kept with the layout.
    function front(id) {
      const it = items.get(id), r = rects[id];
      if (!on || !r || it.layer != null || r.z === topZ) return;
      if (topZ > 500) { // numbered afresh, in the same order
        const order = Object.entries(rects).filter(([k, v]) => items.get(k)?.layer == null && v.z).sort((a, b) => a[1].z - b[1].z);
        order.forEach(([, v], i) => { v.z = i + 1; });
        topZ = order.length;
        for (const k of items.keys()) if (items.get(k).shown && rects[k]) apply(k);
      }
      r.z = ++topZ;
      it.el.style.zIndex = String(10 + r.z);
      changed();
    }

    return {
      // A window: el, how it is moved and sized, its first place. Its edges are added now (a canvas has none: its
      // parent is the window).
      // max: whether it can be maximized (a widget cannot).
      add(id, el, { handle = null, min = [160, 80], axis = null, layer = null, resize = true, max = true, home, placed = null }) {
        items.set(id, { el, handle, min, axis, layer, home, placed, shown: false, max: max && resize && axis !== "x" && layer == null });
        el.classList.add("dw");
        if (resize) for (const d of axis === "x" ? ["e", "w"] : EDGES) {
          const h = document.createElement("i");
          h.className = `dw-rs dw-${d}`; // prefixed: the chat's own .e (a timeline entry) drew its line on a bare one
          h.dataset.dir = d;
          h.setAttribute("aria-hidden", "true");
          el.append(h);
        }
        el.addEventListener("pointerdown", (e) => press(e, id));
        // A double click on its head maximizes it, or puts it back (not the band's nor a fixed layer's).
        if (items.get(id).max) el.addEventListener("dblclick", (e) => {
          if (!on || !items.get(id).shown || (handle && !e.target.closest?.(handle)) || e.target.closest?.("button, input, textarea, select, a, [contenteditable='true']")) return;
          maximize(id);
        });
      },
      has: (id) => items.has(id),
      // Shown or not (the chat docked, the station open, the widget with something to say). Hidden, it has its own
      // styles back (a widget returns to its column so).
      show(id, yes) {
        const it = items.get(id);
        if (!it || it.shown === yes) { if (yes) place(id); return; }
        it.shown = yes;
        it.el.classList.toggle("dw-on", yes);
        if (yes) place(id);
        else if (on) unapply(id);
      },
      maximize,
      maximized: (id) => !!rects[id]?.max,
      front,
      enable(yes) {
        if (on === yes) return;
        on = yes;
        for (const id of items.keys()) {
          if (!yes) unapply(id);
          else place(id);
        }
      },
      // The layout kept (Kepler's file, this page's state): placed as it says; null: every window at home.
      load(saved) {
        rects = saved && typeof saved === "object" ? structuredClone(saved) : {};
        topZ = Math.max(0, ...Object.values(rects).map((r) => r.z || 0));
        if (on) for (const id of items.keys()) if (items.get(id).shown) place(id);
      },
      // Every window back home (Reset layout).
      reset() {
        rects = {};
        topZ = 0;
        if (on) for (const id of items.keys()) if (items.get(id).shown) place(id);
        changed();
      },
      // A window wider (or narrower) by dw, its left edge kept unless the stage's right edge pushes it left (a chat that
      // docks its round's diff beside it); narrower again, it goes back to where it stood before that push.
      grow(id, dw) {
        const it = items.get(id), r = rects[id];
        if (!on || !it?.shown || !r) return;
        const w = clamp(Math.round((r.w ?? it.el.offsetWidth) + dw), it.min[0], W());
        r.w = w;
        if (dw > 0) it.pushedFrom = r.x;
        else if (it.pushedFrom != null) { r.x = it.pushedFrom; it.pushedFrom = null; }
        if (r.x + w > W()) r.x = Math.max(0, W() - w);
        apply(id);
        changed();
      },
      // The stage changed its size: every window shown as near its place as the stage lets it.
      fit() { if (on) for (const id of items.keys()) if (items.get(id).shown) place(id); },
      rect: live,
      rects: () => structuredClone(rects),
      get on() { return on; },
    };
  };
})();
