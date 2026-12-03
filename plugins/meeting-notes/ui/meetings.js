// Meeting notes in the orbit. The widget: the setup until it is done, the offer while a watched app (Teams) holds the
// microphone, the recording with its clock, levels and Stop — or a Take notes button — and the latest meetings. The bar
// line: the offer and the recording, so both show whatever is open. The station: every meeting, its notes, its
// transcript while it is kept. Everything under .mn; it talks to the plugin's server only.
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
  const update = (d) => { st = d; widget.refresh(); bar.refresh(); for (const f of listeners) f(); };
  async function read() { try { update(await K.send(PLUGIN, "state")); } catch (e) { note = e.message; widget.refresh(); } }
  async function act(what, data) {
    note = "";
    try { const r = await K.send(PLUGIN, what, data); if (r?.setup) update(r); else await read(); } catch (e) { note = e.message; widget.refresh(); for (const f of listeners) f(); }
  }

  function setupHTML(s) {
    if (s.running) return `<div class="mn-setup"><p>Downloading the transcription — ${mb(s.running.done)} of ${mb(s.running.total)}</p><i class="mn-meter wide"><b style="width:${Math.round((s.running.done / Math.max(1, s.running.total)) * 100)}%"></b></i></div>`;
    return `<div class="mn-setup"><p>Meetings are transcribed on this PC with whisper.cpp. That needs a one-time download of ${mb(s.bytes)}: ${esc(s.missing.map((m) => m.what).join(", "))}.</p>
      ${s.error ? `<p class="mn-err">${esc(s.error)}</p>` : ""}<button type="button" class="mn-pri" data-mn="setup">Set up</button></div>`;
  }
  function controlHTML() {
    if (!st) return "";
    if (!st.setup.ready) return setupHTML(st.setup);
    const r = st.recording;
    if (r) {
      const lv = r.levels ?? {};
      return `<div class="mn-rec"><div class="mn-rec-top"><span class="mn-dot"></span><b data-mn-clock="${esc(r.startedAt)}">${clock(r.startedAt)}</b><span class="mn-title">${esc(r.title)}</span></div>
        <div class="mn-levels"><span>You</span>${meter(lv.mic)}<span>Call</span>${meter(lv.system)}</div>
        <button type="button" class="mn-stop" data-mn="stop">Stop and write the notes</button></div>`;
    }
    if (st.offer) {
      return `<div class="mn-offer"><p><b>${esc(st.offer.app)}</b> is using the microphone. Take notes of this meeting?</p>
        <div class="mn-row"><button type="button" class="mn-pri" data-mn="start-offer">Take notes</button><button type="button" data-mn="decline">Not this one</button></div></div>`;
    }
    return `<div class="mn-row"><button type="button" class="mn-pri" data-mn="start">● Take notes</button></div>`;
  }
  const recentHTML = (list) => (list.length ? `<ul class="mn-list">${list.map((m) => `<li data-mn-open="${m.id}" tabindex="0" class="${m.state}"><span class="mn-t">${esc(m.title)}</span><span class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)} · ${esc(stateLine(m))}</span></li>`).join("")}</ul>` : "");

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "meetings", title: "Meeting notes",
    render: () => (st ? `<div class="mn">${controlHTML()}${note ? `<p class="mn-err">${esc(note)}</p>` : ""}${recentHTML(st.recent.filter((m) => m.id !== st.recording?.id).slice(0, 4))}</div>` : ""),
    events: {
      click: (t) => {
        const b = t.closest("[data-mn]");
        if (b) {
          const a = b.dataset.mn;
          if (a === "start-offer") act("start", { offered: true });
          else act(a);
          return;
        }
        const o = t.closest("[data-mn-open]");
        if (o) { pick = Number(o.dataset.mnOpen); station.open(); }
      },
      keydown: (t, e) => { if (e.key === "Enter" && t.matches("[data-mn-open]")) t.click(); },
    },
  });

  // The top bar: the offer and the recording.
  const bar = K.registerBar({
    plugin: PLUGIN, id: "meetings",
    render: () => {
      if (!st?.setup.ready) return "";
      if (st.recording) return `<span class="mnb"><button type="button" class="mnb-l" data-mnb="open" title="Meeting notes"><i class="mn-dot"></i>NOTES <span data-mn-clock="${esc(st.recording.startedAt)}">${clock(st.recording.startedAt)}</span></button><button type="button" class="mnb-b" data-mnb="stop">Stop</button></span>`;
      if (st.offer) return `<span class="mnb"><span class="mnb-x">${esc(st.offer.app)} meeting — take notes?</span><button type="button" class="mnb-b pri" data-mnb="start">Yes</button><button type="button" class="mnb-b" data-mnb="decline">No</button></span>`;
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

  // ── the station ──
  let pick = null;
  const station = K.registerStation({ plugin: PLUGIN, id: "meetings", title: "Meeting notes", icon: ICON, mount });

  function mount(root, api) {
    const v = { list: null, m: null, transcript: false, confirm: false, q: "", note: "" };
    root.innerHTML = '<div class="mn mns"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && ["INPUT", "TEXTAREA"].includes(document.activeElement.tagName);

    async function load() {
      try {
        v.list = (await api.send("list")).meetings;
        pick ??= v.list[0]?.id ?? null;
        v.m = pick != null ? await api.send("meeting", { id: pick }) : null;
      } catch (e) { v.note = e.message; }
      if (!typing()) draw();
    }
    const sec = (h, xs, f = esc) => (xs?.length ? `<h4>${h}</h4><ul>${xs.map((x) => `<li>${f(x)}</li>`).join("")}</ul>` : "");
    function detailHTML(m) {
      if (!m) return '<p class="mn-none">No meeting yet. Start one with <b>Take notes</b>, or say yes when Teams is in a call.</p>';
      const n = m.notes;
      const dur = m.endedAt ? Math.round((Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 60_000) : null;
      return `<header><h3>${esc(m.title)}</h3><p class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)}${dur != null ? ` · ${dur} min` : ""}${m.language ? ` · ${esc(m.language)}` : ""} · ${esc(stateLine({ ...m, decisions: n?.decisions.length ?? 0, actions: n?.actions.length ?? 0 }))}${m.facts ? ` · ${m.facts} fact${m.facts === 1 ? "" : "s"} kept` : ""}</p></header>
        ${m.error ? `<p class="mn-err">${esc(m.error)}</p>` : ""}
        ${n ? `<p class="mn-sum">${esc(n.summary)}</p>${sec("Decisions", n.decisions)}${sec("Action items", n.actions, (a) => `${a.who ? `<b>${esc(a.who)}</b>: ` : ""}${esc(a.what)}${a.due ? ` <em>(${esc(a.due)})</em>` : ""}`)}${sec("Open questions", n.questions)}` : ""}
        <div class="mn-row">
          ${n ? `<input type="text" class="mn-q" placeholder="Ask about this meeting…" value="${esc(v.q)}"><button type="button" class="mn-pri" data-mns="ask">Ask</button>` : ""}
          ${["failed", "waiting"].includes(m.state) ? '<button type="button" data-mns="retry">Try again</button>' : ""}
          ${m.transcript ? `<button type="button" data-mns="transcript">${v.transcript ? "Hide" : "Show"} the transcript</button>` : ""}
          ${["done", "failed"].includes(m.state) ? `<button type="button" data-mns="delete">${v.confirm ? "Really delete?" : "Delete"}</button>` : ""}
        </div>
        ${v.transcript && m.transcript ? `<ol class="mn-tr">${m.transcript.map((l) => `<li><span class="mn-at">${span(l.at)}</span><b>${esc(l.who)}</b> ${esc(l.text)}</li>`).join("")}</ol>` : ""}`;
    }
    function draw() {
      if (!v.list) { el.innerHTML = '<p class="mn-none">Loading…</p>'; return; }
      el.innerHTML = `<aside><div class="mns-ctl">${controlHTML()}</div>${v.note || note ? `<p class="mn-err">${esc(v.note || note)}</p>` : ""}
          <ul class="mn-list">${v.list.map((m) => `<li data-mns-pick="${m.id}" tabindex="0" class="${m.state}${m.id === pick ? " on" : ""}"><span class="mn-t">${esc(m.title)}</span><span class="mn-m">${dayOf(m.startedAt)} ${hhmm(m.startedAt)} · ${esc(stateLine(m))}</span></li>`).join("")}</ul></aside>
        <section>${detailHTML(v.m)}</section>`;
    }
    el.addEventListener("click", async (e) => {
      const ctl = e.target.closest("[data-mn]");
      if (ctl) { const a = ctl.dataset.mn; await act(a === "start-offer" ? "start" : a, a === "start-offer" ? { offered: true } : undefined); return load(); }
      const p = e.target.closest("[data-mns-pick]");
      if (p) { pick = Number(p.dataset.mnsPick); v.transcript = false; v.confirm = false; return load(); }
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
    el.addEventListener("input", (e) => { if (e.target.matches(".mn-q")) v.q = e.target.value; });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches(".mn-q")) el.querySelector('[data-mns="ask"]')?.click();
      else if (e.key === "Enter" && e.target.matches("[data-mns-pick]")) e.target.click();
    });
    const onState = () => { if (api.active()) load(); };
    listeners.add(onState);
    K.on(PLUGIN, "done", () => { if (api.active()) load(); });
    const timer = setInterval(() => { if (api.active() && !typing()) load(); }, 30_000);
    load();
    return {
      render: () => load(),
      escape: () => { if (v.transcript) { v.transcript = false; draw(); return true; } return false; },
      close: () => { listeners.delete(onState); clearInterval(timer); },
    };
  }
})();
