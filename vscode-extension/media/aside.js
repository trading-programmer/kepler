// media/aside.js — the assistant beside a session (assistant/sessionAside.js). ✦ in the chat's head opens a pane
// docked on the chat's left; closed by default. In it: the session's goal and what it does now, its open questions to
// the owner, and its timeline — kept by Kepler as the session goes, a few steps at a time — with the conversation about
// the session (which the session never sees) in it by time. A click on an entry goes to its place in the chat; a hint
// has a button that sends its note into the session; an answer that put a note into the session says so. While the pane
// is open and its tab shown it asks again every 15 s — Kepler reads the session only while it is asked so —, sooner as
// the chat gets items and while the timeline is being written. Where the chat has no room beside it (a phone, a narrow
// tab), the pane lies over the log. What the owner marks in the session's log is what a question is about: it shows over
// the composer ("About: «…»", × lets it go) and goes with the next question — the pane's reader gets a long reply cut
// short, and reads the session's files besides.
//   mount({ chat, log, post, touch, name, jump, onShow }) — chat: the chat's element; log: its log; post: to its host
// (orbitHost sessionBridge "aside" { req, op: state | ask | tell, body }: answered with the pane's whole state); name():
// the assistant's name; jump(id): to a chat item. → { setKey, toggle, open, close, onMessage, takesEscape, refresh }
(function () {
  const W = 380, MIN = 300, MAX = 640, CHAT_MIN = 380, SPLIT = 6, OVER = 420;
  // How soon the pane asks again: while the timeline is being written, after the chat got items, and at all while it is
  // shown (assistant/sessionAside.js WATCH_MS: Kepler stops reading a session 45 s after the pane last asked).
  const PENDING_MS = 3000, ITEMS_MS = 4000, HEARTBEAT_MS = 15000;
  const GLYPH = { step: "●", done: "✔", decision: "◆", question: "⚑", problem: "✖", hint: "✦" };
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clock = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
  // The model's words as paragraphs, a name in backticks as code; nothing else read as markup.
  const inline = (t) => esc(t).replace(/`([^`\n]+)`/g, "<code>$1</code>");
  const paras = (t) => String(t ?? "").trim().split(/\n{2,}/).map((p) => `<p>${inline(p).replace(/\n/g, "<br>")}</p>`).join("");

  function mount({ chat, log, post, touch, name, jump, onShow }) {
    const el = document.createElement("aside");
    el.className = "ka";
    el.hidden = true;
    el.setAttribute("aria-label", "Beside this session");
    el.innerHTML = `<div class="ka-head"><span class="ka-mark" aria-hidden="true">✦</span><b class="ka-name"></b><span class="ka-sub">beside this session</span>
        <button type="button" class="ka-x" title="Close (Esc)" aria-label="Close">×</button></div>
      <div class="ka-body"><section class="ka-top"></section><ol class="ka-line" aria-live="polite"></ol></div>
      <div class="ka-quote" hidden><span class="ka-quote-t"></span><button type="button" class="ka-quote-x" title="Not about this" aria-label="Not about this">×</button></div>
      <form class="ka-ask"><textarea rows="1" placeholder="Ask about this session…" aria-label="Ask about this session"></textarea><button type="submit" aria-label="Ask">↑</button></form>`;
    const splitter = document.createElement("div");
    splitter.className = "ka-split";
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "vertical");
    splitter.title = "Drag: the pane's width";
    chat.append(el, splitter);
    const $ = (s) => el.querySelector(s);
    const body = $(".ka-body"), topEl = $(".ka-top"), lineEl = $(".ka-line"), form = $(".ka-ask"), input = $(".ka-ask textarea");

    let key = null, data = null, reqN = 0, error = null, asking = null, docked = false, grown = 0, again = null, againAt = 0;
    let pointed = null; // what the owner marked in the session's log, for the next question
    const QUOTE_MAX = 3000;
    function drawQuote() {
      const q = $(".ka-quote");
      q.hidden = !pointed;
      if (pointed) $(".ka-quote-t").textContent = `About: «${pointed.length > 160 ? `${pointed.slice(0, 160)}…` : pointed}»`;
    }
    // A selection made in the session's log (not one in the pane, nor elsewhere): kept when the click into the composer
    // takes it away.
    document.addEventListener("selectionchange", () => {
      const sel = document.getSelection(), t = sel?.toString().trim();
      if (!t || t.length < 3 || !sel.anchorNode || !log.contains(sel.anchorNode)) return;
      pointed = t.slice(0, QUOTE_MAX);
      drawQuote();
    });
    const reqs = new Map(); // req → op
    const sent = new Set(); // hint notes sent from this pane (text)
    let w = W;
    try { const p = JSON.parse(localStorage.getItem("kepler.aside") ?? "{}"); if (p.w > 0) w = p.w; } catch {}
    const keep = () => { try { localStorage.setItem("kepler.aside", JSON.stringify({ w })); } catch {} };

    const ask = (op, bodyOf = undefined) => { const req = ++reqN; reqs.set(req, op); post({ type: "aside", req, op, ...(bodyOf && { body: bodyOf }) }); };
    // The state again in ms, unless it is asked sooner already; not while the tab is hidden (shown again, it asks).
    function askSoon(ms) {
      const at = Date.now() + ms;
      if (again && againAt <= at) return;
      clearTimeout(again);
      againAt = at;
      again = setTimeout(() => { again = null; if (!el.hidden && key && !document.hidden) ask("state"); }, ms);
    }
    document.addEventListener("visibilitychange", () => { if (!document.hidden && !el.hidden && key) ask("state"); });

    // ── docked on the chat's left, or over its log ──
    const fitW = () => Math.round(Math.max(MIN, Math.min(w, MAX)));
    function dock() {
      if (touch) return false;
      chat.classList.add("ka-docked");
      chat.style.setProperty("--ka-w", `${fitW()}px`);
      grown = fitW() + SPLIT;
      chat.dispatchEvent(new CustomEvent("kepler:dock", { bubbles: true, detail: { on: true, width: grown } }));
      // The chat's own column after it: too narrow to read in, the pane goes over the log instead.
      if ((chat.querySelector(":scope > header")?.clientWidth ?? 0) < CHAT_MIN) { undock(); return false; }
      el.classList.remove("ka-over");
      el.style.top = el.style.height = el.style.width = "";
      return (docked = true);
    }
    function undock() {
      chat.classList.remove("ka-docked");
      chat.style.removeProperty("--ka-w");
      if (grown) chat.dispatchEvent(new CustomEvent("kepler:dock", { bubbles: true, detail: { on: false, width: grown } }));
      grown = 0;
      docked = false;
    }
    function fit() {
      if (docked) {
        if ((chat.querySelector(":scope > header")?.clientWidth ?? 0) < CHAT_MIN) undock();
        else return;
      }
      el.classList.add("ka-over");
      el.style.top = `${log.offsetTop}px`;
      el.style.height = `${log.offsetHeight}px`;
      el.style.width = `${Math.min(OVER, chat.clientWidth)}px`;
    }
    new ResizeObserver(() => { if (!el.hidden) fit(); }).observe(chat);
    splitter.addEventListener("pointerdown", (e) => {
      if (!docked || e.button !== 0) return;
      e.preventDefault();
      splitter.setPointerCapture(e.pointerId);
      splitter.classList.add("drag");
      const move = (m) => { w = Math.round(m.clientX - chat.getBoundingClientRect().left - SPLIT / 2); chat.style.setProperty("--ka-w", `${fitW()}px`); };
      const up = () => { splitter.removeEventListener("pointermove", move); splitter.classList.remove("drag"); w = fitW(); keep(); };
      splitter.addEventListener("pointermove", move);
      splitter.addEventListener("pointerup", up, { once: true });
      splitter.addEventListener("pointercancel", up, { once: true });
    });

    // ── what it shows ──
    function drawTop() {
      const d = data;
      topEl.innerHTML = d ? [
        d.goal ? `<p class="ka-goal"><span>Goal</span>${inline(d.goal)}</p>` : "",
        d.now ? `<p class="ka-now"><span>Now</span>${inline(d.now)}</p>` : "",
        ...(d.asks ?? []).map((a) => `<button type="button" class="ka-asks" data-item="${esc(a.id)}" title="Go there in the chat"><span>⚑ Asks you</span>${inline(a.text)}</button>`),
      ].join("") : "";
      topEl.hidden = !topEl.innerHTML;
    }
    function entryRow(e) {
      const tell = e.kind === "hint" && e.message
        ? sent.has(e.message) ? `<span class="ka-sent">Told the session ✓</span>` : `<button type="button" class="ka-tell" data-ka="tell" data-e="${e.id}" title="${esc(e.message)}">Tell the session</button>`
        : "";
      const go = e.item ? ` data-item="${esc(e.item)}" tabindex="0" title="Go there in the chat"` : "";
      return `<li class="ka-e ka-k-${esc(e.kind)}"${go}><time>${esc(clock(e.at))}</time><span class="ka-dot" aria-hidden="true">${GLYPH[e.kind] ?? "●"}</span>
        <div class="ka-e-body"><b>${inline(e.title)}</b>${e.detail ? `<p>${inline(e.detail)}</p>` : ""}${tell}</div></li>`;
    }
    const talkRow = (c) => `<li class="ka-talk">${[
      c.quote ? `<div class="ka-quoted">«${esc(c.quote.length > 280 ? `${c.quote.slice(0, 280)}…` : c.quote)}»</div>` : "",
      c.q ? `<div class="ka-q">${esc(c.q)}</div>` : "",
      c.a ? `<div class="ka-a">${paras(c.a)}</div>` : "",
      c.told ? `<div class="ka-told"><span>✦ Told the session</span>${inline(c.told)}</div>` : "",
    ].join("")}</li>`;
    function drawLine() {
      // The timeline and the conversation about it, by time.
      const rows = [...(data?.entries ?? []).map((e) => ({ at: e.at, html: entryRow(e) })), ...(data?.chat ?? []).map((c) => ({ at: c.at, html: talkRow(c) }))]
        .sort((a, b) => String(a.at).localeCompare(String(b.at))).map((r) => r.html);
      if (!rows.length && data) {
        rows.push(`<li class="ka-empty">${data.pending ? "Reading the session so far…" : `${esc(name())} writes the timeline as the session goes: its next steps show here.`}</li>`);
      }
      if (data?.pending && rows.length && (data.entries.length || data.chat.length)) rows.push(`<li class="ka-e ka-writing"><time></time><span class="ka-dot" aria-hidden="true">…</span><div class="ka-e-body"><span class="ka-bar"></span></div></li>`);
      else if (data?.pending) rows.push(`<li class="ka-writing"><span class="ka-bar"></span></li>`);
      if (data?.error) rows.push(`<li class="ka-err">The timeline paused: ${esc(data.error)}</li>`);
      if (asking) rows.push(`<li class="ka-talk"><div class="ka-q">${esc(asking)}</div><div class="ka-a ka-thinking"><span class="ka-bar"></span></div></li>`);
      if (error) rows.push(`<li class="ka-err">${esc(error)}</li>`);
      lineEl.innerHTML = rows.join("");
    }
    function draw() {
      const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
      $(".ka-name").textContent = name();
      drawTop();
      drawLine();
      input.disabled = !!asking || !key;
      form.querySelector("button").disabled = !!asking || !key;
      if (atEnd) body.scrollTop = body.scrollHeight;
    }

    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ka], .ka-x");
      if (b?.classList.contains("ka-x")) { close(); return; }
      if (e.target.closest(".ka-quote-x")) { pointed = null; drawQuote(); input.focus({ preventScroll: true }); return; }
      if (b?.dataset.ka === "tell") {
        const h = data?.entries?.find((x) => String(x.id) === b.dataset.e);
        if (!h?.message) return;
        sent.add(h.message);
        ask("tell", { text: h.message });
        draw();
        return;
      }
      const to = e.target.closest("[data-item]");
      if (to) jump(to.dataset.item);
    });
    lineEl.addEventListener("keydown", (e) => {
      const to = e.target.closest?.("[data-item]");
      if (to && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); jump(to.dataset.item); }
    });
    function submit() {
      const q = input.value.trim();
      if (!q || asking || !key) return;
      asking = q;
      error = null;
      input.value = "";
      grow();
      ask("ask", { question: q, ...(pointed && { quote: pointed }) });
      pointed = null;
      drawQuote();
      draw();
      body.scrollTop = body.scrollHeight;
    }
    form.addEventListener("submit", (e) => { e.preventDefault(); submit(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(140, input.scrollHeight)}px`; input.style.overflowY = input.scrollHeight > 140 ? "auto" : "hidden"; };
    input.addEventListener("input", grow);

    function open() {
      if (!key || !el.hidden) return;
      el.hidden = false;
      if (!dock()) fit();
      el.classList.remove("enter");
      void el.offsetWidth;
      el.classList.add("enter");
      ask("state");
      draw();
      body.scrollTop = body.scrollHeight;
      onShow(true);
      input.focus({ preventScroll: true });
    }
    function close() {
      if (el.hidden) return;
      el.hidden = true;
      clearTimeout(again);
      again = null;
      if (docked) undock();
      onShow(false);
    }
    return {
      setKey(k) {
        if (k === key) return;
        key = k;
        data = null; error = null; asking = null; pointed = null;
        drawQuote();
        sent.clear();
        if (!key) { close(); return; }
        if (!el.hidden) { ask("state"); draw(); }
      },
      toggle: () => (el.hidden ? open() : close()),
      open, close,
      // A question asked from elsewhere (the session map's "Ask why"): the pane opens and asks it, what it is about along.
      askAbout(question, quote) {
        if (!key || asking) return;
        open();
        asking = question;
        error = null;
        ask("ask", { question, ...(quote && { quote }) });
        draw();
      },
      onMessage(m) {
        const op = reqs.get(m.req);
        if (!op) return;
        reqs.delete(m.req);
        if (m.data?.key !== key) return;
        if (op === "ask") asking = null;
        if (m.data.error && !m.data.entries) error = m.data.error;
        else { data = m.data; if (op !== "state") error = null; }
        draw();
        if (op === "ask" || op === "tell") body.scrollTop = body.scrollHeight;
        askSoon(data?.pending ? PENDING_MS : HEARTBEAT_MS);
      },
      // Esc is the pane's from inside it (from the composer it still stops a turn).
      takesEscape: () => !el.hidden && el.contains(document.activeElement),
      // The chat has more items: the timeline may have more soon.
      refresh: () => { if (!el.hidden && key) askSoon(ITEMS_MS); },
    };
  }
  window.KeplerAside = { mount };
})();
