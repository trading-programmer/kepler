// The Wire station: the sources — how each is read, its requests today, whether it waits (a rate limit, the work
// network) — the stream of the kept days grouped by hour, filterable, and the picked story: its items, a question to the
// assistant about it, a session for it. Everything under .wrs; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit, U = window.KeplerWireUI;
  if (!K || !U) return;
  const PLUGIN = "wire";
  const { esc, hhmm, dayOf, head, storyHTML, muteHTML, chipsHTML, filterOf, act } = U;
  const ICON = `<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"><path d="M22 20h26M22 32h26M22 44h18"/></g><g fill="currentColor"><circle cx="13" cy="20" r="3.2"/><circle cx="13" cy="32" r="3.2"/><circle cx="13" cy="44" r="3.2"/></g></svg>`;
  const ago = (iso) => { if (!iso) return "never"; const m = Math.round((Date.now() - Date.parse(iso)) / 60_000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

  const handle = K.registerStation({ plugin: PLUGIN, id: "wire", title: "Wire", icon: ICON, wide: true, group: "know", note: () => (U.unread() ? `${U.unread()} new` : null), mount });
  window.KeplerWireStation = handle;

  function mount(root, api) {
    const st = { data: null, filter: "all", pick: null, note: "", q: "", muting: false };
    root.innerHTML = '<div class="wrs"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && document.activeElement.tagName === "INPUT";

    async function load() {
      try {
        st.data = await api.send("station");
        if (U.wanted.id) { st.pick = U.wanted.id; U.wanted.id = null; }
        st.pick ??= st.data.stories[0]?.id ?? null;
        const unseen = st.data.stories.filter((s) => !s.seen).map((s) => s.id);
        if (unseen.length && api.active()) api.send("seen", { all: true }).catch(() => {});
      } catch (e) { st.note = e.message; }
      if (!typing()) draw();
    }

    function sourcesHTML(list) {
      return list.map((s) => {
        const state = s.backoffUntil ? `waits until ${hhmm(s.backoffUntil)}${s.error ? ` · ${s.error}` : ""}` : s.waits ? `waits for ${s.waits}` : s.error ? s.error : `read ${ago(s.lastOkAt)}`;
        const calls = s.calls || s.free ? `${s.calls} request${s.calls === 1 ? "" : "s"} today${s.free ? `, ${s.free} unchanged (free)` : ""}` : "no requests today";
        return `<div class="wrs-src"><i class="${s.backoffUntil || s.error ? "warn" : s.waits ? "wait" : ""}"></i><b>${esc(s.label)}</b><span>${esc(s.how ?? "")}</span><span>${esc(calls)} · ${s.items} item${s.items === 1 ? "" : "s"}</span><span class="${s.backoffUntil || s.error ? "w" : ""}">${esc(state)}</span></div>`;
      }).join("") || '<p class="wrs-none">No source yet: switch on a plugin that gives one (Jira & Confluence, GitHub, Jenkins, Teams, Mail & calendar, Watchdog).</p>';
    }
    // What is muted, each with its way back.
    function mutesHTML(list) {
      if (!list?.length) return "";
      return `<h5 class="wrs-mh">Muted</h5>${list.map((m) => `<div class="wrs-muted"><span><b>${esc(m.label ?? m.topic)}</b>${m.mode === "routine" ? " · only when it fails" : ""}</span><button type="button" data-wrs-unmute="${esc(m.topic)}">Unmute</button></div>`).join("")}`;
    }
    // The stream by hour today, by day before.
    function streamHTML(stories) {
      const today = new Date().toDateString(), groups = new Map();
      for (const s of stories) {
        const d = new Date(s.at), k = d.toDateString() === today ? `${String(d.getHours()).padStart(2, "0")}:00` : dayOf(s.at);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(s);
      }
      return [...groups].map(([k, list]) => `<div class="wrs-hour">${esc(k)}</div><ul class="wr-list">${list.map((s) => storyHTML(s, { actions: false }).replace('class="wr-it', `class="wr-it${s.id === st.pick ? " picked" : ""}`)).join("")}</ul>`).join("")
        || '<p class="wrs-none">Nothing in the wire yet. The sources are read every few minutes.</p>';
    }
    function detailHTML(s) {
      if (!s) return '<p class="wrs-none">Pick a story.</p>';
      const tag = s.key.startsWith("ticket:") ? s.key.slice(7) : s.key.startsWith("pr:") ? s.key.slice(3) : null;
      return `<div class="wrs-story">
        ${tag ? `<div class="wr-key"><b>${esc(tag)}</b>${s.count > 1 ? ` · ${s.count} updates` : ""}</div>` : ""}
        <h2>${esc(head(s))}</h2>${s.context ? `<p class="wr-ctx">${esc(s.context)}</p>` : ""}
        <ul class="wr-parts">${s.items.map((i) => `<li><span class="t">${hhmm(i.at)}</span><span class="s">${esc(U.code(i.source))}</span><span class="x">${i.url ? `<a href="#" data-wrs-url="${esc(i.url)}">${esc(i.text)}</a>` : esc(i.text)}${i.actor ? ` <em>· ${esc(i.actor)}</em>` : ""}</span></li>`).join("")}</ul>
        <div class="wr-acts">${s.url || s.items.some((i) => i.url) ? '<button type="button" class="pri" data-wrs-act="open">Open</button>' : ""}<button type="button" data-wrs-act="session">Start a session</button><button type="button" data-wrs-act="mute">Mute…</button></div>
        ${st.muting ? muteHTML(s) : ""}
        <form class="wrs-ask" data-wrs-ask><input id="wrsAsk" value="${esc(st.q)}" placeholder="Ask about this story" aria-label="Ask about this story" autocomplete="off"><button type="submit">Ask</button></form>
      </div>`;
    }
    function draw() {
      const d = st.data;
      if (!d) { el.innerHTML = `<p class="wrs-none">${esc(st.note || "Reading the wire…")}</p>`; return; }
      const list = d.stories.filter(filterOf(st.filter)), pick = d.stories.find((s) => s.id === st.pick) ?? null;
      const ed = d.editor;
      el.innerHTML = `<div class="wrs-head"><h1>${ICON}Wire</h1><span class="wrs-tally">${d.stories.length} stories · headlines by ${esc(ed.model || "the fast model")} · ${ed.calls} of ${ed.cap} calls today</span></div>
        <div class="wrs-grid">
          <section class="wrs-col" aria-label="Sources"><h5>Sources</h5>${sourcesHTML(d.sources)}${mutesHTML(d.mutes)}</section>
          <section class="wrs-col wrs-mid" aria-label="Stream">${chipsHTML(d.stories, st.filter)}${streamHTML(list)}</section>
          <section class="wrs-col" aria-label="Story"><h5>Story</h5>${detailHTML(pick)}</section>
        </div>${st.note ? `<p class="wrs-note">${esc(st.note)}</p>` : ""}`;
    }

    el.addEventListener("click", async (e) => {
      const f = e.target.closest("[data-wr-f]");
      if (f) { st.filter = f.dataset.wrF; draw(); return; }
      const u = e.target.closest("[data-wrs-url]");
      if (u) { e.preventDefault(); K.open(u.dataset.wrsUrl); return; }
      const un = e.target.closest("[data-wrs-unmute]");
      if (un) { try { await api.send("unmute", { topic: un.dataset.wrsUnmute }); await load(); } catch (err) { st.note = err.message; draw(); } return; }
      const a = e.target.closest("[data-wrs-act]"), s = st.data?.stories.find((x) => x.id === st.pick);
      const mute = e.target.closest("[data-wr-mute]");
      if (mute && s) {
        st.muting = false;
        if (mute.dataset.wrMute !== "cancel") { try { await api.send("mute", { id: s.id, mode: mute.dataset.wrMute }); st.pick = null; await load(); return; } catch (err) { st.note = err.message; } }
        draw();
        return;
      }
      if (a?.dataset.wrsAct === "mute") { st.muting = !st.muting; draw(); return; }
      if (a && s) { try { await act(a.dataset.wrsAct, s); } catch (err) { st.note = err.message; draw(); } return; }
      const it = e.target.closest("[data-wr]");
      if (it) { st.pick = Number(it.dataset.wr); st.q = ""; st.muting = false; draw(); }
    });
    el.addEventListener("input", (e) => { if (e.target.id === "wrsAsk") st.q = e.target.value; });
    el.addEventListener("submit", async (e) => {
      e.preventDefault();
      const s = st.data?.stories.find((x) => x.id === st.pick);
      if (!s || !st.q.trim()) return;
      try { K.ask((await api.send("ask", { id: s.id, question: st.q.trim() })).text); st.q = ""; draw(); }
      catch (err) { st.note = err.message; draw(); }
    });
    K.on(PLUGIN, "changed", () => { if (api.active()) load(); });
    let timer = setInterval(() => { if (api.active()) load(); }, 60_000);
    load();
    return {
      render: () => load(),
      escape: () => false,
      close: () => clearInterval(timer),
    };
  }
})();
