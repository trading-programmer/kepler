// The Swarm widget: how many relays answer per circle, what this Kepler shared and took in, the topics with their circle
// (a click moves one on: off → team → public, skipping what it may not be), and the lessons shared last with their
// revocation (two clicks: it is a request to every relay, not to be undone).
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "swarm";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let armed = null, busy = false, note = "";

  // The states a topic can take here, in click order.
  const statesOf = (t, data) => ["off", ...(data.team ? ["team"] : []), ...(t.publicOk ? ["public"] : [])];
  const nextOf = (t, data) => { const s = statesOf(t, data); return s[(s.indexOf(t.state) + 1) % s.length]; };
  const relaysLine = (label, list) => (list.length ? `<span><i class="${list.some((r) => r.up) ? "ok" : ""}"></i>${esc(label)} ${list.filter((r) => r.up).length}/${list.length}</span>` : "");

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "swarm", title: "Swarm",
    state: { data: null },
    render: ({ data }) => {
      if (!data) return "";
      const team = data.team?.name ?? null;
      const topics = data.topics.map((t) => {
        const states = statesOf(t, data), stuck = states.length < 2 && t.state === "off";
        const why = t.publicOk ? "" : ` · not public: ${t.publicWhy}`;
        const title = t.state === "public" ? `Shared publicly — click: ${nextOf(t, data) === "off" ? "stop" : nextOf(t, data)}`
          : t.state === "team" ? `Shared with ${team ?? "the team"} — click: ${nextOf(t, data) === "off" ? "stop" : "share publicly"}`
          : stuck ? `Not public (${t.publicWhy}) and no team relay set up` : `Click to share with ${states[1] === "team" ? team : "everyone"}`;
        return `<button type="button" class="swm-t ${t.state}" data-swm-topic="${esc(t.tag)}" data-swm-to="${nextOf(t, data)}" title="${esc(title + why)}${t.facts ? ` · ${t.facts} facts` : ""}"${busy || stuck ? " disabled" : ""}>${esc(t.name)}${t.state === "team" ? `<em>${esc(team)}</em>` : t.state === "public" ? "<em>public</em>" : ""}</button>`;
      }).join("");
      const recent = data.recent.map((r) => `<div class="swm-r${r.revoked ? " gone" : ""}"><b class="${r.circle}">${r.circle === "team" ? esc(team ?? "team") : "public"}</b><span title="${esc(r.lesson)}">${esc(r.lesson)}</span>${r.revoked ? "<i>revoked</i>"
        : `<button type="button" class="swm-x" data-swm-revoke="${r.memoryId}" data-swm-circle="${r.circle}"${busy ? " disabled" : ""}>${armed === `${r.circle}:${r.memoryId}` ? "Click again" : "Revoke"}</button>`}</div>`).join("");
      return `<div class="swm">
        <div class="swm-s">${relaysLine("public", data.relays.public)}${relaysLine(team ?? "team", data.relays.team)}<span><b>${data.shared}</b> shared · <b>${data.received}</b> in${data.receivedToday ? ` (+${data.receivedToday} today)` : ""}</span></div>
        <div class="swm-k">Share lessons on <small>click: off → ${team ? `${esc(team)} → ` : ""}public</small></div><div class="swm-ts">${topics || '<span class="swm-e">No topics in your net yet.</span>'}</div>
        ${recent ? `<div class="swm-k">Shared last</div>${recent}` : ""}
        <div class="swm-n">${esc(note || "Public is public for good — a revocation is only a request.")}</div>
        <button type="button" class="swm-open" data-swm-open>Catalog, rules and inbox in the station →</button></div>`;
    },
    events: {
      click(target) {
        if (target.closest?.("[data-swm-open]")) { window.KeplerSwarm?.open(); return; }
        const t = target.closest?.("[data-swm-topic]"), x = target.closest?.("[data-swm-revoke]");
        if (t) act("set", { tag: t.dataset.swmTopic, to: t.dataset.swmTo });
        else if (x) {
          const id = Number(x.dataset.swmRevoke), circle = x.dataset.swmCircle, key = `${circle}:${id}`;
          if (armed !== key) { armed = key; widget.refresh(); setTimeout(() => { if (armed === key) { armed = null; widget.refresh(); } }, 4000); return; }
          armed = null;
          act("revoke", { memoryId: id, circle }, "Revoked: a request to every relay of that circle.");
        }
      },
    },
  });
  async function act(msg, data, done = "") {
    busy = true; widget.refresh();
    try { widget.set({ data: await K.send(PLUGIN, msg, data) }); note = done; }
    catch (e) { note = e.message; }
    busy = false; widget.refresh();
  }
  // Read now, every minute, and again half a minute after a read that failed.
  async function summary() {
    try { widget.set({ data: await K.send(PLUGIN, "summary") }); setTimeout(summary, 60_000); }
    catch { setTimeout(summary, 30_000); }
  }
  setTimeout(summary, 1500);
})();
