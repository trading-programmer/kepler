// The Lights widget: each room with a switch and what its lamps do; a click on its name opens brightness, white, scenes and
// its lamps, where the owner names them. Everything under .wz; it talks to the plugin's server only.
(() => {
  const K = window.KeplerOrbit, PLUGIN = "wiz";
  if (!K) return;
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let data = null, later = null, open = null, note = null, busy = null, missing = false; // later: news held back while they write; open: the room shown; busy: what is being switched; missing: the help is open
  const writing = () => !!document.activeElement?.closest?.(".wz input, .wz select");

  const lit = (r) => r.lamps.filter((l) => l.here && l.on), there = (r) => r.lamps.filter((l) => l.here);
  const mean = (list, key) => { const x = list.map((l) => l[key]).filter(Number.isFinite); return x.length ? Math.round(x.reduce((a, b) => a + b, 0) / x.length) : null; };
  const light = (l) => (l.auto ? "rhythm" : l.scene ?? l.colour ?? (l.kelvin ? `${l.kelvin} K` : ""));
  function says(r) {
    const on = lit(r);
    if (!there(r).length) return "No answer";
    if (!on.length) return "Off";
    const same = new Set(on.map(light)).size === 1 ? light(on[0]) : "", dim = mean(on, "brightness");
    return [on.length < r.lamps.length ? `${on.length} of ${r.lamps.length}` : "", dim === null ? "On" : `${dim} %`, same].filter(Boolean).join(" · ");
  }
  const toggle = (id, on, label, off) => `<button type="button" class="wz-t" role="switch" aria-checked="${on}" aria-label="${esc(label)}" data-wz="toggle" ${id}${off ? " disabled" : ""}><i></i></button>`;
  const at = (room, l) => (l ? `data-mac="${esc(l.mac)}"` : `data-room="${room.id}"`);

  function details(r) {
    const on = lit(r), all = there(r), use = on.length ? on : all, ranges = all.filter((l) => l.range), dims = all.filter((l) => l.kind !== "plug");
    const min = Math.min(...ranges.map((l) => l.range[0])), max = Math.max(...ranges.map((l) => l.range[1]));
    const scenes = [...new Set(all.flatMap((l) => l.scenes))].filter((s) => dims.every((l) => l.scenes.includes(s))), now = new Set(use.map((l) => l.scene)).size === 1 ? use[0].scene : null;
    const others = data.rooms.filter((x) => x.id !== 0);
    return `<div class="wz-d">
      ${dims.length ? `<label>Brightness<input type="range" min="${Math.min(...dims.map((l) => l.min))}" max="100" step="5" value="${mean(use, "brightness") ?? 100}" data-wz-set="brightness" ${at(r)}></label>` : ""}
      ${ranges.length ? `<label>White<input type="range" class="wz-k" min="${min}" max="${max}" step="100" value="${mean(use, "kelvin") ?? 2700}" data-wz-set="kelvin" ${at(r)}></label>` : ""}
      ${all.some((l) => l.kind === "colour") ? `<label>Colour<input type="color" value="${esc(use.find((l) => l.colour)?.colour ?? "#ffffff")}" data-wz-set="colour" ${at(r)}></label>` : ""}
      ${scenes.length ? `<label>Scene<select data-wz-set="scene" ${at(r)}><option value="">${now && !scenes.includes(now) ? esc(now) : "None"}</option>${scenes.map((s) => `<option${s === now ? " selected" : ""}>${esc(s)}</option>`).join("")}</select></label>` : ""}
      ${dims.length ? `<div class="wz-b"><button type="button" data-wz="auto" ${at(r)} title="The light follows the time of day again, as set in the WiZ app">Back to its rhythm</button></div>` : ""}
      <label>Room<input data-wz-room="${r.id}" maxlength="40" value="${esc(r.name ?? "")}" placeholder="${esc(r.label)}"></label>
      <ul>${r.lamps.map((l) => `<li>
        <input data-wz-lamp="${esc(l.mac)}" maxlength="40" value="${esc(l.name ?? "")}" placeholder="${esc(l.label)}" aria-label="The lamp's name">${toggle(at(r, l), !!(l.here && l.on), l.label, !l.here)}
        <span>${esc(!l.here ? "No answer: has it power?" : l.on ? [l.brightness === null ? "On" : `${l.brightness} %`, light(l)].filter(Boolean).join(" · ") : "Off")}</span>
        <div class="wz-b"><button type="button" data-wz="blink" ${at(r, l)}${l.here ? "" : " disabled"}>Which one?</button>
        ${others.length > 1 || !r.id ? `<select data-wz-place="${esc(l.mac)}" aria-label="Its room">${(r.id ? others : [r, ...others]).map((x) => `<option value="${x.id}"${x.id === r.id ? " selected" : ""}>${esc(x.label)}</option>`).join("")}</select>` : ""}
        ${l.here ? "" : `<button type="button" data-wz="forget" ${at(r, l)}>Forget</button>`}</div></li>`).join("")}</ul></div>`;
  }
  function row(r) {
    const on = lit(r).length > 0, shown = open === r.id;
    const ask = !r.name && !shown && r.id ? `<div class="wz-ask"><input data-wz-room="${r.id}" maxlength="40" placeholder="Which room is this?" aria-label="Name of ${esc(r.label)}"><button type="button" data-wz="blink" ${at(r, there(r)[0] ?? r.lamps[0])}${there(r).length ? "" : " disabled"}>Show me</button></div>` : "";
    return `<div class="wz-r${on ? " on" : ""}"><div class="wz-h"><button type="button" class="wz-n" data-wz="open" ${at(r)} aria-expanded="${shown}"><b>${esc(r.label)}</b><span>${esc(says(r))}</span></button>${toggle(at(r), on, r.label, !there(r).length || busy !== null)}</div>${ask}${shown ? details(r) : ""}</div>`;
  }
  const HELP = "<p>A lamp shows up here within a minute once it has power at its wall switch and the WiZ app allows local communication (Settings › Security).</p>";
  const widget = K.registerWidget({
    plugin: PLUGIN, id: "lights", title: "Lights", sizes: ["m", "l"],
    render: () => {
      if (later && !writing()) { data = later; later = null; }
      if (!data) return note ? `<div class="wz"><p class="wz-err">${esc(note)}</p></div>` : "";
      const err = [note, data.failed].filter(Boolean).map((t) => `<p class="wz-err" role="alert">${esc(t)}</p>`).join("");
      if (!data.rooms.length) return `<div class="wz">${err}<p>${data.looked ? "No WiZ lamp answers yet." : "Looking for lamps…"}</p>${data.looked ? HELP : ""}</div>`;
      const any = data.rooms.some((r) => lit(r).length);
      return `<div class="wz">${err}${data.rooms.map(row).join("")}<div class="wz-b wz-f"><button type="button" data-wz="alloff"${any && busy === null ? "" : " disabled"}>All off</button><button type="button" class="wz-l" data-wz="missing" aria-expanded="${missing}">A lamp is missing?</button></div>${missing ? HELP : ""}</div>`;
    },
    events: {
      click(target) {
        const b = target.closest?.("[data-wz]");
        if (!b || b.disabled) return;
        const { wz: act, mac } = b.dataset, room = b.dataset.room === undefined ? undefined : Number(b.dataset.room);
        if (act === "open") { open = open === room ? null : room; widget.refresh(); } else if (act === "missing") { missing = !missing; widget.refresh(); if (missing) send("lights", { look: true }); }
        else if (act === "toggle") send("set", { room, mac, want: { on: b.getAttribute("aria-checked") !== "true" } });
        else if (act === "auto") send("set", { room, mac, want: { auto: true } });
        else if (act === "alloff") (async () => { for (const r of data.rooms.filter((x) => lit(x).length)) await send("set", { room: r.id, want: { on: false } }); })();
        else send(act, { mac });
      },
      change(target) {
        const d = target.dataset ?? {}, room = d.room === undefined ? undefined : Number(d.room);
        if (d.wzRoom !== undefined) send("nameRoom", { room: Number(d.wzRoom), name: target.value });
        else if (d.wzLamp !== undefined) send("nameLamp", { mac: d.wzLamp, name: target.value });
        else if (d.wzPlace !== undefined) send("place", { mac: d.wzPlace, room: Number(target.value) });
        else if (d.wzSet && target.value) send("set", { room, want: { [d.wzSet]: target.type === "range" ? Number(target.value) : target.value } });
      },
    },
  });
  async function send(msg, d = {}) {
    busy = msg === "set" ? d.room ?? d.mac : null;
    if (busy !== null) widget.refresh();
    try { data = await K.send(PLUGIN, msg, d); later = note = null; } catch (e) { note = e.message; if (msg === "set") data = await K.send(PLUGIN, "lights").catch(() => data); }
    busy = null;
    widget.refresh();
  }
  // Not under the owner's hands: a name half typed, or a slider held, would jump. The page draws this again for other
  // reasons, too, so what is new waits until they are done.
  K.on(PLUGIN, "changed", (d) => { later = { ...d, failed: null }; if (!writing()) widget.refresh(); });
  send("lights");
})();
