// The Swarm widget, a summary: the relays per circle, what this Kepler shared and took in, the lessons waiting for the
// owner's OK, the topics shared per circle, and the lesson shared last. Topics, the OK, sharing and revocation are the
// station's (its "open").
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "swarm";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const relaysLine = (label, list) => (list.length ? `<span><i class="${list.some((r) => r.up) ? "ok" : ""}"></i>${esc(label)} ${list.filter((r) => r.up).length}/${list.length}</span>` : "");

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "swarm", title: "Swarm",
    state: { data: null },
    render: ({ data }) => {
      if (!data) return "";
      const team = data.team?.name ?? null;
      const pub = data.topics.filter((t) => t.state === "public").length, tm = data.topics.filter((t) => t.state === "team").length;
      const topics = [pub ? `${pub} public` : "", tm ? `${tm} ${esc(team ?? "team")}` : ""].filter(Boolean).join(" · ");
      const last = data.recent.find((r) => !r.revoked);
      return `<div class="swm">
        <div class="swm-s">${relaysLine("public", data.relays.public)}${relaysLine(team ?? "team", data.relays.team)}<span><b>${data.shared}</b> shared · <b>${data.received}</b> in${data.receivedToday ? ` (+${data.receivedToday} today)` : ""}</span>${data.pending ? `<span class="wait"><b>${data.pending}</b> waiting for your OK</span>` : ""}${topics ? `<span>topics: ${topics}</span>` : ""}</div>
        ${last ? `<div class="swm-r"><b class="${last.circle}">${last.circle === "team" ? esc(team ?? "team") : "public"}</b><span title="${esc(last.lesson)}">${esc(last.lesson)}</span></div>` : ""}</div>`;
    },
  });
  // Read now, every minute, and again half a minute after a read that failed.
  async function summary() {
    try { widget.set({ data: await K.send(PLUGIN, "summary") }); setTimeout(summary, 60_000); }
    catch { setTimeout(summary, 30_000); }
  }
  setTimeout(summary, 1500);
})();
