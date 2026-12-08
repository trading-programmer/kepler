// media/aside.js — the assistant beside a session (assistant/sessionAside.js). ✦ in the chat's head opens a pane
// docked on the chat's left; closed by default, and nothing is asked until the owner clicks. In it: the state of things
// (goal, now, done, open, decisions, and what the assistant knows that the session does not show — each such hint with
// a button that sends its note into the session), and a conversation about the session that the session never sees;
// an answer that put a note into the session says so. Where the chat has no room beside it (a phone, a narrow tab),
// the pane lies over the log.
//   mount({ chat, log, post, touch, name, steps, onShow }) — chat: the chat's element; log: its log; post: to its host
// (orbitHost sessionBridge "aside" { req, op: state | situation | ask | tell, body }: answered with the pane's whole
// state); name(): the assistant's name; steps(): how many items the chat has (the state of things says when it is
// behind). → { setKey, toggle, open, close, onMessage, takesEscape, refresh }
(function () {
  const W = 380, MIN = 300, MAX = 640, CHAT_MIN = 380, SPLIT = 6, OVER = 420;
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clock = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); };
  // The model's words as paragraphs, a name in backticks as code; nothing else read as markup.
  const inline = (t) => esc(t).replace(/`([^`\n]+)`/g, "<code>$1</code>");
  const paras = (t) => String(t ?? "").trim().split(/\n{2,}/).map((p) => `<p>${inline(p).replace(/\n/g, "<br>")}</p>`).join("");

  function mount({ chat, log, post, touch, name, steps, onShow }) {
    const el = document.createElement("aside");
    el.className = "ka";
    el.hidden = true;
    el.setAttribute("aria-label", "Beside this session");
    el.innerHTML = `<div class="ka-head"><span class="ka-mark" aria-hidden="true">✦</span><b class="ka-name"></b><span class="ka-sub">beside this session</span>
        <button type="button" class="ka-x" title="Close (Esc)" aria-label="Close">×</button></div>
      <div class="ka-body"><section class="ka-state"></section><section class="ka-chat" aria-live="polite"></section></div>
      <form class="ka-ask"><textarea rows="1" placeholder="Ask about this session…" aria-label="Ask about this session"></textarea><button type="submit" aria-label="Ask">↑</button></form>`;
    const splitter = document.createElement("div");
    splitter.className = "ka-split";
    splitter.setAttribute("role", "separator");
    splitter.setAttribute("aria-orientation", "vertical");
    splitter.title = "Drag: the pane's width";
    chat.append(el, splitter);
    const $ = (s) => el.querySelector(s);
    const body = $(".ka-body"), stateEl = $(".ka-state"), chatEl = $(".ka-chat"), form = $(".ka-ask"), input = $(".ka-ask textarea");

    let key = null, data = null, reqN = 0, error = null, asking = null, situating = false, docked = false, grown = 0;
    const reqs = new Map(); // req → op
    const sent = new Set(); // hint notes sent from this pane (text)
    let w = W;
    try { const p = JSON.parse(localStorage.getItem("kepler.aside") ?? "{}"); if (p.w > 0) w = p.w; } catch {}
    const keep = () => { try { localStorage.setItem("kepler.aside", JSON.stringify({ w })); } catch {} };

    const ask = (op, bodyOf = undefined) => { const req = ++reqN; reqs.set(req, op); post({ type: "aside", req, op, ...(bodyOf && { body: bodyOf }) }); };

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
    function drawState() {
      const s = data?.situation;
      if (situating && !s) { stateEl.innerHTML = `<div class="ka-reading"><span class="ka-bar"></span>Reading the session…</div>`; return; }
      if (!s) {
        stateEl.innerHTML = `<div class="ka-intro"><p>The state of things in this session: what it is for, what is done, what runs, what is open and what was decided — and what ${esc(name())} knows that bears on it.</p>
          <button type="button" class="ka-go" data-ka="situation">Sum up the session</button></div>`;
        return;
      }
      const behind = Math.max(0, (steps() ?? 0) - (data.steps ?? 0));
      const list = (title, xs, cls = "") => (xs.length ? `<h4>${title}</h4><ul class="${cls}">${xs.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` : "");
      const hints = s.hints.length ? `<h4>${esc(name())} knows</h4><ul class="ka-hints">${s.hints.map((h, i) => `<li>${inline(h.text)}${h.message
        ? sent.has(h.message) ? `<span class="ka-sent">Told the session ✓</span>` : `<button type="button" class="ka-tell" data-ka="tell" data-i="${i}" title="${esc(h.message)}">Tell the session</button>` : ""}</li>`).join("")}</ul>` : "";
      stateEl.innerHTML = `<div class="ka-meta"><span>As of ${esc(clock(data.at))}${behind ? ` · <b>${behind} new step${behind === 1 ? "" : "s"} since</b>` : ""}</span>
          <button type="button" class="ka-again" data-ka="situation" ${situating ? "disabled" : ""}>${situating ? "Reading…" : "↻ Again"}</button></div>
        <h4>Goal</h4><p class="ka-goal">${inline(s.goal)}</p>
        ${s.now ? `<h4>Now</h4><p class="ka-now">${inline(s.now)}</p>` : ""}
        ${list("Open", s.open, "ka-open")}${list("Done", s.done)}${list("Decisions", s.decisions)}${hints}`;
    }
    function drawChat() {
      const rows = (data?.chat ?? []).map((c) => [
        c.q ? `<div class="ka-q">${esc(c.q)}</div>` : "",
        c.a ? `<div class="ka-a">${paras(c.a)}</div>` : "",
        c.told ? `<div class="ka-told"><span>✦ Told the session</span>${inline(c.told)}</div>` : "",
      ].join(""));
      if (asking) rows.push(`<div class="ka-q">${esc(asking)}</div><div class="ka-a ka-thinking"><span class="ka-bar"></span></div>`);
      if (error) rows.push(`<div class="ka-err">${esc(error)}</div>`);
      chatEl.innerHTML = rows.join("");
      chatEl.hidden = !rows.length;
    }
    function draw() {
      $(".ka-name").textContent = name();
      drawState();
      drawChat();
      input.disabled = !!asking || !key;
      form.querySelector("button").disabled = !!asking || !key;
    }

    el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ka], .ka-x");
      if (!b) return;
      if (b.classList.contains("ka-x")) { close(); return; }
      if (b.dataset.ka === "situation" && !situating) { situating = true; error = null; ask("situation"); draw(); }
      if (b.dataset.ka === "tell") {
        const h = data?.situation?.hints?.[Number(b.dataset.i)];
        if (!h?.message) return;
        sent.add(h.message);
        ask("tell", { text: h.message });
        draw();
      }
    });
    function submit() {
      const q = input.value.trim();
      if (!q || asking || !key) return;
      asking = q;
      error = null;
      input.value = "";
      grow();
      ask("ask", { question: q });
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
      if (!data) ask("state");
      draw();
      onShow(true);
      input.focus({ preventScroll: true });
    }
    function close() {
      if (el.hidden) return;
      el.hidden = true;
      if (docked) undock();
      onShow(false);
    }
    return {
      setKey(k) {
        if (k === key) return;
        key = k;
        data = null; error = null; asking = null; situating = false;
        sent.clear();
        if (!key) { close(); return; }
        if (!el.hidden) { ask("state"); draw(); }
      },
      toggle: () => (el.hidden ? open() : close()),
      open, close,
      onMessage(m) {
        const op = reqs.get(m.req);
        if (!op) return;
        reqs.delete(m.req);
        if (m.data?.key !== key) return;
        if (op === "situation") situating = false;
        if (op === "ask") asking = null;
        if (m.data.error) error = m.data.error;
        else { data = m.data; error = null; }
        draw();
        if (op === "ask" || op === "tell") body.scrollTop = body.scrollHeight;
      },
      // Esc is the pane's from inside it (from the composer it still stops a turn).
      takesEscape: () => !el.hidden && el.contains(document.activeElement),
      // The chat has more items: the line saying how far behind the state of things is, drawn again.
      refresh: () => { if (!el.hidden && data?.situation && !situating) drawState(); },
    };
  }
  window.KeplerAside = { mount };
})();
