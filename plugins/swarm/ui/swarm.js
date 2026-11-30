// The Swarm widget: how many relays answer, what this Kepler shared and took in, the topics to share with a click, and
// the lessons shared last with their revocation (two clicks: it is a request to every relay, not to be undone).
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "swarm";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let armed = null, busy = false, note = "";

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "swarm", title: "Swarm",
    state: { data: null },
    render: ({ data }) => {
      if (!data) return "";
      const up = data.relays.filter((r) => r.up).length;
      const topics = data.topics.map((t) => `<button type="button" class="swm-t${t.on ? " on" : ""}" data-swm-topic="${esc(t.tag)}" title="${t.on ? "Shared — click to stop" : "Click to share lessons on it"}${t.facts ? ` · ${t.facts} facts` : ""}"${busy ? " disabled" : ""}>${esc(t.name)}</button>`).join("");
      const recent = data.recent.map((r) => `<div class="swm-r${r.revoked ? " gone" : ""}"><span title="${esc(r.lesson)}">${esc(r.lesson)}</span>${r.revoked ? '<i>revoked</i>'
        : `<button type="button" class="swm-x" data-swm-revoke="${r.memoryId}"${busy ? " disabled" : ""}>${armed === r.memoryId ? "Click again" : "Revoke"}</button>`}</div>`).join("");
      return `<div class="swm">
        <div class="swm-s"><i class="${up ? "ok" : ""}"></i>${up} of ${data.relays.length} relays · <b>${data.shared}</b> shared · <b>${data.received}</b> in${data.receivedToday ? ` (+${data.receivedToday} today)` : ""}</div>
        <div class="swm-k">Share lessons on</div><div class="swm-ts">${topics || '<span class="swm-e">No topics in your net yet.</span>'}</div>
        ${recent ? `<div class="swm-k">Shared last</div>${recent}` : ""}
        <div class="swm-n">${esc(note || "Shared is public for good — a revocation is only a request.")}</div></div>`;
    },
    events: {
      click(target) {
        const t = target.closest?.("[data-swm-topic]"), x = target.closest?.("[data-swm-revoke]");
        if (t) act("toggle", { tag: t.dataset.swmTopic });
        else if (x) {
          const id = Number(x.dataset.swmRevoke);
          if (armed !== id) { armed = id; widget.refresh(); setTimeout(() => { if (armed === id) { armed = null; widget.refresh(); } }, 4000); return; }
          armed = null;
          act("revoke", { memoryId: id }, "Revoked: a request to every relay.");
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
