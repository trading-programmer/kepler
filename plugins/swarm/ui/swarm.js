// The Swarm widget, a summary: the lessons waiting for the owner's OK, what this Kepler shared and took in, the lessons shared
// last. Topics, the OK, sharing and revocation are the station's.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "swarm";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const widget = K.registerWidget({
    plugin: PLUGIN, id: "swarm", title: "Swarm",
    state: { data: null },
    render: ({ data }, { size }) => {
      if (!data) return "";
      const row = (b, span, hi = false) => `<div class="wd-r${hi ? " hi am" : ""}"><b>${b}</b>${span ? `<span>${span}</span>` : ""}</div>`;
      const all = [...data.relays.public, ...data.relays.team], up = all.filter((r) => r.up).length;
      const rows = [
        ...(data.pending ? [row(`${data.pending} ${data.pending === 1 ? "lesson waits" : "lessons wait"} for your OK`, "in the station", true)] : []),
        row(`${data.shared} shared, ${data.received} taken in`, `${data.receivedToday ? `${data.receivedToday} today, ` : ""}${all.length ? `${up} of ${all.length} relays reached` : "no relay"}`),
        ...data.recent.filter((r) => !r.revoked).slice(0, 6).map((r) => row(esc(r.lesson), r.circle === "team" ? `to ${esc(data.team?.name ?? "the team")}` : "to everyone")),
      ];
      return rows.slice(0, { s: 1, m: 3, l: 7 }[size]).join("");
    },
  });
  // Read now, every minute, and again half a minute after a read that failed.
  async function summary() {
    try { widget.set({ data: await K.send(PLUGIN, "summary") }); setTimeout(summary, 60_000); }
    catch { setTimeout(summary, 30_000); }
  }
  setTimeout(summary, 1500);
})();
