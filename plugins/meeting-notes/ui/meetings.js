// Meeting notes in the orbit. The widget: the setup until it is done, the offer while a watched app (Teams) holds the
// microphone, the recording with its clock, levels, the assistant's live switch and Stop — or a Take notes button — and
// the latest meetings. The bar line: the offer and the recording, so both show whatever is open. The station: every
// meeting, its notes, its transcript while it is kept, and while the assistant follows a meeting live its transcript and
// cards. Everything under .mn; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "meeting-notes";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = `<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><rect x="24" y="8" width="16" height="28" rx="8"/><path d="M16 30a16 16 0 0 0 32 0M32 46v10M22 56h20"/></g></svg>`;
  const mb = (n) => `${Math.round((n ?? 0) / 1_000_000)} MB`;
  const hhmm = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dayOf = (iso) => new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const clock = (iso) => { const s = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s % 60).padStart(2, "0")}`; };
  const span = (ms) => clock(new Date(Date.now() - ms).toISOString());
  const STATE = { recording: "Recording", transcribing: "Transcribing…", writing: "Writing the notes…", waiting: "Waits for the model's budget", failed: "Failed" };
  const stateLine = (m) => (m.state === "done" ? `${m.decisions} decision${m.decisions === 1 ? "" : "s"} · ${m.actions} action item${m.actions === 1 ? "" : "s"}` : STATE[m.state] ?? m.state);
  // dBFS → a bar's share: -60 and below nothing, -10 full.
  const meter = (db) => `<i class="mn-meter"><b style="width:${Math.round(Math.max(0, Math.min(1, ((db ?? -120) + 60) / 50)) * 100)}%"></b></i>`;

  let st = null, note = "";
  const listeners = new Set();
  const NAME = () => st?.assistant ?? "The assistant";
  const update = (d) => {
    st = d;
    // A meeting the assistant follows live: its transcript and cards, read once and kept current by the broadcasts.
    if (d.recording?.live && !lives.has(d.recording.id)) readLive(d.recording.id);
    for (const [id, m] of lives) { if (id === d.recording?.id) m.on = d.recording.live === "on"; else if (!m.ended) readLive(id); }
    widget.refresh(); bar.refresh(); for (const f of listeners) f();
  };
  async function read() { try { update(await K.send(PLUGIN, "state")); } catch (e) { note = e.message; widget.refresh(); } }
  async function act(what, data) {
    note = "";
    try { const r = await K.send(PLUGIN, what, data); if (r?.setup) update(r); else await read(); } catch (e) { note = e.message; widget.refresh(); for (const f of listeners) f(); }
  }
  // The recording's controls, in the widget and the station alike.
  function control(a) {
    if (a === "start-offer") return act("start", { offered: true });
    if (a === "live") return act("live-toggle", { id: st.recording.id, on: st.recording.live !== "on" });
    if (a === "open-live") { pick = st.recording?.id ?? pick; station.open(); return null; }
    return act(a);
  }

  // ── live: per meeting { id, on, ended, startedAt, lines, cards } ──
  const lives = new Map();
  const liveDraws = new Set();
  const redrawLive = (id) => { for (const f of liveDraws) f(id); };
  async function readLive(id) {
    try {
      const v = await K.send(PLUGIN, "live", { id });
      if (v) lives.set(id, { id, ...v }); else lives.delete(id);
    } catch (e) { note = e.message; }
    widget.refresh();
    redrawLive(id);
  }
  K.on(PLUGIN, "live-lines", (d) => {
    const m = lives.get(d.id);
    if (!m) { readLive(d.id); return; }
    for (const l of d.lines) { let i = m.lines.length; while (i > 0 && m.lines[i - 1].at > l.at) i--; m.lines.splice(i, 0, l); }
    redrawLive(d.id);
  });
  K.on(PLUGIN, "live-card", (d) => {
    const m = lives.get(d.id);
    if (!m) { readLive(d.id); return; }
    const i = m.cards.findIndex((c) => c.id === d.card.id);
    if (d.card.dismissed) { if (i >= 0) m.cards.splice(i, 1); } else if (i >= 0) m.cards[i] = d.card; else m.cards.push(d.card);
    widget.refresh();
    redrawLive(d.id);
  });
  const freshOf = (m) => (m ? m.cards.filter((c) => !c.seen).length : 0);

  function setupHTML(s) {
    if (s.running) return `<div class="mn-setup"><p>Downloading the transcription — ${mb(s.running.done)} of ${mb(s.running.total)}</p><i class="mn-meter wide"><b style="width:${Math.round((s.running.done / Math.max(1, s.running.total)) * 100)}%"></b></i></div>`;
    return `<div class="mn-setup"><p>Meetings are transcribed on this PC with whisper.cpp. That needs a one-time download of ${mb(s.bytes)}: ${esc(s.missing.map((m) => m.what).join(", "))}.</p>
      ${s.error ? `<p class="mn-err">${esc(s.error)}</p>` : ""}<button type="button" class="mn-pri" data-mn="setup">Set up</button></div>`;
  }
  function controlHTML() {
    if (!st) return "";
    const r = st.recording;
    if (!st.setup.ready && !r) return setupHTML(st.setup);
    if (r) {
      const lv = r.levels ?? {}, on = r.live === "on", fresh = freshOf(lives.get(r.id));
      return `<div class="mn-rec"><div class="mn-rec-top"><span class="mn-dot"></span><b data-mn-clock="${esc(r.startedAt)}">${clock(r.startedAt)}</b><span class="mn-title">${esc(r.title)}</span></div>
        <div class="mn-levels"><span>You</span>${meter(lv.mic)}<span>Call</span>${meter(lv.system)}</div>
        <div class="mn-row"><button type="button" class="mn-live${on ? " on" : ""}" data-mn="live" aria-pressed="${on}"><i></i>${esc(NAME())} live<span>${on ? "listening" : "off"}</span></button>${fresh ? `<button type="button" class="mn-new" data-mn="open-live">${fresh} new</button>` : ""}</div>
        <button type="button" class="mn-stop" data-mn="stop">Stop and write the notes</button></div>`;
    }
    if (st.offer) {
      return `<div class="mn-offer"><p><b>${esc(st.offer.app)}</b> is using the microphone. Take notes of this meeting?</p>
        <div class="mn-row"><button type="button" class="mn-pri" data-mn="start-offer">Take notes</button><button type="button" data-mn="decline">Not this one</button></div></div>`;
    }
    return `<div class="mn-row"><button type="button" class="mn-pri" data-mn="start">Take notes</button></div>`;
  }
  const recentHTML = (list) => (list.length ? `<ul class="mn-list">${list.map((m) => `<li data-mn-open="${m.id}" tabindex="0" class="${m.state}"><span class="mn-t">${esc(m.title)}</span><span class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)} · ${esc(stateLine(m))}</span></li>`).join("")}</ul>` : "");

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "meetings", title: "Meeting notes",
    render: (state, { size }) => (st ? `<div class="mn mnw">${controlHTML()}${note ? `<p class="mn-err">${esc(note)}</p>` : ""}</div>${size === "s" || (size === "m" && (st.recording || !st.setup.ready)) ? "" : `<div class="mnw-r">${st.recent.filter((m) => m.id !== st.recording?.id).slice(0, size === "m" ? 2 : 6).map((m) =>
      `<button type="button" class="wd-r" data-mn-open="${m.id}"><b>${esc(m.title)}</b><span>${dayOf(m.startedAt)}, ${esc(stateLine(m).replace(" · ", ", "))}</span></button>`).join("")}</div>`}` : ""),
    events: {
      click: (t) => {
        const b = t.closest("[data-mn]");
        if (b) { control(b.dataset.mn); return; }
        const o = t.closest("[data-mn-open]");
        if (o) { pick = Number(o.dataset.mnOpen); station.open(); }
      },
    },
  });

  // The top bar: the offer and the recording.
  const bar = K.registerBar({
    plugin: PLUGIN, id: "meetings",
    render: () => {
      if (!st?.setup.ready && !st?.recording) return "";
      if (st.recording) return `<span class="mnb"><button type="button" class="mnb-l" data-mnb="open" title="Meeting notes"><i class="mn-dot"></i>Notes <span data-mn-clock="${esc(st.recording.startedAt)}">${clock(st.recording.startedAt)}</span></button><button type="button" class="mnb-b" data-mnb="stop">Stop</button></span>`;
      if (st.offer) return `<span class="mnb"><span class="mnb-x">${esc(st.offer.app)} meeting. Take notes?</span><button type="button" class="mnb-b pri" data-mnb="start">Yes</button><button type="button" class="mnb-b" data-mnb="decline">No</button></span>`;
      return "";
    },
    events: {
      click: (t) => {
        const a = t.closest("[data-mnb]")?.dataset.mnb;
        if (a === "open") station.open();
        else if (a === "stop") act("stop");
        else if (a === "start") act("start", { offered: true });
        else if (a === "decline") act("decline");
      },
    },
  });

  // The clock runs in the page: its text alone, once a second, while something records.
  setInterval(() => {
    if (!st?.recording || document.hidden) return;
    for (const el of document.querySelectorAll("[data-mn-clock]")) el.textContent = clock(el.dataset.mnClock);
  }, 1000);
  K.on(PLUGIN, "state", (d) => update(d));
  K.on(PLUGIN, "level", (l) => { if (st?.recording?.id === l.id) { st.recording.levels = l; widget.refresh(); } });
  setTimeout(read, 1500);
  setInterval(() => { if (!document.hidden) read(); }, 60_000);

  // ── the live panel: the transcript as it comes, the assistant's cards beside it ──
  const KIND = { fact: "Fact", knowledge: "Knowledge", open: "Open", idea: "Idea", task: "Task" };
  const FILTERS = [["all", "All"], ["task", "Tasks"], ["fact", "Facts"], ["knowledge", "Knowledge"], ["open", "Open"], ["idea", "Ideas"]];
  const kindsOf = (c) => (c.kind === "task" ? ["task"] : [...new Set(c.points.map((p) => p.kind))]);
  const wallOf = (m, ms) => hhmm(new Date(Date.parse(m.startedAt) + ms).toISOString());
  function statusOf(c) {
    if (c.state === "running") return "Working on it…";
    if (c.state === "waiting") return "Draft ready — nothing goes to a person without your tap";
    if (c.state === "sending") return "Sending…";
    if (c.state === "failed") return `${c.error}${c.times > 1 ? ` · ${c.times}×` : ""}`;
    return c.result ?? "Done";
  }
  function liveLinesHTML(m, lv) {
    const wait = m.ended ? "" : m.on ? '<li class="mnl-wait"><i></i>listening — the next piece comes at the next pause</li>' : `<li class="mnl-wait off">${esc(NAME())} live is off</li>`;
    return m.lines.map((l) => `<li data-n="${l.n}" class="${lv.focus.includes(l.n) ? "on" : ""}"><span class="mn-at">${wallOf(m, l.at)}</span><b class="${l.who === "You" ? "me" : ""}">${esc(l.who)}</b><span>${l.command ? `<i class="mnl-to">→ ${esc(NAME())}</i>` : ""}${esc(l.text)}</span></li>`).join("") + wait;
  }
  function cardHTML(m, c, lv) {
    const open = lv.open === c.id;
    const chips = c.failed ? '<span class="mnl-k k-failed">Failed</span>' : kindsOf(c).map((k) => `<span class="mnl-k k-${k}">${KIND[k]}</span>`).join("");
    const status = c.kind === "task" || c.failed ? `<span class="mnl-st ${c.state}"><i></i>${esc(statusOf(c))}</span>` : "";
    let body = "";
    if (open) {
      const pts = c.kind === "task"
        ? `<p class="mnl-pt"><span class="mnl-k k-task">${c.how === "spoken" ? "Said" : "Typed"}</span><span>“${esc(c.command)}”</span></p>${c.state === "waiting" && c.result ? `<p class="mnl-pt"><span class="mnl-k k-task">Result</span><span>${esc(c.result)}</span></p>` : ""}`
        : c.points.map((p) => `<p class="mnl-pt"><span class="mnl-k k-${p.kind}">${KIND[p.kind]}</span><span>${esc(p.text)}</span></p>`).join("");
      const d = c.draft && ["waiting", "sending"].includes(c.state) ? `<div class="mnl-draft"><span>To ${esc(c.draft.to)} · ${esc(c.draft.channel)}${c.draft.subject ? ` · ${esc(c.draft.subject)}` : ""}</span><p>${esc(c.draft.text)}</p></div>` : "";
      const src = c.failed ? "" : c.kind === "task" ? `Your command at ${wallOf(m, c.at)}${c.how === "typed" ? " (typed)" : ""}` : `Source: ${esc(c.source ?? "this meeting")}`;
      body = `<div class="mnl-body">${pts}${d}${src ? `<span class="mnl-src">${src}</span>` : ""}<div class="mn-row">
        ${c.state === "waiting" ? `<button type="button" class="mn-pri" data-mnl="send" data-card="${esc(c.id)}">Send to ${esc(c.draft.to)}</button>` : ""}
        ${c.link && c.state === "done" ? `<button type="button" data-mnl="link" data-url="${esc(c.link)}">Open</button>` : ""}
        ${c.failed ? "" : `<button type="button" class="mnl-pin${c.pinned ? " on" : ""}" data-mnl="${c.pinned ? "unpin" : "pin"}" data-card="${esc(c.id)}" aria-pressed="${!!c.pinned}">${c.pinned ? "Pinned · in the notes" : "Pin to notes"}</button>`}
        <button type="button" data-mnl="dismiss" data-card="${esc(c.id)}">Dismiss</button></div></div>`;
    }
    return `<article class="mnl-card${open ? " open" : ""}${c.seen ? "" : " new"}${c.failed ? " failed" : ""}">
      <button type="button" class="mnl-head" data-mnl-open="${esc(c.id)}" aria-expanded="${open}"><span class="mnl-top">${chips}<span class="mnl-at">at ${wallOf(m, c.at)}</span>${c.seen ? "" : '<i class="mnl-dot" aria-label="new"></i>'}<span class="mnl-more">${open ? "Close" : "More"}</span></span>
      <span class="mnl-title">${esc(c.title)}</span>${status}</button>${body}</article>`;
  }
  function liveBoardHTML(m, lv) {
    const fresh = freshOf(m), pinned = m.cards.filter((c) => c.pinned).length;
    const shown = [...m.cards].reverse().filter((c) => lv.filter === "all" || kindsOf(c).includes(lv.filter));
    return `<div class="mnl-h"><h4>${esc(NAME())}</h4>${fresh ? `<button type="button" class="mnl-new" data-mnl="seen-all">${fresh} new</button>` : ""}<span class="mnl-pins">${pinned ? `${pinned} pinned for the notes` : "Pin what belongs in the notes"}</span></div>
      <div class="mnl-f" role="group" aria-label="Filter">${FILTERS.map(([id, label]) => `<button type="button" data-mnl-filter="${id}" aria-pressed="${lv.filter === id}">${label}</button>`).join("")}</div>
      <div class="mnl-cards">${shown.length ? shown.map((c) => cardHTML(m, c, lv)).join("") : `<p class="mn-none">Nothing here yet. ${esc(NAME())} speaks up only when it adds something.</p>`}</div>`;
  }
  function liveHTML(m, lv) {
    return `<div class="mnl">
      <div class="mnl-col"><div class="mnl-h"><h4>Transcript</h4><span>local whisper · pieces end at speech pauses · about 10–25 s behind</span></div><ol class="mnl-lines" data-mnl-lines>${liveLinesHTML(m, lv)}</ol></div>
      <div class="mnl-col"><div class="mnl-board" data-mnl-board>${liveBoardHTML(m, lv)}</div>
        ${m.ended ? "" : `<div class="mnl-tell"><label for="mnl-in">Tell ${esc(NAME())} — or say “${esc(NAME())}, …”; muted in Teams your microphone still hears you</label><div class="mn-row"><input id="mnl-in" type="text" class="mnl-in" placeholder="e.g. create a story for this" value="${esc(lv.text)}"><button type="button" class="mn-pri" data-mnl="tell">Send</button></div></div>`}</div>
    </div>`;
  }

  // ── the station ──
  let pick = null;
  const station = K.registerStation({ plugin: PLUGIN, id: "meetings", title: "Meeting notes", icon: ICON, group: "people", note: () => (st?.recording ? "takes notes now" : null), mount });

  function mount(root, api) {
    const v = { list: null, m: null, transcript: false, confirm: false, q: "", note: "" };
    const lv = { filter: "all", open: null, focus: [], text: "" };
    root.innerHTML = '<div class="mn mns"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName);

    async function load() {
      try {
        v.list = (await api.send("list")).meetings;
        pick ??= v.list[0]?.id ?? null;
        v.m = pick != null ? await api.send("meeting", { id: pick }) : null;
        if (pick != null) { const lm = await api.send("live", { id: pick }); if (lm) lives.set(pick, { id: pick, ...lm }); else lives.delete(pick); }
      } catch (e) { v.note = e.message; }
      if (!typing()) draw();
    }
    const sec = (h, xs, f = esc) => (xs?.length ? `<h4>${h}</h4><ul>${xs.map((x) => `<li>${f(x)}</li>`).join("")}</ul>` : "");
    function detailHTML(m) {
      if (!m) return '<p class="mn-none">No meeting yet. Start one with <b>Take notes</b>, or say yes when Teams is in a call.</p>';
      const n = m.notes, lm = lives.get(m.id);
      const dur = m.endedAt ? Math.round((Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 60_000) : null;
      return `<header><h3>${esc(m.title)}</h3><p class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)}${dur != null ? ` · ${dur} min` : ""}${m.language ? ` · ${esc(m.language)}` : ""} · ${esc(stateLine({ ...m, decisions: n?.decisions.length ?? 0, actions: n?.actions.length ?? 0 }))}${m.facts ? ` · ${m.facts} fact${m.facts === 1 ? "" : "s"} kept` : ""}</p></header>
        ${m.error ? `<p class="mn-err">${esc(m.error)}</p>` : ""}
        ${lm && !n ? liveHTML(lm, lv) : ""}
        ${n ? `<p class="mn-sum">${esc(n.summary)}</p>${sec("Decisions", n.decisions)}${sec("Action items", n.actions, (a) => `${a.who ? `<b>${esc(a.who)}</b>: ` : ""}${esc(a.what)}${a.due ? ` <em>(${esc(a.due)})</em>` : ""}`)}${sec("Open questions", n.questions)}${sec("Pinned during the meeting", m.pins, (p) => `${esc(p.title)}${p.result ? ` → ${esc(p.result)}` : ""}`)}` : ""}
        <div class="mn-row">
          ${n ? `<input type="text" class="mn-q" placeholder="Ask about this meeting…" value="${esc(v.q)}"><button type="button" class="mn-pri" data-mns="ask">Ask</button>` : ""}
          ${["failed", "waiting"].includes(m.state) ? '<button type="button" data-mns="retry">Try again</button>' : ""}
          ${m.transcript ? `<button type="button" data-mns="transcript">${v.transcript ? "Hide" : "Show"} the transcript</button>` : ""}
          ${["done", "failed"].includes(m.state) ? `<button type="button" data-mns="delete">${v.confirm ? "Really delete?" : "Delete"}</button>` : ""}
        </div>
        ${lm && n ? liveHTML(lm, lv) : ""}
        ${v.transcript && m.transcript ? `<ol class="mn-tr">${m.transcript.map((l) => `<li><span class="mn-at">${span(l.at)}</span><b>${esc(l.who)}</b> ${esc(l.text)}</li>`).join("")}</ol>` : ""}`;
    }
    // The transcript keeps its place, or its end in view while the newest lines come.
    function keepScroll(fn) {
      const box = el.querySelector("[data-mnl-lines]");
      const was = box ? { top: box.scrollTop, end: box.scrollHeight - box.scrollTop - box.clientHeight < 40 } : null;
      fn();
      const now = el.querySelector("[data-mnl-lines]");
      if (now) now.scrollTop = !was || was.end ? now.scrollHeight : was.top;
    }
    function draw() {
      if (!v.list) { el.innerHTML = '<p class="mn-none">Loading…</p>'; return; }
      keepScroll(() => {
        el.innerHTML = `<aside><div class="mns-ctl">${controlHTML()}</div>${v.note || note ? `<p class="mn-err">${esc(v.note || note)}</p>` : ""}
            <ul class="mn-list">${v.list.map((m) => `<li data-mns-pick="${m.id}" tabindex="0" class="${m.state}${m.id === pick ? " on" : ""}"><span class="mn-t">${esc(m.title)}</span><span class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)} · ${esc(stateLine(m))}</span></li>`).join("")}</ul></aside>
          <section>${detailHTML(v.m)}</section>`;
      });
    }
    // A live change: the transcript and the cards only — the text field keeps what is being typed.
    function drawLive(id) {
      const m = lives.get(id);
      if (!api.active() || id !== pick || !m) return;
      const lines = el.querySelector("[data-mnl-lines]"), board = el.querySelector("[data-mnl-board]");
      if (!lines || !board) { if (!typing()) draw(); return; }
      keepScroll(() => { lines.innerHTML = liveLinesHTML(m, lv); });
      board.innerHTML = liveBoardHTML(m, lv);
      const ctl = el.querySelector(".mns-ctl");
      if (ctl) ctl.innerHTML = controlHTML();
    }
    async function liveAct(a, t) {
      const m = lives.get(pick);
      if (!m) return;
      if (a === "tell") {
        const text = lv.text.trim();
        if (!text) return;
        await api.send("live-command", { id: m.id, text });
        lv.text = "";
        const input = el.querySelector(".mnl-in");
        if (input) input.value = "";
        return;
      }
      if (a === "link") { K.open(t.dataset.url); return; }
      if (a === "send") { await api.send("live-send", { id: m.id, card: t.dataset.card }); return; }
      if (a === "dismiss" && lv.open === t.dataset.card) { lv.open = null; lv.focus = []; }
      await api.send("live-card", { id: m.id, card: t.dataset.card ?? null, op: a });
    }
    el.addEventListener("click", async (e) => {
      const ctl = e.target.closest("[data-mn]");
      if (ctl) { await control(ctl.dataset.mn); return load(); }
      const p = e.target.closest("[data-mns-pick]");
      if (p) { pick = Number(p.dataset.mnsPick); v.transcript = false; v.confirm = false; lv.open = null; lv.focus = []; return load(); }
      const f = e.target.closest("[data-mnl-filter]");
      if (f) { lv.filter = f.dataset.mnlFilter; drawLive(pick); return; }
      const head = e.target.closest("[data-mnl-open]");
      if (head) {
        const m = lives.get(pick), c = m?.cards.find((x) => x.id === head.dataset.mnlOpen);
        if (!c) return;
        const opening = lv.open !== c.id;
        lv.open = opening ? c.id : null;
        lv.focus = opening ? c.lines : [];
        drawLive(pick);
        if (opening && c.lines.length) el.querySelector(`[data-mnl-lines] [data-n="${c.lines[0]}"]`)?.scrollIntoView({ block: "nearest" });
        if (opening && !c.seen) api.send("live-card", { id: m.id, card: c.id, op: "seen" }).catch((err) => { v.note = err.message; });
        return;
      }
      const la = e.target.closest("[data-mnl]");
      if (la) {
        v.note = "";
        try { await liveAct(la.dataset.mnl, la); } catch (err) { v.note = err.message; draw(); }
        return;
      }
      const a = e.target.closest("[data-mns]")?.dataset.mns;
      if (!a || !v.m) return;
      v.note = "";
      try {
        if (a === "transcript") { v.transcript = !v.transcript; draw(); return; }
        if (a === "ask") { K.ask((await api.send("ask", { id: v.m.id, question: v.q })).text); v.q = ""; draw(); return; }
        if (a === "retry") await api.send("retry", { id: v.m.id });
        if (a === "delete") {
          if (!v.confirm) { v.confirm = true; draw(); return; }
          await api.send("delete", { id: v.m.id });
          pick = null; v.confirm = false;
        }
      } catch (err) { v.note = err.message; }
      load();
    });
    el.addEventListener("input", (e) => {
      if (e.target.matches(".mn-q")) v.q = e.target.value;
      else if (e.target.matches(".mnl-in")) lv.text = e.target.value;
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches(".mn-q")) el.querySelector('[data-mns="ask"]')?.click();
      else if (e.key === "Enter" && e.target.matches(".mnl-in")) el.querySelector('[data-mnl="tell"]')?.click();
      else if (e.key === "Enter" && e.target.matches("[data-mns-pick]")) e.target.click();
    });
    const onState = () => { if (api.active()) load(); };
    listeners.add(onState);
    liveDraws.add(drawLive);
    K.on(PLUGIN, "done", () => { if (api.active()) load(); });
    setInterval(() => { if (api.active() && !typing()) load(); }, 30_000);
    load();
    return {
      render: () => load(),
      escape: () => {
        if (v.transcript) { v.transcript = false; draw(); return true; }
        if (lv.open) { lv.open = null; lv.focus = []; drawLive(pick); return true; }
        return false;
      },
      // No close: the orbit mounts a station once and only renders it on each opening, so what a close took away would
      // stay away — the live transcript stopped at the first closing (2026-12-18). Each of them checks api.active().
    };
  }
})();
