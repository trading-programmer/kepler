// The Keplers in the app's list, one or several: the main one's page shows its own sessions and those of the others the
// app is paired with, an area each, one line per Kepler above them (its quotas, its VPN, what is wrong there), a tap on it its sheet.
// Each other Kepler has a page of its own behind the main one (a guest, OrbitScreen.kt Orbits): it tells the app what it
// has (tell), the app gives that to the main page (take), and what the owner taps on a session of its goes back to it
// (send → media/orbit.js act). Its chat, its dialogs and its voice are its own page's, which comes to the front for them.
//
// KeplerMany({ app, who, esc, own, redraw, sheet }) → app: null outside of the app, there is no such list then; who(): this
// Kepler's name until the app says how the phone calls it; own(): what this Kepler shows of itself (orbit.js overview);
// redraw(): the list again; sheet(html, label): a sheet, null closes it.
// The way to the assistant's own session: its initial, what it is at as a dot. s: that session, as the list has it.
window.keplerAssistantButton = (s, { esc, cls = "", state = s.status, key = s.key }) => {
  const name = s.title || "The assistant", at = { working: "at work", waiting: "waits for you" }[state] ?? "";
  return `<button type="button" class="o-own ${state}${cls ? ` ${cls}` : ""}" data-assistant="${esc(key)}" title="${esc(name)}'s own session${at ? `: ${at}` : ""}" aria-label="${esc(name)}'s own session${at ? `, ${at}` : ""}">${esc(name.slice(0, 1).toUpperCase())}${at ? "<i></i>" : ""}</button>`;
};
(() => {
  const HUES = ["#7CC8FF", "#F28FB8", "#6FD6D0", "#C59CFF", "#E6D08A"]; // by id: a Kepler keeps its colour and its place, whichever is the main one
  const TELL_MS = 400;

  window.KeplerMany = ({ app, who, esc, own, redraw, sheet }) => {
    const guest = app?.guest ?? ""; // its name, on a guest's page
    // This one alone, from the start: the app names it, and the others, once the page is there (take).
    let list = app ? [{ id: "own", unnamed: true, get name() { return who(); }, i: 0, main: true, place: 0, color: HUES[0] }] : [], only = null, told = "", timer = 0, box = null; // box: what the sheet shows, a Kepler's id or "new"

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
    const several = () => list.length > 1;
    const there = (k) => !data(k)?.offline && (!k.i || k.state === "on");
    const busy = (k) => (there(k) ? data(k)?.lines ?? [] : []).filter((l) => l.busy).map((l) => `<button type="button" class="t-kbusy" data-tk="${esc(k.id)}" data-tst="${esc(l.id)}"><i></i>${esc(l.busy)}</button>`).join("");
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
        + busy(k);
    };
    // Where the owner starts one: here ({ do }), or on that Kepler's page (null).
    const send = (k, act) => { if (!k.i) return act; app.toGuest(k.id, act); return null; };
    const start = (id) => send(list.find((x) => x.id === id), { do: "new" });
    const rows = () => list.map((k) => `<button type="button" class="t-kr${only === k.id ? " on" : ""}" data-tk="${esc(k.id)}" style="--k: ${k.color}"><i></i><b>${esc(k.name)}${k.main && several() ? "<small>main</small>" : ""}</b>`
      + `<span class="t-ku">${(there(k) ? data(k)?.gauges ?? [] : []).map((g) => `<span><u style="--p: ${g.percent}%; --c: ${g.tone}"></u>${esc(g.label)} ${g.percent}%</span>`).join("")}</span>`
      + `<span class="t-kp">${troubles(k).slice(0, several() ? 2 : undefined).map(pill).join("")}</span></button>${busy(k)}`).join("");

    const ICONS = { vpn: "M12 3l7 3v5c0 4.6-2.9 8-7 10-4.1-2-7-5.4-7-10V6zM9 12l2 2 4-4", budget: "M4 7h16v11H4zM4 11h16M15 15h2", waits: "M12 4v9M12 17.5v.5M4 20h16L12 3z", voice: "M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4", plugin: "M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3",
      settings: "M4 7h9M19 7h1M4 17h2M12 17h8M16 4.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4M9 14.8a2.2 2.2 0 1 0 0 4.4 2.2 2.2 0 0 0 0-4.4", hidden: "M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6M4 4l16 16", only: "M4 6h16M7 12h10M10 18h4", pen: "M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3" };
    const icon = (name) => `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
    // A line of the sheet: all of it is the button where there is something to do. says: what the tap does, for who does not see it.
    const row = (name, title, value, act, { tone = "", says = "" } = {}) => `<${act ? `button type="button" data-kdo="${esc(act)}"${says ? ` aria-label="${esc([title, value, says].filter(Boolean).join(", "))}"` : ""}` : "div"} class="t-br${tone ? ` ${tone}` : ""}"><i>${icon(name)}</i><span>${esc(title)}</span>${value ? `<em>${esc(value)}</em>` : ""}${act ? "<s></s>" : ""}</${act ? "button" : "div"}>`;
    const block = (rows) => (rows.some(Boolean) ? `<div class="t-bl">${rows.filter(Boolean).join("")}</div>` : "");
    // How much of a plan is used: the number first, what it is and when it begins again around it.
    const tile = (g, _i, all) => `<div class="t-bt${g.percent >= 80 ? " hot" : ""}" style="--p: ${g.percent}%; --c: ${esc(g.tone)}" title="${esc(g.name)}"><span>${esc(g.label === "5h" ? "5 hours" : g.label)}</span><b>${g.percent}<small>%</small></b><u></u>${g.note ? `<p>${esc(all.length > 2 ? g.note.replace(/^resets /, "") : g.note)}</p>` : ""}</div>`; // three beside each other are narrow
    let renaming = false;
    function boxHTML() {
      if (box === "new") {
        return `<h2>New session</h2><p>On which Kepler?</p><div class="t-kn">${list.map((k) => `<button type="button" data-knew="${esc(k.id)}" style="--k: ${k.color}"${there(k) ? "" : " disabled"}><i></i>${esc(k.name)}</button>`).join("")}</div>`;
      }
      const k = list.find((x) => x.id === box), d = data(k), up = there(k) && d, his = up ? d.sessions?.find((s) => s.owner) : null;
      const works = up ? (d.sessions ?? []).filter((s) => !s.owner && s.status === "working").length : 0;
      const state = k.state === "off" || d?.offline ? "Not reachable" : k.state === "old" ? "Needs an update" : !d ? "Connecting…" : works ? `${works} working` : "Nothing at work";
      const waits = up ? [d.red && `${d.red} red pipeline${d.red === 1 ? "" : "s"}`, d.asks && `asks ${d.asks}`, d.forOwner && `${d.forOwner} for you`, d.signIn === true && "Teams sign-in"].filter(Boolean).join(" · ") : "";
      return `<div class="t-bh" style="--k: ${k.color}"><button type="button" class="t-grab" data-sheet="close" aria-label="Close"></button>${his ? window.keplerAssistantButton(his, { esc, key: k.i ? `${k.id}|${his.key}` : his.key }) : '<i class="t-kd"></i>'}`
        + (renaming ? `<input data-kname maxlength="24" value="${esc(k.name)}" aria-label="Name on this phone">` : `<div><h2>${esc(k.name)}</h2><small>${esc([k.main && several() && "Main Kepler", state].filter(Boolean).join(" · "))}</small></div>${k.unnamed ? "" : `<button type="button" class="t-bp" data-kpen aria-label="Change its name on this phone">${icon("pen")}</button>`}`) + "</div>"
        + (k.state === "off" || d?.offline ? `<p>${esc(k.error || "Asleep, or without a network.")}</p>` : k.state === "old" ? "<p>It answers, but it is too old for the shared list: update Kepler there.</p>" : "")
        + (!up ? "" : (d.gauges.length ? `<div class="t-bq" style="--n: ${d.gauges.length}">${d.gauges.map(tile).join("")}</div>` : "")
          + block([d.signIn?.code && row("waits", "Teams sign-in", d.signIn.code, "signin", { tone: "amber", says: "copies the code and opens Microsoft's page" }), waits && row("waits", "Waiting there", waits, "sheet", { tone: "amber" }), d.reserve && row("budget", "Budget", d.reserve.replace(/^Budget spent · /, ""), null, { tone: "amber" }), d.vpn && (d.vpn.cls === "off" ? row("vpn", "VPN", "Connect", "vpn", { says: "it is not connected" }) : row("vpn", "VPN", d.vpn.text.replace(/^VPN · /, ""), null))])
          + block([...(d.lines ?? []).map((l) => row(/voice/i.test(l.id) ? "voice" : "plugin", l.title, l.note, `station:${l.id}`, { says: l.button })), d.settings && row("settings", "Settings", "", "settings")])
          + block([several() && `<button type="button" class="t-br" role="switch" aria-checked="${only === k.id}" data-kdo="only"><i>${icon("only")}</i><span>Only show its sessions</span><b class="t-sw"></b></button>`, d.hidden && row("hidden", "Hidden sessions", `${d.hidden}`, "unhide", { says: "show them again" })]));
    }
    const show = (id) => { box = id; renaming = false; sheet(boxHTML(), id === "new" ? "New session" : list.find((k) => k.id === id).name); };

    return {
      guest,
      several,
      // The app's word (keplerOrbit.guests): { main: the active one's id — another may stand in for it —, self: { id, name }, others: [{ id, name, state: loading|on|off|old, error, data }] }.
      take({ main, self, others }) {
        const ids = [self, ...others].map((k) => k.id).sort();
        list = [self, ...others].map((k, i) => ({ ...k, i, main: k.id === main, place: ids.indexOf(k.id), color: HUES[ids.indexOf(k.id) % HUES.length] }));
        if (!list.some((k) => k.id === only)) only = null;
        redraw();
      },
      merge(sessions) {
        if (!list.length) return sessions;
        return list.filter((k) => !only || k.id === only)
          .flatMap((k) => (!k.i ? (own().offline && several() ? [] : sessions.map((s) => ({ ...s, of: k }))) : there(k) ? k.data.sessions.map((s) => ({ ...s, key: `${k.id}|${s.key}`, ownKey: s.key, of: k })) : []));
      },
      away: (s) => !!s.of?.i,
      send: (s, act) => app.toGuest(s.of.id, act),
      rows, head, start, keplers: () => [...list].sort((a, b) => a.place - b.place),
      asks: () => list.reduce((n, k) => n + (there(k) ? data(k)?.asks ?? 0 : 0), 0),
      openNew: () => show("new"),
      openBox: show,
      // The sheet follows what it shows, but not under the owner's fingers.
      drawBox(el) { if (box && box !== "new" && list.some((k) => k.id === box) && !el.contains(document.activeElement?.closest("input"))) { const html = boxHTML(); if (html !== el.dataset.kbox) { el.dataset.kbox = html; el.innerHTML = html; } } },
      closed() { box = null; renaming = false; },
      // A tap in the sheet → what this page has to do itself ({ do }), or null.
      click(e) {
        if (e.target.closest("[data-kpen]")) { renaming = true; sheet(boxHTML(), list.find((k) => k.id === box).name); return { do: "typing" }; }
        const to = e.target.closest("[data-knew]")?.dataset.knew, act = to ? "new" : e.target.closest("[data-kdo]")?.dataset.kdo, k = list.find((x) => x.id === (to ?? box));
        if (!act || !k) return null;
        if (act === "only") { only = only === k.id ? null : k.id; redraw(); return null; }
        if (act !== "vpn" && act !== "unhide") sheet(null);
        return send(k, act.startsWith("station:") ? { do: "station", id: act.slice(8) } : { do: act });
      },
      // A plugin's station on that Kepler, where it is at work (its busy line).
      station: (id, station) => send(list.find((k) => k.id === id), { do: "station", id: station, at: "busy" }),
      // The others' settings, each on its own page; why: what is against it now.
      settings: () => list.filter((k) => k.i).map((k) => ({ id: k.id, name: k.name, why: !there(k) ? "not reachable" : k.data?.settings ? null : "needs an update" })),
      openSettings: (id) => send(list.find((k) => k.id === id), { do: "settings" }),
      // This page's Kepler as the phone calls it; null: the app knows only this one.
      name: () => guest || (several() ? list[0].name : null),
      // The name's field is left, changed or not: it becomes the name again. A moment later: what was tapped to leave it is still there then.
      rename(e) {
        if (!box || !e.target.matches?.("[data-kname]")) return;
        const name = e.target.value.trim(), k = list.find((x) => x.id === box);
        renaming = false;
        if (name && name !== k.name) app.rename(box, name);
        setTimeout(() => { if (box === k.id && !renaming) sheet(boxHTML(), name || k.name); }, 250);
      },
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
