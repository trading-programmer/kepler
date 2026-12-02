// The Wire widget and its line in the orbit's top bar. The widget: the last two hours' pulse, filters, the stories
// newest first — a headline, a line of context, who, where, when; a click unfolds a story's items and its actions
// (open, ask the assistant, start a session). An important story that arrives lights up once; nothing pops up. The bar
// line: one headline at a time, the next every few seconds, and how many are new; a click opens the station.
// The shared drawing (window.KeplerWireUI) is the station's too (ui/station.js).
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "wire";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const CODES = { jira: "JI", confluence: "CF", git: "GIT", github: "PR", actions: "CI", jenkins: "JK", teams: "TM", calendar: "CAL", mail: "ML", watchdog: "WD" };
  const NAMES = { jira: "Jira", confluence: "Confluence", git: "Git", github: "PRs", actions: "Actions", jenkins: "Jenkins", teams: "Teams", calendar: "Calendar", mail: "Mail", watchdog: "Watchdog" };
  const code = (src) => CODES[src] ?? String(src ?? "?").slice(0, 3).toUpperCase();
  const name = (src) => NAMES[src] ?? src;
  const hhmm = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };
  const dayOf = (iso) => new Date(iso).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  const head = (s) => s.headline ?? s.items.at(-1)?.text ?? "";
  const label = (s) => (s.key.startsWith("ticket:") ? s.key.slice(7) : s.key.startsWith("pr:") ? s.key.slice(3) : null);
  const failed = (s) => s.items.some((i) => /\b(failed|failure)\b/i.test(i.text)) && s.level !== "low";
  const glyph = (s) => `<span class="wr-g${failed(s) ? " bad" : s.level === "high" ? " hot" : ""}" title="${esc(name(s.items.at(-1)?.source))}">${esc(code(s.items.at(-1)?.source))}</span>`;
  const dot = (i) => (/\b(failed|failure|cancelled)\b/i.test(i.text) ? "bad" : /\b(passed|merged|approved|resolved|done)\b/i.test(i.text) ? "ok" : i.level === "high" ? "hot" : "");

  // What a story's mute names: the topic of its latest item, and whether that thing has routine (a build that passed).
  const muteOf = (s) => { const i = [...s.items].reverse().find((x) => x.topic) ?? s.items.at(-1); return { label: i?.topicLabel ?? i?.place ?? name(i?.source), routine: i?.ok != null }; };
  function muteHTML(s) {
    const m = muteOf(s);
    return `<div class="wr-mute"><span>Mute <b>${esc(m.label)}</b>:</span>${m.routine ? '<button type="button" data-wr-mute="routine">Only when it fails</button>' : ""}<button type="button" data-wr-mute="all">Completely</button><button type="button" data-wr-mute="cancel">Cancel</button></div>`;
  }
  // One story as a list item; open: its items and actions shown; flash: it just arrived; muting: its mute's choices.
  function storyHTML(s, { open = false, flash = false, actions = true, muting = false } = {}) {
    const tag = label(s);
    const meta = [tag ? `<span class="wr-key"><b>${esc(tag)}</b>${s.count > 1 ? ` · ${s.count} updates` : ""}</span>` : s.count > 1 ? `<span>${s.count} updates</span>` : `<span>${esc(s.items.at(-1)?.actor ?? "")}</span>`,
      s.place ? `<span>${esc(s.place)}</span>` : "", s.mine ? '<span class="wr-you">YOU</span>' : ""].filter(Boolean).join("");
    const items = open ? `<ul class="wr-parts">${s.items.map((i) => `<li class="${dot(i)}"><span class="t">${hhmm(i.at)}</span><span class="s">${esc(code(i.source))}</span><span class="x">${esc(i.text)}${i.actor ? ` <em>· ${esc(i.actor)}</em>` : ""}</span></li>`).join("")}</ul>
      ${actions ? `<div class="wr-acts">${s.url || s.items.some((i) => i.url) ? '<button type="button" class="pri" data-wr-act="open">Open</button>' : ""}<button type="button" data-wr-act="ask">Ask about it</button><button type="button" data-wr-act="session">Start a session</button><button type="button" data-wr-act="mute">Mute…</button></div>${muting ? muteHTML(s) : ""}` : ""}` : "";
    return `<li class="wr-it ${s.level}${s.seen ? "" : " unseen"}${flash ? ` flash${s.level === "high" ? "" : " calm"}` : ""}${open ? " open" : ""}" data-wr="${s.id}" tabindex="0" aria-expanded="${open}">
      ${glyph(s)}<div class="wr-b"><h3>${esc(head(s))}</h3>${s.context ? `<p class="wr-ctx">${esc(s.context)}</p>` : ""}
      <div class="wr-m">${meta}<span class="wr-when">${hhmm(s.at)}</span></div>${items}</div></li>`;
  }
  function pulseHTML(b) {
    const max = Math.max(1, ...b), total = b.reduce((a, n) => a + n, 0);
    return `<div class="wr-pulse" title="${total} update${total === 1 ? "" : "s"} in the last two hours, ten minutes a bar">${b.map((n, i) => `<i class="${i === 11 ? "now" : ""}" style="height:${Math.max(8, (n / max) * 100)}%"></i>`).join("")}</div>`;
  }
  const filterOf = (f) => (s) => f === "all" || (f === "mine" ? s.mine : s.sources.includes(f));
  function chipsHTML(stories, f) {
    const present = [...new Set(stories.flatMap((s) => s.sources))];
    return `<div class="wr-chips" role="group" aria-label="Filter">${[["all", "All"], ["mine", "Mine"], ...present.map((p) => [p, name(p)])]
      .map(([k, l]) => `<button type="button" data-wr-f="${esc(k)}" aria-pressed="${f === k}">${esc(l)}</button>`).join("")}</div>`;
  }
  // Where a story's actions go: its page, the assistant's chat, a new session.
  async function act(what, s) {
    if (what === "open") K.open(s.url ?? [...s.items].reverse().find((i) => i.url)?.url);
    else if (what === "ask") K.ask((await K.send(PLUGIN, "ask", { id: s.id })).text);
    else if (what === "session") K.startSession(await K.send(PLUGIN, "session", { id: s.id }));
  }
  window.KeplerWireUI = Object.freeze({ esc, code, name, hhmm, dayOf, head, storyHTML, muteHTML, pulseHTML, chipsHTML, filterOf, act });

  // ── the widget ──
  const WIDGET_STORIES = 12;
  const seenAt = new Map(); // story id → when it first came in this page's life (for its one flash)
  let data = null, filter = "all", open = null, first = true, muting = null;
  const flashing = (s) => (Date.now() - (seenAt.get(s.id) ?? 0) < 2400);
  const widget = K.registerWidget({
    plugin: PLUGIN, id: "wire", title: "Wire",
    state: {},
    render: () => {
      if (!data) return "";
      const shown = data.stories.filter(filterOf(filter)).slice(0, WIDGET_STORIES);
      return `<div class="wr">
        <div class="wr-top">${pulseHTML(data.pulse)}<span class="wr-meta">${data.unread ? `<b>${data.unread} new</b> · ` : ""}${hhmm(data.now)}</span></div>
        ${chipsHTML(data.stories, filter)}
        <ul class="wr-list">${shown.map((s) => storyHTML(s, { open: s.id === open, flash: flashing(s), muting: s.id === muting })).join("") || '<li class="wr-none">Nothing new here in the last day.</li>'}</ul></div>`;
    },
    events: {
      click: async (t) => {
        const f = t.closest("[data-wr-f]");
        if (f) { filter = f.dataset.wrF; widget.refresh(); return; }
        const story = t.closest("[data-wr]"), s = story && data?.stories.find((x) => x.id === Number(story.dataset.wr));
        if (!s) return;
        const mute = t.closest("[data-wr-mute]");
        if (mute) {
          muting = null;
          if (mute.dataset.wrMute !== "cancel") { try { await K.send(PLUGIN, "mute", { id: s.id, mode: mute.dataset.wrMute }); await read(); } catch (e) { console.warn(`[wire] ${e.message}`); } }
          widget.refresh();
          return;
        }
        const a = t.closest("[data-wr-act]");
        if (a?.dataset.wrAct === "mute") { muting = muting === s.id ? null : s.id; widget.refresh(); return; }
        if (a) { try { await act(a.dataset.wrAct, s); } catch (e) { console.warn(`[wire] ${e.message}`); } return; }
        open = open === s.id ? null : s.id;
        if (!s.seen) { s.seen = true; data.unread = Math.max(0, data.unread - 1); K.send(PLUGIN, "seen", { ids: [s.id] }).catch(() => {}); }
        widget.refresh();
        bar.refresh();
      },
      keydown: (t, e) => { if (e.key === "Enter" && t.matches("[data-wr]")) t.click(); },
    },
  });

  // ── the bar's line: the latest important headlines, one at a time ──
  const coarse = window.matchMedia?.("(pointer: coarse)").matches;
  let turn = 0;
  const lineOf = () => {
    const pick = data?.stories.filter((s) => Date.now() - Date.parse(s.at) < 3 * 3_600_000 && (s.level === "high" || s.mine)).slice(0, 4) ?? [];
    const list = pick.length ? pick : data?.stories.slice(0, 3) ?? [];
    return list.length ? list[turn % list.length] : null;
  };
  const bar = K.registerBar({
    plugin: PLUGIN, id: "wire",
    render: () => {
      const s = !coarse && lineOf();
      if (!s) return "";
      return `<button type="button" class="wrb" data-wrb title="Open the Wire"><span class="wrb-l"><i></i>WIRE</span><span class="wrb-x" data-turn="${turn}">${esc(name(s.items.at(-1)?.source))} · ${esc(head(s))}</span>${data.unread ? `<span class="wrb-n">${data.unread} new</span>` : ""}</button>`;
    },
    events: { click: (t) => { if (t.closest("[data-wrb]")) window.KeplerWireStation?.open(); } },
  });
  setInterval(() => { if (data?.stories.length > 1 && !document.hidden) { turn++; bar.refresh(); } }, 6000);

  // Read now, every minute, at once when the server says something changed; a read that failed again in half a minute.
  let timer = null;
  async function read() {
    clearTimeout(timer);
    try {
      const d = await K.send(PLUGIN, "feed");
      for (const s of d.stories) if (!seenAt.has(s.id)) seenAt.set(s.id, first ? 0 : Date.now());
      first = false;
      data = d;
      widget.refresh();
      bar.refresh();
      timer = setTimeout(read, 60_000);
    } catch { timer = setTimeout(read, 30_000); }
  }
  K.on(PLUGIN, "changed", () => read());
  setTimeout(read, 1200);
})();
