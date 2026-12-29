// media/walk.js — a walk through a change (assistant/walkTool.js): the session that made it goes from place to place in the
// real diff and says why, its voice with it. Over the chat, on the phone too. What is spoken stands below the code, so it
// goes without sound as well; a tap on the code holds it, a question goes into the chat with the place it is about.
//   mount({ chat, post, wait, about }) — chat: the chat's element; post: to its host (walk, walkVoice, walkSounds); wait(on): the
// voices and the open microphones of the page rest meanwhile; about(text): into the composer.
// again(): the session's stream began anew, what was on its way is asked for once more.
(() => {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const SPEEDS = [1, 1.25, 1.5], A_BREATH = 400, SECOND = 15; // SECOND: characters read in one, where there is no sound
  const ICON = {
    play: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><path d="M7 4.8v14.4a1 1 0 0 0 1.5.86l12-7.2a1 1 0 0 0 0-1.72l-12-7.2A1 1 0 0 0 7 4.8z"/></svg>',
    pause: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4.5" width="4.2" height="15" rx="1.2"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.2"/></svg>',
  };
  const mins = (s) => (s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} min`);

  // Its card in the chat.
  const card = (it) => (it.walk.gone ? `<div class="wk-card gone"><b>${esc(it.walk.title)}</b><span>The change it walks through is no longer there</span></div>`
    : `<button type="button" class="wk-card" data-walk="${esc(it.id)}"><i>${ICON.play}</i><span><b>${esc(it.walk.title)}</b><small>${it.walk.places} place${it.walk.places === 1 ? "" : "s"} in ${it.walk.files} file${it.walk.files === 1 ? "" : "s"} · about ${mins(it.walk.seconds)}</small></span></button>`);

  function mount({ chat, post, wait = () => {}, about = () => {} }) {
    const el = document.createElement("section");
    el.className = "wk";
    el.hidden = true;
    el.tabIndex = -1;
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-label", "A walk through the change");
    el.innerHTML = `<div class="wk-bars"></div><header><div><b class="wk-title"></b><small class="wk-file"></small></div><button type="button" class="wk-x" data-close title="Close (Esc)" aria-label="Close">×</button></header>
      <main class="wk-code"><div class="cg-diff"></div></main><div class="wk-end" hidden></div>
      <footer><p class="wk-say" aria-live="polite"></p><div class="wk-ctl"><button type="button" class="wk-speed" title="How fast it speaks"></button><button type="button" data-go="-1" aria-label="The place before">‹</button><button type="button" class="wk-play" aria-label="Play"></button><button type="button" data-go="1" aria-label="The next place">›</button><button type="button" class="wk-ask">Ask about this</button></div></footer>`;
    chat.append(el);
    const $ = (s) => el.querySelector(s), code = $(".wk-code"), diff = $(".cg-diff"), sound = new Audio();
    let id = null, walk = null, at = 0, playing = false, speed = 1, timer = 0, from = 0, long = 0, raf = 0;
    const heard = new Map(); // a place's number → its sound as a data URL, null while it is made, false where there is none
    try { speed = SPEEDS.includes(Number(localStorage.getItem("kepler.walk"))) ? Number(localStorage.getItem("kepler.walk")) : 1; } catch { /* storage off */ }

    const words = (n) => (n < walk.steps.length ? walk.steps[n].say : walk.open);
    const fetchVoice = (n) => { if (walk && n <= walk.steps.length && !heard.has(n)) { heard.set(n, null); post({ type: "walkVoice", id, n }); } };

    // ── a place ──
    function draw() {
      const last = at === walk.steps.length, s = walk.steps[at];
      $(".wk-end").hidden = !last;
      code.hidden = last;
      $(".wk-say").textContent = last ? "" : s.say;
      $(".wk-say").hidden = last;
      $(".wk-ask").hidden = last;
      if (last) {
        $(".wk-file").textContent = "";
        $(".wk-end").innerHTML = `<small>What is not certain</small><p>${esc(walk.open)}</p>${walk.rest.length ? `<small>Also changed</small><ul>${walk.rest.slice(0, 12).map((f) => `<li>${esc(f)}</li>`).join("")}${walk.rest.length > 12 ? `<li>and ${walk.rest.length - 12} more</li>` : ""}</ul>` : ""}`;
        return;
      }
      $(".wk-file").innerHTML = `${esc(s.path)} ${s.adds ? `<span class="cg-a">+${s.adds}</span>` : ""}${s.dels ? `<span class="cg-d">−${s.dels}</span>` : ""}`;
      window.KeplerDiff.draw(diff, window.KeplerDiff.compare(s.before, s.after, s.path), { expanded: { has: () => true } });
      // The numbers of the whole file, and the lines that are meant in the light.
      let first = null, end = null;
      for (const r of diff.children) {
        const n = r.querySelector(".ln"), old = r.classList.contains("d"), line = Number(n.textContent) - 1 + (old ? s.atA : s.atB);
        n.textContent = line + 1;
        const lit = (s.side === "a") === old && line >= s.from && line <= s.to;
        r.classList.toggle("lit", lit);
        if (lit) { first ??= r; end = r; }
      }
      // What went between the lines that are meant belongs to them.
      for (let r = first; r && r !== end; r = r.nextElementSibling) r.classList.add("lit");
      for (let r = first?.previousElementSibling; r?.classList.contains("d") && s.side === "b"; r = r.previousElementSibling) r.classList.add("lit");
      const top = (first?.offsetTop ?? 0) - diff.offsetTop, h = (end?.offsetTop ?? 0) + (end?.offsetHeight ?? 0) - (first?.offsetTop ?? 0);
      code.scrollTo({ top: Math.max(0, top - Math.max(24, (code.clientHeight - h) * .4)) });
      diff.classList.remove("in"); void diff.offsetWidth; diff.classList.add("in");
    }
    function bars() {
      $(".wk-bars").innerHTML = Array.from({ length: walk.steps.length + 1 }, (_, i) => `<button type="button" data-to="${i}" aria-label="Place ${i + 1}"><i></i></button>`).join("");
    }
    const speaks = () => sound.dataset.n === `${id}:${at}`; // what is in the player is this place's, not the one's before it or the silence it began with
    function progress() {
      cancelAnimationFrame(raf);
      const part = playing ? Math.min(1, speaks() ? sound.currentTime / (sound.duration || 1e9) : long ? (performance.now() - from) / long : 0) : null;
      [...$(".wk-bars").children].forEach((b, i) => { if (i !== at) b.firstChild.style.width = i < at ? "100%" : "0"; else if (part !== null) b.firstChild.style.width = `${part * 100}%`; });
      if (playing) raf = requestAnimationFrame(progress);
    }

    // ── playing ──
    // Playing or not: the page's voices and microphones rest, the phone's screen stays on, and Kepler knows how long it will be
    // heard, so nobody begins in between (assistant/floor.js) — a little longer than this place, but for the last.
    function set(on) { playing = on; wait(on); window.keplerApp?.screenOn?.(on); if (!on) quiet(); }
    let told = false;
    function tell() { told = true; post({ type: "walkSounds", id, ms: Math.round(((sound.duration || 0) - sound.currentTime) / speed * 1000) + (at < walk.steps.length ? 2500 : 0) }); }
    function quiet() { if (told) post({ type: "walkSounds", id, ms: 0 }); told = false; }
    // It cannot be played: its words stand there, on by the time they take to read.
    function mute() { if (!playing || !speaks() || !heard.get(at)) return; delete sound.dataset.n; heard.set(at, false); speak(); }
    function show() {
      const p = $(".wk-play");
      p.innerHTML = playing ? ICON.pause : ICON.play;
      p.setAttribute("aria-label", playing ? "Hold" : "Play");
      $(".wk-speed").textContent = `${speed}×`;
      el.classList.toggle("waits", playing && heard.get(at) === null);
    }
    function speak() {
      clearTimeout(timer);
      const url = heard.get(at);
      show();
      if (url === null) return; // comes: onMessage goes on
      if (url) {
        if (!speaks()) { sound.src = url; sound.dataset.n = `${id}:${at}`; }
        sound.playbackRate = speed;
        sound.play().catch((e) => { if (e.name === "NotAllowedError") hold(); else if (e.name !== "AbortError") mute(); });
      } else { long = (words(at).length / SECOND / speed) * 1000 + 1200; from = performance.now(); timer = setTimeout(next, long); }
      progress();
      fetchVoice(at + 1);
    }
    function next() {
      clearTimeout(timer);
      if (at >= walk.steps.length) { set(false); show(); progress(); $(".wk-bars").lastElementChild.firstChild.style.width = "100%"; return; }
      go(at + 1);
    }
    function go(n) {
      at = Math.max(0, Math.min(walk.steps.length, n));
      sound.pause();
      if (speaks()) sound.currentTime = 0; // the same place once more
      clearTimeout(timer);
      long = 0;
      fetchVoice(at);
      draw();
      progress();
      if (playing) timer = setTimeout(speak, A_BREATH); else show();
    }
    function play() { if (!playing && at === walk.steps.length && (sound.ended || heard.get(at) === false)) at = 0, draw(); set(true); if (heard.get(at) === null) heard.delete(at); fetchVoice(at); speak(); }
    function hold() { clearTimeout(timer); sound.pause(); set(false); show(); progress(); }
    sound.addEventListener("ended", () => { if (playing && speaks()) timer = setTimeout(next, A_BREATH); });
    sound.addEventListener("error", mute);
    sound.addEventListener("playing", () => { if (playing && speaks()) tell(); });
    // Nobody sees it any more: its chat went (another place on the phone, its window closed).
    new ResizeObserver(() => { if (!el.hidden && !el.getClientRects().length) close(); }).observe(el);

    function open(walkId) {
      id = walkId; walk = null; at = 0;
      heard.clear();
      el.hidden = false;
      diff.innerHTML = '<p class="cg-wait">…</p>';
      $(".wk-title").textContent = $(".wk-file").textContent = $(".wk-say").textContent = $(".wk-bars").innerHTML = "";
      $(".wk-end").hidden = true; code.hidden = false;
      sound.src = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA="; delete sound.dataset.n; sound.play().catch(() => {}); // begun in the tap: a phone lets it speak from then on
      set(true);
      show();
      el.focus({ preventScroll: true });
      post({ type: "walk", id });
    }
    function close() {
      if (el.hidden) return;
      hold();
      sound.removeAttribute("src");
      el.hidden = true;
      walk = null; heard.clear();
    }
    function onMessage(m) {
      if (el.hidden || m.id !== id) return;
      if (m.type === "walk") {
        if (m.data.error) { diff.innerHTML = `<p class="cg-wait bad">${esc(m.data.error)}</p>`; set(false); show(); return; }
        if (walk) return; // asked for twice (again)
        walk = m.data;
        $(".wk-title").textContent = walk.title;
        bars();
        go(0);
        return;
      }
      if (!walk || heard.get(m.n)) return;
      if (m.data.error) console.warn(`no voice for place ${m.n + 1}: ${m.data.error}`); // it goes on without sound, its words stand there
      heard.set(m.n, m.data.audio ? `data:${m.data.audio.startsWith("UklG") ? "audio/wav" : "audio/mpeg"};base64,${m.data.audio}` : false);
      if (m.n === at && playing && el.classList.contains("waits")) speak();
    }
    function again() {
      if (el.hidden) return;
      if (!walk) { post({ type: "walk", id }); return; }
      for (const [n, v] of heard) if (v === null) post({ type: "walkVoice", id, n });
    }
    el.addEventListener("click", (e) => {
      const on = (s) => e.target.closest(s);
      if (on("[data-close]")) { close(); return; }
      if (!walk) return;
      if (on("[data-to]")) go(Number(on("[data-to]").dataset.to));
      else if (on("[data-go]")) go(at + Number(on("[data-go]").dataset.go));
      else if (on(".wk-play")) { if (playing) hold(); else play(); }
      else if (on(".wk-speed")) { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; sound.playbackRate = speed; if (told) tell(); try { localStorage.setItem("kepler.walk", speed); } catch { /* storage off */ } show(); }
      else if (on(".wk-ask")) { const s = walk.steps[at]; close(); about(`${s.path}, line ${s.from + 1}: `); }
      else if (on(".wk-code") && !getSelection().toString()) { if (playing) hold(); else play(); }
    });
    el.addEventListener("keydown", (e) => {
      const key = { Escape: close, " ": () => (playing ? hold() : play()), ArrowRight: () => go(at + 1), ArrowLeft: () => go(at - 1) }[e.key];
      if (!key || (!walk && e.key !== "Escape") || (e.key === " " && e.target.closest("button"))) return; // the button's own
      e.preventDefault(); e.stopPropagation(); key();
    });
    return { open, close, again, isOpen: () => !el.hidden, hold: () => { if (playing) hold(); }, onMessage };
  }
  globalThis.KeplerWalk = { mount, card };
})();
