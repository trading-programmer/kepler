// The Flights widget, and what the station (ui/station.js) shares with it: formatting of prices, days and flight times.
// The widget lists the watched trips with their best price now and its move since the run before; a click opens the
// station on that trip. Everything under .flw; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit;
  if (!K) return;
  const PLUGIN = "flights";

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const money = (price, currency) => {
    if (price === null || price === undefined) return "—";
    try { return new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "EUR", maximumFractionDigits: 0 }).format(price); }
    catch { return `${Math.round(price)} ${currency ?? ""}`.trim(); }
  };
  // A travel day ("2027-05-22") as "Sat 22 May"; short: "22 May".
  const day = (d, short = false) => new Intl.DateTimeFormat("en-GB", { ...(short ? {} : { weekday: "short" }), day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
  const span = (list) => (list.length > 2 ? `${day(list[0], true)} … ${day(list.at(-1), true)}` : list.map((d) => day(d, true)).join(", "));
  const dates = (s) => (s.roundTrip ? `${span(s.outboundDates)} → ${span(s.returnDates)}` : `${span(s.outboundDates)} · one-way`);
  // A local airport time ("2027-05-30T23:00") as "23:00"; arriving a day later, "01:20+1".
  const clock = (iso, from) => {
    const t = iso.slice(11, 16), days = from ? Math.round((Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000) : 0;
    return days > 0 ? `${t}+${days}` : t;
  };
  const stops = (n) => (n === 0 ? "nonstop" : `${n} stop${n === 1 ? "" : "s"}`);
  const hours = (m) => `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`;
  // A local stamp ("2026-12-22 09:00") as "today 09:00", "tomorrow 09:00" or "22 Dec 09:00".
  const slot = (stamp, today) => {
    if (!stamp) return null;
    const [d, t] = stamp.split(" ");
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    return `${d === today ? "today" : d === tomorrow ? "tomorrow" : day(d, true)} ${t}`;
  };
  const ago = (iso) => {
    if (!iso) return "never";
    const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
  };
  // The best price's move since the run before: "▼ 12 €" when it fell.
  const move = (s) => {
    const now = s.latest?.price, was = s.previous;
    if (now === null || now === undefined || was === null || was === undefined || now === was) return "";
    return `<span class="flw-mv ${now < was ? "down" : "up"}">${now < was ? "▼" : "▲"} ${esc(money(Math.abs(now - was), s.latest.currency))}</span>`;
  };
  // The same in the widget's words: ", down €12".
  const moved = (s) => {
    const now = s.latest?.price, was = s.previous;
    return now == null || was == null || now === was ? "" : `, ${now < was ? "down" : "up"} ${esc(money(Math.abs(now - was), s.latest.currency))}`;
  };
  const state = (s) => s.endedAt ? "ended" : s.running ? "running…" : s.queued ? "queued" : s.paused ? "paused" : s.lastError && !s.latest ? "failed" : null;

  window.KeplerFlightsUI = { PLUGIN, esc, money, day, dates, clock, stops, hours, slot, ago, move, state, pick: null };

  let data = null;
  const widget = K.registerWidget({
    plugin: PLUGIN, id: "flights", title: "Flights",
    render: (_, { size }) => {
      if (!data) return "";
      const live = data.searches.filter((s) => !s.endedAt);
      if (!live.length) return `<p>No flight watched yet.</p><div class="wd-b"><button type="button" data-flw-open>Watch one</button></div>`;
      return live.slice(0, { s: 1, m: 3, l: 7 }[size]).map((s) => {
        const st = state(s);
        return `<button type="button" class="wd-r" data-flw="${s.id}"><i class="r" style="font-style: normal">${esc(money(s.latest?.price, s.latest?.currency))}</i><b>${esc(s.origin)} to ${esc(s.destination)}</b><span${st === "failed" ? ' class="wd-bad"' : ""}>${esc(dates(s))}${st ? `, ${esc(st)}` : moved(s)}</span></button>`;
      }).join("");
    },
    events: {
      click: (t) => {
        const it = t.closest("[data-flw]");
        if (!it && !t.closest("[data-flw-open]")) return;
        window.KeplerFlightsUI.pick = it ? Number(it.dataset.flw) : "new";
        window.KeplerFlightsStation?.open();
      },
    },
  });

  async function read() {
    try { data = await K.send(PLUGIN, "overview"); } catch (e) { console.warn(`[flights] ${e.message}`); }
    widget.refresh();
  }
  K.on(PLUGIN, "changed", () => read());
  setInterval(() => { if (!document.hidden) read(); }, 10 * 60_000);
  read();
})();
