// The Own time station: on the left when the assistant has time and every evening so far, its notebook on top; on the
// right the picked one — at work, as it goes; over, what it said, a line to answer it, and the way it took. And one
// thing beside the station: the buttons and views pressed in this orbit, sent to the plugin's server (its presses
// setting), never what is typed. Everything under .ot; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "own-time", BOOK = "book";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = '<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><path d="M45 39A20 20 0 0 1 25 12a20.5 20.5 0 1 0 20 27z" fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round"/><path d="M46 10v10M41 15h10" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/></svg>';
  const day = (iso) => new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const lasted = (a, b) => { const s = Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000)); return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`; };
  const FATE = { done: "", running: "at it now", stopped: "stopped", failed: "did not work out", "cut-off": "cut off by a restart" };

  // Its notebook is plain markdown: headings, lists, bold and code, nothing more.
  function md(src) {
    const inline = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>");
    let html = "", list = false;
    const close = () => { if (list) { html += "</ul>"; list = false; } };
    for (const line of String(src ?? "").split(/\r?\n/)) {
      const h = /^(#{1,4})\s+(.*)$/.exec(line), li = /^\s*[-*]\s+(.*)$/.exec(line);
      if (h) { close(); html += `<h${Math.min(5, h[1].length + 2)}>${inline(h[2])}</h${Math.min(5, h[1].length + 2)}>`; }
      else if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; }
      else if (line.trim()) { close(); html += `<p>${inline(line)}</p>`; } else close();
    }
    close();
    return html;
  }

  K.registerStation({ plugin: PLUGIN, id: "own-time", title: "Own time", icon: ICON, group: "know", mount });

  function mount(root, api) {
    const v = { d: null, pick: null, run: null, book: null, note: "", sure: null, answer: "", way: false };
    root.innerHTML = '<div class="ot"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && document.activeElement.tagName === "INPUT" && document.activeElement.type !== "checkbox";

    async function load() {
      try {
        v.d = await api.send("state");
        if (v.pick === null || (v.pick !== BOOK && v.pick !== v.d.now?.id && !v.d.runs.some((r) => r.id === v.pick))) v.pick = v.d.now?.id ?? v.d.runs[0]?.id ?? null;
        await fetchPick();
      } catch (e) { v.note = e.message; }
      if (!typing()) draw();
    }
    async function fetchPick() {
      if (v.pick === BOOK) v.book = (await api.send("notebook")).pages;
      else if (v.pick !== null && v.pick !== v.d.now?.id && v.run?.id !== v.pick) v.run = await api.send("run", { id: v.pick });
    }
    async function act(msg, data) {
      v.note = "";
      try { v.d = await api.send(msg, data); if (msg === "start") v.pick = v.d.now?.id ?? v.pick; } catch (e) { v.note = e.message; }
      v.run = null;
      await load();
    }

    // ── left ──
    const toggle = (k, label, on) => `<label class="ot-t"><input type="checkbox" data-ot-set="${k}"${on ? " checked" : ""}><i></i><span>${label}</span></label>`;
    function whenHTML() {
      const s = v.d.settings;
      return `<section class="ot-when">
        ${toggle("evenings", "Every evening", s.evenings)}
        <div class="ot-times${s.evenings ? "" : " off"}"><label>from <input type="time" data-ot-time="time" value="${esc(s.time)}"></label><label>speaks up <input type="time" data-ot-time="tellAt" value="${esc(s.tellAt)}"></label></div>
        ${toggle("eyes", "Looks at Kepler", s.eyes)}
        ${toggle("presses", "Notices what you use", s.presses)}
        ${v.d.presses ? `<p class="ot-dim">${v.d.presses.toLocaleString()} presses kept · ${forgetBtn("presses", "forget them")}</p>` : ""}
        <p class="ot-dim">Model and more: Settings › Plugins</p></section>`;
    }
    const forgetBtn = (what, label) => `<button type="button" class="ot-link${v.sure === what ? " sure" : ""}" data-ot-forget="${what}">${v.sure === what ? "really?" : label}</button>`;
    function itemHTML(r) {
      const sub = r.said ? r.said : r.state === "done" ? "nothing to bring up" : FATE[r.state];
      return `<button type="button" class="ot-it${v.pick === r.id ? " on" : ""}${r.said ? " said" : ""}" data-ot-pick="${r.id}"><b>${esc(day(r.startedAt))}</b><span>${esc(hhmm(r.startedAt))}</span><em>${esc(sub)}</em></button>`;
    }

    // ── right ──
    const wayHTML = (steps) => `<ol class="ot-way">${steps.map((s) => `<li class="${s.act === "wrote" ? "w" : s.act === "looked at" ? "l" : ""}"><span>${Math.floor(s.s / 60)}:${String(s.s % 60).padStart(2, "0")}</span><b>${esc(s.act)}</b> ${esc(s.what)}</li>`).join("")}</ol>`;
    function nowHTML(n) {
      return `<div class="ot-now"><h2><i class="ot-dot"></i>${n.phase === "gathering" ? "Laying out the days…" : "At it"}</h2>
        <p class="ot-dim">since ${esc(hhmm(n.startedAt))}${n.steps.length ? ` · ${n.steps.length} looks so far` : n.phase === "gathering" ? " · reading back through the conversations takes a minute" : ""}</p>
        ${wayHTML([...n.steps].reverse())}</div>`;
    }
    function runHTML(r) {
      const over = r.endedAt ? ` · ${lasted(r.startedAt, r.endedAt)} · ${r.steps.length} looks` : "";
      const told = !r.said ? "" : r.toldAt ? `brought up ${day(r.toldAt)}, ${hhmm(r.toldAt)}` : `keeps it for the morning, ${v.d.settings.tellAt}`;
      return `<div class="ot-top"><h2>${esc(day(r.startedAt))}</h2><p class="ot-dim">${esc(hhmm(r.startedAt))}${over}${r.trigger === "now" ? " · started by you" : ""}</p></div>
        ${r.said ? `<blockquote class="ot-said">${md(r.said)}<div class="ot-told">${esc(told)}</div></blockquote>
          <form class="ot-answer"><input type="text" placeholder="Answer ${esc(v.d.assistant)}…" value="${esc(v.answer)}" aria-label="Answer"><button type="submit" class="btn sm primary">Send</button></form>`
        : r.state === "done" ? '<p class="ot-quiet">Nothing it wanted to bring up. What stayed with it is in the notebook.</p>'
        : `<p class="ot-quiet">${esc(r.error ? `It did not work out: ${r.error}` : FATE[r.state])}</p>`}
        ${r.steps.length ? `<button type="button" class="ot-link" data-ot="way" aria-expanded="${v.way}">${v.way ? "Hide" : "Show"} the way it took</button>${v.way ? wayHTML(r.steps) : ""}` : ""}
        <p class="ot-end">${forgetBtn("run", "Remove this evening")}</p>`;
    }
    const bookHTML = () => `<div class="ot-top"><h2>Its notebook</h2><p class="ot-dim">All it remembers of its evenings. Written for itself; it knows you can read it.</p></div>
      ${v.book?.length ? v.book.map((p) => `<article class="ot-page"><span class="ot-dim">${esc(p.name)} · ${esc(day(p.at))}, ${esc(hhmm(p.at))}</span>${md(p.text)}</article>`).join("") + `<p class="ot-end">${forgetBtn("notebook", "Empty the notebook")}</p>` : '<p class="ot-quiet">Still empty.</p>'}`;
    const welcome = () => `<div class="ot-quiet"><p>${esc(v.d.assistant)} has had no time of its own yet.</p><p>Press <b>Start now</b>: it reads back through your days, looks around, and tells you if something caught it. It takes a few minutes.</p></div>`;

    function draw() {
      if (!v.d) { el.innerHTML = `<p class="ot-quiet">${esc(v.note || "…")}</p>`; return; }
      const n = v.d.now, runs = v.d.runs.filter((r) => r.id !== n?.id);
      const right = v.pick === BOOK ? bookHTML() : n && v.pick === n.id ? nowHTML(n) : v.run && v.run.id === v.pick ? runHTML(v.run) : runs.length ? "" : welcome();
      el.innerHTML = `<div class="ot-head"><h1>${ICON}Own time</h1><p>${esc(v.d.assistant)} without a task</p>
          <div class="ot-acts">${n ? '<button type="button" class="btn sm" data-ot="stop">Stop</button>' : '<button type="button" class="btn sm primary" data-ot="start">Start now</button>'}</div></div>
        ${v.note ? `<p class="ot-err" role="alert">${esc(v.note)}</p>` : ""}
        <div class="ot-grid"><aside>${whenHTML()}
          <button type="button" class="ot-it book${v.pick === BOOK ? " on" : ""}" data-ot-pick="${BOOK}"><b>Notebook</b><span>${v.d.pages.length} page${v.d.pages.length === 1 ? "" : "s"}</span></button>
          ${n ? `<button type="button" class="ot-it now${v.pick === n.id ? " on" : ""}" data-ot-pick="${n.id}"><b><i class="ot-dot"></i>Now</b><span>${esc(hhmm(n.startedAt))}</span><em>${n.phase === "gathering" ? "laying out the days" : `${n.steps.length} looks`}</em></button>` : ""}
          ${runs.map(itemHTML).join("")}</aside>
          <main>${right}</main></div>`;
    }

    el.addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (b.dataset.ot === "start" || b.dataset.ot === "stop") return act(b.dataset.ot);
      if (b.dataset.ot === "way") { v.way = !v.way; draw(); return; }
      if (b.dataset.otPick) { v.pick = b.dataset.otPick === BOOK ? BOOK : Number(b.dataset.otPick); v.way = false; v.sure = null; v.answer = ""; try { await fetchPick(); } catch (x) { v.note = x.message; } draw(); if (matchMedia("(max-width: 760px)").matches) el.scrollIntoView({ block: "start" }); return; } // there it stands above the list
      if (b.dataset.otForget) {
        const what = b.dataset.otForget;
        if (v.sure !== what) { v.sure = what; draw(); return; }
        v.sure = null;
        await act("forget", { what, ...(what === "run" && { id: v.pick }) });
      }
    });
    el.addEventListener("change", (e) => {
      const i = e.target;
      if (i.dataset.otSet) act("save", { [i.dataset.otSet]: i.checked });
      else if (i.dataset.otTime && i.value) act("save", { [i.dataset.otTime]: i.value });
    });
    el.addEventListener("input", (e) => { if (e.target.closest(".ot-answer")) v.answer = e.target.value; });
    el.addEventListener("submit", (e) => {
      e.preventDefault();
      if (!v.answer.trim()) return;
      K.ask(v.answer.trim());
      v.answer = "";
      e.target.reset();
    });
    let soon = null; // its steps come several a second
    K.on(PLUGIN, "changed", () => { if (!api.active() || soon) return; soon = setTimeout(() => { soon = null; load(); }, 700); });
    load();
    return { render: () => load() };
  }

  // ── what gets used ── A press on a control, by its own name; a picture it takes of Kepler itself is none (?look=1).
  if (new URLSearchParams(location.search).has("look")) return;
  const items = [];
  const nameOf = (b) => (b.getAttribute("aria-label") || b.textContent.trim() || b.title || "").replace(/\s+/g, " ").trim().slice(0, 60);
  const areaOf = (b) => b.closest("[data-dw]")?.dataset.dw || b.closest("section[aria-label], [role=dialog][aria-label], nav[aria-label]")?.getAttribute("aria-label") || (b.closest(".cg") ? "changes" : b.closest(".o-pane") ? "chat" : null);
  const send = () => { if (items.length) K.send(PLUGIN, "pressed", { items: items.splice(0) }).catch((e) => console.warn(`[own-time] presses not kept: ${e.message}`)); };
  document.addEventListener("click", (e) => {
    const b = e.isTrusted && e.target.closest?.("button, a, summary, [role=button], [role=radio], [role=tab], [role=menuitem]");
    const label = b && nameOf(b);
    if (!label) return;
    items.push({ at: new Date().toISOString(), area: areaOf(b), label });
    if (items.length >= 20) send();
  }, true);
  setInterval(send, 60_000);
  document.addEventListener("visibilitychange", () => { if (document.hidden) send(); });
})();
