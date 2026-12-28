// media/everything.js — the way to every place there is, over the orbit: a field ("Where to? Type, or say it") and under it
// all of them in four groups. Typed in it: sessions, places, what can be done; Enter goes to the first. What is none of
// them is looked up, or asked of the assistant.
//
// KeplerEverything({ el, places, sessions, ask, lookUp, talk, name, changed }) → { open(search?), close(), draw(), shown }
//   places(): [{ group: "people"|"work"|"know"|"around", title, note?, hot?, words?, does?, bar?, go() }]; hot: something waits there; bar: found by its name, not listed;
//   sky: { line, items: [{ id, name, icon, lit }], open(id) } — a horizon under the lists instead of a row;
//   words: what else it may be called. sessions(): [{ title, note, tone, when, words, go() }], the open ones first.
//   ask(text), lookUp(text): what no place is; talk(): said to the assistant instead; changed(shown): the orbit makes room (Kepler stands above the field).
(() => {
  const GROUPS = [["people", "People"], ["work", "Work"], ["know", "Know"], ["around", "Around"]];
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const plain = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  // How well it answers what was typed: its name begins so, a word of it does, it holds it, its other words do; 0: not.
  function fits(q, title, words = "") {
    const t = plain(title), w = plain(words);
    if (t.startsWith(q)) return 4;
    if (t.split(/[^\p{L}\p{N}]+/u).some((x) => x.startsWith(q))) return 3;
    if (t.includes(q)) return 2;
    return q.split(/\s+/).every((x) => `${t} ${w}`.includes(x)) ? 1 : 0;
  }

  window.KeplerEverything = function everything({ el, places, sessions, ask, lookUp, talk, name, changed }) {
    let shown = false, find = false, at = 0, rows = [], back = null, was = "";
    el.innerHTML = '<div class="al"><input class="al-f" type="text" placeholder="Where to? Type, or say it" aria-label="Where to?" autocomplete="off" spellcheck="false"><button type="button" class="al-m" title="Say it" aria-label="Say it"><svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M8 1.5a2.5 2.5 0 0 0-2.5 2.5v4a2.5 2.5 0 0 0 5 0V4A2.5 2.5 0 0 0 8 1.5Z" fill="currentColor"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5" stroke="currentColor" stroke-width="1.3" fill="none" stroke-linecap="round"/></svg></button><div class="al-out"></div></div>';
    const field = el.querySelector(".al-f"), out = el.querySelector(".al-out");
    const item = (r, i, sel = false) => `<button type="button" class="al-i${r.hot ? " hi" : ""}${sel ? " on" : ""}" data-i="${i}"${r.does ? " data-does" : ""}>${r.tone !== undefined ? `<i class="${r.tone}"></i>` : ""}<b>${esc(r.title)}</b>${r.note ? `<span>${esc(r.note)}</span>` : ""}${r.when ? `<em>${esc(r.when)}</em>` : ""}</button>`;
    // A place as a horizon, the light the orbit has its day on: what belongs to it stands along the arc, the lit ones in the
    // middle with their names, as many as the page is wide for.
    const STEP = 92, TOP = 120;
    function sky(r, i) {
      const W = el.clientWidth, fits = Math.max(1, Math.floor((W - 240) / STEP)), lit = r.sky.items.filter((x) => x.lit).slice(0, fits), rest = r.sky.items.filter((x) => !x.lit).slice(0, fits - lit.length), half = Math.floor(rest.length / 2);
      const row = [...rest.slice(0, half), ...lit, ...rest.slice(half)], y = (x) => TOP + 92 * ((x - W / 2) / (W / 2 + 60)) ** 2, x0 = W / 2 - ((row.length - 1) * STEP) / 2;
      let arc = "";
      for (let x = -60; x <= W + 60; x += 8) arc += `${arc ? "L" : "M"}${x} ${y(x).toFixed(1)}`;
      const line = (w, more) => `<path d="${arc}" fill="none" stroke="url(#alH)" stroke-width="${w}"${more}/>`;
      return `<section class="al-s"><svg width="${W}" height="232" aria-hidden="true"><defs><linearGradient id="alH"><stop stop-color="rgb(var(--light))" stop-opacity="0"/><stop offset=".5" stop-color="rgb(var(--pale))"/><stop offset="1" stop-color="rgb(var(--light))" stop-opacity="0"/></linearGradient><filter id="alB" x="-5%" y="-300%" width="110%" height="700%"><feGaussianBlur stdDeviation="15"/></filter></defs>${line(26, ' opacity=".5" filter="url(#alB)"')}${line(2.2, "")}</svg>
        ${item({ ...r, note: "" }, i)}<p>${esc(r.sky.line)}${r.note ? `, <em>${esc(r.note)}</em>` : ""}</p>
        ${row.map((x, k) => { const at = x0 + k * STEP; return `<button type="button" class="al-p${x.lit ? " lit" : ""}" data-pi="${i}" data-pid="${esc(x.id)}" style="left:${at.toFixed(1)}px;top:${y(at).toFixed(1)}px">${/^data:image\/(svg\+xml|png);base64,/.test(x.icon ?? "") ? `<img src="${esc(x.icon)}" alt="">` : `<i>${esc(x.name.slice(0, 1).toUpperCase())}</i>`}<span>${esc(x.name)}</span></button>`; }).join("")}</section>`;
    }
    new ResizeObserver(() => draw()).observe(el);
    function draw() {
      if (!shown) return;
      const q = plain(field.value.trim());
      let html;
      if (!q && !find) {
        const all = places();
        rows = GROUPS.flatMap(([g]) => all.filter((p) => p.group === g && !p.bar && !p.sky)).concat(all.filter((p) => p.sky));
        html = `<div class="al-g">${GROUPS.map(([g, title]) => { const its = rows.filter((p) => p.group === g && !p.sky); return its.length ? `<div><h3>${title}</h3>${its.map((p) => item(p, rows.indexOf(p))).join("")}</div>` : ""; }).join("")}</div>${rows.map((p, i) => (p.sky ? sky(p, i) : "")).join("")}`;
      } else {
        const text = field.value.trim();
        rows = q ? [...sessions().map((s) => ({ ...s, k: fits(q, s.title, `${s.note ?? ""} ${s.words ?? ""}`) + 0.5 * (fits(q, s.title) > 0) })), ...places().map((p) => ({ ...p, tone: undefined, k: fits(q, p.title, p.words) }))]
          .filter((r) => r.k >= 1).sort((a, b) => b.k - a.k).slice(0, 9) : sessions();
        if (q) rows.push({ title: `Look up “${text}”`, note: "in every source there is", go: () => lookUp(text) }, { title: `Ask ${name()}`, note: `“${text}”`, go: () => ask(text) });
        at = Math.min(at, Math.max(0, rows.length - 1));
        html = `<div class="al-r" role="listbox">${rows.map((r, i) => item(r, i, i === at)).join("") || '<p class="al-n">No sessions yet.</p>'}</div>`;
      }
      if (html !== was) { was = html; out.innerHTML = html; }
    }
    function open(search = false) {
      if (!shown) back = document.activeElement;
      shown = true;
      find = search;
      at = 0;
      was = "";
      field.value = "";
      field.placeholder = search ? "What are you looking for?" : "Where to? Type, or say it";
      el.hidden = false;
      el.scrollTop = 0;
      changed(true);
      draw();
      field.focus({ preventScroll: true });
    }
    function close() {
      if (!shown) return;
      shown = false;
      el.hidden = true;
      changed(false);
      back?.focus?.({ preventScroll: true });
    }
    const go = (i) => { const r = rows[i]; if (r) { close(); r.go(); } };
    field.addEventListener("input", () => { at = 0; draw(); });
    field.addEventListener("keydown", (e) => {
      const listed = !!field.value.trim() || find;
      if (e.key === "Enter" && listed) { e.preventDefault(); go(at); }
      else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && listed && rows.length) { e.preventDefault(); at = (at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length; draw(); }
      else if (e.key === "ArrowDown" && !listed) { e.preventDefault(); out.querySelector(".al-i")?.focus(); }
    });
    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-i]"), of = e.target.closest("[data-pid]");
      if (of) { const { sky } = rows[Number(of.dataset.pi)]; close(); sky.open(of.dataset.pid); return; }
      if (e.target.closest(".al-m")) { close(); talk(); }
      else if (b) go(Number(b.dataset.i));
      else if (!e.target.closest(".al-f, .al-i")) close(); // beside it: back to the orbit
    });
    return { open, close, draw, get shown() { return shown; } };
  };
})();
