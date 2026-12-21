// The Flights station: the watched trips on the left; on the right the picked one — its best option now (price, flights,
// times, the booking link), whether its alert would fire, the best price over time against its median, the date matrix
// of the latest run (outbound × return, darker = cheaper, the cheapest ringed) and every run — or the editor for a new or
// changed search. Everything under .fls; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit, U = window.KeplerFlightsUI;
  if (!K || !U) return;
  const { PLUGIN, esc, money, day, dates, clock, stops, hours, slot, ago, state } = U;
  const ICON = `<svg width="20" height="20" viewBox="0 0 64 64" aria-hidden="true"><path d="M32 14c1.4 0 2.4 1.3 2.4 3v9.6L50 35.4v4.2l-15.6-4.8v8.4l4.6 3.4V50l-7-2-7 2v-3.4l4.6-3.4v-8.4L14 39.6v-4.2l15.6-8.8V17c0-1.7 1-3 2.4-3z" fill="currentColor"/></svg>`;
  const MEDIAN_OF = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const blank = () => ({ origin: "", destination: "", roundTrip: true, outboundDates: [], returnDates: [], adults: 1, nonstop: false, carryOn: true, times: ["09:00"], alert: true, alertPercent: 15 });

  const handle = K.registerStation({ plugin: PLUGIN, id: "flights", title: "Flights", icon: ICON, mount });
  window.KeplerFlightsStation = handle;

  function mount(root, api) {
    const st = { data: null, detail: null, pick: null, edit: null, formErr: "", note: "", quote: null, confirm: false, checked: false };
    root.innerHTML = '<div class="fls-wrap"><div class="fls"></div><div class="fls-tip" role="tooltip" hidden></div></div>';
    const wrap = root.firstChild, el = wrap.firstChild, tip = wrap.lastChild;
    const typing = () => el.contains(document.activeElement) && /^(INPUT|SELECT)$/.test(document.activeElement.tagName);

    async function load() {
      try {
        st.data = await api.send("overview");
        if (U.pick !== null) {
          if (U.pick === "new") { st.edit = blank(); st.formErr = ""; } else { st.pick = U.pick; st.edit = null; }
          U.pick = null;
        }
        if (!st.data.searches.some((s) => s.id === st.pick)) st.pick = st.data.searches[0]?.id ?? null;
        st.detail = st.pick ? await api.send("detail", { id: st.pick }) : null;
        st.note = "";
      } catch (e) { st.note = e.message; }
      if (!st.checked && st.data && !st.data.health.checkedAt) { st.checked = true; check(); }
      if (!typing()) draw();
    }
    async function check() {
      try { st.data.health = await api.send("check"); } catch (e) { st.note = e.message; }
      if (!typing()) draw();
    }

    // ── the list ──
    function cardHTML(s) {
      const s2 = state(s), when = s.next ? `next ${slot(s.next, st.data.today)}` : "";
      return `<button type="button" class="fls-card${s.id === st.pick && !st.edit ? " on" : ""}${s.endedAt ? " gone" : ""}" data-fls-pick="${s.id}">
        <span class="fls-route">${esc(s.origin)} → ${esc(s.destination)}</span><span class="fls-price">${esc(money(s.latest?.price, s.latest?.currency))}</span>
        <span class="fls-sub">${esc(dates(s))}</span><span class="fls-state${s2 === "failed" ? " bad" : ""}">${esc(s2 ?? when)}</span>
      </button>`;
    }

    // ── the picked search ──
    const quoteKey = (q) => `${q.out}|${q.ret ?? ""}`;
    function legHTML(label, leg) {
      return `<div class="fls-leg"><b>${label}</b><span>${esc(day(leg.depart.slice(0, 10)))} · ${esc(clock(leg.depart))} → ${esc(clock(leg.arrive, leg.depart))}</span><span>${esc(leg.airline)} ${esc(leg.flights.join(", "))}</span><span>${esc(stops(leg.stops))} · ${esc(hours(leg.minutes))}</span></div>`;
    }
    function bestHTML(s, quotes) {
      const picked = st.quote && quotes.find((q) => quoteKey(q) === st.quote && q.price !== null);
      const q = picked ?? s.latest?.best;
      if (!q) return `<div class="fls-best"><span class="fls-k">Best now</span><p class="fls-none">${s.latest ? "No flight on these dates with these filters." : s.lastError ? "No price yet — the last run failed (see above)." : "No price yet: the first run comes within a minute."}</p></div>`;
      return `<div class="fls-best">
        <span class="fls-k">${picked ? `Picked · ${esc(day(q.out, true))}${q.ret ? ` → ${esc(day(q.ret, true))}` : ""}` : "Best now"} · ${esc(ago(s.latest.at))}</span>
        <div class="fls-hero">${esc(money(q.price, q.currency))}<small>total, ${s.adults} adult${s.adults === 1 ? "" : "s"}</small></div>
        ${q.outbound ? legHTML("Out", q.outbound) : ""}${q.inbound ? legHTML("Back", q.inbound) : ""}
        <div class="fls-bacts">${q.url ? `<button type="button" class="btn sm primary" data-fls-url="${esc(q.url)}">Open in Google Flights</button>` : ""}${picked ? '<button type="button" class="btn sm quiet" data-fls="unpick">Back to the best</button>' : ""}</div>
      </div>`;
    }
    // The alert's state: off, collecting, or the line under which it fires.
    function alertHTML(s, runs) {
      if (!s.alert) return `<div class="fls-alert"><span class="fls-k">Alert</span><p>Off. <button type="button" class="fls-link" data-fls="edit">Switch it on</button> to hear when a price is clearly below its usual.</p></div>`;
      const cur = s.latest?.currency, prior = runs.filter((r) => r.bestPrice !== null && r.at >= s.basisAt && r.currency === cur).map((r) => r.bestPrice);
      if (prior.length < st.data.minPoints) return `<div class="fls-alert"><span class="fls-k">Alert · ${s.alertPercent} % under the median</span><p>Collecting its usual price: <b>${prior.length} of ${st.data.minPoints}</b> runs so far. Until then nothing is told.</p></div>`;
      const m = MEDIAN_OF(prior);
      return `<div class="fls-alert"><span class="fls-k">Alert · ${s.alertPercent} % under the median</span>
        <p>Median <b>${esc(money(m, cur))}</b> over ${prior.length} runs · fires at <b>${esc(money(m * (1 - s.alertPercent / 100), cur))}</b> or less${s.alertedPrice !== null ? ` and under the last one told, <b>${esc(money(s.alertedPrice, cur))}</b>` : ""}.</p></div>`;
    }
    // Outbound × return (one column for a one-way): each cell's price, darker the cheaper, the cheapest ringed.
    function matrixHTML(s, quotes) {
      if (!quotes.length) return '<p class="fls-none">The date matrix fills with the first run.</p>';
      const outs = [...new Set(quotes.map((q) => q.out))].sort(), rets = s.roundTrip ? [...new Set(quotes.map((q) => q.ret))].sort() : [null];
      const priced = quotes.filter((q) => q.price !== null).map((q) => q.price), lo = Math.min(...priced), hi = Math.max(...priced);
      const at = new Map(quotes.map((q) => [quoteKey(q), q]));
      const cell = (out, ret) => {
        const q = at.get(`${out}|${ret ?? ""}`);
        if (!q) return '<td class="fls-x" aria-label="not searched"></td>';
        if (q.error) return `<td class="fls-c bad" data-fls-tip="${esc(`${day(out, true)}${ret ? ` → ${day(ret, true)}` : ""}: failed — ${q.error}`)}">failed</td>`;
        if (q.price === null) return `<td class="fls-c" data-fls-tip="${esc(`${day(out, true)}${ret ? ` → ${day(ret, true)}` : ""}: no flight with these filters`)}">—</td>`;
        const a = hi > lo ? 0.1 + 0.42 * ((hi - q.price) / (hi - lo)) : 0.3, best = q.price === lo;
        const tipText = `${day(out, true)}${ret ? ` → ${day(ret, true)}` : ""}: ${money(q.price, q.currency)}${q.outbound ? ` · ${q.outbound.airline} ${clock(q.outbound.depart)}` : ""}${q.inbound ? ` / ${q.inbound.airline} ${clock(q.inbound.depart)}` : ""}`;
        return `<td class="fls-c${best ? " best" : ""}${st.quote === quoteKey(q) ? " on" : ""}" style="--fls-a:${a.toFixed(2)}" data-fls-q="${esc(quoteKey(q))}" data-fls-tip="${esc(tipText)}" tabindex="0">${esc(money(q.price, q.currency))}${best ? "<i>best</i>" : ""}</td>`;
      };
      return `<div class="fls-mx-wrap"><table class="fls-mx"><thead><tr><th>${s.roundTrip ? "Out \\ back" : "Out"}</th>${rets.map((r) => `<th>${r ? esc(day(r)) : "one-way"}</th>`).join("")}</tr></thead>
        <tbody>${outs.map((o) => `<tr><th>${esc(day(o))}</th>${rets.map((r) => cell(o, r)).join("")}</tr>`).join("")}</tbody></table>
        ${priced.length > 1 ? `<div class="fls-scale"><span>${esc(money(hi, quotes[0].currency))}</span><i></i><span>${esc(money(lo, quotes[0].currency))}</span><em>darker = cheaper · click a cell for its flights</em></div>` : '<div class="fls-scale"><em>click a cell for its flights</em></div>'}</div>`;
    }
    function runsHTML(runs) {
      const priced = runs.filter((r) => r.bestPrice !== null);
      if (!runs.length) return '<p class="fls-none">No run yet.</p>';
      const prevOf = new Map(priced.map((r, i) => [r.id, priced[i - 1]?.bestPrice ?? null]));
      return `<table class="fls-runs"><thead><tr><th>When</th><th class="n">Best</th><th class="n">Change</th><th>Pairs</th><th>Source</th><th>Note</th></tr></thead><tbody>${[...runs].reverse().map((r) => {
        const was = prevOf.get(r.id), d = r.bestPrice !== null && was !== null && was !== undefined ? r.bestPrice - was : null;
        const when = new Date(r.at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
        return `<tr><td>${esc(when)}</td><td class="n">${esc(money(r.bestPrice, r.currency))}</td><td class="n ${d < 0 ? "down" : d > 0 ? "up" : ""}">${d === null || d === 0 ? (d === 0 ? "±0" : "") : `${d < 0 ? "−" : "+"}${esc(money(Math.abs(d), r.currency))}`}</td>
          <td>${r.pairs - r.failed} of ${r.pairs}</td><td>${esc(r.source ?? "")}</td><td class="fls-rn">${esc(r.error ?? "")}</td></tr>`;
      }).join("")}</tbody></table>`;
    }
    function notesHTML(s) {
      const notes = [];
      if (s.endedAt) notes.push(["", "Ended: its last outbound date has passed. The history stays until you delete it."]);
      if (s.lastError) notes.push(["bad", `Last run: ${s.lastError}`]);
      if (s.carryOn && s.latest?.ignored?.includes("bags")) notes.push(["", "Carry-on is not in these prices: fli cannot ask Google Flights for bag fees (it ignores that filter). Add the airline's cabin-bag fee yourself."]);
      return notes.map(([c, t]) => `<p class="fls-n ${c}">${esc(t)}</p>`).join("");
    }
    function detailHTML() {
      const d = st.detail;
      if (!d) return `<div class="fls-empty"><p>No flight watched yet.</p><button type="button" class="btn primary" data-fls="new">New search</button></div>`;
      const s = d.search, tags = [s.roundTrip ? "round trip" : "one-way", `${s.adults} adult${s.adults === 1 ? "" : "s"}`, s.nonstop ? "nonstop only" : "any stops",
        s.carryOn ? "carry-on" : "no bag", `runs ${s.times.join(", ")}`, `${s.pairs} date pair${s.pairs === 1 ? "" : "s"}`];
      return `<div class="fls-d">
        <div class="fls-dh"><div><h2>${esc(s.origin)} → ${esc(s.destination)}</h2><p class="fls-tags">${tags.map(esc).join(" · ")}${s.next ? ` · next ${esc(slot(s.next, st.data.today))}` : ""}</p></div>
          <div class="fls-dacts">${s.endedAt ? "" : `<button type="button" class="btn sm primary" data-fls="run"${s.running || s.queued ? " disabled" : ""}>${s.running ? "Running…" : s.queued ? "Queued" : "Run now"}</button>`}
            <button type="button" class="btn sm" data-fls="edit">Edit</button>${s.endedAt ? "" : `<button type="button" class="btn sm" data-fls="pause">${s.paused ? "Resume" : "Pause"}</button>`}
            <button type="button" class="btn sm danger" data-fls="delete">Delete</button></div></div>
        ${st.confirm ? `<p class="fls-n bad fls-confirm">Delete this search and its whole price history? <button type="button" class="btn sm danger" data-fls="delete-yes">Delete</button><button type="button" class="btn sm quiet" data-fls="delete-no">Keep</button></p>` : ""}
        ${notesHTML(s)}
        <div class="fls-top">${bestHTML(s, d.quotes)}${alertHTML(s, d.runs)}</div>
        <h5 class="fls-h">Best price over time</h5><div class="fls-chart" data-fls-chart></div>
        <h5 class="fls-h">Dates · latest run</h5>${matrixHTML(s, d.quotes)}
        <h5 class="fls-h">Runs</h5>${runsHTML(d.runs)}
      </div>`;
    }

    // ── the history chart: one line, the median and the alert's line as references ──
    function niceTicks(lo, hi) {
      const span = hi - lo || Math.max(1, hi * 0.1), raw = span / 4, mag = 10 ** Math.floor(Math.log10(raw));
      const step = [1, 2, 5, 10].map((m) => m * mag).find((x) => x >= raw);
      const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
      for (let v = a; v <= b + step / 2; v += step) out.push(v);
      return out.length > 1 ? out : [a, a + step];
    }
    function drawChart() {
      const box = el.querySelector("[data-fls-chart]"), d = st.detail;
      if (!box || !d) return;
      const s = d.search, cur = s.latest?.currency, pts = d.runs.filter((r) => r.bestPrice !== null && r.currency === cur).map((r) => ({ t: Date.parse(r.at), v: r.bestPrice, at: r.at }));
      if (pts.length < 2) { box.innerHTML = `<p class="fls-none">${pts.length ? `One price so far (${esc(money(pts[0].v, cur))}): the line` : "The line"} starts with the second run.</p>`; return; }
      const prior = d.runs.filter((r) => r.bestPrice !== null && r.at >= s.basisAt && r.currency === cur).map((r) => r.bestPrice);
      const med = prior.length >= 2 ? MEDIAN_OF(prior) : null, fire = s.alert && prior.length >= st.data.minPoints ? med * (1 - s.alertPercent / 100) : null;
      const W = Math.max(360, box.clientWidth || 640), H = 190, L = 56, R = 104, T = 14, B = 26;
      const vals = [...pts.map((p) => p.v), ...(med !== null ? [med] : []), ...(fire !== null ? [fire] : [])];
      const ticks = niceTicks(Math.min(...vals), Math.max(...vals)), y0 = ticks[0], y1 = ticks.at(-1);
      const t0 = pts[0].t, t1 = pts.at(-1).t;
      const x = (t) => (t1 > t0 ? L + ((t - t0) / (t1 - t0)) * (W - L - R) : L + (W - L - R) / 2), y = (v) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
      const fmt = (v) => money(v, cur), dd = (t) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      const grid = ticks.map((v) => `<line class="g" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="yl" x="${L - 8}" y="${y(v) + 3.5}">${esc(fmt(v))}</text>`).join("");
      const ref = (v, cls) => (v === null ? "" : `<line class="${cls}" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/>`);
      const xs = pts.length > 2 ? [pts[0], pts[(pts.length - 1) >> 1], pts.at(-1)] : pts.length === 2 ? [pts[0], pts[1]] : [pts[0]];
      const xl = [...new Map(xs.map((p) => [dd(p.t), p])).values()].map((p) => `<text class="xl" x="${x(p.t)}" y="${H - 8}">${esc(dd(p.t))}</text>`).join("");
      const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
      const last = pts.at(-1), low = pts.reduce((a, p) => (p.v < a.v ? p : a));
      // The labels in the right margin — the price now, the median, the alert's line — pushed apart where they would touch.
      const labels = [{ v: last.v, text: fmt(last.v), cls: "now" }, ...(med !== null ? [{ v: med, text: `median ${fmt(med)}`, cls: "med" }] : []), ...(fire !== null ? [{ v: fire, text: `alert ${fmt(fire)}`, cls: "fire" }] : [])]
        .map((l) => ({ ...l, y: y(l.v) + 3.5 })).sort((a, b) => a.y - b.y);
      for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 13);
      const lowMark = low !== last && pts.length > 2 ? `<circle class="lo" cx="${x(low.t)}" cy="${y(low.v)}" r="3.5"/><text class="dl" x="${x(low.t)}" y="${y(low.v) + 16}">low ${esc(fmt(low.v))}</text>` : "";
      box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Best price over time, ${pts.length} run${pts.length === 1 ? "" : "s"}, now ${esc(fmt(last.v))}">
        ${grid}${xl}${ref(med, "med")}${ref(fire, "fire")}
        <path class="ln" d="${path}"/>${lowMark}
        <circle class="pt" cx="${x(last.t)}" cy="${y(last.v)}" r="4"/>${labels.map((l) => `<text class="rl ${l.cls}" x="${W - R + 10}" y="${l.y}">${esc(l.text)}</text>`).join("")}
        <line class="xh" y1="${T}" y2="${H - B}" x1="0" x2="0" visibility="hidden"/><circle class="hp" r="4" cx="0" cy="0" visibility="hidden"/>
        <rect class="hit" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/>
      </svg>`;
      const svg = box.querySelector("svg"), xh = svg.querySelector(".xh"), hp = svg.querySelector(".hp");
      svg.querySelector(".hit").addEventListener("mousemove", (e) => {
        const r = svg.getBoundingClientRect(), mx = e.clientX - r.left;
        const p = pts.reduce((a, q) => (Math.abs(x(q.t) - mx) < Math.abs(x(a.t) - mx) ? q : a));
        for (const [k, v] of [["x1", x(p.t)], ["x2", x(p.t)]]) xh.setAttribute(k, v);
        hp.setAttribute("cx", x(p.t)); hp.setAttribute("cy", y(p.v));
        xh.setAttribute("visibility", "visible"); hp.setAttribute("visibility", "visible");
        showTip(`${new Date(p.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${fmt(p.v)}`, r.left + x(p.t), r.top + y(p.v));
      });
      svg.querySelector(".hit").addEventListener("mouseleave", () => { xh.setAttribute("visibility", "hidden"); hp.setAttribute("visibility", "hidden"); hideTip(); });
    }
    function showTip(text, cx, cy) {
      const r = wrap.getBoundingClientRect();
      tip.textContent = text;
      tip.hidden = false;
      tip.style.left = `${Math.max(4, Math.min(cx - r.left + 12, r.width - tip.offsetWidth - 4))}px`;
      tip.style.top = `${cy - r.top - tip.offsetHeight - 10}px`;
    }
    const hideTip = () => { tip.hidden = true; };

    // ── the editor ──
    function pairsOf(f) {
      const outs = f.outboundDates.filter((d) => d >= st.data.today);
      return f.roundTrip ? outs.reduce((n, o) => n + f.returnDates.filter((r) => r >= o).length, 0) : outs.length;
    }
    function chipsHTML(list, key, fmt) {
      return `<span class="fls-chips">${list.map((v) => `<span class="fls-chip">${esc(fmt(v))}<button type="button" data-fls-rm="${key}" data-v="${esc(v)}" aria-label="Remove ${esc(fmt(v))}">×</button></span>`).join("") || '<span class="fls-none">none yet</span>'}</span>`;
    }
    function formHTML() {
      const f = st.edit, n = pairsOf(f);
      return `<form class="fls-form" data-fls-form autocomplete="off">
        <h2>${f.id ? `Edit ${esc(f.origin)} → ${esc(f.destination)}` : "New search"}</h2>
        <div class="fls-row"><label>From<input name="origin" value="${esc(f.origin)}" maxlength="3" placeholder="CGN" required></label>
          <label>To<input name="destination" value="${esc(f.destination)}" maxlength="3" placeholder="PMI" required></label>
          <label>Passengers<input name="adults" type="number" min="1" max="9" value="${f.adults}"></label></div>
        <div class="fls-row fls-seg" role="radiogroup" aria-label="Trip">
          <label><input type="radio" name="trip" value="round"${f.roundTrip ? " checked" : ""}> Round trip</label>
          <label><input type="radio" name="trip" value="oneway"${f.roundTrip ? "" : " checked"}> One-way</label></div>
        <div class="fls-field"><span class="fls-lbl">Outbound dates</span>${chipsHTML(f.outboundDates, "outboundDates", (d) => day(d))}
          <span class="fls-add"><input type="date" name="addOut" min="${st.data.today}" aria-label="Add an outbound date"><button type="button" class="btn sm" data-fls-add="outboundDates">Add</button></span></div>
        ${f.roundTrip ? `<div class="fls-field"><span class="fls-lbl">Return dates</span>${chipsHTML(f.returnDates, "returnDates", (d) => day(d))}
          <span class="fls-add"><input type="date" name="addRet" min="${st.data.today}" aria-label="Add a return date"><button type="button" class="btn sm" data-fls-add="returnDates">Add</button></span></div>` : ""}
        <div class="fls-row fls-checks"><label><input type="checkbox" name="nonstop"${f.nonstop ? " checked" : ""}> Nonstop only</label>
          <label><input type="checkbox" name="carryOn"${f.carryOn ? " checked" : ""}> Carry-on bag included</label></div>
        <div class="fls-field"><span class="fls-lbl">Runs every day at</span>${chipsHTML(f.times, "times", (t) => t)}
          <span class="fls-add"><input type="time" name="addTime" aria-label="Add a time"><button type="button" class="btn sm" data-fls-add="times">Add</button></span></div>
        <div class="fls-row fls-checks"><label><input type="checkbox" name="alert"${f.alert ? " checked" : ""}> Tell me when it is cheap:</label>
          <label class="fls-pct"><input name="alertPercent" type="number" min="1" max="90" value="${f.alertPercent}"${f.alert ? "" : " disabled"}> % under its median, once it has ${st.data.minPoints} runs</label></div>
        <p class="hint">${n} date pair${n === 1 ? "" : "s"} · ${n * (f.roundTrip ? 2 : 1)} page loads on Google Flights a run${n > 30 ? " — at most 30 pairs" : ""}. Prices are the total for all passengers.</p>
        <p class="err">${esc(st.formErr)}</p>
        <div class="fls-bacts"><button type="submit" class="btn primary">${f.id ? "Save" : "Start watching"}</button><button type="button" class="btn quiet" data-fls="cancel">Cancel</button></div>
      </form>`;
    }

    // Python or fli missing: what is wrong and the steps that fix it, naming the interpreter Kepler starts.
    function setupHTML(d) {
      const r = d.requires;
      return `<section class="fls-setup" role="alert" aria-label="Setup">
        <h3>Flights needs Python ${esc(r.python)} or newer with fli</h3>
        <p class="fls-n bad">${esc(d.health.detail)}</p>
        <ol>
          <li>Install <b>Python ${esc(r.python)} or newer</b> — from python.org or your package manager; on Windows tick <i>Add python.exe to PATH</i>.</li>
          <li>Install fli into that Python: <code>${esc(r.command)} -m pip install flights</code>. Not with <code>--user</code>: Kepler runs Python isolated (<code>-I</code>), which leaves the user site-packages out.</li>
          <li>Kepler starts <code>${esc(r.command)}</code>${r.fromSetting ? ", the plugin's Python setting" : ": the default, python on Windows and python3 elsewhere, looked up on the PATH"}. For another interpreter, a virtual environment's for one, give its command or full path in the plugin's Python setting (Marketplace › Flights).</li>
        </ol>
        <button type="button" class="btn sm primary" data-fls="check">Check again</button>
      </section>`;
    }

    function draw() {
      const d = st.data;
      if (!d) { el.innerHTML = `<p class="fls-none">${esc(st.note || "Loading…")}</p>`; return; }
      const h = d.health, live = d.searches.filter((s) => !s.endedAt).length;
      const src = h.checkedAt ? (h.ok ? h.detail : h.setup ? "Python or fli missing" : "price source failing") : "checking Python…";
      el.innerHTML = `<div class="fls-head"><h1>${ICON}Flights</h1><span class="fls-tally">${live} watched · ${esc(src)} · ${esc(d.settings.currency)}${d.settings.country ? `, market ${esc(d.settings.country)}` : ""}</span>
          <span class="fls-hacts"><button type="button" class="btn sm" data-fls="check">Check Python</button><button type="button" class="btn sm primary" data-fls="new">New search</button></span></div>
        ${h.ok === false ? (h.setup ? setupHTML(d) : `<p class="fls-n bad">${esc(h.detail)}</p>`) : ""}${st.note ? `<p class="fls-n bad">${esc(st.note)}</p>` : ""}
        <div class="fls-grid"><nav class="fls-list" aria-label="Watched trips">${d.searches.map(cardHTML).join("") || '<p class="fls-none">Nothing watched yet.</p>'}</nav>
          <section class="fls-main">${st.edit ? formHTML() : detailHTML()}</section></div>`;
      if (!st.edit) drawChart();
    }

    // ── what the owner does ──
    const formOf = () => el.querySelector("[data-fls-form]");
    function readForm() {
      const f = formOf(), e = st.edit;
      if (!f) return;
      const v = (n) => f.elements.namedItem(n);
      e.origin = v("origin").value.trim().toUpperCase();
      e.destination = v("destination").value.trim().toUpperCase();
      e.adults = Number(v("adults").value);
      e.roundTrip = v("trip").value !== "oneway";
      e.nonstop = v("nonstop").checked;
      e.carryOn = v("carryOn").checked;
      e.alert = v("alert").checked;
      e.alertPercent = Number(v("alertPercent").value);
    }
    async function act(what) {
      const s = st.detail?.search;
      if (what === "new") { st.edit = blank(); st.formErr = ""; draw(); return; }
      if (what === "check") { st.data.health = { checkedAt: null }; draw(); await check(); return; }
      if (what === "cancel") { st.edit = null; draw(); return; }
      if (what === "unpick") { st.quote = null; draw(); return; }
      if (!s) return;
      if (what === "edit") {
        st.edit = { id: s.id, origin: s.origin, destination: s.destination, roundTrip: s.roundTrip, outboundDates: [...s.outboundDates], returnDates: [...s.returnDates],
          adults: s.adults, nonstop: s.nonstop, carryOn: s.carryOn, times: [...s.times], alert: s.alert, alertPercent: s.alertPercent };
        st.formErr = "";
        draw();
        return;
      }
      if (what === "delete") { st.confirm = true; draw(); return; }
      if (what === "delete-no") { st.confirm = false; draw(); return; }
      try {
        if (what === "run") await api.send("run", { id: s.id });
        if (what === "pause") await api.send("pause", { id: s.id, paused: !s.paused });
        if (what === "delete-yes") { await api.send("delete", { id: s.id }); st.confirm = false; st.pick = null; }
      } catch (e) { st.note = e.message; }
      await load();
    }

    el.addEventListener("click", async (e) => {
      const a = e.target.closest("[data-fls]");
      if (a) { if (st.edit && a.dataset.fls !== "cancel") readForm(); await act(a.dataset.fls); return; }
      const url = e.target.closest("[data-fls-url]");
      if (url) { K.open(url.dataset.flsUrl); return; }
      const card = e.target.closest("[data-fls-pick]");
      if (card) { st.pick = Number(card.dataset.flsPick); st.edit = null; st.quote = null; st.confirm = false; await load(); return; }
      const q = e.target.closest("[data-fls-q]");
      if (q) { st.quote = st.quote === q.dataset.flsQ ? null : q.dataset.flsQ; draw(); return; }
      const add = e.target.closest("[data-fls-add]");
      if (add && st.edit) {
        readForm();
        const key = add.dataset.flsAdd, input = add.previousElementSibling, v = input.value;
        if (v && !st.edit[key].includes(v)) st.edit[key] = [...st.edit[key], v].sort();
        draw();
        return;
      }
      const rm = e.target.closest("[data-fls-rm]");
      if (rm && st.edit) { readForm(); st.edit[rm.dataset.flsRm] = st.edit[rm.dataset.flsRm].filter((v) => v !== rm.dataset.v); draw(); }
    });
    el.addEventListener("change", (e) => {
      if (!st.edit || !formOf()?.contains(e.target)) return;
      if (e.target.name === "trip" || e.target.name === "alert") { readForm(); draw(); }
    });
    el.addEventListener("keydown", (e) => {
      const q = e.target.closest?.("[data-fls-q]");
      if (q && e.key === "Enter") { st.quote = st.quote === q.dataset.flsQ ? null : q.dataset.flsQ; draw(); }
    });
    el.addEventListener("submit", async (e) => {
      e.preventDefault();
      readForm();
      try {
        const { id } = await api.send("save", { id: st.edit.id ?? null, search: st.edit });
        st.edit = null; st.pick = id; st.quote = null; st.formErr = "";
        await load();
      } catch (err) { st.formErr = err.message; draw(); }
    });
    el.addEventListener("mouseover", (e) => {
      const t = e.target.closest("[data-fls-tip]");
      if (!t) return;
      const r = t.getBoundingClientRect();
      showTip(t.dataset.flsTip, r.left + r.width / 2 - 12, r.top);
    });
    el.addEventListener("mouseout", (e) => { if (e.target.closest("[data-fls-tip]")) hideTip(); });

    K.on(PLUGIN, "changed", () => { if (api.active()) load(); });
    const timer = setInterval(() => { if (api.active()) load(); }, 60_000);
    let width = 0;
    const ro = new ResizeObserver(() => { const w = root.clientWidth; if (Math.abs(w - width) > 24) { width = w; if (!st.edit) drawChart(); } });
    ro.observe(root);
    load();
    return {
      render: () => load(),
      escape: () => {
        if (st.edit) { st.edit = null; draw(); return true; }
        if (st.confirm) { st.confirm = false; draw(); return true; }
        return false;
      },
      close: () => { clearInterval(timer); ro.disconnect(); },
    };
  }
})();
