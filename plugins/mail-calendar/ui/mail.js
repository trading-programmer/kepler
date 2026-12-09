// The Mail station and its widget: the mails handed over as files on top (a .eml Outlook saved into Downloads), then the last two
// weeks' mail that is not done; the mail picked beside it — who, when, its files, what the triage made of it, its text.
// Session (the owner drives) or Take care of it (the operator drives, reports back): a task and a repository to look
// over first, then the session with the mail as its brief and the attachments as files. Done takes it off the list. A
// mail handed over opens the station on it, on the PC. Everything under .ml; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "mail-calendar";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const ICON = `<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"><rect x="8" y="14" width="48" height="36" rx="5"/><path d="M10 18l22 17 22-17"/></g></svg>`;
  const device = document.documentElement.dataset.device; // phone | tablet | undefined (the PC)
  const nameOf = (a) => String(a ?? "").replace(/\s*<[^>]+>/g, "").replace(/^"|"$/g, "").trim() || String(a ?? "");
  const addressOf = (a) => String(a ?? "").match(/<([^>]+)>/)?.[1] ?? "";
  const when = (iso) => {
    const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
  };
  const longWhen = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const size = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1e3 ? `${Math.round(n / 1e3)} KB` : `${n} B`);

  let pick = null; // the mail shown; a mail handed over sets it before the station opens
  const station = K.registerStation({ plugin: PLUGIN, id: "mail", title: "Mail", icon: ICON, wide: true, mount });
  // A mail handed over: the station opens on it (the PC only — the phone is not where the file was saved).
  K.on(PLUGIN, "changed", (d) => { if (d?.took && !device && !document.hidden) { pick = d.took; station.open(); } });

  // The widget (the column, a window on the desk): the mails that want the owner — handed over, or needing him —, five
  // at most; a click opens the station on one. Shown while there is one.
  let wanted = null;
  async function readWanted() {
    try { wanted = (await K.send(PLUGIN, "list")).mails.filter((m) => m.dropped || m.relevance === "needs_you"); } catch { wanted = null; }
    widget.refresh();
  }
  const widget = K.registerWidget({
    plugin: PLUGIN, id: "mail", title: "Mail",
    render: () => (wanted?.length
      ? `<ul class="ml-list mlw">${wanted.slice(0, 5).map((m) => `<li data-ml-open="${esc(m.id)}" tabindex="0" class="${m.relevance === "needs_you" ? "you" : ""}">`
        + `<span class="ml-top"><b>${esc(nameOf(m.from))}</b><span class="ml-when">${esc(when(m.receivedAt))}</span></span>`
        + `<span class="ml-subj">${m.dropped ? '<i class="ml-tag">handed over</i>' : ""}${esc(m.subject || "(no subject)")}</span></li>`).join("")}</ul>`
        + `${wanted.length > 5 ? `<p class="mlw-more">${wanted.length - 5} more in the station</p>` : ""}`
      : ""),
    events: {
      click: (t) => { const o = t.closest("[data-ml-open]"); if (o) { pick = o.dataset.mlOpen; station.open(); } },
      keydown: (t, e) => { if (e.key === "Enter" && t.matches("[data-ml-open]")) t.click(); },
    },
  });
  K.on(PLUGIN, "changed", () => readWanted());
  setTimeout(readWanted, 1500);
  setInterval(() => { if (!document.hidden) readWanted(); }, 60_000);

  function mount(root, api) {
    const v = { list: null, dropDir: null, m: null, go: null, reply: null, note: "", busy: false };
    root.innerHTML = '<div class="ml"></div>';
    const el = root.firstChild;
    const typing = () => el.contains(document.activeElement) && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName);

    async function load() {
      try {
        const r = await api.send("list");
        v.list = r.mails; v.dropDir = r.dropDir;
        if (!v.list.some((m) => m.id === pick)) pick = v.list[0]?.id ?? null;
        if (pick && v.m?.id !== pick) { v.m = await api.send("open", { id: pick }); v.go = null; v.reply = null; }
        if (!pick) v.m = null;
      } catch (e) { v.note = e.message; }
      if (!typing()) draw();
    }

    const rowHTML = (m) => `<li data-ml-pick="${esc(m.id)}" tabindex="0" class="${m.id === pick ? "on" : ""}${m.relevance === "needs_you" ? " you" : ""}">`
      + `<span class="ml-top"><b>${esc(nameOf(m.from))}</b><span class="ml-when">${esc(when(m.receivedAt))}</span></span>`
      + `<span class="ml-subj">${m.dropped ? '<i class="ml-tag">handed over</i>' : ""}${m.hasAttachments ? '<i class="ml-clip" title="Attachments">⧉</i>' : ""}${esc(m.subject || "(no subject)")}</span>`
      + `${m.summary ? `<span class="ml-sum">${esc(m.summary)}</span>` : ""}</li>`;

    // The panel over the mail: the task and where the session works, then Start session or Hand to Kepler.
    function goHTML() {
      const g = v.go;
      if (!g) return "";
      if (g.loading) return '<div class="ml-go"><p class="ml-none">Reading the mail for a task…</p></div>';
      const opts = [`<option value=""${g.repo ? "" : " selected"}>No repository — the workspace root</option>`,
        ...g.repos.map((r) => `<option value="${esc(r.path)}"${r.path === g.repo ? " selected" : ""}>${esc(r.label)}</option>`)].join("");
      return `<div class="ml-go"><label>Task<textarea class="ml-task" rows="4">${esc(g.task)}</textarea></label>
        <label>Works in<select class="ml-repo">${opts}</select></label>
        <div class="ml-row"><button type="button" class="${g.mode === "session" ? "ml-pri" : ""}" data-ml="start"${v.busy ? " disabled" : ""}>Start session</button>
        <button type="button" class="${g.mode === "handle" ? "ml-pri" : ""}" data-ml="handle"${v.busy ? " disabled" : ""} title="Kepler drives the session, answers what he is sure of, asks you the rest and reports back">Hand to Kepler</button>
        <button type="button" data-ml="cancel">Cancel</button></div></div>`;
    }
    // The reply, sent by the owner's Outlook: to, Reply all, subject, the text — a few words of what to say make ✦ Draft
    // write it in their voice —, then Outlook's compose window with it (the PC's: a phone cannot open it there).
    function replyHTML() {
      const r = v.reply;
      if (!r) return "";
      if (r.loading) return '<div class="ml-go"><p class="ml-none">Getting the reply ready…</p></div>';
      return `<div class="ml-go ml-reply"><label>To<input type="text" class="ml-to" value="${esc(r.to)}"></label>
        ${r.ccAll.length ? `<label class="ml-check"><input type="checkbox" class="ml-all"${r.all ? " checked" : ""}> Reply all (${r.ccAll.length} more)</label>` : ""}
        ${r.all || r.cc ? `<label>Cc<input type="text" class="ml-cc" value="${esc(r.cc)}"></label>` : ""}
        <label>Subject<input type="text" class="ml-subject" value="${esc(r.subject)}"></label>
        <label>Text<textarea class="ml-body" rows="9" placeholder="A few words of what to say, then ✦ Draft — or write it yourself">${esc(r.body)}</textarea></label>
        <div class="ml-row"><button type="button" data-ml="write"${r.busy ? " disabled" : ""} title="Writes the reply in your voice — from your words in the text, else what you would most likely answer">${r.busy ? "Writing…" : "✦ Draft"}</button>
        <button type="button" class="ml-pri" data-ml="compose"${device || r.busy ? " disabled" : ""} title="${device ? "Outlook opens on the PC" : "Outlook opens with it — you send it there"}">Open in Outlook</button>
        <button type="button" data-ml="cancel">Cancel</button></div></div>`;
    }
    async function openReply() {
      v.note = ""; v.go = null;
      v.reply = { loading: true };
      draw();
      try {
        const h = await api.send("reply", { id: v.m.id });
        v.reply = { to: h.to.join(", "), cc: "", ccAll: h.ccAll, all: false, subject: h.subject, body: "", busy: false };
      } catch (e) { v.reply = null; v.note = e.message; }
      draw();
      el.querySelector(".ml-body")?.focus();
    }
    async function write() {
      const r = v.reply;
      r.busy = true; v.note = ""; draw();
      try { r.body = (await api.send("write", { id: v.m.id, note: r.body })).body; } catch (e) { v.note = e.message; }
      r.busy = false;
      draw();
    }
    async function compose() {
      const r = v.reply;
      try {
        const c = await api.send("compose", { to: r.to, cc: r.cc, subject: r.subject, body: r.body });
        v.reply = null;
        v.note = c.clipboard ? "Outlook is open. The text was too long for its link: it is on the clipboard — paste it there (Ctrl+V)." : "Outlook is open with your reply — send it there.";
      } catch (e) { v.note = e.message; }
      draw();
    }
    function detailHTML(m) {
      if (!m) {
        return `<div class="ml-empty"><p><b>No mail here.</b></p><p>Hand one over from Outlook: open it, then <b>… → Save as</b>. It lands in ${esc(v.dropDir ?? "Downloads")} and shows up here within seconds, its attachments with it.</p></div>`;
      }
      const files = m.files.length ? `<div class="ml-files">${m.files.map((f) => `<button type="button" class="ml-file" data-ml-file="${esc(f.name)}"${device ? " disabled" : ""} title="${device ? esc(f.name) : `Open ${esc(f.name)} on the PC`}">⧉ ${esc(f.name)} <span>${size(f.bytes)}</span></button>`).join("")}</div>` : "";
      const triage = m.summary || m.action ? `<div class="ml-triage">${m.summary ? `<p>${esc(m.summary)}</p>` : ""}${m.action ? `<p class="ml-next">Next: ${esc(m.action)}${m.due ? ` <em>(due ${esc(m.due)})</em>` : ""}</p>` : ""}</div>` : "";
      return `<header><h3>${esc(m.subject || "(no subject)")}</h3>
          <p class="ml-meta"><b>${esc(nameOf(m.from))}</b> <span>${esc(addressOf(m.from))}</span></p>
          ${m.to ? `<p class="ml-meta">to ${esc(m.to)}</p>` : ""}
          <p class="ml-meta">${esc(longWhen(m.receivedAt))}${m.importance === "high" ? " · <span class=\"ml-high\">important</span>" : ""}${m.dropped ? " · handed over" : ""}</p></header>
        ${files}
        <div class="ml-row"><button type="button" class="ml-pri" data-ml="reply">Reply</button><button type="button" class="ml-pri" data-ml="session">Session</button><button type="button" class="ml-pri" data-ml="takecare">Take care of it</button><button type="button" data-ml="done">Done</button></div>
        ${v.note ? `<p class="ml-err">${esc(v.note)}</p>` : ""}${goHTML()}${replyHTML()}${triage}
        <div class="ml-text">${esc(m.text ?? "(no text)")}</div>${m.history ? `<div class="ml-hist"><p class="ml-histhead">Earlier in the thread</p><div class="ml-text">${esc(m.history)}</div></div>` : ""}`;
    }
    function draw() {
      if (!v.list) { el.innerHTML = '<p class="ml-none">Loading…</p>'; return; }
      el.innerHTML = `<aside>${v.list.length ? `<ul class="ml-list">${v.list.map(rowHTML).join("")}</ul>` : '<p class="ml-none">Nothing in the last two weeks.</p>'}</aside><section>${detailHTML(v.m)}</section>`;
    }

    async function openGo(mode) {
      v.note = "";
      v.go = { mode, loading: true };
      draw();
      try {
        const d = await api.send("draft", { id: v.m.id });
        v.go = { mode, task: d.task, repo: d.repo, repos: d.repos };
      } catch (e) { v.go = null; v.note = e.message; }
      draw();
      el.querySelector(".ml-task")?.focus();
    }
    async function go(mode) {
      const task = el.querySelector(".ml-task")?.value.trim(), repo = el.querySelector(".ml-repo")?.value || null;
      if (!task) { v.note = "Say what the session should do."; draw(); return; }
      v.busy = true; v.note = ""; draw();
      try {
        if (mode === "session") {
          K.startSession(await api.send("session", { id: v.m.id, task, repo }));
          v.go = null;
        } else {
          const r = await api.send("handle", { id: v.m.id, task, repo });
          v.go = null;
          v.note = `Kepler has it — in ${r.how === "new" ? "a new session" : "the session"} "${r.session}". He reports back when it is done.`;
        }
      } catch (e) { v.note = e.message; }
      v.busy = false;
      draw();
    }

    el.addEventListener("click", async (e) => {
      const p = e.target.closest("[data-ml-pick]");
      if (p) { pick = p.dataset.mlPick; v.note = ""; return load(); }
      const f = e.target.closest("[data-ml-file]");
      if (f && v.m) { try { await api.send("openFile", { id: v.m.id, name: f.dataset.mlFile }); } catch (err) { v.note = err.message; draw(); } return; }
      const a = e.target.closest("[data-ml]")?.dataset.ml;
      if (!a || !v.m) return;
      if (a === "session" || a === "takecare") { v.reply = null; return openGo(a === "session" ? "session" : "handle"); }
      if (a === "reply") return openReply();
      if (a === "write") return write();
      if (a === "compose") return compose();
      if (a === "start") return go("session");
      if (a === "handle") return go("handle");
      if (a === "cancel") { v.go = null; v.reply = null; draw(); return; }
      if (a === "done") {
        try { await api.send("done", { id: v.m.id }); pick = null; v.m = null; v.go = null; v.reply = null; v.note = ""; } catch (err) { v.note = err.message; }
        load();
      }
    });
    // What he types in the reply stays through a redraw.
    el.addEventListener("input", (e) => {
      const r = v.reply;
      if (!r) return;
      for (const [cls, key] of [["ml-to", "to"], ["ml-cc", "cc"], ["ml-subject", "subject"], ["ml-body", "body"]]) if (e.target.classList.contains(cls)) r[key] = e.target.value;
      if (e.target.classList.contains("ml-all")) { r.all = e.target.checked; r.cc = r.all ? r.ccAll.join(", ") : ""; draw(); }
    });
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("[data-ml-pick]")) e.target.click();
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && e.target.matches(".ml-task")) go(v.go?.mode ?? "session");
    });
    K.on(PLUGIN, "changed", () => { if (api.active()) load(); });
    const timer = setInterval(() => { if (api.active() && !typing() && !v.go && !v.reply) load(); }, 60_000);
    load();
    return {
      render: () => load(),
      escape: () => { if (v.go || v.reply) { v.go = null; v.reply = null; draw(); return true; } return false; },
      close: () => clearInterval(timer),
    };
  }
})();
