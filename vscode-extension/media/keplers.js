// Several Keplers in one list, in the phone's app: the main one's page shows its own sessions and those of the others the
// app is paired with, one line per Kepler above them (its quotas, its VPN, what is wrong there), a tap on it its sheet.
// Each other Kepler has a page of its own behind the main one (a guest, OrbitScreen.kt Orbits): it tells the app what it
// has (tell), the app gives that to the main page (take), and what the owner taps on a session of its goes back to it
// (send → media/orbit.js act). Its chat, its dialogs and its voice are its own page's, which comes to the front for them.
//
// KeplerMany({ app, esc, own, redraw, sheet }) → own(): what this Kepler shows of itself (orbit.js overview); redraw():
// the list again; sheet(html, label): a sheet, null closes it.
// The way to the assistant's own session: its initial, what it is at as a dot. s: that session, as the list has it.
window.keplerAssistantButton = (s, { esc, cls = "", state = s.status, key = s.key }) => {
  const name = s.title || "The assistant", at = { working: "at work", waiting: "waits for you" }[state] ?? "";
  return `<button type="button" class="o-own ${state}${cls ? ` ${cls}` : ""}" data-assistant="${esc(key)}" title="${esc(name)}'s own session${at ? `: ${at}` : ""}" aria-label="${esc(name)}'s own session${at ? `, ${at}` : ""}">${esc(name.slice(0, 1).toUpperCase())}${at ? "<i></i>" : ""}</button>`;
};
(() => {
  const HUES = ["#7CC8FF", "#F28FB8", "#6FD6D0", "#C59CFF", "#E6D08A"]; // by id: a Kepler keeps its colour and its place, whichever is the main one
  const TELL_MS = 400;

  window.KeplerMany = ({ app, esc, own, redraw, sheet }) => {
    const guest = app?.guest ?? ""; // its name, on a guest's page
    let list = [], only = null, told = "", timer = 0, box = null; // box: what the sheet shows, a Kepler's id or "new"

    const pill = ([tone, text]) => `<em class="${tone}">${esc(text)}</em>`;
    const data = (k) => (k.i ? k.data : own());
    // What is not as it should be there, the worst first.
    function troubles(k) {
      const d = data(k);
      if (k.state === "off" || d?.offline) return [["red", "not reachable"]];
      if (k.state === "old") return [["amber", "needs an update"]];
      if (!d) return [["dim", "connecting…"]];
      return [
        d.vpn && d.vpn.cls !== "up" && (d.vpn.cls === "busy" ? ["amber", "VPN…"] : ["red", "VPN off"]),
        d.red && ["red", `${d.red} red`],
        d.reserve && ["amber", "budget"],
        d.signIn && ["amber", "Teams sign-in"],
        d.asks && ["amber", `asks ${d.asks}`],
        d.forOwner && ["ice", `${d.forOwner} for you`],
      ].filter(Boolean);
    }
    const there = (k) => !data(k)?.offline && (!k.i || k.state === "on");
    // The phone's list (orbit.js layoutAreas): an area per Kepler, this its head — its assistant, its quotas, what is wrong there (a tap: its
    // sheet, the VPN too: off is no trouble by itself) — and a new session on it.
    const head = (k) => {
      const his = there(k) ? data(k)?.sessions?.find((s) => s.owner) : null;
      const wrong = troubles(k).filter(([, text]) => !text.startsWith("VPN")).slice(0, 3);
      return (his ? window.keplerAssistantButton(his, { esc, key: k.i ? `${k.id}|${his.key}` : his.key }) : "")
        + `<button type="button" class="t-kh" data-tk="${esc(k.id)}"><b>${esc(k.name)}</b>`
        + `<span class="t-kq">${(there(k) ? data(k)?.gauges ?? [] : []).map((g) => `<span${g.percent >= 80 ? ' class="hot"' : ""}>${esc(g.label)} <b>${g.percent}%</b><u style="--p: ${g.percent}%"></u></span>`).join("")}</span>`
        + `${wrong.length ? `<span class="t-kw">${wrong.map(pill).join("")}</span>` : ""}</button>`
        + `<button type="button" class="t-kplus" data-tn="${esc(k.id)}" aria-label="New session on ${esc(k.name)}"${there(k) ? "" : " disabled"}><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></button>`
        + (there(k) ? data(k)?.lines ?? [] : []).filter((l) => l.busy).map((l) => `<button type="button" class="t-kbusy" data-tk="${esc(k.id)}" data-tst="${esc(l.id)}"><i></i>${esc(l.busy)}</button>`).join("");
    };
    // Where the owner starts one: here ({ do }), or on that Kepler's page (null).
    const send = (k, act) => { if (!k.i) return act; app.toGuest(k.id, act); return null; };
    const start = (id) => send(list.find((x) => x.id === id), { do: "new" });
    const rows = () => list.map((k) => `<button type="button" class="t-kr${only === k.id ? " on" : ""}" data-tk="${esc(k.id)}" style="--k: ${k.color}"><i></i><b>${esc(k.name)}${k.main ? "<small>main</small>" : ""}</b>`
      + `<span class="t-ku">${(there(k) ? data(k)?.gauges ?? [] : []).map((g) => `<span><u style="--p: ${g.percent}%; --c: ${g.tone}"></u>${esc(g.label)} ${g.percent}%</span>`).join("")}</span>`
      + `<span class="t-kp">${troubles(k).slice(0, 2).map(pill).join("")}</span></button>`).join("");

    const line = (name, note, end) => `<div class="t-kl"><div>${esc(name)}${note ? `<small>${esc(note)}</small>` : ""}</div>${end}</div>`;
    const button = (act, text) => `<button type="button" data-kdo="${act}">${text}</button>`;
    function boxHTML() {
      if (box === "new") {
        return `<h2>New session</h2><p>On which Kepler?</p><div class="t-kn">${list.map((k) => `<button type="button" data-knew="${esc(k.id)}" style="--k: ${k.color}"${there(k) ? "" : " disabled"}><i></i>${esc(k.name)}</button>`).join("")}</div>`;
      }
      const k = list.find((x) => x.id === box), d = data(k), up = there(k) && d;
      return `<h2 style="--k: ${k.color}"><i class="t-kd"></i>${esc(k.name)}${k.main ? pill(["dim", "main Kepler"]) : ""}</h2>`
        + (k.state === "off" || d?.offline ? `<p>${esc(k.error || "Not reachable right now: asleep, or without a network.")}</p>` : k.state === "old" ? "<p>It answers, but it is too old for the shared list: update Kepler there.</p>" : "")
        + (!up ? "" : (d.vpn ? line("VPN", d.vpn.cls === "off" ? "not connected" : d.vpn.text.replace(/^VPN · /, ""), d.vpn.cls === "off" ? button("vpn", "Connect") : "") : "")
          + d.gauges.map((g) => line(g.name, g.note, `<span>${g.percent} %</span>`)).join("")
          + (d.reserve ? line("Budget", d.reserve, "") : "")
          + (d.red || d.asks || d.forOwner || d.signIn ? line("Waiting there", [d.red && `${d.red} red pipeline${d.red === 1 ? "" : "s"}`, d.asks && `asks ${d.asks}`, d.forOwner && `${d.forOwner} for you`, d.signIn && "Teams sign-in"].filter(Boolean).join(" · "), button("sheet", "Open")) : "")
          + (d.lines ?? []).map((l) => line(l.title, l.note, button(`station:${esc(l.id)}`, esc(l.button)))).join("")
          + (d.settings ? line("Settings", "", button("settings", "Open")) : "")
          + (d.hidden ? line("Hidden sessions", String(d.hidden), button("unhide", "Show")) : ""))
        + line("Name on this phone", "", `<input data-kname maxlength="24" value="${esc(k.name)}" aria-label="Name on this phone">`)
        + `<div class="o-acts">${up ? button("only", only === k.id ? "All sessions" : "Only its sessions") : ""}<button type="button" data-sheet="close">Close</button></div>`;
    }
    const show = (id) => { box = id; sheet(boxHTML(), id === "new" ? "New session" : list.find((k) => k.id === id).name); };

    return {
      guest,
      on: () => list.length > 1,
      // The app's word (keplerOrbit.guests): { main: the active one's id — another may stand in for it —, self: { id, name }, others: [{ id, name, state: loading|on|off|old, error, data }] }.
      take({ main, self, others }) {
        const ids = [self, ...others].map((k) => k.id).sort();
        list = others.length ? [self, ...others].map((k, i) => ({ ...k, i, main: k.id === main, place: ids.indexOf(k.id), color: HUES[ids.indexOf(k.id) % HUES.length] })) : [];
        if (!list.some((k) => k.id === only)) only = null;
        redraw();
      },
      merge(sessions) {
        if (!list.length) return sessions;
        return list.filter((k) => !only || k.id === only)
          .flatMap((k) => (!k.i ? (own().offline ? [] : sessions.map((s) => ({ ...s, of: k }))) : there(k) ? k.data.sessions.map((s) => ({ ...s, key: `${k.id}|${s.key}`, ownKey: s.key, of: k })) : []));
      },
      away: (s) => !!s.of?.i,
      send: (s, act) => app.toGuest(s.of.id, act),
      rows, head, start, keplers: () => [...list].sort((a, b) => a.place - b.place),
      asks: () => list.reduce((n, k) => n + (there(k) ? data(k)?.asks ?? 0 : 0), 0),
      openNew: () => show("new"),
      openBox: show,
      // The sheet follows what it shows, but not under the owner's fingers.
      drawBox(el) { if (box && box !== "new" && list.some((k) => k.id === box) && !el.contains(document.activeElement?.closest("input"))) { const html = boxHTML(); if (html !== el.dataset.kbox) { el.dataset.kbox = html; el.innerHTML = html; } } },
      closed() { box = null; },
      // A tap in the sheet → what this page has to do itself ({ do }), or null.
      click(e) {
        const to = e.target.closest("[data-knew]")?.dataset.knew, act = to ? "new" : e.target.closest("[data-kdo]")?.dataset.kdo, k = list.find((x) => x.id === (to ?? box));
        if (!act || !k) return null;
        if (act === "only") { only = only === k.id ? null : k.id; sheet(null); redraw(); return null; }
        if (act !== "vpn" && act !== "unhide") sheet(null);
        return send(k, act.startsWith("station:") ? { do: "station", id: act.slice(8) } : { do: act });
      },
      // A plugin's station on that Kepler, where it is at work (its busy line).
      station: (id, station) => send(list.find((k) => k.id === id), { do: "station", id: station, at: "busy" }),
      // The others' settings, each on its own page; why: what is against it now.
      settings: () => list.filter((k) => k.i).map((k) => ({ id: k.id, name: k.name, why: !there(k) ? "not reachable" : k.data?.settings ? null : "needs an update" })),
      openSettings: (id) => send(list.find((k) => k.id === id), { do: "settings" }),
      // This page's Kepler as the phone calls it; null: the app knows only this one.
      name: () => guest || list[0]?.name || null,
      rename(e) { const name = e.target.matches?.("[data-kname]") && e.target.value.trim(); if (name && box) app.rename(box, name); },
      // A guest's page: what it has now, to the app, as it changes.
      tell() {
        if (!guest) return;
        timer ||= setTimeout(() => {
          timer = 0;
          const json = JSON.stringify(own());
          if (json !== told) { told = json; app.overview(json); }
        }, TELL_MS);
      },
    };
  };
})();
