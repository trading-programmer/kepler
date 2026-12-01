// The orbit's Media station (the Spotify plugin). Music first: the assistant's radio with its genres, a playlist the
// assistant builds from 1 to N genres and a track count (a draft first, saved on the owner's word), every playlist in
// one list to play and clean up, any track onto any of the owner's playlists, search and play. Podcasts beside it.
// The server does the Spotify (api/spotify.js); this page asks through the host (orbit:media → orbit:mediaReply, by req)
// and steers the player as the widget does (orbit:spotifyCtl). The player itself comes from the orbit's read
// (orbit:spotify → player()). Its style: media/media.css.
//
// mountMedia({ root, post, active }): root the station's element (a .ms); post(message) to the host; active() whether it
// shows. It returns { render, receive(reply), player(music), note(text, bad), escape() }.
function mountMedia({ root, post, active, setUp }) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (inner, s = 16) => `<svg width="${s}" height="${s}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
  const P = {
    play: '<path d="M5 3.2v9.6L12.8 8z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M4.8 3.2h2.2v9.6H4.8zM9 3.2h2.2v9.6H9z" fill="currentColor" stroke="none"/>',
    prev: '<path d="M3.8 3.5v9"/><path d="M12.5 3.5v9L5.6 8z" fill="currentColor" stroke="none"/>',
    next: '<path d="M12.2 3.5v9"/><path d="M3.5 3.5v9L10.4 8z" fill="currentColor" stroke="none"/>',
    shuffle: '<path d="M2 4.5h2.2c3.6 0 3.6 7 7.2 7H14M2 11.5h2.2c1.3 0 2.1-.9 2.7-2M9.1 6.5c.6-1.1 1.4-2 2.7-2H14M12 2.6l2 1.9-2 1.9M12 9.6l2 1.9-2 1.9"/>',
    heart: '<path d="M8 13.4S2.4 10.2 2.4 6.1A2.8 2.8 0 0 1 8 4.6a2.8 2.8 0 0 1 5.6 1.5C13.6 10.2 8 13.4 8 13.4z"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    x: '<path d="M4.2 4.2l7.6 7.6M11.8 4.2l-7.6 7.6"/>',
    device: '<rect x="4.4" y="1.6" width="7.2" height="12.8" rx="1.6"/><circle cx="8" cy="9.8" r="2"/><circle cx="8" cy="4.8" r=".5" fill="currentColor"/>',
    vol: '<path d="M2.4 6.1v3.8h2.5L8.4 13V3L4.9 6.1z" fill="currentColor" stroke="none"/><path d="M10.8 5.6a3.4 3.4 0 0 1 0 4.8M12.6 3.8a6 6 0 0 1 0 8.4"/>',
    search: '<circle cx="7" cy="7" r="4.4"/><path d="M10.4 10.4l3.2 3.2"/>',
    mic: '<rect x="6" y="1.8" width="4" height="7.6" rx="2"/><path d="M3.7 7.6a4.3 4.3 0 0 0 8.6 0M8 11.9v2.4"/>',
    trash: '<path d="M2.8 4.4h10.4M6.4 4.4V2.8h3.2v1.6M4.4 4.4l.6 8.8h6l.6-8.8"/>',
    check: '<path d="M3.4 8.4l3 3 6.2-7"/>',
    note: '<path d="M6 12.2V3.6l7-1.6v8.6"/><circle cx="4.4" cy="12.2" r="1.8"/><circle cx="11.4" cy="10.6" r="1.8"/>',
    radio: '<circle cx="8" cy="8" r="1.5" fill="currentColor"/><path d="M5.3 5.3a3.8 3.8 0 0 0 0 5.4M10.7 5.3a3.8 3.8 0 0 1 0 5.4M3.2 3.2a6.8 6.8 0 0 0 0 9.6M12.8 3.2a6.8 6.8 0 0 1 0 9.6"/>',
    lists: '<path d="M2.4 4h8.2M2.4 7.6h8.2M2.4 11.2h4.6"/><path d="M13.2 3v8"/><circle cx="11.7" cy="11.4" r="1.6"/>',
    pen: '<path d="M10.4 2.6l3 3-7.8 7.8H2.6v-3z"/>',
    media: '<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="2.4"/><path d="M6.6 5.6v4.8l4-2.4z" fill="currentColor" stroke="none"/>',
    clock: '<circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.4"/>',
    queue: '<path d="M2.5 4h11M2.5 8h11M2.5 12h5.5"/><path d="M11 10.2v4l3.2-2z" fill="currentColor" stroke="none"/>',
    back: '<path d="M3 8.2a5 5 0 1 0 1.6-3.7"/><path d="M2.6 2.4v2.8h2.8"/><text x="8.2" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">15</text>',
    fwd: '<path d="M13 8.2a5 5 0 1 1-1.6-3.7"/><path d="M13.4 2.4v2.8h-2.8"/><text x="7.8" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">30</text>',
  };
  const ic = (n, s) => svg(P[n], s);
  const keep = { get: (k) => { try { return localStorage.getItem(`kepler.media.${k}`); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(`kepler.media.${k}`, v); } catch { /* not kept */ } } };
  const mmss = (ms) => { const s = Math.max(0, Math.floor((ms ?? 0) / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const hmin = (ms) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  const hash = (s) => { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
  // A cover: Spotify's picture over a gradient of its name (none, or not loaded yet).
  const cover = (url, seed, size, cls = "") => {
    const h = hash(seed) % 360, h2 = (h + 40) % 360;
    return `<span class="ms-cover ${cls}" style="--s:${size}px;background:linear-gradient(140deg,hsl(${h} 45% 40%),hsl(${h2} 50% 18%))">${url ? `<img src="${esc(url)}" alt="" loading="lazy">` : ""}</span>`;
  };
  const keplerCover = (size, icon) => `<span class="ms-cover kepler" style="--s:${size}px">${icon ?? "✦"}</span>`;
  const plCover = (p, size) => (p.kind === "radio" ? keplerCover(size, ic("radio", Math.round(size * 0.45))) : p.imageUrl ? cover(p.imageUrl, p.name, size) : p.kind === "kepler" ? keplerCover(size) : cover(null, p.name, size));
  const own = (p) => p && (p.kind === "mine" || p.kind === "kepler");
  const ownerOf = (p) => (p.kind === "kepler" || p.kind === "radio" ? `<span class="ms-jv">✦ ${K()}</span>` : p.kind === "mine" ? "You" : esc(p.ownerName || "Spotify"));

  // ── the host: a call to /api/spotify/…, answered by its req ──
  let seq = 0;
  const pending = new Map();
  const call = (method, path, body) => new Promise((ok, fail) => { const req = ++seq; pending.set(req, { ok, fail }); post({ type: "orbit:media", req, method, path, body }); });
  const ctl = (action, extra = {}) => post({ type: "orbit:spotifyCtl", action, ...extra });
  const q = (path, params) => `${path}?${new URLSearchParams(params)}`;

  // ── what the station holds ──
  let view = keep.get("view") || "playlists", plId = keep.get("pl") || null;
  let lib = null, libErr = null, libLoading = false;
  const pages = new Map();            // playlist id or "liked" → { total, tracks, next, loading, error }
  const strays = new Map();           // playlists opened from a search, not in his library
  const search = { q: "", filter: "all", data: null, loading: false, error: null };
  const form = { genres: new Set(), own: [], count: 30, words: "", name: "" };
  let draft = null, draftPoll = null;
  let radioQ = null, upNext = null, upNextFor = null;
  let music = null;
  // The assistant's name, as the server says it (the library and the player carry it).
  const who = () => lib?.assistant ?? music?.assistant ?? "…";
  const K = () => esc(who());
  let plf = "all";
  const sel = new Set();
  let pop = null, modal = null, renaming = false, busy = null;
  let shaped = false;
  // Podcasts (integrations/spotify/podcasts.js): their views are pnew, pcont and pshow; the tab follows the view (a
  // search leaves it where it was), and each tab comes back to where the owner left it.
  const POD_VIEWS = new Set(["pnew", "pcont", "pshow", "psugg"]);
  let tab = POD_VIEWS.has(view) ? "podcasts" : "music";
  const lastView = { music: POD_VIEWS.has(view) || view === "search" ? "playlists" : view, podcasts: POD_VIEWS.has(view) ? view : "pnew" };
  let showId = keep.get("show") || null;
  let pods = null, podsErr = null, podsLoading = false, unfollowAsk = 0, epSig = "";
  // Kepler suggests (integrations/spotify/podcastSuggest.js): the last rounds, the card being turned down, the owner's words.
  let sugg = null, suggErr = null, suggPoll = null, declining = null;
  const sform = { focus: "" };
  const showPages = new Map();        // show id → { show, total, episodes, next, loading, error }

  // ── the frame: drawn once, its parts redrawn on their own ──
  let listening = false;
  function listen() {
    if (listening) return;
    listening = true;
    root.addEventListener("click", onClick);
    root.addEventListener("keydown", onKey);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
  }
  // Not signed in to Spotify yet (the plugin's account): how to, instead of the station. Its frame is drawn anew once
  // the owner signed in.
  const signedOut = () => music?.connected === false;
  let connecting = false;
  function drawSignIn() {
    shaped = false;
    listen();
    root.innerHTML = `<div class="ms-signin">
        <div class="ms-name">${ic("media")}Media</div>
        <h2>Connect your Spotify account</h2>
        ${music.keys === false ? `<p>The Spotify plugin needs its app's keys first: the client ID and secret of an app you create in Spotify's
          developer dashboard. Its page in the Marketplace walks you through it.</p>
        <button type="button" class="ms-recon" data-act="setup">Set up in the Marketplace</button>` : `<p>The Spotify plugin has its app's keys; your account is not signed in yet.</p>
        <ol>
          <li>In your app in Spotify's developer dashboard (developer.spotify.com/dashboard), the redirect URIs must include
            <code>${esc(music.redirectUri ?? "")}</code>.</li>
          <li>Connect: Spotify asks for your consent in the browser, and the station opens here once you agreed.</li>
        </ol>
        <button type="button" class="ms-recon" data-act="connect"${connecting ? " disabled" : ""}>${connecting ? "Waiting for Spotify…" : "Connect Spotify"}</button>`}
      </div>`;
  }
  function shape() {
    if (shaped) return;
    shaped = true;
    root.innerHTML = `<header class="ms-head">
        <div class="ms-name">${ic("media")}Media</div>
        <div class="ms-tabs" role="tablist">
          <button type="button" class="ms-tab" role="tab" data-act="tab" data-v="music" aria-selected="${tab === "music"}">${ic("note", 14)}Music</button>
          <button type="button" class="ms-tab" role="tab" data-act="tab" data-v="podcasts" aria-selected="${tab === "podcasts"}">${ic("mic", 14)}Podcasts<span class="ms-cnt" hidden></span></button>
        </div>
        <label class="ms-find">${ic("search", 14)}<input data-k="q" placeholder="Search songs, artists, playlists, podcasts" autocomplete="off" aria-label="Search Spotify"></label>
        <span class="ms-hx"></span>
      </header>
      <div class="ms-body"><nav class="ms-nav" aria-label="Library"></nav><main class="ms-main"></main><aside class="ms-side" aria-label="Now playing"></aside></div>
      <footer class="ms-player"></footer>
      <div class="ms-layer"></div>
      <div class="ms-toast" hidden></div>`;
    listen();
  }
  const $ = (s) => root.querySelector(s);
  // A part redrawn without losing the field the owner types in: its focus and caret come back.
  function redraw(sel, html) {
    const el = $(sel);
    if (!el) return;
    const f = document.activeElement, k = el.contains(f) ? f.dataset?.k : null, caret = k ? f.selectionStart : null, top = el.scrollTop;
    el.innerHTML = html;
    el.scrollTop = top;
    if (k) { const n = el.querySelector(`[data-k="${k}"]`); if (n) { n.focus(); try { n.setSelectionRange(caret, caret); } catch { /* not a text field */ } } }
  }

  // ── loading ──
  async function loadLib() {
    if (libLoading) return;
    libLoading = true;
    try { lib = await call("GET", "/spotify/library"); libErr = null; } catch (e) { libErr = e.message; }
    libLoading = false;
    drawHead(); drawNav(); drawMain();
  }
  // Spotify's consent again, for the scopes the station brought (public playlists, podcasts): a button in the head
  // while they are missing; after a click the library is read again every 10 s for 3 min, until they are there.
  function drawHead() {
    const hx = $(".ms-hx");
    if (hx) hx.innerHTML = lib && !lib.scopes.modifyPublic
      ? `<button type="button" class="ms-recon" data-act="reconnect" title="Spotify asks once more: ${K()} may then change your public playlists, and podcasts can come">Reconnect Spotify</button>` : "";
  }
  let scopeWatch = null;
  function watchScopes() {
    clearInterval(scopeWatch);
    const until = Date.now() + 180_000;
    scopeWatch = setInterval(() => {
      if (lib?.scopes.modifyPublic || Date.now() > until) { clearInterval(scopeWatch); return; }
      loadLib().then(() => { if (lib?.scopes.modifyPublic) toast("Spotify reconnected"); });
    }, 10_000);
  }
  // fresh: read again from the start, the tracks shown kept until the new ones are in (no "Loading" in between).
  async function loadPage(key, more = false, fresh = false) {
    const p = pages.get(key);
    if (p?.loading || (p && !more && !fresh)) return;
    const offset = more ? p.next : 0;
    if (more && offset == null) return;
    const kind = key === "liked" ? null : plOf(key)?.kind;
    pages.set(key, { ...(p ?? { tracks: [] }), loading: true, error: null });
    if (more) drawMain();
    try {
      const d = await call("GET", key === "liked" ? q("/spotify/liked/tracks", { offset }) : q(`/spotify/playlists/${encodeURIComponent(key)}/tracks`, { offset, kepler: kind === "kepler" || kind === "radio" ? 1 : 0 }));
      pages.set(key, { total: d.total, next: d.next, tracks: [...(more ? p.tracks : []), ...d.tracks], loading: false, error: null });
    } catch (e) { pages.set(key, { ...(p ?? { tracks: [] }), loading: false, error: e.message }); }
    if ((view === "playlist" && plId === key) || view === "liked") drawMain();
  }
  async function loadRadioQ() {
    try { radioQ = await call("GET", "/spotify/radio/queue"); } catch (e) { radioQ = { error: e.message }; }
    if (view === "radio") drawMain();
  }
  // The radio changed its playlist on its own (picks in, played ones out): what shows of it read again in place.
  async function rereadRadio() {
    if (view === "radio") loadRadioQ();
    const rp = lib?.playlists.find((p) => p.kind === "radio");
    if (!rp || !pages.has(rp.id)) return;
    await loadPage(rp.id, false, true);
    const total = pages.get(rp.id)?.total;
    if (total != null && total !== rp.trackCount) { rp.trackCount = total; drawNav(); }
  }
  // While the radio picks: placeholder rows where the next ones will land.
  const radioPending = (row) => (music?.radio?.picking ? row(`✦ ${K()} picks the next ones…`) + row("") : "");
  async function loadUpNext() {
    try { upNext = await call("GET", "/spotify/upnext"); } catch { upNext = null; }
    drawSide();
  }
  async function runSearch(text) {
    search.q = text.trim();
    if (!search.q) return;
    search.loading = true; search.error = null; search.filter = "all";
    go("search");
    try { search.data = await call("GET", q("/spotify/search", { q: search.q })); } catch (e) { search.error = e.message; }
    search.loading = false;
    if (view === "search") drawMain();
  }
  // The draft while Kepler picks: read every second.
  function followDraft() {
    clearTimeout(draftPoll);
    if (!draft || draft.status !== "picking") return;
    draftPoll = setTimeout(async () => {
      try { draft = await call("GET", `/spotify/drafts/${draft.id}`); } catch (e) { draft = { ...draft, status: "failed", error: e.message }; }
      if (view === "create") drawDraft();
      followDraft();
    }, 1000);
  }

  // The owner's shows, the new episodes and the ones to go on with (fresh: Spotify read again, not Kepler's last read).
  async function loadPods(fresh = false) {
    if (podsLoading) return;
    podsLoading = true;
    if (tab === "podcasts") drawMain();
    try { pods = await call("GET", fresh ? "/spotify/podcasts?fresh=1" : "/spotify/podcasts"); podsErr = null; } catch (e) { podsErr = e.message; }
    podsLoading = false;
    drawTabs(); drawSide();
    if (tab === "podcasts") { drawNav(); drawMain(); }
  }
  async function loadShow(id, more = false) {
    const p = showPages.get(id);
    if (p?.loading || (p && !more)) return;
    const offset = more ? p.next : 0;
    if (more && offset == null) return;
    showPages.set(id, { ...(p ?? { episodes: [] }), loading: true, error: null });
    if (more) drawMain();
    try {
      const d = await call("GET", q(`/spotify/podcasts/shows/${encodeURIComponent(id)}`, { offset }));
      showPages.set(id, { show: d.show, total: d.total, next: d.next, episodes: [...(more ? p.episodes : []), ...d.episodes], loading: false, error: null });
    } catch (e) { showPages.set(id, { ...(p ?? { episodes: [] }), loading: false, error: e.message }); }
    if (view === "pshow" && showId === id) drawMain();
  }

  const plOf = (id) => lib?.playlists.find((p) => p.id === id) ?? strays.get(id) ?? null;
  function go(v, id) {
    view = v; keep.set("view", v);
    if (POD_VIEWS.has(v)) tab = "podcasts"; else if (v !== "search") tab = "music";
    if (v !== "search") lastView[tab] = v;
    if (id !== undefined) {
      if (v === "pshow") { showId = id; keep.set("show", id ?? ""); unfollowAsk = 0; }
      else { plId = id; keep.set("pl", id ?? ""); renaming = false; }
    }
    pop = null; drawLayer();
    drawTabs(); drawNav(); drawMain();
    const m = $(".ms-main"); if (m) m.scrollTop = 0;
    if (v === "playlist" && plId) loadPage(plId);
    if (v === "liked") loadPage("liked");
    if (v === "radio") loadRadioQ();
    if (POD_VIEWS.has(v) && !pods) loadPods();
    if (v === "pshow" && showId) loadShow(showId);
    if (v === "psugg") loadSugg();
  }
  // The tabs: which one is open, and on Podcasts how many episodes are new (the widget's count until the owner's shows are read).
  function drawTabs() {
    if (!shaped) return;
    root.querySelectorAll(".ms-tab[data-v]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.v === tab)));
    const c = $(".ms-cnt"), n = pods?.newEpisodes.length ?? music?.podcasts?.newCount ?? 0;
    if (c) { c.textContent = String(n); c.hidden = !n; }
  }

  // ── the left: Kepler, the library, the playlists ──
  function navItem(act, v, ico, label, sub, right, cur, icoCls = "") {
    return `<button type="button" class="ms-ni" data-act="${act}" data-v="${esc(v)}" aria-current="${cur}"><span class="ico ${icoCls}">${ico}</span><span class="tx"><b>${label}</b>${sub ? `<span>${sub}</span>` : ""}</span>${right ?? ""}</button>`;
  }
  function drawNav() {
    if (tab === "podcasts") return navPods();
    const radio = music?.radio, pls = lib?.playlists ?? [];
    const genres = radio?.genres?.length ? `${radio.genres.slice(0, 2).join(", ")}${radio.genres.length > 2 ? ` +${radio.genres.length - 2}` : ""}` : "your taste";
    const list = pls.map((p) => `<button type="button" class="ms-ni" data-act="pl" data-v="${esc(p.id)}" aria-current="${view === "playlist" && plId === p.id}">${plCover(p, 30)}<span class="tx"><b>${esc(p.name)}</b><span>${p.kind === "kepler" || p.kind === "radio" ? `✦ ${K()}` : p.kind === "mine" ? "Playlist" : esc(p.ownerName)} · ${p.trackCount}</span></span></button>`).join("");
    redraw(".ms-nav", `<div class="ms-sec"><div class="ms-k">${K()}</div>
        ${navItem("view", "radio", ic("radio"), `${K()} Radio`, `${radio?.on ? "On" : "Off"} · ${esc(genres)}`, radio?.on ? '<span class="ms-pill ice">on</span>' : "", view === "radio")}
        ${navItem("view", "create", "✦", "New playlist", `Genres + count → ${K()} picks`, draft?.status === "picking" ? '<span class="ms-pill ice">…</span>' : "", view === "create")}
      </div>
      <div class="ms-sec"><div class="ms-k">Library</div>
        ${navItem("view", "playlists", ic("lists"), "All playlists", "Play, clean up", `<span class="n">${lib ? pls.length : ""}</span>`, view === "playlists", "grey")}
        ${navItem("view", "liked", ic("heart"), "Liked songs", "", `<span class="n">${lib ? lib.likedTotal.toLocaleString("en") : ""}</span>`, view === "liked", "grey")}
      </div>
      <div class="ms-sec grow"><div class="ms-k"><span>Playlists</span><span>${lib ? pls.length : ""}</span></div>${libErr ? `<div class="ms-empty">${esc(libErr)}</div>` : lib ? list : '<div class="ms-empty">Loading…</div>'}</div>`);
  }
  function navPods() {
    const n = pods?.newEpisodes.length ?? 0, c = pods?.continueListening.length ?? 0;
    const shows = (pods?.shows ?? []).map((s) => `<button type="button" class="ms-ni" data-act="show" data-v="${esc(s.id)}" aria-current="${view === "pshow" && showId === s.id}">${cover(s.imageUrl, s.name, 30)}<span class="tx"><b>${esc(s.name)}</b><span>${esc(s.publisher)}</span></span>${s.newCount ? `<span class="ms-new">${s.newCount}</span>` : ""}</button>`).join("");
    redraw(".ms-nav", `<div class="ms-sec">
        ${navItem("view", "pnew", ic("mic"), "New episodes", "Last 14 days, not started", n ? `<span class="ms-new">${n}</span>` : `<span class="n">${pods ? 0 : ""}</span>`, view === "pnew", "amb")}
        ${navItem("view", "pcont", ic("clock"), "Continue listening", "Started, not finished", `<span class="n">${pods ? c : ""}</span>`, view === "pcont", "grey")}
        ${navItem("view", "psugg", "✦", `${K()} suggests`, "From your shows and work", suggOpen() ? `<span class="ms-sug">${suggOpen()}</span>` : "", view === "psugg")}
      </div>
      <div class="ms-sec grow"><div class="ms-k"><span>Your shows</span><span>${pods ? pods.shows.length : ""}</span></div>${podsErr ? `<div class="ms-empty">${esc(podsErr)}</div>` : pods ? shows || '<div class="ms-empty">You follow no podcast yet — search for one.</div>' : '<div class="ms-empty">Loading…</div>'}</div>`);
  }

  // ── track rows ──
  const isNow = (uri) => music?.state?.trackUri === uri;
  function trow(t, i, { why = false, removable = false } = {}) {
    const now = isNow(t.uri);
    return `<div class="ms-tr${now ? " playing" : ""}${now && !music?.state?.isPlaying ? " paused" : ""}" data-uri="${esc(t.uri)}" data-i="${i}">
      <span class="ms-num"><span class="i">${i + 1}</span><span class="ms-eq"><i></i><i></i><i></i></span><button type="button" class="ms-plb" data-act="playRow" title="Play" aria-label="Play">${ic("play", 13)}</button></span>
      <span class="ms-t">${cover(t.imageUrl, t.albumName || t.artistName, 36)}<span class="tt"><b title="${esc(t.name)}">${esc(t.name)}</b><span>${esc(t.artistName)}</span></span></span>
      ${why ? `<span class="ms-why" title="${esc(t.reason ?? "")}">${t.reason ? esc(t.reason) : ""}</span>` : `<span class="ms-al" title="${esc(t.albumName)}">${t.reason ? `<span class="ms-jv" title="${esc(t.reason)}">✦ </span>` : ""}${esc(t.albumName)}</span>`}
      <button type="button" class="ms-ib${t.liked ? " liked" : ""}" data-act="like" title="${t.liked ? "In your liked songs" : "Save to your liked songs"}" aria-label="Like">${ic("heart", 14)}</button>
      <span class="ms-dur">${t.durationMs ? mmss(t.durationMs) : ""}</span>
      <span class="ms-ra"><button type="button" class="ms-ib" data-act="add" title="Add to playlist…" aria-label="Add to playlist">${ic("plus", 15)}</button>${removable ? `<button type="button" class="ms-ib danger" data-act="rm" title="Remove from this playlist" aria-label="Remove">${ic("x", 14)}</button>` : ""}</span>
    </div>`;
  }
  const thead = (mid) => `<div class="ms-thd"><span>#</span><span>Title</span><span>${mid}</span><span></span><span>${ic("clock", 12)}</span><span></span></div>`;
  // The tracks of what shows: a playlist's, the liked songs, the search's songs, the radio's.
  function tracksHere() {
    if (view === "playlist") return pages.get(plId)?.tracks ?? [];
    if (view === "liked") return pages.get("liked")?.tracks ?? [];
    if (view === "search") return search.data?.tracks ?? [];
    if (view === "radio") return radioQ && !radioQ.error ? [...radioQ.behind, ...(radioQ.now ? [radioQ.now] : []), ...radioQ.ahead] : [];
    return [];
  }
  const trackOf = (uri) => tracksHere().find((t) => t.uri === uri) ?? (draft?.tracks ?? []).find((t) => t.uri === uri) ?? null;

  // ── the middle ──
  function drawMain() {
    if (!shaped) return;
    const html = view === "playlist" ? vPlaylist() : view === "liked" ? vLiked() : view === "create" ? vCreate() : view === "radio" ? vRadio() : view === "search" ? vSearch()
      : view === "pnew" ? vPodNew() : view === "pcont" ? vPodCont() : view === "pshow" ? vPodShow() : view === "psugg" ? vPodSugg() : vPlaylists();
    redraw(".ms-main", html);
  }
  function vPlaylist() {
    const p = plOf(plId);
    if (!p) return lib ? '<div class="ms-empty">That playlist is gone.</div>' : '<div class="ms-empty">Loading…</div>';
    const pg = pages.get(p.id), mine = own(p), kepler = p.kind === "kepler" || p.kind === "radio";
    const total = pg?.tracks?.length && pg.next == null ? pg.tracks.reduce((s, t) => s + (t.durationMs ?? 0), 0) : 0;
    const from = p.kind === "kepler" ? p.description.replace(/^Kepler-curated playlist\s*—?\s*/, "") : "";
    const kick = p.kind === "radio" ? `<span class="ms-jv">✦ ${K()} Radio's playlist</span>` : p.kind === "kepler" ? `<span class="ms-jv">✦ Playlist by ${K()}</span>` : p.kind === "mine" ? "Your playlist" : `Playlist by ${esc(p.ownerName || "Spotify")}`;
    const title = renaming && mine
      ? `<input class="ms-rename" data-k="rename" value="${esc(p.name)}" aria-label="Playlist name — Enter saves, Esc cancels">`
      : `<h2>${esc(p.name)}</h2>`;
    const radioOn = p.kind === "radio" && music?.radio?.on;
    const acts = `<button type="button" class="pri" data-act="playPl">${ic("play", 13)}Play</button>
      <button type="button" data-act="shufflePl">${ic("shuffle", 14)}Shuffle</button>
      ${mine && p.kind !== "radio" ? `<button type="button" data-act="more" ${busy === "more" ? "disabled" : ""}><span class="ms-jv">✦</span>${busy === "more" ? `${K()} picks…` : "10 more like these"}</button>` : ""}
      ${mine && p.kind !== "radio" ? `<button type="button" class="ms-ghost" data-act="rename">${ic("pen", 13)}Rename</button>` : ""}
      ${p.kind === "radio" ? `<button type="button" data-act="view" data-v="radio">${ic("radio", 14)}${K()} Radio</button>${radioPicksButtons(false)}` : ""}
      ${radioOn ? "" : `<button type="button" class="ms-ghost danger" data-act="delOne" data-v="${esc(p.id)}">${ic("trash", 14)}${mine || p.kind === "radio" ? "Delete" : "Unfollow"}</button>`}`;
    const head = `<div class="ms-vhead">${plCover(p, 150)}<div><div class="ms-k">${kick}</div>${title}
      <div class="ms-meta"><span>${pg?.total ?? p.trackCount} tracks</span>${total ? `<span>${hmin(total)}</span>` : ""}<span>${p.isPublic ? "public" : "private"}</span></div>
      ${from ? `<div class="ms-from">From: ${esc(from)}</div>` : ""}
      <div class="ms-acts">${acts}</div></div></div>`;
    if (!pg || (pg.loading && !pg.tracks.length)) return head + '<div class="ms-empty">Loading the tracks…</div>';
    if (pg.error && !pg.tracks.length) return head + `<div class="ms-notice">${esc(pg.error)}</div>`;
    if (!pg.tracks.length) return head + `<div class="ms-notice">Empty. Add tracks with ＋ on any track${mine ? ", or delete it" : ""}.</div>`;
    const pending = p.kind === "radio" ? radioPending((text) => `<div class="ms-tr pending"><span></span><span class="ms-jv">${text || '<span class="ms-skel" style="width:55%"></span>'}</span><span class="ms-skel"></span><span></span><span></span><span></span></div>`) : "";
    return head + `<div class="ms-tracks">${thead(kepler ? `Why ${K()} picked it` : "Album")}${pg.tracks.map((t, i) => trow(t, i, { why: kepler, removable: mine })).join("")}${pending}</div>
      ${pg.next != null ? `<button type="button" class="ms-more" data-act="morePage" ${pg.loading ? "disabled" : ""}>${pg.loading ? "Loading…" : `${pg.tracks.length} of ${pg.total} — load more`}</button>` : ""}`;
  }
  function vLiked() {
    const pg = pages.get("liked");
    const head = `<div class="ms-vhead"><span class="ms-cover liked" style="--s:150px">${ic("heart", 54)}</span><div><div class="ms-k">Library</div><h2>Liked songs</h2>
      <div class="ms-meta"><span>${lib ? lib.likedTotal.toLocaleString("en") : "…"} tracks</span></div>
      <div class="ms-acts"><button type="button" class="pri" data-act="playLiked" ${pg?.tracks?.length ? "" : "disabled"}>${ic("play", 13)}Play</button></div></div></div>`;
    if (!pg || (pg.loading && !pg.tracks.length)) return head + '<div class="ms-empty">Loading…</div>';
    if (pg.error && !pg.tracks.length) return head + `<div class="ms-notice">${esc(pg.error)}</div>`;
    return head + `<div class="ms-tracks">${thead("Album")}${pg.tracks.map((t, i) => trow(t, i)).join("")}</div>
      ${pg.next != null ? `<button type="button" class="ms-more" data-act="morePage" ${pg.loading ? "disabled" : ""}>${pg.loading ? "Loading…" : `${pg.tracks.length} of ${pg.total} — load more`}</button>` : ""}`;
  }
  const FILTERS = [["all", "All"], ["mine", "Yours"], ["kepler", () => `By ${K()}`], ["followed", "Followed"], ["tiny", "Empty or tiny"]];
  const passes = (p, f) => f === "all" || (f === "mine" && p.kind === "mine") || (f === "kepler" && (p.kind === "kepler" || p.kind === "radio")) || (f === "followed" && (p.kind === "followed" || p.kind === "spotify")) || (f === "tiny" && p.trackCount <= 3);
  function vPlaylists() {
    if (!lib) return libErr ? `<div class="ms-notice">${esc(libErr)}</div>` : '<div class="ms-empty">Loading your playlists…</div>';
    const pls = lib.playlists, show = pls.filter((p) => passes(p, plf));
    const rows = show.map((p) => {
      const lock = p.kind === "radio" && music?.radio?.on, on = sel.has(p.id);
      return `<div class="ms-prow${on ? " sel" : ""}" data-act="pl" data-v="${esc(p.id)}">
        <button type="button" class="ms-ck" role="checkbox" aria-checked="${on}" data-act="sel" data-v="${esc(p.id)}" ${lock ? `disabled title="${K()} Radio plays from it"` : 'title="Select"'}>${ic("check", 12)}</button>
        <span class="ms-t">${plCover(p, 36)}<b>${esc(p.name)}</b></span>
        <span class="ms-own">${ownerOf(p)}</span>
        <span class="ms-n${p.trackCount === 0 ? " zero" : ""}">${p.trackCount}</span>
        <span class="ms-ra"><button type="button" class="ms-ib" data-act="playPl" data-v="${esc(p.id)}" title="Play" aria-label="Play">${ic("play", 13)}</button>${lock ? "" : `<button type="button" class="ms-ib danger" data-act="delOne" data-v="${esc(p.id)}" title="${own(p) || p.kind === "radio" ? "Delete" : "Unfollow"}" aria-label="Delete">${ic("trash", 14)}</button>`}</span>
      </div>`;
    }).join("");
    const n = (f) => pls.filter((p) => passes(p, f)).length;
    return `<div class="ms-vhead plain"><div><div class="ms-k">Library</div><h2>All playlists</h2>
        <div class="ms-meta"><span>${pls.length} playlists</span><span>${n("mine")} yours</span><span>${n("kepler")} by ${K()}</span><span>${n("followed")} followed</span></div></div>
        <span class="grow"></span><button type="button" data-act="view" data-v="create"><span class="ms-jv">✦</span>New playlist with ${K()}</button></div>
      <div class="ms-chips">${FILTERS.map(([k, l]) => `<button type="button" data-act="plf" data-v="${k}" aria-pressed="${plf === k}">${typeof l === "function" ? l() : l} ${n(k)}</button>`).join("")}</div>
      <div class="ms-ptab"><div class="ms-ph"><span></span><span>Playlist</span><span>Owner</span><span>Tracks</span><span></span></div>${rows || '<div class="ms-empty">None here.</div>'}</div>
      ${sel.size ? `<div class="ms-selbar"><b>${sel.size} selected</b><span class="ms-hint">${[...sel].map((id) => esc(plOf(id)?.name ?? "")).join(", ")}</span><span class="grow"></span>
        <button type="button" class="ms-ghost" data-act="selNone">Clear</button><button type="button" class="red" data-act="delSel">${ic("trash", 14)}Remove ${sel.size}…</button></div>` : ""}`;
  }
  function vCreate() {
    const fixed = music?.radio?.fixed ?? ["Pop", "Rock", "Hip-Hop", "Electronic", "Country", "Indie", "Jazz", "Metal", "R&B", "Classical"];
    const all = [...fixed, ...form.own.filter((g) => !fixed.includes(g))];
    const chips = all.map((g) => `<button type="button" data-act="g" data-v="${esc(g)}" aria-pressed="${form.genres.has(g)}">${esc(g)}${form.own.includes(g) ? `<span class="x" data-act="dropOwn" data-v="${esc(g)}" title="Remove ${esc(g)}">×</span>` : ""}</button>`).join("");
    const counts = [10, 20, 30, 50, 100].map((c) => `<button type="button" data-act="count" data-v="${c}" aria-pressed="${form.count === c}">${c}</button>`).join("");
    const can = form.genres.size || form.words.trim();
    return `<div class="ms-vhead plain"><div><div class="ms-k ms-jv">✦ ${K()}</div><h2>New playlist</h2>
        <div class="ms-meta"><span>${K()} picks to your genres and taste · Spotify confirms every track · nothing is saved until you say so</span></div></div></div>
      <div class="ms-card ms-form">
        <div class="ms-frow"><label>Genres</label><div class="ms-chips">${chips}<input class="own" data-k="own" placeholder="+ own" aria-label="Your own genre — Enter adds it" autocomplete="off"></div></div>
        <div class="ms-frow"><label>Tracks</label><div class="ms-line"><div class="ms-seg">${counts}</div><input class="num" type="number" min="5" max="100" data-k="count" value="${form.count}" aria-label="Number of tracks"><span class="ms-hint">≈ ${hmin(form.count * 230_000)}</span></div></div>
        <div class="ms-frow"><label>Anything else</label><input class="wide" data-k="words" value="${esc(form.words)}" placeholder="Optional — e.g. Sunday breakfast, no ballads, more 80s than 2020s" autocomplete="off"></div>
        <div class="ms-frow"><label>Name</label><input class="wide" data-k="name" value="${esc(form.name)}" placeholder="${draft?.name ? esc(draft.name) : `${K()} names it`}" autocomplete="off"></div>
        <div class="ms-frow end"><span class="ms-hint">About 40 % songs you already play, the rest new finds. Live cuts, covers and karaoke stay out.</span>
          <button type="button" class="pri" data-act="build" ${can && draft?.status !== "picking" ? "" : "disabled"}><span>✦</span>Build ${form.count} tracks</button></div>
      </div>
      <div class="ms-card ms-draft"${draft ? "" : " hidden"}>${draft ? draftHtml() : ""}</div>`;
  }
  function draftHtml() {
    const d = draft, done = d.status === "ready", shown = d.tracks.length;
    const pill = d.status === "picking" ? `<span class="ms-pill ice">${shown ? `picking ${shown} / ${d.count}` : `${K()} picks…`}</span>`
      : d.status === "failed" ? '<span class="ms-pill bad">failed</span>' : d.status === "saved" ? '<span class="ms-pill ok">saved</span>' : '<span class="ms-pill ok">ready</span>';
    const mix = d.genres.map((g) => `<span>${esc(g)} <i>${d.tracks.filter((t) => t.genre === g).length}</i></span>`).join("");
    const total = d.tracks.reduce((s, t) => s + (t.durationMs ?? 0), 0);
    const rows = d.tracks.map((t, i) => `<div class="ms-drow" data-uri="${esc(t.uri)}"><span class="ms-num">${i + 1}</span>
        <span class="ms-t">${cover(t.imageUrl, t.albumName || t.artistName, 34)}<span class="tt"><b title="${esc(t.name)}">${esc(t.name)}</b><span>${esc(t.artistName)}</span></span></span>
        <span>${t.genre ? `<span class="ms-pill">${esc(t.genre)}</span>` : ""}</span><span class="ms-why" title="${esc(t.reason ?? "")}">${esc(t.reason ?? "")}</span>
        <span class="ms-dur">${t.durationMs ? mmss(t.durationMs) : ""}</span>
        ${d.status === "saved" ? "<span></span>" : `<button type="button" class="ms-ib" data-act="dropPick" title="Drop it — ${K()} puts another in its place" aria-label="Drop">${ic("x", 13)}</button>`}</div>`).join("");
    const pending = d.status === "picking" ? Array.from({ length: Math.min(2, d.count - shown) }, () => '<div class="ms-drow pending"><span></span><span class="ms-skel" style="width:60%"></span><span></span><span class="ms-skel"></span><span></span><span></span></div>').join("") : "";
    const skipped = d.skipped.length ? `<div class="ms-hint ms-skipped" title="${esc(d.skipped.map((s) => `${s.artist} — ${s.title}`).join("\n"))}">${d.skipped.length} of ${K()}'s picks are not on Spotify as named — others took their place.</div>` : "";
    const actions = d.status === "saved"
      ? `<button type="button" class="pri" data-act="pl" data-v="${esc(d.playlist.id)}">Open the playlist</button>`
      : `<button type="button" class="ms-ghost" data-act="discard">Discard</button><button type="button" class="pri" data-act="saveDraft" ${done && shown && busy !== "save" ? "" : "disabled"}>${busy === "save" ? "Saving…" : "Save to Spotify"}</button>`;
    return `<div class="ms-dh"><b>Draft · “${esc(form.name.trim() || d.name)}”</b>${pill}<span class="grow"></span><span class="ms-hint">${total ? hmin(total) : ""}</span>${actions}</div>
      ${mix ? `<div class="ms-mix">${mix}</div>` : ""}
      <div class="ms-bar2"><i style="width:${Math.round((shown / d.count) * 100)}%"></i></div>
      ${d.error ? `<div class="ms-notice bad">${esc(d.error)}</div>` : ""}
      ${d.short ? `<div class="ms-hint">${K()} found ${shown} of ${d.count} — that is what there is for this.</div>` : ""}
      ${d.status !== "saved" ? `<div class="ms-hint" style="margin:6px 0 4px">× drops a track — ${K()} puts another in its place.</div>` : ""}
      <div>${rows}${pending}</div>${skipped}`;
  }
  function drawDraft() {
    const card = $(".ms-draft");
    if (!card) return;
    card.hidden = !draft;
    if (draft) redraw(".ms-draft", draftHtml());
    const b = $('[data-act="build"]');
    if (b) b.disabled = !(form.genres.size || form.words.trim()) || draft?.status === "picking";
    drawNav();
  }
  function vRadio() {
    const radio = music?.radio;
    if (!radio) return '<div class="ms-empty">Loading…</div>';
    const chip = (g, own) => `<button type="button" data-act="rg" data-v="${esc(g)}" aria-pressed="${radio.genres.includes(g)}">${esc(g)}${own ? `<span class="x" data-act="rgDrop" data-v="${esc(g)}" title="Remove ${esc(g)}">×</span>` : ""}</button>`;
    const row = (t, cls = "") => `<div class="ms-qi ${cls}" data-uri="${esc(t.uri)}">${cover(t.imageUrl, t.albumName || t.artistName, 34)}<span class="tt"><b>${esc(t.name)}</b><span>${esc(t.artistName)}${t.reason ? ` — <span class="ms-jv">✦</span> ${esc(t.reason)}` : ""}</span></span></div>`;
    const playing = radio.on && music?.state?.isPlaying;
    const rate = (t) => `<div class="ms-rate"><span class="ms-hint">Rate this pick</span>${Array.from({ length: 10 }, (_, i) => `<button type="button" data-act="rate" data-v="${i + 1}" aria-pressed="${(music?.pick?.rating ?? t.rating) === i + 1}">${i + 1}</button>`).join("")}</div>`;
    let queue = '<div class="ms-empty">Loading the queue…</div>';
    if (radioQ?.error) queue = `<div class="ms-notice">${esc(radioQ.error)}</div>`;
    else if (radioQ && !radioQ.on) queue = `<div class="ms-notice">${K()} Radio is not playing.${radioQ.ahead.length ? ` ${radioQ.ahead.length} picks wait in its playlist.` : ""}</div>`;
    else if (radioQ) queue = `<div class="ms-rq">${radioQ.behind.length ? `<div class="ms-k">Played · kept for previous</div>${radioQ.behind.map((t) => row(t, "past")).join("")}` : ""}
        <div class="ms-k">Now</div>${row(radioQ.now, "nowrow")}${music?.pick ? rate(radioQ.now) : ""}
        <div class="ms-k">Ahead · ${K()} picks again below ${radio.low}</div>${radioQ.ahead.map((t) => row(t)).join("")}${radioPending((text) => `<div class="ms-qi pending"><span class="ms-skel" style="height:34px"></span><span class="tt">${text ? `<b class="ms-jv">${text}</b>` : '<span class="ms-skel" style="width:55%"></span>'}</span></div>`)
          || (radioQ.ahead.length ? "" : '<div class="ms-empty">Nothing waits yet.</div>')}</div>`;
    return `<div class="ms-vhead">${keplerCover(150, ic("radio", 64))}<div><div class="ms-k ms-jv">✦ ${K()}</div><h2>${K()} Radio</h2>
        <div class="ms-meta"><span>${radio.on ? "On" : "Off"}</span>${music?.state?.deviceName ? `<span>on ${esc(music.state.deviceName)}</span>` : ""}${radio.picking ? "<span>picking now</span>" : ""}</div>
        <div class="ms-from">One playlist that runs on: ${K()} picks to the genres below and learns from what you skip, like and rate.</div>
        <div class="ms-acts">${radio.on ? `<button type="button" class="pri" data-act="ctl" data-v="${playing ? "pause" : "play"}">${ic(playing ? "pause" : "play", 13)}${playing ? "Pause" : "Play"}</button>` : `<button type="button" class="pri" data-act="ctl" data-v="radio">${ic("play", 13)}Start ${K()} Radio</button>`}
          ${lib?.playlists.some((p) => p.kind === "radio") ? `<button type="button" data-act="pl" data-v="${esc(lib.playlists.find((p) => p.kind === "radio").id)}">${ic("lists", 14)}Its playlist</button>` : ""}${radioPicksButtons()}</div></div></div>
      <div class="ms-sect"><h3>Genres</h3><span class="ms-hint">A change keeps the next song and picks the rest ahead again.</span></div>
      <div class="ms-chips">${radio.fixed.map((g) => chip(g, false)).join("")}${radio.custom.map((g) => chip(g, true)).join("")}<input class="own" data-k="rgOwn" placeholder="+ own" aria-label="Your own genre — Enter adds it" autocomplete="off"></div>
      ${queue}`;
  }
  function vSearch() {
    const d = search.data, f = search.filter;
    const head = `<div class="ms-vhead plain"><div><div class="ms-k">Search</div><h2>“${esc(search.q)}”</h2></div></div>`;
    if (search.loading) return head + '<div class="ms-empty">Searching…</div>';
    if (search.error) return head + `<div class="ms-notice">${esc(search.error)}</div>`;
    if (!d) return head;
    const chip = (k, l, n) => `<button type="button" data-act="sf" data-v="${k}" aria-pressed="${f === k}">${l}${n != null ? ` ${n}` : ""}</button>`;
    const tile = (x, sub, act, round) => `<button type="button" class="ms-tile" data-act="${act}" data-v="${esc(act === "openPl" ? x.id : x.uri)}">${cover(x.imageUrl, x.name, 150, round ? "round" : "")}<b title="${esc(x.name)}">${esc(x.name)}</b><span>${sub}</span></button>`;
    const songs = d.tracks.length ? `<div class="ms-tracks">${d.tracks.map((t, i) => trow(t, i)).join("")}</div>` : '<div class="ms-empty">No songs.</div>';
    const artists = `<div class="ms-tiles">${d.artists.map((a) => tile(a, esc(a.genres.slice(0, 2).join(", ") || "Artist"), "playCtx", true)).join("")}</div>`;
    const albums = `<div class="ms-tiles">${d.albums.map((a) => tile(a, `${esc(a.year)} · ${esc(a.artistName)}`, "playCtx")).join("")}</div>`;
    const pls = `<div class="ms-tiles">${d.playlists.map((p) => tile(p, `${esc(p.ownerName)} · ${p.trackCount}`, "openPl")).join("")}</div>`;
    const shows = `<div class="ms-tiles">${d.shows.map((s) => `<button type="button" class="ms-tile" data-act="show" data-v="${esc(s.id)}">${cover(s.imageUrl, s.name, 150)}<b title="${esc(s.name)}">${esc(s.name)}</b><span>${esc(s.publisher)}</span></button>`).join("")}</div>`;
    const episodes = `<div>${d.episodes.map((e) => epRow(e)).join("")}</div>`;
    const top = d.artists[0];
    let body;
    if (f === "all") {
      body = `<div class="ms-sres">${top ? `<div><div class="ms-sect first"><h3>Top result</h3></div><div class="ms-top">${cover(top.imageUrl, top.name, 96, "round")}<b>${esc(top.name)}</b><span class="ms-hint">Artist${top.genres.length ? ` · ${esc(top.genres.slice(0, 2).join(", "))}` : ""}</span>
          <div class="ms-acts"><button type="button" class="pri" data-act="playCtx" data-v="${esc(top.uri)}">${ic("play", 13)}Play</button></div></div></div>` : ""}
        <div><div class="ms-sect first"><h3>Songs</h3></div>${songs}</div></div>
        ${d.albums.length ? `<div class="ms-sect"><h3>Albums</h3></div>${albums}` : ""}${d.playlists.length ? `<div class="ms-sect"><h3>Playlists</h3></div>${pls}` : ""}
        ${d.shows.length ? `<div class="ms-sect"><h3>Podcasts</h3></div>${shows}` : ""}${d.episodes.length ? `<div class="ms-sect"><h3>Episodes</h3></div>${d.episodes.slice(0, 4).map((e) => epRow(e)).join("")}` : ""}`;
    } else body = { songs, artists, albums, playlists: pls, podcasts: `${shows}${d.episodes.length ? `<div class="ms-sect"><h3>Episodes</h3></div>${episodes}` : ""}` }[f];
    return head + `<div class="ms-chips">${chip("all", "All")}${chip("songs", "Songs", d.tracks.length)}${chip("artists", "Artists", d.artists.length)}${chip("albums", "Albums", d.albums.length)}${chip("playlists", "Playlists", d.playlists.length)}${chip("podcasts", "Podcasts", d.shows.length + d.episodes.length)}</div>${body}`;
  }

  // ── podcasts ──
  // A release day as the owner would say it: Today, Yesterday, the weekday within the week, else the date.
  function dayOf(iso) {
    if (!iso) return "";
    const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso), today = new Date();
    if (Number.isNaN(+d)) return iso;
    today.setHours(12, 0, 0, 0);
    const n = Math.round((today - d) / 86_400_000);
    return n <= 0 ? "Today" : n === 1 ? "Yesterday" : n < 7 ? d.toLocaleDateString("en", { weekday: "long" })
      : d.toLocaleDateString("en", { day: "numeric", month: "short", ...(d.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
  }
  const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return !(m >= 1) ? "just now" : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  // An episode wherever it shows: the new ones, the started ones, a show's, the search's.
  function epOf(id) {
    for (const list of [pods?.newEpisodes, pods?.continueListening, search.data?.episodes, ...[...showPages.values()].map((p) => p.episodes)]) {
      const e = (list ?? []).find((x) => x.id === id);
      if (e) return e;
    }
    return null;
  }
  const epOfUri = (uri) => { const id = /^spotify:episode:(.+)$/.exec(uri ?? "")?.[1]; return id ? epOf(id) : null; };
  function epRow(e, { isNew = false } = {}) {
    const now = isNow(e.uri), playing = now && music?.state?.isPlaying, done = e.heard || e.fullyPlayed;
    const left = e.resumeMs > 0 && !e.fullyPlayed && e.durationMs ? e.durationMs - e.resumeMs : 0;
    const show = e.showId ? `<button type="button" class="ms-show" data-act="show" data-v="${esc(e.showId)}">${esc(e.showName ?? "")}</button>` : e.showName ? `<span class="ms-show">${esc(e.showName)}</span>` : "";
    return `<div class="ms-ep${done ? " heard" : ""}${now ? " playing" : ""}" data-ep="${esc(e.id)}">
      ${cover(e.imageUrl, e.showName || e.name, 56)}
      <div class="ms-epb"><div class="ms-epm">${show}<span>${esc(dayOf(e.releaseDate))}</span>${e.durationMs ? `<span>${hmin(e.durationMs)}</span>` : ""}${isNew ? '<span class="ms-pill warn">new</span>' : ""}${done ? `<span>${ic("check", 11)} ${e.fullyPlayed ? "played" : "heard"}</span>` : ""}</div>
        <b title="${esc(e.name)}">${esc(e.name)}</b>${e.description ? `<p>${esc(e.description)}</p>` : ""}
        ${left ? `<div class="ms-epp"><span class="ms-bar3"><i style="width:${Math.round((e.resumeMs / e.durationMs) * 100)}%"></i></span><span>${hmin(left)} left</span></div>` : ""}</div>
      <div class="ms-epa"><button type="button" class="ms-ib mid" data-act="${playing ? "ctl" : "playEp"}" data-v="${playing ? "pause" : esc(e.id)}" title="${playing ? "Pause" : left ? "Resume" : "Play"}" aria-label="${playing ? "Pause" : "Play"}">${ic(playing ? "pause" : "play", 13)}</button>
        <button type="button" class="ms-ib" data-act="queueEp" data-v="${esc(e.id)}" title="Play it after what plays now" aria-label="Queue">${ic("queue", 15)}</button>
        ${e.fullyPlayed ? '<span class="ms-ib-ph"></span>' : `<button type="button" class="ms-ib${e.heard ? " on" : ""}" data-act="heard" data-v="${esc(e.id)}" title="${e.heard ? "Marked heard — click to take it back" : "Mark as heard"}" aria-label="Heard">${ic("check", 15)}</button>`}</div>
    </div>`;
  }
  const podsWait = () => (podsErr ? `<div class="ms-notice">${esc(podsErr)}</div>` : '<div class="ms-empty">Reading your shows…</div>');
  const refreshBtn = () => `<button type="button" class="ms-ghost" data-act="podsFresh" ${podsLoading ? "disabled" : ""} title="Read your shows on Spotify again">${podsLoading ? "Reading…" : "↻ Refresh"}</button>`;
  function vPodNew() {
    if (!pods) return podsWait();
    const list = pods.newEpisodes, from = new Set(list.map((e) => e.showId)).size;
    const head = `<div class="ms-vhead plain"><div><div class="ms-k">Podcasts</div><h2>New episodes</h2>
        <div class="ms-meta"><span>${list.length} from the last 14 days, not started</span>${list.length ? `<span>from ${from} of your ${pods.shows.length} shows</span>` : ""}<span>read ${ago(pods.at)}</span></div></div>
      <span class="grow"></span>${refreshBtn()}${list.length ? `<button type="button" data-act="allHeard">${ic("check", 14)}Mark all heard</button>` : ""}</div>`;
    if (!list.length) return head + `<div class="ms-notice">${ic("check", 16)}<span>Nothing new. ${K()} reads your shows every 30 minutes.</span></div>`;
    const days = [...new Set(list.map((e) => dayOf(e.releaseDate)))];
    return head + days.map((d) => `<div class="ms-day">${esc(d)}</div>${list.filter((e) => dayOf(e.releaseDate) === d).map((e) => epRow(e, { isNew: true })).join("")}`).join("");
  }
  function vPodCont() {
    if (!pods) return podsWait();
    const list = pods.continueListening;
    return `<div class="ms-vhead plain"><div><div class="ms-k">Podcasts</div><h2>Continue listening</h2>
        <div class="ms-meta"><span>Started and not finished — where Spotify says you stopped</span></div></div><span class="grow"></span>${refreshBtn()}</div>`
      + (list.length ? list.map((e) => epRow(e)).join("") : '<div class="ms-notice">Nothing started and left open.</div>');
  }
  // ── Kepler suggests ──
  const suggOpen = () => (sugg?.shown ?? []).filter((x) => x.status === "open").length;
  async function loadSugg() {
    try { sugg = await call("GET", "/spotify/podcasts/suggestions"); suggErr = null; } catch (e) { suggErr = e.message; }
    if (tab === "podcasts") { drawNav(); if (view === "psugg") drawMain(); }
    clearTimeout(suggPoll);
    if (sugg?.picking) suggPoll = setTimeout(loadSugg, 2500);
  }
  async function suggest() {
    try { sugg = await call("POST", "/spotify/podcasts/suggestions", { focus: sform.focus.trim() }); drawMain(); loadSugg(); } catch (e) { toast(e.message, true); }
  }
  async function decideSugg(id, action, reason) {
    busy = action === "follow" ? `sf${id}` : null;
    drawMain();
    try {
      sugg = await call("POST", `/spotify/podcasts/suggestions/${id}`, { action, reason });
      declining = null;
      toast(action === "follow" ? "Following — its new episodes show under New episodes" : `Noted — ${who()} won't suggest it again`);
      if (action === "follow") loadPods(true);
    } catch (e) { toast(e.message, true); }
    busy = null;
    drawMain(); drawNav();
  }
  const REASONS = ["Not my topic", "Too long", "Language", "Know it already", "Not now"];
  function sgCard(s) {
    const days = s.latestAt ? Math.round((Date.now() - Date.parse(`${s.latestAt}T12:00:00`)) / 86_400_000) : null;
    const fresh = days == null || Number.isNaN(days) ? "" : days <= 0 ? "new episode today" : days === 1 ? "new episode yesterday" : `new episode ${days} days ago`;
    const tags = [s.language?.toUpperCase(), s.cadence, s.avgMinutes ? `~${s.avgMinutes} min` : null].filter(Boolean);
    const acts = s.status === "followed"
      ? `<div class="ms-acts tight"><span class="ms-pill ok">${ic("check", 11)} following</span><span class="ms-hint">Its new episodes show under New episodes</span></div>`
      : declining === s.id
        ? `<div class="ms-hint">Why not? It won't come again, and the reason shapes the next round.</div><div class="ms-chips tight">${REASONS.map((r) => `<button type="button" data-act="sreason" data-v="${s.id}|${esc(r)}">${esc(r)}</button>`).join("")}<button type="button" class="ms-ghost" data-act="sdecline" data-v="">Cancel</button></div>`
        : `<div class="ms-acts tight"><button type="button" class="pri" data-act="sfollow" data-v="${s.id}" ${busy === `sf${s.id}` ? "disabled" : ""}>Follow</button><button type="button" data-act="sdecline" data-v="${s.id}">Not for me</button></div>`;
    return `<div class="ms-sg${s.status === "followed" ? " followed" : ""}">
      <div class="ms-sghd"><button type="button" class="ms-sgc" data-act="show" data-v="${esc(s.showId)}" title="Open the show">${cover(s.imageUrl, s.name, 72)}</button>
        <div><button type="button" class="ms-sgn" data-act="show" data-v="${esc(s.showId)}">${esc(s.name)}</button><span>${esc(s.publisher ?? "")}</span>
          <div class="ms-tags">${tags.map((t) => `<span class="ms-pill">${esc(t)}</span>`).join("")}</div>${fresh ? `<div class="ms-live">${ic("check", 11)} on Spotify · ${fresh}</div>` : ""}</div></div>
      ${s.why ? `<p class="ms-sgwhy">${esc(s.why)}</p>` : ""}
      ${s.because.length ? `<div class="ms-src">Because of ${s.because.map((b) => `<span>${esc(b)}</span>`).join("")}</div>` : ""}
      ${s.sample ? `<div class="ms-sample"><button type="button" class="ms-ib mid" data-act="playSample" data-v="${s.id}" title="Play its newest episode" aria-label="Play">${ic("play", 12)}</button><b title="${esc(s.sample.name)}">${esc(s.sample.name)}</b><span>${s.sample.durationMs ? hmin(s.sample.durationMs) : ""}</span></div>` : ""}
      ${acts}</div>`;
  }
  function vPodSugg() {
    if (!sugg) return suggErr ? `<div class="ms-notice">${esc(suggErr)}</div>` : '<div class="ms-empty">Loading…</div>';
    const head = `<div class="ms-vhead plain"><div><div class="ms-k ms-jv">✦ ${K()}</div><h2>${K()} suggests</h2>
        <div class="ms-meta"><span>From your shows, what you listen to, and what ${K()} knows of your work</span>${sugg.lastRoundAt ? `<span>last round ${ago(sugg.lastRoundAt)}</span>` : ""}<span>a new round every week</span></div></div></div>
      <div class="ms-ask"><input data-k="sfocus" value="${esc(sform.focus)}" placeholder="Something specific? — e.g. leadership, in German, under 40 minutes" autocomplete="off" aria-label="What to look for">
        <button type="button" class="pri" data-act="suggest" ${sugg.picking ? "disabled" : ""}><span>✦</span>${sugg.picking ? `${K()} looks…` : "Suggest"}</button></div>
      ${sugg.error ? `<div class="ms-notice bad">${esc(sugg.error)}</div>` : ""}`;
    const body = sugg.shown.length ? `<div class="ms-sgs">${sugg.shown.map(sgCard).join("")}</div>`
      : `<div class="ms-notice">${sugg.picking ? `${K()} is looking — about half a minute; each show is checked on Spotify first.` : "No suggestions yet. Ask for some, or wait for the week's round."}</div>`;
    const down = sugg.declined.length ? `<details class="ms-down"><summary>Turned down · ${sugg.declined.length}</summary><ul>${sugg.declined.map((d) => `<li>${esc(d.name)}${d.reason ? ` — ${esc(d.reason)}` : ""}</li>`).join("")}</ul></details>` : "";
    return head + body + down;
  }
  function vPodShow() {
    const pg = showPages.get(showId), s = pg?.show ?? pods?.shows.find((x) => x.id === showId);
    if (!s) return pg?.error ? `<div class="ms-notice">${esc(pg.error)}</div>` : '<div class="ms-empty">Loading…</div>';
    const followed = pg ? pg.show.followed : pods?.shows.some((x) => x.id === showId);
    const fresh = pods?.shows.find((x) => x.id === showId)?.newCount ?? 0;
    const follow = followed
      ? `<button type="button" class="${Date.now() < unfollowAsk ? "red" : ""}" data-act="unfollow" ${busy === "follow" ? "disabled" : ""}>${Date.now() < unfollowAsk ? "Unfollow — sure?" : `${ic("check", 14)}Following`}</button>`
      : `<button type="button" class="pri" data-act="follow" ${busy === "follow" ? "disabled" : ""}>Follow</button>`;
    const head = `<div class="ms-vhead ms-showhead">${cover(s.imageUrl, s.name, 132)}<div><div class="ms-k">Podcast${s.publisher ? ` · ${esc(s.publisher)}` : ""}</div><h2>${esc(s.name)}</h2>
        <div class="ms-meta">${s.totalEpisodes ? `<span>${s.totalEpisodes} episodes</span>` : ""}${fresh ? `<span>${fresh} new</span>` : ""}</div>
        ${s.description ? `<p>${esc(s.description)}</p>` : ""}<div class="ms-acts">${follow}</div></div></div>`;
    if (!pg || (pg.loading && !pg.episodes.length)) return head + '<div class="ms-empty">Loading the episodes…</div>';
    if (pg.error && !pg.episodes.length) return head + `<div class="ms-notice">${esc(pg.error)}</div>`;
    const isNew = new Set((pods?.newEpisodes ?? []).map((e) => e.id));
    return head + `<div class="ms-day">Episodes</div>${pg.episodes.map((e) => epRow(e, { isNew: isNew.has(e.id) })).join("")}
      ${pg.next != null ? `<button type="button" class="ms-more" data-act="moreEps" ${pg.loading ? "disabled" : ""}>${pg.loading ? "Loading…" : `${pg.episodes.length} of ${pg.total} — load more`}</button>` : ""}`;
  }

  // ── the right: what plays, what comes ──
  function drawSide() {
    if (!shaped) return;
    const st = music?.state;
    if (!st?.trackName) { redraw(".ms-side", `<div class="ms-k">Now playing</div><div class="ms-empty">${music?.devices?.length ? "Nothing playing." : "No Spotify device is open."}</div>`); return; }
    // An episode: what it is about (known when it is among the owner's shows' or the search's), and the next new ones.
    if (st.itemType === "episode") {
      const e = epOfUri(st.trackUri), more = (pods?.newEpisodes ?? []).filter((x) => x.uri !== st.trackUri).slice(0, 4);
      redraw(".ms-side", `<div class="ms-np"><div class="ms-k">Now playing</div>${cover(st.albumImageUrl, st.artistName || st.trackName, 280, "art")}
        <h4>${esc(st.trackName)}</h4><div class="by">${esc(st.artistName ?? "")}${e?.releaseDate ? ` · ${esc(dayOf(e.releaseDate))}` : ""}</div>
        ${e?.description ? `<div class="desc">${esc(e.description)}</div>` : ""}</div>
        ${more.length ? `<div><div class="ms-k">Next new episodes</div><div class="ms-qlist">${more.map((x) => `<button type="button" class="ms-qi" data-act="playEp" data-v="${esc(x.id)}" title="Play">${cover(x.imageUrl, x.showName || x.name, 34)}<span class="tt"><b>${esc(x.name)}</b><span>${esc(x.showName ?? "")}${x.durationMs ? ` · ${hmin(x.durationMs)}` : ""}</span></span></button>`).join("")}</div></div>` : ""}`);
      return;
    }
    const pick = music.pick;
    const rate = pick ? `<div class="ms-ctx"><span class="ms-k ms-jv">✦ ${K()}'s pick</span>${pick.reason ? `<span>${esc(pick.reason)}</span>` : ""}
      <div class="ms-rate">${Array.from({ length: 10 }, (_, i) => `<button type="button" data-act="rate" data-v="${i + 1}" aria-pressed="${pick.rating === i + 1}">${i + 1}</button>`).join("")}</div></div>` : "";
    const next = upNext?.length ? `<div><div class="ms-k">Up next</div><div class="ms-qlist">${upNext.map((t) => `<div class="ms-qi" title="${esc(t.reason ?? "")}">${cover(t.imageUrl, t.albumName || t.artistName, 34)}<span class="tt"><b>${esc(t.name)}</b><span>${esc(t.artistName)}</span></span></div>`).join("")}</div></div>` : "";
    redraw(".ms-side", `<div class="ms-np"><div class="ms-k">Now playing</div>${cover(st.albumImageUrl, st.albumName || st.trackName, 280, "art")}
      <h4>${esc(st.trackName)}</h4><div class="by">${esc(st.artistName ?? "")}${st.albumName ? ` · ${esc(st.albumName)}` : ""}</div>${rate}</div>${next}`);
  }

  // ── the bottom: the player ──
  function drawPlayer() {
    if (!shaped) return;
    const st = music?.state, devices = music?.devices ?? [], active = devices.find((d) => d.isActive);
    // This PC (api/spotify.js here): named so while its Spotify runs, else offered to start it.
    const here = music?.here, offerHere = here && !here.deviceId;
    const track = st?.trackUri?.startsWith("spotify:track:");
    const at = st?.durationMs ? Math.min(1, (st.progressMs ?? 0) / st.durationMs) : 0;
    const left = st?.trackName
      ? `${cover(st.albumImageUrl, st.albumName || st.trackName, 46)}<span class="tt"><b title="${esc(st.trackName)}">${esc(st.trackName)}</b><span>${esc(st.artistName ?? "")}</span></span>
        ${track ? `<button type="button" class="ms-ib${music.liked ? " liked" : ""}" data-act="likeNow" title="${music.liked ? "In your liked songs" : "Save to your liked songs"}" aria-label="Like">${ic("heart", 15)}</button><button type="button" class="ms-ib" data-act="addNow" title="Add to playlist…" aria-label="Add to playlist">${ic("plus", 15)}</button>` : ""}`
      : `<span class="ms-hint">${devices.length ? "Nothing playing" : "No Spotify device is open"}</span>`;
    const radio = music?.radio, episode = st?.itemType === "episode";
    const playBtn = `<button type="button" class="ms-ib big" data-act="ctl" data-v="${st?.isPlaying ? "pause" : "play"}" title="${st?.isPlaying ? "Pause" : "Play"}" aria-label="${st?.isPlaying ? "Pause" : "Play"}">${ic(st?.isPlaying ? "pause" : "play", 15)}</button>`;
    // An episode: back 15 s and on 30 s where a track has shuffle and its neighbours.
    const ctls = episode
      ? `<button type="button" class="ms-ib" data-act="seek" data-v="-15000" title="Back 15 s" aria-label="Back 15 seconds">${ic("back", 18)}</button>${playBtn}
         <button type="button" class="ms-ib" data-act="seek" data-v="30000" title="On 30 s" aria-label="Forward 30 seconds">${ic("fwd", 18)}</button>`
      : `<button type="button" class="ms-ib${st?.shuffleState ? " on" : ""}" data-act="ctl" data-v="shuffle" title="Shuffle ${st?.shuffleState ? "on" : "off"}" aria-label="Shuffle">${ic("shuffle", 15)}</button>
         <button type="button" class="ms-ib" data-act="ctl" data-v="previous" title="Previous" aria-label="Previous">${ic("prev", 15)}</button>${playBtn}
         <button type="button" class="ms-ib" data-act="ctl" data-v="next" title="Next" aria-label="Next">${ic("next", 15)}</button>`;
    redraw(".ms-player", `<div class="ms-cur">${left}</div>
      <div class="ms-mid"><div class="ms-ctl">${ctls}</div>
        <div class="ms-prog"><span data-mu-at>${mmss(st?.progressMs)}</span><div class="ms-pbar mu-bar" data-act="seekTo" title="${st?.durationMs ? "Click to go there" : ""}"><i style="width:${at * 100}%"></i></div><span>${mmss(st?.durationMs)}</span></div></div>
      <div class="ms-rt">${radio ? `<button type="button" class="ms-chip${radio.on ? " on" : ""}" data-act="view" data-v="radio" title="${K()} Radio">✦ Radio</button>` : ""}
        ${devices.length || offerHere ? `<label class="ms-dev" title="The device Spotify plays on">${ic("device", 15)}<select data-k="dev" aria-label="Device">${active ? "" : '<option value="">Pick a device</option>'}${devices.map((d) => `<option value="${esc(d.id)}"${d.isActive ? " selected" : ""}>${esc(d.id === here?.deviceId ? `This PC · ${d.name}` : d.name)}</option>`).join("")}${offerHere ? '<option value="here">This PC — start Spotify</option>' : ""}</select></label>` : ""}
        ${active?.volumePercent != null ? `<span class="ms-vol">${ic("vol", 15)}<input type="range" min="0" max="100" value="${active.volumePercent}" data-k="vol" aria-label="Volume"></span>` : ""}</div>`);
  }

  // ── over it: the add menu, the delete question ──
  function drawLayer() {
    const layer = $(".ms-layer");
    if (!layer) return;
    if (modal) {
      const items = modal.ids.map(plOf).filter(Boolean);
      layer.innerHTML = `<div class="ms-scrim" data-act="scrim"><div class="ms-modal" role="dialog" aria-modal="true" aria-label="Remove playlists">
        <h3>Remove ${items.length === 1 ? `“${esc(items[0].name)}”` : `${items.length} playlists`}?</h3>
        <ul>${items.map((p) => `<li>${plCover(p, 30)}<span class="tt"><b>${esc(p.name)}</b><span>${own(p) || p.kind === "radio" ? "Deleted from your library" : `Unfollowed — it stays with ${esc(p.ownerName || "its owner")}`}</span></span></li>`).join("")}</ul>
        ${items.some((p) => own(p) || p.kind === "radio") ? '<div class="ms-hint">Spotify can bring a deleted playlist back for 90 days: your account page › Recover playlists.</div>' : ""}
        <div class="ms-foot"><button type="button" data-act="close">Cancel</button><button type="button" class="red" data-act="confirmDel" ${busy === "del" ? "disabled" : ""}>${ic("trash", 14)}${busy === "del" ? "Removing…" : `Remove${items.length > 1 ? ` ${items.length}` : ""}`}</button></div></div></div>`;
      layer.querySelector(".red")?.focus();
      return;
    }
    if (!pop) { layer.innerHTML = ""; return; }
    const t = pop.track, mine = (lib?.playlists ?? []).filter((p) => own(p));
    const opts = mine.map((p) => `<button type="button" class="ms-opt" data-act="addPick" data-v="${esc(p.id)}">${plCover(p, 28)}<span class="tt"><b>${esc(p.name)}</b><span>${p.trackCount} tracks${p.isPublic ? " · public" : ""}</span></span></button>`).join("");
    layer.innerHTML = `<div class="ms-pop" style="left:${pop.x}px;top:${pop.y}px">
      <div class="ms-ph2">Add <b>${esc(t.name)}</b> to</div>
      <input data-k="popf" placeholder="Find a playlist…" autocomplete="off">
      <button type="button" class="ms-opt" data-act="addLiked"><span class="ms-cover liked" style="--s:28px">${ic("heart", 13)}</span><span class="tt"><b>Liked songs</b><span>${t.liked ? "already in it" : `${lib?.likedTotal ?? ""} tracks`}</span></span></button>
      <div class="ms-sepr"></div><div class="ms-plist">${opts || '<div class="ms-empty">No playlists of yours yet.</div>'}</div><div class="ms-sepr"></div>
      ${pop.naming ? `<input data-k="newpl" placeholder="Name of the new playlist — Enter" autocomplete="off">` : `<button type="button" class="ms-opt" data-act="newPl"><span class="ms-cover blank" style="--s:28px">${ic("plus", 13)}</span><span class="tt"><b>New playlist…</b><span>with this track</span></span></button>`}</div>`;
    const el = layer.querySelector(".ms-pop"), box = root.getBoundingClientRect();
    if (el.offsetTop + el.offsetHeight > box.height - 8) el.style.top = `${Math.max(8, pop.y - el.offsetHeight - 40)}px`;
    layer.querySelector(pop.naming ? '[data-k="newpl"]' : '[data-k="popf"]')?.focus();
  }
  function openAdd(track, btn) {
    const r = btn.getBoundingClientRect(), box = root.getBoundingClientRect();
    pop = { track, x: Math.max(8, Math.min(box.width - 300, r.right - box.left - 290)), y: r.bottom - box.top + 6, naming: false };
    modal = null;
    drawLayer();
  }

  let toastTimer = null;
  function toast(text, bad = false) {
    const el = $(".ms-toast");
    if (!el) return;
    el.textContent = text;
    el.classList.toggle("bad", bad);
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 5000 : 2600);
  }
  const say = (p, okText) => p.then((r) => { if (okText) toast(typeof okText === "function" ? okText(r) : okText); return r; }).catch((e) => { toast(e.message, true); throw e; });

  // ── what the owner does ──
  // An episode: from where the owner stopped, unless the owner finished it.
  function playEp(id) {
    const e = epOf(id);
    if (!e) return;
    say(call("POST", "/spotify/play", { uris: [e.uri], positionMs: e.fullyPlayed ? 0 : e.resumeMs }), `Playing ${e.name}`).catch(() => {});
  }
  function queueEp(id) {
    const e = epOf(id);
    if (e) say(call("POST", "/spotify/queue", { uris: [e.uri] }), "Plays after this one").catch(() => {});
  }
  // Heard is Kepler's own (Spotify has no "mark as played"): shown at once, then the owner's shows read again for the counts.
  async function setHeard(ids, heard) {
    const mark = (e) => { if (ids.includes(e.id)) e.heard = heard; };
    for (const list of [pods?.newEpisodes, pods?.continueListening, search.data?.episodes, ...[...showPages.values()].map((p) => p.episodes)]) (list ?? []).forEach(mark);
    drawMain();
    try { await call("POST", "/spotify/podcasts/heard", { ids, heard }); } catch (e) { toast(e.message, true); }
    if (ids.length > 1) toast(`${ids.length} marked as heard`);
    loadPods();
  }
  async function follow(on) {
    const id = showId;
    unfollowAsk = 0;
    busy = "follow"; drawMain();
    try {
      await call("POST", "/spotify/podcasts/follow", { id, on });
      toast(on ? "Following — its new episodes show under New episodes" : "Unfollowed");
      showPages.delete(id);
      await loadPods();
      if (view === "pshow" && showId === id) loadShow(id);
    } catch (e) { toast(e.message, true); }
    busy = null;
  }
  async function playPlaylist(p, shuffle) {
    await say(call("POST", "/spotify/play", { contextUri: p.uri, shuffle, total: p.trackCount }), `${shuffle ? "Shuffling" : "Playing"} ${p.name}`).catch(() => {});
  }
  async function playRow(uri, row) {
    const i = Number(row?.dataset.i ?? 0);
    const body = view === "playlist" ? { contextUri: plOf(plId)?.uri, offsetUri: uri }
      : view === "liked" ? { uris: (pages.get("liked")?.tracks ?? []).slice(i, i + 50).map((t) => t.uri) }
        : view === "radio" ? { contextUri: lib?.playlists.find((p) => p.kind === "radio")?.uri, offsetUri: uri }
          : { uris: [uri] };
    await say(call("POST", "/spotify/play", body)).catch(() => {});
  }
  async function like(t) {
    const liked = !t.liked;
    t.liked = liked;
    for (const pg of pages.values()) for (const x of pg.tracks ?? []) if (x.uri === t.uri) x.liked = liked;
    if (lib) lib.likedTotal += liked ? 1 : -1;
    pages.delete("liked");
    drawMain();
    await say(call("POST", "/spotify/like", { uri: t.uri, liked }), liked ? "Saved to your liked songs" : "Removed from your liked songs").catch(() => { t.liked = !liked; drawMain(); });
  }
  async function addTo(id, track) {
    const p = plOf(id);
    pop = null; drawLayer();
    try {
      const r = await call("POST", `/spotify/playlists/${encodeURIComponent(id)}/tracks`, { uris: [track.uri] });
      toast(r.added ? `Added to ${p?.name ?? "the playlist"}` : `Already in ${p?.name ?? "the playlist"}`);
      if (r.added && p) { p.trackCount += 1; pages.delete(id); drawNav(); if (view === "playlist" && plId === id) loadPage(id); }
    } catch (e) { toast(e.message, true); }
  }
  async function newPlaylist(name, track) {
    pop = null; drawLayer();
    try {
      const r = await call("POST", "/spotify/playlists", { name, uris: [track.uri] });
      toast(`New playlist “${r.name}”`);
      await loadLib();
    } catch (e) { toast(e.message, true); }
  }
  async function removeTrack(uri) {
    const p = plOf(plId), pg = pages.get(plId);
    if (!p || !pg) return;
    pg.tracks = pg.tracks.filter((t) => t.uri !== uri);
    p.trackCount = Math.max(0, p.trackCount - 1);
    drawMain(); drawNav();
    await say(call("DELETE", `/spotify/playlists/${encodeURIComponent(p.id)}/tracks`, { uris: [uri] }), "Removed from the playlist").catch(() => { pages.delete(plId); loadPage(plId); });
  }
  async function confirmDelete() {
    busy = "del"; drawLayer();
    const done = [], failed = [];
    for (const id of modal.ids) {
      try { await call("DELETE", `/spotify/playlists/${encodeURIComponent(id)}`); done.push(id); } catch (e) { failed.push(`${plOf(id)?.name}: ${e.message}`); }
    }
    busy = null; modal = null; drawLayer();
    for (const id of done) { sel.delete(id); pages.delete(id); }
    if (lib) lib.playlists = lib.playlists.filter((p) => !done.includes(p.id));
    if (done.includes(plId) && view === "playlist") go("playlists");
    else { drawNav(); drawMain(); }
    if (failed.length) toast(failed.join(" · "), true);
    else toast(done.length === 1 ? "Playlist removed" : `${done.length} playlists removed`);
  }
  async function rename(name) {
    const p = plOf(plId);
    renaming = false;
    if (!p || !name.trim() || name.trim() === p.name) { drawMain(); return; }
    const old = p.name;
    p.name = name.trim();
    drawMain(); drawNav();
    await say(call("PUT", `/spotify/playlists/${encodeURIComponent(p.id)}`, { name: p.name }), "Renamed").catch(() => { p.name = old; drawMain(); drawNav(); });
  }
  // The radio by hand: five more picks
  // onto its end, or new picks for what waits (playing, the song on and the next stay). Each about half a minute.
  function radioPicksButtons(fresh = true) {
    // The radio picking on its own counts as busy: a click then would only share its pick.
    const at = busy ?? (music?.radio?.picking ? "radioMore" : null);
    const b = (act, label, title) => `<button type="button" data-act="${act}" ${at ? "disabled" : ""} title="${title}"><span class="ms-jv">✦</span>${at === act ? `${K()} picks…` : label}</button>`;
    return b("radioMore", "5 more", `Five more picks onto ${K()} Radio's playlist`)
      + (fresh ? b("radioFresh", "New picks", "What waits picked anew — playing, the song on and the next stay") : "");
  }
  async function radioPicks(act) {
    if (busy) return;
    busy = act; drawMain();
    try {
      const r = await call("POST", act === "radioMore" ? "/spotify/radio/more" : "/spotify/radio/fresh", act === "radioMore" ? { count: 5 } : {});
      toast(r.added ? `${who()} Radio: ${r.added} new pick${r.added === 1 ? "" : "s"}${r.dropped ? `, ${r.dropped} waiting ones replaced` : ""}` : `${who()} picked nothing — the genres changed meanwhile; try again`, !r.added);
      const rp = lib?.playlists.find((p) => p.kind === "radio");
      if (rp) { rp.trackCount += (r.added ?? 0) - (r.dropped ?? 0); pages.delete(rp.id); }
    } catch (e) { toast(e.message, true); }
    busy = null;
    loadRadioQ();
    drawMain(); drawNav();
    if (view === "playlist" && plOf(plId)?.kind === "radio") loadPage(plId);
  }
  async function moreLikeThese() {
    const p = plOf(plId);
    if (!p) return;
    busy = "more"; drawMain();
    try {
      const r = await call("POST", `/spotify/playlists/${encodeURIComponent(p.id)}/more`, { count: 10 });
      toast(`${who()} added ${r.added} tracks`);
      p.trackCount += r.added;
      pages.delete(p.id);
    } catch (e) { toast(e.message, true); }
    busy = null;
    if (view === "playlist" && plId === p.id) { drawMain(); loadPage(p.id); }
    drawNav();
  }
  async function build() {
    const body = { genres: [...form.genres], count: form.count, words: form.words.trim(), name: form.name.trim() };
    try {
      if (draft?.id && draft.status !== "saved") call("DELETE", `/spotify/drafts/${draft.id}`).catch(() => {});
      draft = await call("POST", "/spotify/drafts", body);
      drawDraft();
      followDraft();
    } catch (e) { toast(e.message, true); }
  }
  async function dropPick(uri) {
    try { draft = await call("POST", `/spotify/drafts/${draft.id}/drop`, { uri }); drawDraft(); followDraft(); } catch (e) { toast(e.message, true); }
  }
  async function saveDraft() {
    busy = "save"; drawDraft();
    try {
      draft = await call("POST", `/spotify/drafts/${draft.id}/save`, { name: form.name.trim() });
      toast(`Saved to Spotify: ${draft.playlist.name}`);
      form.name = ""; form.words = "";
      await loadLib();
    } catch (e) { toast(e.message, true); }
    busy = null;
    drawDraft();
  }
  // The radio's genres as the owner set them: shown at once, then to Kepler (as the widget did).
  function setRadioGenres(genres, custom) {
    music.radio = { ...music.radio, genres, custom };
    drawMain(); drawNav();
    ctl("genres", { genres, custom });
  }
  function radioGenre(g, drop) {
    const { genres, custom } = music.radio;
    if (drop) setRadioGenres(genres.filter((x) => x !== g), custom.filter((x) => x !== g));
    else setRadioGenres(genres.includes(g) ? genres.filter((x) => x !== g) : [...genres, g], custom);
  }
  function addRadioGenre(text) {
    const r = music?.radio, typed = text.trim();
    if (!r || !typed) return;
    const g = [...r.fixed, ...r.custom].find((x) => x.toLowerCase() === typed.toLowerCase()) ?? typed;
    setRadioGenres(r.genres.includes(g) ? r.genres : [...r.genres, g], r.fixed.includes(g) || r.custom.includes(g) ? r.custom : [...r.custom, g]);
  }
  function rate(n) {
    const pick = music?.pick, uri = music?.state?.trackUri;
    if (!pick || !uri) return;
    const rating = pick.rating === n ? null : n;
    music.pick = { ...pick, rating };
    drawSide(); if (view === "radio") drawMain();
    ctl("rate", { uri, rating });
  }

  function onClick(e) {
    const b = e.target.closest("[data-act]");
    if (!b || !root.contains(b)) { if (pop && !e.target.closest(".ms-pop")) { pop = null; drawLayer(); } return; }
    const act = b.dataset.act, v = b.dataset.v, row = b.closest("[data-uri]"), uri = row?.dataset.uri;
    if (pop && !b.closest(".ms-pop") && act !== "add" && act !== "addNow") { pop = null; drawLayer(); }
    switch (act) {
      case "setup": setUp?.(); break;
      case "connect": connecting = true; post({ type: "orbit:mediaConnect" }); drawSignIn(); setTimeout(() => { connecting = false; if (signedOut() && active()) drawSignIn(); }, 180_000); break;
      case "view": go(v); break;
      case "pl": go("playlist", v); break;
      case "openPl": { const x = search.data?.playlists.find((p) => p.id === v); if (x && !plOf(v)) strays.set(v, { ...x, kind: "followed", description: "", isPublic: true }); go("playlist", v); break; }
      case "plf": plf = v; drawMain(); break;
      case "sf": search.filter = v; drawMain(); break;
      case "sel": e.stopPropagation(); if (sel.has(v)) sel.delete(v); else sel.add(v); drawMain(); break;
      case "selNone": sel.clear(); drawMain(); break;
      case "delSel": modal = { ids: [...sel] }; pop = null; drawLayer(); break;
      case "delOne": e.stopPropagation(); modal = { ids: [v] }; pop = null; drawLayer(); break;
      case "confirmDel": confirmDelete(); break;
      case "close": modal = null; drawLayer(); break;
      case "scrim": if (e.target === b) { modal = null; drawLayer(); } break;
      case "playPl": { e.stopPropagation(); const p = plOf(v ?? plId); if (p) playPlaylist(p, v ? undefined : false); break; }
      case "shufflePl": { const p = plOf(plId); if (p) playPlaylist(p, true); break; }
      case "playLiked": { const ts = pages.get("liked")?.tracks ?? []; if (ts.length) say(call("POST", "/spotify/play", { uris: ts.slice(0, 50).map((t) => t.uri) }), "Playing your liked songs").catch(() => {}); break; }
      case "playRow": playRow(uri, row); break;
      case "playCtx": say(call("POST", "/spotify/play", { contextUri: v })).catch(() => {}); break;
      case "like": { const t = trackOf(uri); if (t) like(t); break; }
      case "add": { const t = trackOf(uri); if (t) openAdd(t, b); break; }
      case "addNow": { const st = music?.state; if (st?.trackUri) openAdd({ uri: st.trackUri, name: st.trackName, liked: music.liked }, b); break; }
      case "likeNow": ctl("like", { uri: music?.state?.trackUri, liked: !music?.liked }); break;
      case "addPick": addTo(v, pop.track); break;
      case "addLiked": { const t = pop.track; pop = null; drawLayer(); if (!t.liked) like(trackOf(t.uri) ?? t); else toast("Already in your liked songs"); break; }
      case "newPl": pop.naming = true; drawLayer(); break;
      case "rm": removeTrack(uri); break;
      case "rename": renaming = true; drawMain(); $(".ms-rename")?.select(); break;
      case "more": moreLikeThese(); break;
      case "radioMore": case "radioFresh": radioPicks(act); break;
      case "morePage": loadPage(view === "liked" ? "liked" : plId, true); break;
      case "reconnect": post({ type: "orbit:mediaConnect" }); toast("Spotify asks in your browser — confirm there, the button goes once it is done"); watchScopes(); break;
      case "g": if (e.target.closest('[data-act="dropOwn"]')) break; if (form.genres.has(v)) form.genres.delete(v); else form.genres.add(v); drawMain(); break;
      case "dropOwn": e.stopPropagation(); form.own = form.own.filter((g) => g !== v); form.genres.delete(v); drawMain(); break;
      case "count": form.count = Number(v); drawMain(); break;
      case "build": build(); break;
      case "dropPick": dropPick(uri); break;
      case "saveDraft": saveDraft(); break;
      case "discard": call("DELETE", `/spotify/drafts/${draft.id}`).catch(() => {}); draft = null; clearTimeout(draftPoll); drawDraft(); break;
      case "rg": if (e.target.closest('[data-act="rgDrop"]')) break; radioGenre(v, false); break;
      case "rgDrop": e.stopPropagation(); radioGenre(v, true); break;
      case "rate": rate(Number(v)); break;
      case "ctl": ctl(v, v === "shuffle" ? { on: !music?.state?.shuffleState } : {}); break;
      case "tab": go(lastView[v]); break;
      case "show": go("pshow", v); break;
      case "podsFresh": loadPods(true); break;
      case "playEp": playEp(v); break;
      case "queueEp": queueEp(v); break;
      case "heard": { const ep = epOf(v); if (ep) setHeard([v], !ep.heard); break; }
      case "allHeard": setHeard((pods?.newEpisodes ?? []).map((x) => x.id), true); break;
      case "follow": follow(true); break;
      // Unfollow asks once: the button turns red for 4 s, a second click lets the show go.
      case "unfollow": if (Date.now() < unfollowAsk) follow(false); else { unfollowAsk = Date.now() + 4000; drawMain(); setTimeout(() => { if (view === "pshow") drawMain(); }, 4100); } break;
      case "moreEps": loadShow(showId, true); break;
      case "seek": ctl("seek", { deltaMs: Number(v) }); break;
      case "suggest": suggest(); break;
      case "sfollow": decideSugg(Number(v), "follow"); break;
      // Not for me: the reasons open on the card; one of them turns it down (an empty one closes them again).
      case "sdecline": declining = v ? Number(v) : null; drawMain(); break;
      case "sreason": { const [id, r] = v.split("|"); decideSugg(Number(id), "decline", r); break; }
      case "playSample": { const sg = sugg?.shown.find((x) => x.id === Number(v)); if (sg?.sample) say(call("POST", "/spotify/play", { uris: [sg.sample.uri] }), `Playing ${sg.sample.name}`).catch(() => {}); break; }
      case "seekTo": {
        const d = music?.state?.durationMs, r = b.getBoundingClientRect();
        if (d && r.width) say(call("POST", "/spotify/seek", { positionMs: Math.round(((e.clientX - r.left) / r.width) * d) })).catch(() => {});
        break;
      }
    }
  }
  function onKey(e) {
    const k = e.target.dataset?.k;
    if (e.key !== "Enter" || !k) return;
    const val = e.target.value;
    if (k === "q") { e.preventDefault(); runSearch(val); }
    else if (k === "own" && val.trim()) { e.preventDefault(); const g = val.trim(); if (!form.own.includes(g)) form.own.push(g); form.genres.add(g); e.target.value = ""; drawMain(); }
    else if (k === "rgOwn" && val.trim()) { e.preventDefault(); e.target.value = ""; addRadioGenre(val); }
    else if (k === "rename") { e.preventDefault(); rename(val); }
    else if (k === "newpl" && val.trim()) { e.preventDefault(); newPlaylist(val.trim(), pop.track); }
    else if (k === "sfocus") { e.preventDefault(); suggest(); }
  }
  function onInput(e) {
    const k = e.target.dataset?.k;
    if (k === "words" || k === "name") {
      form[k] = e.target.value;
      if (k === "words") { const b = $('[data-act="build"]'); if (b) b.disabled = !(form.genres.size || form.words.trim()) || draft?.status === "picking"; }
      if (k === "name" && draft) { const t = $(".ms-dh b"); if (t) t.textContent = `Draft · “${form.name.trim() || draft.name}”`; }
    }
    if (k === "count") { const n = Number(e.target.value); if (n >= 5 && n <= 100) form.count = Math.round(n); }
    if (k === "sfocus") sform.focus = e.target.value;
    if (k === "popf") { const f = e.target.value.toLowerCase(); root.querySelectorAll(".ms-plist .ms-opt").forEach((o) => { o.hidden = !o.textContent.toLowerCase().includes(f); }); }
  }
  function onChange(e) {
    const k = e.target.dataset?.k;
    if (k === "vol") ctl("volume", { percent: Number(e.target.value) });
    if (k === "dev" && e.target.value) e.target.value === "here" ? ctl("here") : ctl("transfer", { deviceId: e.target.value });
    if (k === "count") drawMain();
  }

  return {
    render() {
      if (!active()) return;
      if (signedOut()) { drawSignIn(); return; }
      shape();
      if (!lib && !libLoading) loadLib();
      if (!pods && !podsLoading) loadPods();
      if (!sugg) loadSugg();
      drawTabs(); drawNav(); drawMain(); drawSide(); drawPlayer(); drawLayer();
      if (view === "playlist" && plId) loadPage(plId);
      if (view === "liked") loadPage("liked");
      if (view === "radio") loadRadioQ();
      if (view === "pshow" && showId) loadShow(showId);
      if (music?.state?.trackUri && upNextFor !== music.state.trackUri) { upNextFor = music.state.trackUri; loadUpNext(); }
    },
    receive(m) {
      const p = pending.get(m.req);
      if (!p) return;
      pending.delete(m.req);
      if (m.ok) p.ok(m.data); else p.fail(Object.assign(new Error(m.error), { code: m.code, status: m.status }));
    },
    // The orbit's read of the player: the bar, what plays, the row that plays.
    player(m) {
      const before = music?.state?.trackUri, wasOut = signedOut(), radioBefore = music?.radio;
      music = m ? { ...m, radio: m.radio ? { ...m.radio } : null } : null;
      if (signedOut()) { if (active() && !wasOut) drawSignIn(); return; }
      // Just signed in: the station from the start.
      if (wasOut) { connecting = false; lib = libErr = pods = podsErr = sugg = suggErr = null; if (active()) this.render(); return; }
      if (!shaped || !active()) return;
      drawPlayer(); drawSide();
      const uri = music?.state?.trackUri;
      root.querySelectorAll(".ms-tr").forEach((r) => { const on = r.dataset.uri === uri; r.classList.toggle("playing", on); r.classList.toggle("paused", on && !music.state.isPlaying); });
      if (uri && uri !== upNextFor) { upNextFor = uri; loadUpNext(); }
      const radio = music?.radio;
      if (radioBefore && radio && radio.rev !== radioBefore.rev) rereadRadio();
      else if (uri !== before && view === "radio") loadRadioQ();
      // Its picking began or ended: the placeholder rows and the buttons follow.
      if (radioBefore && radio && radio.picking !== radioBefore.picking && (view === "radio" || (view === "playlist" && plOf(plId)?.kind === "radio"))) drawMain();
      if (view === "radio" || view === "create") drawNav();
      // An episode's row shows it playing (its button Pause); the tab's count follows the widget's until the owner's shows are read.
      const sig = `${uri}|${!!music?.state?.isPlaying}`;
      if (sig !== epSig && (POD_VIEWS.has(view) || view === "search")) { epSig = sig; drawMain(); }
      drawTabs();
    },
    note(text, bad) { if (shaped && active()) toast(text, bad); },
    // The widget's line of new episodes: straight to them.
    open(v) { if (shaped) go(v); else { view = v; tab = POD_VIEWS.has(v) ? "podcasts" : "music"; } },
    // Esc: the delete question, the add menu, a rename — then the station's.
    escape() {
      if (modal) { modal = null; drawLayer(); return true; }
      if (pop) { pop = null; drawLayer(); return true; }
      if (renaming) { renaming = false; drawMain(); return true; }
      return false;
    },
  };
}
