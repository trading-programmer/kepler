// A chat's pictures large, over everything (session.js): one at a time, the next one a swipe, an arrow or ← → away, and
// each to zoom — wheel, pinch, a click or double tap, + − 0 — and to pan while it is larger than the screen. A click
// beside the picture, Esc, the × or a swipe down on touch closes it.
//
// KeplerViewer({ srcOf, ask }) → { open(picture, all), refresh, close, key, isOpen }: a picture is { path } (a file the
// host reads: ask(path) when srcOf has nothing yet, refresh() once it is here) or { src }, with what is said under it (name).
(() => {
  const MAX_ZOOM = 8, TAP_PX = 8, SWIPE_PX = 56, CLOSE_PX = 110, GLIDE_MS = 220;
  const keyOf = (p) => p.path ?? p.src;

  window.KeplerViewer = ({ srcOf, ask }) => {
    const box = document.createElement("div");
    box.className = "lightbox";
    box.hidden = true;
    box.tabIndex = -1;
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Picture");
    box.innerHTML = `<div class="lb-stage"><div class="lb-track">${'<div class="lb-slide"><img alt="" draggable="false"><span></span></div>'.repeat(3)}</div></div>
      <button type="button" class="lb-b lb-prev" data-step="-1" title="Previous (←)" aria-label="Previous picture"></button>
      <button type="button" class="lb-b lb-next" data-step="1" title="Next (→)" aria-label="Next picture"></button>
      <button type="button" class="lb-b lb-x" title="Close (Esc)" aria-label="Close"></button>
      <div class="lb-foot"><span class="lb-cap"></span><span class="lb-n"></span></div>`;
    document.body.append(box);
    const stage = box.querySelector(".lb-stage"), track = box.querySelector(".lb-track");
    let slides = [...box.querySelectorAll(".lb-slide")]; // the one before, the one shown, the one after
    let list = [], at = 0, zoom = 1, x = 0, y = 0, gliding = 0, lastFocus = null;

    const shown = () => slides[1].querySelector("img");
    const near = (d) => (list.length > 1 ? list[(at + d + list.length) % list.length] : d ? null : list[at]);
    function fill(slide, p) {
      const img = slide.querySelector("img"), src = p ? srcOf(p) : null;
      if (p && src === undefined) ask(p.path);
      if (!src) img.removeAttribute("src"); else if (img.src !== src) img.src = src;
      img.hidden = !src;
      img.alt = p?.name ?? "";
      slide.querySelector("span").textContent = !p || src ? "" : src === null ? "This picture cannot be read" : "Loading…";
    }
    function draw() {
      slides.forEach((s, i) => { s.style.left = `${(i - 1) * 100}%`; fill(s, near(i - 1)); });
      box.querySelector(".lb-cap").textContent = list[at].name ?? "";
      box.querySelector(".lb-n").textContent = list.length > 1 ? `${at + 1} / ${list.length}` : "";
      box.classList.toggle("one", list.length < 2);
    }
    // As large as the screen lets it, a small one at most twice its size.
    function fit(img) {
      const room = getComputedStyle(img.parentElement), w = stage.clientWidth - parseFloat(room.paddingLeft) - parseFloat(room.paddingRight), h = stage.clientHeight - parseFloat(room.paddingTop) - parseFloat(room.paddingBottom);
      if (img.naturalWidth) img.style.width = `${img.naturalWidth * Math.min(2, w / img.naturalWidth, h / img.naturalHeight)}px`;
    }
    for (const s of slides) s.querySelector("img").addEventListener("load", (e) => fit(e.target));
    // The picture where it is: never further than its own edge.
    function put() {
      const img = shown(), roomX = Math.max(0, (img.offsetWidth * zoom - stage.clientWidth) / 2), roomY = Math.max(0, (img.offsetHeight * zoom - stage.clientHeight) / 2);
      x = Math.min(roomX, Math.max(-roomX, x));
      y = Math.min(roomY, Math.max(-roomY, y));
      img.style.transform = zoom === 1 ? "" : `translate(${x}px, ${y}px) scale(${zoom})`;
      box.classList.toggle("zoomed", zoom > 1);
    }
    // To a zoom, the point under (cx, cy) staying where it is.
    function zoomTo(z, cx = stage.clientWidth / 2, cy = stage.clientHeight / 2) {
      const next = Math.min(MAX_ZOOM, Math.max(1, z)), r = stage.getBoundingClientRect(), px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
      x = px - ((px - x) * next) / zoom;
      y = py - ((py - y) * next) / zoom;
      zoom = next;
      put();
    }
    // A click's zoom: the picture's own pixels, at least twice as large as it fits.
    const closer = () => Math.max(2, shown().naturalWidth / (shown().offsetWidth || 1));
    const reset = () => { shown().style.transform = ""; zoom = 1; x = y = 0; box.classList.remove("zoomed"); };
    const slide = (dx, dy = 0, glide = false) => {
      track.style.transition = glide && !matchMedia("(prefers-reduced-motion: reduce)").matches ? `transform ${GLIDE_MS}ms ease-out` : "none";
      track.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : "";
    };
    function step(d) {
      if (list.length < 2 || gliding) return;
      reset();
      slide(-d * stage.clientWidth, 0, true);
      gliding = setTimeout(() => {
        gliding = 0;
        at = (at + d + list.length) % list.length;
        if (d > 0) slides.push(slides.shift()); else slides.unshift(slides.pop());
        slide(0);
        draw();
      }, GLIDE_MS);
    }
    function close() {
      if (box.hidden) return;
      clearTimeout(gliding);
      gliding = 0;
      reset();
      slide(0);
      box.hidden = true;
      list = [];
      for (const s of slides) s.querySelector("img").removeAttribute("src"); // nothing decoded kept
      lastFocus?.focus?.();
    }

    // One finger or the mouse: a pan while zoomed, else a swipe to the next one (or down, to close); two: a pinch.
    const fingers = new Map();
    let from = null, moved = false, pinch = null, tapped = 0;
    const two = () => { const [a, b] = [...fingers.values()]; return { gap: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 }; };
    const start = (e) => { from = { x: e.x, y: e.y, px: x, py: y, t: performance.now() }; };
    stage.addEventListener("pointerdown", (e) => {
      if (gliding || (e.pointerType === "mouse" && e.button)) return;
      stage.setPointerCapture(e.pointerId);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (fingers.size === 1) { moved = false; start({ x: e.clientX, y: e.clientY }); } else if (fingers.size === 2) { moved = true; slide(0); pinch = { ...two(), zoom }; }
    });
    stage.addEventListener("pointermove", (e) => {
      if (!fingers.has(e.pointerId)) return;
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && fingers.size === 2) {
        const p = two();
        x += p.cx - pinch.cx;
        y += p.cy - pinch.cy;
        Object.assign(pinch, { cx: p.cx, cy: p.cy });
        zoomTo((pinch.zoom * p.gap) / pinch.gap, p.cx, p.cy);
        return;
      }
      if (!from) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y;
      if (!moved && Math.hypot(dx, dy) < TAP_PX) return;
      moved = true;
      if (zoom > 1) { x = from.px + dx; y = from.py + dy; put(); return; }
      if (Math.abs(dx) >= Math.abs(dy)) slide(list.length > 1 ? dx : dx / 4); else if (e.pointerType !== "mouse" && dy > 0) slide(0, dy);
    });
    function up(e) {
      if (!fingers.delete(e.pointerId)) return;
      if (pinch) {
        pinch = null;
        const left = [...fingers.values()][0];
        if (left) start(left); else from = null; // the other finger pans on
        return;
      }
      const f = from;
      from = null;
      if (!f || e.type === "pointercancel") { slide(0, 0, true); return; }
      const dx = e.clientX - f.x, dy = e.clientY - f.y, fast = performance.now() - f.t < 250;
      if (moved) {
        if (zoom > 1) return;
        if (Math.abs(dx) >= Math.abs(dy) && list.length > 1 && Math.abs(dx) > (fast ? SWIPE_PX / 2 : SWIPE_PX)) step(dx < 0 ? 1 : -1);
        else if (e.pointerType !== "mouse" && dy > Math.abs(dx) && dy > CLOSE_PX) close();
        else slide(0, 0, true);
        return;
      }
      // A tap: the captured pointer's target is the stage, so the picture under it is asked for by its place.
      const r = shown().getBoundingClientRect(), on = !shown().hidden && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!on) { close(); return; }
      if (e.pointerType !== "mouse" && performance.now() - tapped > 320) { tapped = performance.now(); return; }
      tapped = 0;
      if (zoom > 1) reset(); else zoomTo(closer(), e.clientX, e.clientY);
    }
    stage.addEventListener("pointerup", up);
    stage.addEventListener("pointercancel", up);
    stage.addEventListener("wheel", (e) => { e.preventDefault(); if (!gliding) zoomTo(zoom * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), e.clientX, e.clientY); }, { passive: false });
    box.addEventListener("click", (e) => {
      const b = e.target.closest(".lb-b");
      if (b?.dataset.step) step(Number(b.dataset.step)); else if (b) close();
    });
    window.addEventListener("resize", () => { if (!box.hidden) { for (const s of slides) fit(s.querySelector("img")); put(); } });

    return {
      isOpen: () => !box.hidden,
      open(picture, all) {
        const i = all.findIndex((p) => keyOf(p) === keyOf(picture));
        [list, at] = i < 0 ? [[picture], 0] : [all, i];
        if (box.hidden) lastFocus = document.activeElement;
        box.hidden = false;
        reset();
        slide(0);
        draw();
        box.focus();
      },
      refresh() { if (!box.hidden) draw(); },
      close,
      // A key while it is open → whether it was one of its own.
      key(e) {
        if (box.hidden) return false;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") step(e.key === "ArrowLeft" ? -1 : 1);
        else if (e.key === "+" || e.key === "=") zoomTo(zoom * 1.5);
        else if (e.key === "-") zoomTo(zoom / 1.5);
        else if (e.key === "0") reset();
        else if (e.key === "Escape") close();
        else return false;
        e.preventDefault();
        return true;
      },
    };
  };
})();
