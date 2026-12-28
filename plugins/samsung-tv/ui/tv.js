// The TV widget: a switch, what it shows, its volume and apps, and the remote's keys. Everything under .stv; it talks to
// the plugin's server only.
(() => {
  const K = window.KeplerOrbit, PLUGIN = "samsung-tv";
  if (!K) return;
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let data = null, later = null, note = null, busy = null, open = null, liking = false; // later: news held back while they hold a slider or write; busy: the TV being switched; open: the one whose keys are shown; liking: their taste in films is shown
  const writing = () => !!document.activeElement?.closest?.(".stv input, .stv select, .stv textarea");
  const KEYS = [["back", "Back"], ["up", "▲", "Up"], ["home", "Home"], ["left", "◀", "Left"], ["ok", "OK"], ["right", "▶", "Right"], ["rewind", "Rewind"], ["down", "▼", "Down"], ["forward", "Forward"], ["play", "Play"], ["pause", "Pause"], ["source", "Source"]];

  function row(t) {
    const at = `data-id="${esc(t.id)}"`, asking = data.pairing === t.id, shown = open === t.id;
    const says = busy === t.id ? "One moment…" : !t.on ? "Off" : [t.app, t.muted ? "Muted" : t.volume !== null && `Volume ${t.volume}`].filter(Boolean).join(" · ") || "On";
    return `<div class="stv-r${t.on ? " on" : ""}"><div class="stv-h"><button type="button" class="stv-n" data-stv="open" ${at} aria-expanded="${shown}"><b>${esc(t.name)}</b><span>${esc(says)}</span></button><button type="button" class="stv-t" role="switch" aria-checked="${t.on}" aria-label="${esc(t.name)}" data-stv="power" ${at}${busy ? " disabled" : ""}><i></i></button></div>
      ${asking ? `<p role="status">Your TV is asking: choose <b>Allow</b> there with its remote.</p>` : !t.connected && t.on ? `<div class="stv-c"><p>To switch it off and use its keys from here, your TV has to allow it once.</p><button type="button" data-stv="connect" ${at}>Connect</button></div>` : ""}
      ${t.on && t.volume !== null ? `<div class="stv-v"><button type="button" data-stv="mute" ${at} aria-pressed="${t.muted}">Mute</button><input type="range" min="0" max="${Math.max(50, t.volume)}" value="${t.volume}" data-stv-set="volume" ${at} aria-label="Volume"></div>` : ""}
      ${t.apps.length ? `<select data-stv-set="app" ${at} aria-label="Open an app"><option value="">Open an app…</option>${t.apps.map((a) => `<option${a.name === t.app ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select>` : ""}
      ${shown ? `${t.on && t.connected ? `<div class="stv-k">${KEYS.map(([k, label, title]) => `<button type="button" data-stv="key" data-key="${k}" ${at}${title ? ` aria-label="${title}"` : ""}>${label}</button>`).join("")}</div>` : ""}${t.apps.length ? `<label>TV is<select data-stv-set="tvApp" ${at} title="The app with your TV channels: what &quot;open TV&quot; opens"><option value="">Which app?</option>${t.apps.map((a) => `<option${a.name === t.tvApp ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>` : ""}<label>Name<input data-stv-name ${at} maxlength="40" value="${esc(t.name)}"></label><button type="button" class="stv-l" data-stv="forget" ${at}>Forget this TV</button>` : ""}</div>`;
  }
  const has = (f, s) => f.services.some((x) => x.toLowerCase() === s.toLowerCase());
  const likes = (f) => `<div class="stv-f"><button type="button" class="stv-l" data-stv="likes" aria-expanded="${liking}">What you like to watch</button>${liking ? `
      <label class="stv-w">What you like in general<textarea rows="3" maxlength="600" data-stv-taste placeholder="Science fiction like The Matrix, spy films, nothing too sad">${esc(f.taste)}</textarea></label>
      <label class="stv-w">Your favourites, one a line<textarea rows="4" data-stv-favourites placeholder="The Matrix">${esc(f.favourites.join("\n"))}</textarea></label>
      <div class="stv-w" role="group" aria-label="Your streaming services">Your streaming services: tap those you have<div class="stv-s">${f.offered.map((s) => `<button type="button" data-stv="service" data-name="${esc(s)}" aria-pressed="${has(f, s)}">${esc(s)}</button>`).join("")}</div></div><button type="button" data-stv="films">Tick the films and series you have seen</button><p>Suggestions go by it. What you already know is not suggested again: tick it, or just say so.</p>` : ""}</div>`;
  const widget = K.registerWidget({
    plugin: PLUGIN, id: "tv", title: "TV", sizes: ["m", "l"],
    render: () => {
      if (later && !writing()) { data = later; later = null; }
      const err = [note, data?.failed].filter(Boolean).map((t) => `<p class="stv-err" role="alert">${esc(t)}</p>`).join("");
      if (!data) return err && `<div class="stv">${err}</div>`;
      return `<div class="stv">${err}${data.tvs.map(row).join("") || (data.looked ? `<p>No Samsung TV found yet. It has to be on, in the same network as this computer.</p><button type="button" data-stv="look">Look again</button>` : "<p>Looking for your TV…</p>")}${likes(data.films)}</div>`;
    },
    events: {
      click(target) {
        const b = target.closest?.("[data-stv]");
        if (!b || b.disabled) return;
        const { stv: act, id, key } = b.dataset;
        if (act === "open") { open = open === id ? null : id; widget.refresh(); }
        else if (act === "likes") { liking = !liking; widget.refresh(); }
        else if (act === "power") send("set", { id, want: { on: b.getAttribute("aria-checked") !== "true" } }, id);
        else if (act === "mute") send("set", { id, want: { mute: b.getAttribute("aria-pressed") !== "true" } });
        else if (act === "key") send("set", { id, want: { press: [key] } });
        else if (act === "service") send("service", { name: b.dataset.name, have: b.getAttribute("aria-pressed") !== "true" });
        else if (act === "films") window.KeplerFilms.open();
        else if (act === "look") send("tvs", { look: true });
        else send(act, { id });
      },
      change(target) {
        const d = target.dataset ?? {};
        if (d.stvTaste !== undefined) send("taste", { taste: target.value });
        else if (d.stvFavourites !== undefined) send("favourites", { favourites: target.value });
        else if (d.stvSet === "tvApp") { if (target.value) send("tvApp", { id: d.id, app: target.value }); }
        else if (d.stvName !== undefined) send("rename", { id: d.id, name: target.value });
        else if (d.stvSet === "volume") send("set", { id: d.id, want: { volume: Number(target.value) } });
        else if (d.stvSet === "app" && target.value) send("set", { id: d.id, want: { app: target.value } }, d.id);
      },
    },
  });
  async function send(msg, d = {}, waits = null) {
    busy = waits;
    if (waits) widget.refresh();
    try { data = await K.send(PLUGIN, msg, d); later = note = null; } catch (e) { note = e.message; data = await K.send(PLUGIN, "tvs").catch(() => data); }
    busy = null;
    widget.refresh();
  }
  K.on(PLUGIN, "changed", (d) => { later = { ...d, failed: null }; if (!writing()) widget.refresh(); });
  send("tvs");
})();
