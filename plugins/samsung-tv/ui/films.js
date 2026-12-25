// The Films page: the well-known films and series as posters, a tap is "seen", the heart a favourite. Everything under .svf; it talks
// to the plugin's server only.
(() => {
  const K = window.KeplerOrbit, PLUGIN = "samsung-tv", SHOW = 120;
  if (!K) return;
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const plain = (t) => String(t ?? "").toLowerCase().normalize("NFD").replace(/[^\p{L}\p{N}]+/gu, "");
  const ICON = '<svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5"/><path d="M5 3v10M11 3v10M2 6.3h3M2 9.7h3M11 6.3h3M11 9.7h3"/></svg>';
  window.KeplerFilms = K.registerStation({ plugin: PLUGIN, id: "films", title: "Films & series", icon: ICON, mount });

  function mount(root, api) {
    let films = null, tv = false, note = null, q = "", genre = "", era = "", which = "open", shown = [], room = SHOW;
    root.innerHTML = `<div class="svf"><header><div class="svf-t"><h2>Which ones have you seen?</h2><p>Tap what you know, the heart if you love it. They are not suggested again.</p></div><span class="svf-n" role="status"></span></header>
      <div class="svf-b"><div class="svf-s" role="group" aria-label="Films or series"><button type="button" data-kind="films">Films</button><button type="button" data-kind="series">Series</button></div><input type="search" placeholder="Title or series" aria-label="Search a title or series"><select data-f="genre" aria-label="Genre"></select><select data-f="era" aria-label="Years"><option value="">All years</option>${[2020, 2010, 2000, 1990, 1980, 1970].map((y) => `<option value="${y}">${y}s</option>`).join("")}<option value="0">Before 1970</option></select>
      <div class="svf-s" role="group" aria-label="Show">${[["open", "Not ticked"], ["seen", "Seen"], ["all", "All"]].map(([v, t]) => `<button type="button" data-which="${v}">${t}</button>`).join("")}</div></div>
      <p class="svf-e" role="alert" hidden></p><div class="svf-a"></div><div class="svf-g"></div><div class="svf-m"></div><p class="svf-c">Lists from Wikidata, film posters by way of Wikipedia, series posters from <button type="button" class="svf-l" data-act="tvmaze">TVmaze</button> (CC BY-SA).</p></div>`;
    const $ = (s) => root.querySelector(s), byId = (id) => films.find((f) => f.id === id);

    async function load() {
      try { films = await api.send("library"); note = null; } catch (e) { note = e.message; }
      genres();
      pick();
    }
    const ofKind = () => (films ?? []).filter((f) => f.tv === tv);
    function genres() {
      const all = [...new Set(ofKind().flatMap((f) => f.genres))].sort();
      if (!all.includes(genre)) genre = "";
      $("[data-f=genre]").innerHTML = `<option value="">All genres</option>${all.map((g) => `<option${g === genre ? " selected" : ""}>${esc(g)}</option>`).join("")}`;
    }
    // What is shown is picked when the filter changes, not on a tap: a film just ticked stays where it is.
    function pick() {
      const p = plain(q);
      shown = ofKind().filter((f) => (!p || [f.title, f.also, f.series].some((t) => plain(t).includes(p))) && (!genre || f.genres.includes(genre))
        && (era === "" || (era === "0" ? f.year < 1970 : f.year >= +era && f.year < +era + 10)) && (p || which === "all" || f.seen === (which === "seen")));
      room = SHOW;
      draw();
    }
    const tile = (f) => `<div class="svf-f${f.seen ? " seen" : ""}${f.loved ? " loved" : ""}" data-id="${f.id}"><button type="button" class="svf-p" data-act="seen" aria-pressed="${f.seen}" title="${esc(f.also ? `${f.title} (${f.also})` : f.title)}"><span class="svf-w">${esc(f.title)}</span>${f.poster ? `<img loading="lazy" alt="" src="/api/plugins/${PLUGIN}/poster/${f.id}">` : ""}<i aria-hidden="true">✓</i><b>${esc(f.title)}</b><small>${f.year}</small></button><button type="button" class="svf-h" data-act="loved" aria-pressed="${f.loved}" aria-label="Favourite: ${esc(f.title)}">${f.loved ? "♥" : "♡"}</button></div>`;
    function draw() {
      const left = shown.filter((f) => !f.seen).length, typed = q.trim();
      $(".svf-e").hidden = !note; $(".svf-e").textContent = note ?? "";
      for (const b of root.querySelectorAll("[data-which]")) b.setAttribute("aria-pressed", String(b.dataset.which === which && !typed));
      for (const b of root.querySelectorAll("[data-kind]")) b.setAttribute("aria-pressed", String((b.dataset.kind === "series") === tv));
      count();
      $(".svf-a").innerHTML = !typed || !films ? "" : `${shown.length > 1 && shown.length <= 60 && left ? `<button type="button" data-act="every">I have seen all ${shown.length}</button>` : ""}${shown.length < 6 && !shown.some((f) => [f.title, f.also].some((t) => plain(t) === plain(typed))) ? `<button type="button" data-act="add">Not in the list: keep “${esc(typed)}” as seen</button>` : ""}`;
      $(".svf-g").innerHTML = shown.slice(0, room).map(tile).join("");
      $(".svf-m").innerHTML = !films ? (note ? "" : "<p>Loading the list…</p>") : shown.length > room ? '<button type="button" data-act="more">Show more</button>' : shown.length ? "" : typed ? `<p>No ${tv ? "series" : "film"} of that name in the list.</p>` : "<p>Nothing here with this filter.</p>";
    }
    function count() { if (films) { const all = ofKind(); $(".svf-n").innerHTML = `<b>${all.filter((f) => f.seen).length}</b> of ${all.length} ${tv ? "series" : "films"} seen`; } }
    function redraw(list) { for (const f of list) { const el = root.querySelector(`[data-id="${f.id}"]`); if (!el) continue; const was = el.contains(document.activeElement) && document.activeElement.dataset.act;
      el.className = `svf-f${f.seen ? " seen" : ""}${f.loved ? " loved" : ""}`; el.querySelector(".svf-p").setAttribute("aria-pressed", f.seen); const h = el.querySelector(".svf-h"); h.setAttribute("aria-pressed", f.loved); h.textContent = f.loved ? "♥" : "♡"; if (was) el.querySelector(`[data-act=${was}]`).focus(); } count(); }
    // Shown at once, sent behind it; what was refused is read again.
    async function mark(list, want) {
      for (const f of list) { if (want.seen !== undefined) { f.seen = want.seen; if (!f.seen) f.loved = false; } if (want.loved !== undefined) { f.loved = want.loved; if (f.loved) f.seen = true; } }
      redraw(list);
      try { await api.send("mark", { ids: list.map((f) => f.id), ...want }); } catch (e) { await load(); note = `Not kept: ${e.message}`; draw(); }
    }
    root.addEventListener("error", (e) => { if (e.target.tagName === "IMG") e.target.remove(); }, true);
    root.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b || !films) return;
      if (b.dataset.which) { which = b.dataset.which; q = $("input").value = ""; pick(); return; }
      if (b.dataset.kind) { tv = b.dataset.kind === "series"; genres(); pick(); return; }
      const f = byId(b.closest("[data-id]")?.dataset.id);
      if (b.dataset.act === "seen") mark([f], { seen: !f.seen });
      else if (b.dataset.act === "loved") mark([f], { loved: !f.loved });
      else if (b.dataset.act === "every") { await mark(shown.filter((x) => !x.seen), { seen: true }); draw(); }
      else if (b.dataset.act === "tvmaze") K.open("https://www.tvmaze.com");
      else if (b.dataset.act === "more") { room += SHOW; draw(); }
      else if (b.dataset.act === "add") { try { await api.send("add", { title: q.trim() }); q = $("input").value = ""; note = null; } catch (err) { note = err.message; } pick(); }
    });
    root.addEventListener("input", (e) => { if (e.target.type === "search") { q = e.target.value; pick(); } });
    root.addEventListener("change", (e) => { if (e.target.dataset.f === "genre") genre = e.target.value; else if (e.target.dataset.f === "era") era = e.target.value; else return; pick(); });
    return { render: load, escape() { if (!q) return false; q = $("input").value = ""; pick(); return true; } };
  }
})();
