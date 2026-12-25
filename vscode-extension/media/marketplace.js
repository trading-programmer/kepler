// The Marketplace station: the owner's Kepler put together like a shop. The front: what needs the owner (a key missing,
// an account not signed in, a restart due), one plugin featured that the owner does not have yet, filters, and two grids —
// the plugins switched on ("Your Kepler") and what there is to get (built-in ones switched off, the registry's). A plugin's
// page: what it does and needs (its README), its setup as a checklist with live ticks (on, keys, account, a connection
// test), its settings in Settings, its source. Everything it does goes through the host's plugin calls (orbitHost.js:
// orbit:pluginPatch, …Test, …Install, …Uninstall, orbit:restart); the list comes as orbit:plugins.
// mountMarketplace({ root, post, active, who, station, openStation, openSettings }) →
//   { render, plugins(list), registry(m), result(m), readme(m), show(id), escape(), needs() }
function mountMarketplace({ root, post, active, who, station, openStation, openSettings }) {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const isUrl = (s) => /^https?:\/\//.test(String(s ?? ""));
  // Setup texts and READMEs: bold, italics, code and links (opened outside, never in the page).
  const md = (s) => esc(s)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="#" data-open="$2">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<i>$2</i>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
  const CATS = [["communication", "Communication"], ["productivity", "Productivity"], ["work", "Work"], ["code", "Code"], ["media", "Media"], ["fun", "Fun"], ["system", "System"]];
  const catName = (c) => (CATS.find(([k]) => k === c) ?? [c, "Other"])[1];
  const ICON = (p) => (/^data:image\/(svg\+xml|png);base64,/.test(p.icon ?? "")
    ? `<img src="${esc(p.icon)}" alt="">` : `<span class="mk-letter">${esc((p.name ?? p.id).slice(0, 1).toUpperCase())}</span>`);

  let plugs = null;                 // the installed plugins (core/plugins.js pluginSummaries), null until heard
  let reg = null;                   // the registry: { plugins } | { error } | null until read
  let view = "home";                // "home" or a plugin's id
  let filter = "all", cat = null, q = "";
  const readmes = new Map();        // id → { markdown } | { error } | "loading"
  const busy = new Map();           // id → the action on its way (patch, test, install, uninstall); null id: restart
  const notes = new Map();          // id → { ok, text }: a test's outcome, a refusal
  const enabling = new Map();       // id → the switch as sent, until the list says so
  const changed = new Map();        // id → "installed" | "uninstalled" here since the server started (the list: after a restart)
  const armed = new Set();          // a two-step button pressed once (install, uninstall, restart): its key
  const keyOpen = new Set();        // "<id>:<ENV>": a set key the owner is replacing
  const drafts = new Map();         // "<id>:<ENV>" → a key typed, not saved yet (put back after a redraw, never into the HTML)
  let restarting = false, shaped = false;

  // ── where a plugin stands ──
  const runs = (p) => p.state === "active";
  const switchedOn = (p) => (enabling.has(p.id) ? enabling.get(p.id) : !!p.enabled);
  const missingKeys = (p) => (p.secrets ?? []).filter((s) => s.required !== false && !s.set);
  // Installed or uninstalled and not applied yet: what this page did, or what the registry says against the running list
  // (an installed plugin's folder is there before the server lists it, and gone before it lets it go).
  const installedNow = (p) => p.kind === "registry" && (changed.get(p.id) === "installed" || p.installed === true);
  const uninstalledNow = (p) => p.kind === "mine" && (changed.get(p.id) === "uninstalled"
    || (!p.builtin && !p.local && reg?.plugins?.some((e) => e.id === p.id && e.installed === false)));
  function status(p) {
    if (installedNow(p)) return { cls: "amb", text: "Starts after a restart", rank: 0, restart: true };
    if (uninstalledNow(p)) return { cls: "amb", text: "Gone after a restart", rank: 0, restart: true };
    if (p.kind === "registry") return p.compatible ? { cls: "", text: "Get", rank: 3 } : { cls: "", text: "Not for this system", rank: 5 };
    if (p.state === "unsupported") return { cls: "", text: "Not for this system", rank: 5 };
    // What needs the owner first, then what runs, then what is off; one whose start failed and that is switched off is off.
    if (p.state === "error" && switchedOn(p)) return { cls: "bad", text: "Error", rank: 0 };
    const on = switchedOn(p);
    if (on !== runs(p)) return { cls: "amb", text: on ? "On after a restart" : "Off after a restart", rank: 0, restart: true };
    if (!on) return { cls: "", text: "Off", rank: 4 };
    if (missingKeys(p).length) return { cls: "amb", text: "Needs setup", rank: 0 };
    if (p.account && !p.account.connected) return { cls: "amb", text: "Connect account", rank: 0 };
    return { cls: "ok", text: "Active", rank: 1 };
  }
  const needsYou = (p) => ["amb", "bad"].includes(status(p).cls) && (p.kind === "mine" || status(p).restart);
  const mine = (p) => (p.kind === "mine" && switchedOn(p)) || installedNow(p);
  function entries() {
    const own = (plugs ?? []).map((p) => ({ ...p, kind: "mine" }));
    const ids = new Set(own.map((p) => p.id));
    const more = (reg?.plugins ?? []).filter((e) => !ids.has(e.id)).map((e) => ({ ...e, name: e.name ?? e.id, kind: "registry", secrets: [], settings: [], icon: null }));
    return [...own, ...more];
  }
  function tags(p) {
    const t = [];
    if (p.kind === "registry") t.push(["Marketplace", "ice"]); else if (p.local) t.push(["Local", "ice"]); else if (p.builtin) t.push(["Built in", ""]); else t.push(["Installed", ""]);
    if (p.platforms?.length === 1) t.push([{ win32: "Windows", darwin: "macOS", linux: "Linux" }[p.platforms[0]] ?? p.platforms[0], ""]);
    if (/premium/i.test(p.setup?.cost ?? "")) t.push(["Premium", ""]);
    // Only a plugin that needs a key says so: an optional one (the Swarm's team token) is no reason to.
    if ((p.secrets ?? []).some((s) => s.required !== false)) t.push([p.secrets.some((s) => /client/i.test(s.label ?? s.env)) ? "Own app" : "API key", ""]);
    return t;
  }

  // ── what the owner does ──
  const patch = (p, change) => { busy.set(p.id, "patch"); notes.delete(p.id); post({ type: "orbit:pluginPatch", id: p.id, ...change }); draw(); };
  // A button that asks once more before it acts: the first press arms it for 4 s, the second goes.
  function armedTwice(key) {
    if (armed.has(key)) { armed.delete(key); return true; }
    armed.add(key);
    setTimeout(() => { if (armed.delete(key)) draw(); }, 4000);
    draw();
    return false;
  }
  function restart() {
    if (!armedTwice("restart")) return;
    restarting = true;
    notes.delete("restart");
    post({ type: "orbit:restart" });
    draw();
  }
  function saveKey(p, env) {
    const k = `${p.id}:${env}`, v = (root.querySelector(`[data-key="${CSS.escape(k)}"]`)?.value ?? drafts.get(k) ?? "").trim();
    if (!v) return;
    drafts.delete(k);
    keyOpen.delete(k);
    patch(p, { secrets: { [env]: v } });
  }
  function connect(p) {
    if (!p.account?.connectUrl) return;
    post({ type: "orbit:openLink", url: p.account.connectUrl });
    notes.set(p.id, { ok: true, text: "Sign in in your browser — this page follows once you agreed." });
    draw();
  }
  function show(id) {
    view = id ?? "home";
    if (view !== "home") {
      const p = entries().find((x) => x.id === view);
      if (p?.kind === "mine" && p.readme && !readmes.has(p.id)) { readmes.set(p.id, "loading"); post({ type: "orbit:pluginReadme", id: p.id }); }
    }
    draw();
    root.scrollTop = 0;
  }

  // ── the front ──
  function needsStrip(all) {
    const items = [];
    const due = all.filter((p) => status(p).restart);
    const failed = notes.get("restart")?.text;
    if (due.length || restarting) items.push({ key: "restart", icon: due[0] ?? null, name: restarting ? "Restarting…" : `${due.length} plugin${due.length === 1 ? "" : "s"} changed`,
      what: restarting ? "The page reloads once Kepler is back" : failed ? `The restart failed: ${failed}` : `${due.map((p) => p.name).join(", ")} — a restart applies it`, act: "restart",
      btn: restarting ? "Restarting…" : armed.has("restart") ? "Click again to restart" : "Restart Kepler", cls: "amb" });
    for (const p of all.filter(needsYou)) {
      const s = status(p);
      if (s.restart) continue;
      if (s.text === "Connect account") items.push({ key: p.id, icon: p, name: p.name, what: p.account.detail ?? "Account not connected", act: "connect", id: p.id, btn: "Connect", cls: "pri" });
      else if (s.text === "Needs setup") items.push({ key: p.id, icon: p, name: p.name, what: `${missingKeys(p).map((x) => x.label ?? x.env).join(", ")} missing`, act: "page", id: p.id, btn: "Set up", cls: "amb" });
      else items.push({ key: p.id, icon: p, name: p.name, what: p.reason ?? "Its start failed", act: "page", id: p.id, btn: "Details", cls: "" });
    }
    if (!items.length) return "";
    return `<section class="mk-needs"><div class="mk-k">Needs you <span class="n">${items.length}</span></div><div class="mk-needs-row">${items.map((n) => `
      <div class="mk-need">${n.icon ? `<span class="mk-ic sm">${ICON(n.icon)}</span>` : '<span class="mk-ic sm"><span class="mk-letter">↻</span></span>'}
        <div class="t"><b>${esc(n.name)}</b><span title="${esc(n.what)}">${esc(n.what)}</span></div>
        <button type="button" class="mk-btn ${n.cls}" data-act="${n.act}"${n.id ? ` data-id="${esc(n.id)}"` : ""}${restarting && n.act === "restart" ? " disabled" : ""}>${esc(n.btn)}</button></div>`).join("")}</div></section>`;
  }
  // Featured: one the owner does not have yet — the registry's first that runs here, else a built-in one switched off.
  function hero(all) {
    const p = all.find((x) => x.kind === "registry" && x.compatible && !installedNow(x)) ?? all.find((x) => x.kind === "mine" && !switchedOn(x) && x.state !== "unsupported");
    if (!p) return "";
    const btn = p.kind === "registry" ? "Get it" : "Turn on";
    return `<section class="mk-hero"><div><div class="kick">✦ Featured</div><h2>${esc(p.name)}</h2><p>${esc(p.description)}</p>
        <div class="acts"><button type="button" class="mk-btn pri lg" data-act="page" data-id="${esc(p.id)}">${btn}</button><button type="button" class="mk-btn lg" data-act="page" data-id="${esc(p.id)}">Details</button></div></div>
      <span class="mk-ic hero">${ICON(p)}</span></section>`;
  }
  const card = (p) => {
    const s = status(p), get = p.kind === "registry" ? (p.compatible && !installedNow(p) ? "Get" : "") : !switchedOn(p) && p.state !== "unsupported" ? "Turn on" : "";
    return `<button type="button" class="mk-card${p.state === "unsupported" || (p.kind === "registry" && !p.compatible) ? " dim" : ""}" data-act="page" data-id="${esc(p.id)}">
      <span class="mk-ic">${ICON(p)}</span>
      <span class="nmw"><span class="cat">${catName(p.category)}</span><span class="nm">${esc(p.name)}</span></span>
      <span class="ds">${esc(p.description)}</span>
      <span class="ft">${get ? "" : `<span class="mk-st ${s.cls}">${esc(s.text)}</span>`}${tags(p).map(([t, c]) => `<span class="mk-tag ${c}">${esc(t)}</span>`).join("")}${get ? `<span class="mk-get">${get}</span>` : ""}</span>
    </button>`;
  };
  function home() {
    const all = entries();
    if (!plugs) return '<div class="mk-empty">Reading the plugins…</div>';
    const counts = { all: all.length, mine: all.filter(mine).length, needs: all.filter(needsYou).length, more: all.filter((p) => !mine(p)).length };
    let list = all.filter((p) => filter === "all" || (filter === "mine" && mine(p)) || (filter === "needs" && needsYou(p)) || (filter === "more" && !mine(p)));
    if (cat) list = list.filter((p) => (cat === "other" ? !CATS.some(([k]) => k === p.category) : p.category === cat));
    if (q) list = list.filter((p) => `${p.name} ${p.description} ${catName(p.category)} ${p.id}`.toLowerCase().includes(q));
    const sort = (xs) => xs.sort((a, b) => status(a).rank - status(b).rank || a.name.localeCompare(b.name));
    const grouped = !cat && !q && filter === "all";
    const grids = grouped
      ? [["Your Kepler", list.filter(mine)], ["Get more", list.filter((p) => !mine(p))]].filter(([, xs]) => xs.length)
      : [[q ? `Results for “${esc(q)}”` : cat ? catName(cat) : { mine: "Your Kepler", needs: "Needs you", more: "Get more" }[filter], list]];
    const cats = CATS.filter(([k]) => all.some((p) => p.category === k));
    const regLine = reg?.error ? `<div class="mk-err">The marketplace's list could not be read: ${esc(reg.error)}</div>`
      : reg && !reg.plugins.length && (filter === "more" || grouped) ? '<div class="mk-quiet">The marketplace lists no plugins of others yet.</div>' : "";
    return `${q ? "" : needsStrip(all)}${grouped ? hero(all) : ""}
      <div class="mk-filters">
        <div class="mk-seg" role="tablist">${[["all", "All"], ["mine", "Your Kepler"], ["needs", "Needs you"], ["more", "Get more"]].map(([k, n]) =>
          `<button type="button" role="tab" aria-selected="${filter === k}" data-act="filter" data-v="${k}">${n}<span class="c${k === "needs" && counts.needs ? " amb" : ""}">${counts[k]}</span></button>`).join("")}</div>
        <div class="mk-cats">${cats.map(([k, n]) => `<button type="button" class="mk-chip${cat === k ? " on" : ""}" data-act="cat" data-v="${k}">${n}</button>`).join("")}</div>
      </div>
      ${grids.map(([n, xs]) => `<section class="mk-shelf"><div class="mk-k">${n} <span class="dim">${xs.length}</span></div>
        ${xs.length ? `<div class="mk-grid">${sort(xs).map(card).join("")}</div>` : '<div class="mk-quiet">Nothing here.</div>'}</section>`).join("")}${regLine}`;
  }

  // ── a plugin's page ──
  function readmeParts(id) {
    const r = readmes.get(id);
    if (!r || typeof r !== "object" || !r.markdown) return null;
    const text = r.markdown.replace(/\r/g, "");
    const section = (title) => {
      const m = text.match(new RegExp(`^##\\s*${title}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|(?![\\s\\S]))`, "im"));
      if (!m) return null;
      const lines = m[1].trim().replace(/\n[ \t]+(?![-*]\s)(?=\S)/g, " ").split("\n").filter((l) => l.trim());
      return { bullets: lines.filter((l) => /^\s*[-*]\s/.test(l)).map((l) => l.replace(/^\s*[-*]\s+/, "")), text: lines.filter((l) => !/^\s*[-*]\s/.test(l)).join(" ") };
    };
    // Its first paragraph, as many whole sentences as a subtitle holds.
    const [first = "", ...more] = (text.split(/\n\s*\n/).find((b) => b.trim() && !b.trim().startsWith("#")) ?? "").trim().replace(/\s*\n\s*/g, " ").split(/(?<=[.!?])\s+/);
    let lead = first;
    for (const s of more) { if (lead.length + s.length > 220) break; lead += ` ${s}`; }
    return { lead, does: section("What it does"), needs: section("What you need") };
  }
  const list = (s) => (s?.bullets.length ? `<ul>${s.bullets.map((b) => `<li>${md(b)}</li>`).join("")}</ul>` : "") + (s?.text ? `<p>${md(s.text)}</p>` : "");
  function primary(p, s) {
    const b = busy.get(p.id);
    if (s.restart) return `<button type="button" class="mk-btn amb lg" data-act="restart"${restarting ? " disabled" : ""}>${restarting ? "Restarting…" : armed.has("restart") ? "Click again to restart" : "Restart Kepler"}</button>`;
    if (p.kind === "registry") {
      if (!p.compatible) return "";
      return `<button type="button" class="mk-btn pri lg" data-act="install" data-id="${esc(p.id)}"${b ? " disabled" : ""}>${b === "install" ? "Installing…" : armed.has(`in:${p.id}`) ? "I trust its author: install" : "Install"}</button>`;
    }
    if (p.state === "unsupported" || p.state === "error") return "";
    if (!switchedOn(p)) return `<button type="button" class="mk-btn pri lg" data-act="enable" data-id="${esc(p.id)}"${b ? " disabled" : ""}>Turn on</button>`;
    if (missingKeys(p).length) return `<button type="button" class="mk-btn amb lg" data-act="keys" data-id="${esc(p.id)}">Finish setup</button>`;
    if (p.account && !p.account.connected) return `<button type="button" class="mk-btn amb lg" data-act="connect" data-id="${esc(p.id)}">Connect</button>`;
    const st = station(p.id);
    return st ? `<button type="button" class="mk-btn pri lg" data-act="station" data-id="${esc(p.id)}">Open ${esc(st)}</button>` : "";
  }
  function setupBox(p) {
    const on = switchedOn(p), b = busy.get(p.id);
    const steps = [{ done: on && runs(p), b: "Turned on", span: !on ? "switch it on" : runs(p) ? "running" : "after a restart",
      act: on ? "" : `<button type="button" class="mk-btn" data-act="enable" data-id="${esc(p.id)}"${b ? " disabled" : ""}>Turn on</button>` }];
    for (const s of p.secrets ?? []) {
      const k = `${p.id}:${s.env}`, edit = !s.set || keyOpen.has(k);
      steps.push({ done: s.set, optional: s.required === false, b: s.label ?? s.env, span: s.set ? "set — stored on this computer, never shown again" : s.required === false ? "optional" : "not set",
        act: s.set && !edit ? `<button type="button" class="mk-btn bare" data-act="replace" data-id="${esc(p.id)}" data-env="${esc(s.env)}">Replace</button>` : "",
        field: edit ? `<div class="mk-keyw"><input type="password" class="mk-key" data-key="${esc(k)}" placeholder="${s.set ? "Paste the new one" : "Paste it here"}" aria-label="${esc(s.label ?? s.env)}" autocomplete="off" spellcheck="false">
          <button type="button" class="mk-btn" data-act="savekey" data-id="${esc(p.id)}" data-env="${esc(s.env)}"${b ? " disabled" : ""}>Save</button></div>
          ${s.help || isUrl(s.url) ? `<div class="mk-help">${esc(s.help ?? "")}${isUrl(s.url) ? ` <a href="#" data-open="${esc(s.url)}">Get one</a>` : ""}</div>` : ""}` : "" });
    }
    if (p.account) steps.push({ done: p.account.connected, b: "Account", span: p.account.connected ? "connected" : p.account.detail ?? "not connected",
      act: p.account.connected || !p.account.connectUrl ? "" : `<button type="button" class="mk-btn pri" data-act="connect" data-id="${esc(p.id)}">Connect</button>` });
    const need = steps.filter((x) => !x.optional), done = need.filter((x) => x.done).length, firstOpen = steps.findIndex((x) => !x.done && !x.optional);
    const test = p.hasTest && runs(p) ? `<button type="button" class="mk-btn bare wide" data-act="test" data-id="${esc(p.id)}"${b ? " disabled" : ""}>${b === "test" ? "Testing…" : "Test connection"}</button>` : "";
    const n = notes.get(p.id);
    return `<div class="mk-box"><h3>Setup <span class="p${done < need.length ? " amb" : ""}">${done} of ${need.length}</span></h3>
      <div class="mk-prog"><i class="${done < need.length ? "amb" : ""}" style="width:${need.length ? Math.round((100 * done) / need.length) : 100}%"></i></div>
      ${steps.map((x, i) => `<div class="mk-step${x.done ? " done" : i === firstOpen ? " now" : ""}"><span class="ck">✓</span><div class="w"><b>${esc(x.b)}</b><span>${esc(x.span)}</span></div>${x.act}${x.field ? `<div class="f">${x.field}</div>` : ""}</div>`).join("")}
      ${test}${n ? `<div class="mk-note ${n.ok ? "ok" : "err"}" role="status">${esc(n.text)}</div>` : ""}</div>`;
  }
  function detail(p) {
    const s = status(p), r = p.kind === "mine" ? readmeParts(p.id) : null, loading = readmes.get(p.id) === "loading";
    const ready = s.cls === "ok", b = busy.get(p.id);
    const where = p.kind === "registry" ? "From the marketplace" : p.local ? "Local" : p.builtin ? "Built in" : "Installed";
    const settingsN = p.settings?.length ?? 0;
    const shots = (p.screenshots ?? []).filter((x) => x.url);
    const runsOn = p.platforms?.map((x) => ({ win32: "Windows", darwin: "macOS", linux: "Linux" }[x] ?? x)).join(", ");
    const sw = p.kind === "mine" && p.state !== "unsupported"
      ? `<button type="button" class="mk-sw" role="switch" aria-checked="${switchedOn(p)}" aria-label="${switchedOn(p) ? "Switch off" : "Switch on"} ${esc(p.name)}" data-act="toggle" data-id="${esc(p.id)}"${b ? " disabled" : ""}></button><span class="mk-swl">${switchedOn(p) ? "On" : "Off"}</span>` : "";
    return `<button type="button" class="mk-back" data-act="home">← Marketplace</button>
      <div class="mk-dhead"><span class="mk-ic xl">${ICON(p)}</span>
        <div><div class="mk-kick">${esc(catName(p.category))} · ${where}${p.version ? ` · v${esc(p.version)}` : ""}${p.author ? ` · ${esc(p.author)}` : ""}</div>
          <h2>${esc(p.name)}</h2><p>${r?.lead ? md(r.lead) : esc(p.description)}</p>
          <div class="mk-acts">${primary(p, s)}${sw}${p.kind === "mine" || s.restart ? `<span class="mk-st ${s.cls}">${esc(s.text)}</span>` : ""}</div>
          ${p.kind === "registry" && notes.get(p.id) ? `<div class="mk-note ${notes.get(p.id).ok ? "ok" : "err"}" role="status">${esc(notes.get(p.id).text)}</div>` : ""}</div></div>
      ${p.reason ? `<div class="mk-warn${p.state === "error" ? " bad" : ""}">${esc(p.reason)}</div>` : ""}
      ${p.kind === "registry" ? `<div class="mk-warn"><b>A plugin runs with ${esc(who())}'s rights.</b> Installed from the marketplace, it runs inside the server like ${esc(who())}'s own code: it can read and change your files, reach the network and use every key you stored. Install only plugins whose authors you trust.</div>` : ""}
      <div class="mk-dgrid"><div>
        <section class="mk-sec"><h3>What it does</h3>${r?.does ? list(r.does) : `<p>${esc(p.description)}</p>`}${loading ? '<p class="mk-quiet">Reading its README…</p>' : ""}</section>
        ${r?.needs || p.setup?.cost ? `<section class="mk-sec"><h3>What you need</h3>${r?.needs ? list(r.needs) : ""}${p.setup?.cost ? `<p class="mk-cost"><b>Cost</b> · ${esc(p.setup.cost)}</p>` : ""}</section>` : ""}
        ${shots.length ? `<section class="mk-sec"><h3>Screenshots</h3><div class="mk-shots">${shots.map((x) => `<figure><img src="${esc(x.url)}" alt="${esc(x.caption)}">${x.caption ? `<figcaption>${esc(x.caption)}</figcaption>` : ""}</figure>`).join("")}</div></section>` : ""}
        ${p.setup?.summary || p.setup?.steps?.length ? `<section class="mk-sec"><h3>Setup guide</h3>${p.setup.summary ? `<p>${md(p.setup.summary)}</p>` : ""}
          ${p.setup.steps?.length ? `<details class="mk-guide"${ready ? "" : " open"}><summary>${p.setup.steps.length} step${p.setup.steps.length === 1 ? "" : "s"}${ready ? '<span class="done">✓ done</span>' : ""}</summary>
            <ol>${p.setup.steps.map((x) => `<li>${md(x)}</li>`).join("")}</ol></details>` : ""}
          ${isUrl(p.setup.docsUrl) ? `<p><a href="#" data-open="${esc(p.setup.docsUrl)}">Documentation</a></p>` : ""}</section>` : ""}
        ${p.kind === "registry" ? `<section class="mk-sec"><h3>Source</h3><p><a href="#" data-open="${esc(p.repo)}">${esc(p.repo)}</a> · pinned to ${esc(String(p.commit).slice(0, 8))}</p></section>` : ""}
      </div>
      <aside class="mk-side">
        ${p.kind === "mine" && p.state !== "unsupported" ? setupBox(p) : ""}
        ${p.kind === "mine" && settingsN && switchedOn(p) ? `<div class="mk-box"><h3>Settings <span class="p dim">${settingsN}</span></h3>
          <ul class="mk-setl">${p.settings.slice(0, 5).map((x) => `<li>${esc(x.label ?? x.key)}</li>`).join("")}${settingsN > 5 ? `<li class="more">+ ${settingsN - 5} more</li>` : ""}</ul>
          <button type="button" class="mk-btn wide" data-act="settings" data-id="${esc(p.id)}">Open in Settings</button></div>` : ""}
        <div class="mk-box"><h3>About</h3><dl class="mk-facts">${p.version ? `<dt>Version</dt><dd>${esc(p.version)}</dd>` : ""}${p.author ? `<dt>By</dt><dd>${esc(p.author)}</dd>` : ""}
          <dt>Category</dt><dd>${esc(catName(p.category))}</dd>${runsOn ? `<dt>Runs on</dt><dd>${esc(runsOn)}</dd>` : ""}${isUrl(p.homepage) ? `<dt>Web</dt><dd><a href="#" data-open="${esc(p.homepage)}">Homepage</a></dd>` : ""}</dl></div>
        ${p.kind === "mine" && !p.builtin && !p.local && !uninstalledNow(p) ? `<div class="mk-danger"><button type="button" data-act="uninstall" data-id="${esc(p.id)}"${b ? " disabled" : ""}>${b === "uninstall" ? "Uninstalling…" : armed.has(`un:${p.id}`) ? "Click again to uninstall" : "Uninstall"}</button></div>` : ""}
      </aside></div>`;
  }

  // ── drawing: the whole page; a key typed and the field the owner is in come back ──
  function draw() {
    if (!active()) return;
    if (!shaped) {
      shaped = true;
      root.innerHTML = `<header class="mk-head"><h1><svg width="19" height="19" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5h11l-1 8h-9z"/><path d="M5.5 5.5V4a2.5 2.5 0 0 1 5 0v1.5"/></svg>Marketplace</h1><span class="sub">Build your Kepler</span>
          <label class="mk-search"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><circle cx="7" cy="7" r="4.4"/><path d="M10.4 10.4l3.2 3.2"/></svg><input data-q placeholder="Search plugins" autocomplete="off" aria-label="Search plugins"></label>
          <span class="mk-count"></span></header><div class="mk-body"></div>`;
      root.addEventListener("click", onClick);
      root.addEventListener("input", onInput);
      root.addEventListener("keydown", onKey);
    }
    const p = view === "home" ? null : entries().find((x) => x.id === view);
    if (view !== "home" && !p && plugs) view = "home";
    const own = (plugs ?? []).filter((x) => switchedOn(x));
    root.querySelector(".mk-count").innerHTML = plugs ? `<b>${own.filter((x) => status({ ...x, kind: "mine" }).cls === "ok").length}</b> active · ${own.length} on` : "";
    const body = root.querySelector(".mk-body"), f = document.activeElement, k = body.contains(f) && f.dataset?.key ? f.dataset.key : null, caret = k ? f.selectionStart : null;
    body.innerHTML = p ? detail(p) : home();
    for (const el of body.querySelectorAll("[data-key]")) if (drafts.has(el.dataset.key)) el.value = drafts.get(el.dataset.key);
    if (k) { const el = body.querySelector(`[data-key="${CSS.escape(k)}"]`); if (el) { el.focus(); try { el.setSelectionRange(caret, caret); } catch { /* no text field */ } } }
  }
  function onClick(e) {
    const a = e.target.closest("[data-open]");
    if (a && root.contains(a)) { e.preventDefault(); post({ type: "orbit:openLink", url: a.dataset.open }); return; }
    const b = e.target.closest("[data-act]");
    if (!b || !root.contains(b)) return;
    const id = b.dataset.id, p = id ? entries().find((x) => x.id === id) : null;
    switch (b.dataset.act) {
      case "home": show("home"); break;
      case "page": show(id); break;
      case "filter": filter = b.dataset.v; cat = null; draw(); break;
      case "cat": cat = cat === b.dataset.v ? null : b.dataset.v; draw(); break;
      case "restart": restart(); break;
      case "connect": if (p) connect(p); break;
      case "station": if (!openStation(id)) show(id); break;
      case "settings": openSettings(id); break;
      case "keys": root.querySelector(".mk-key")?.focus(); break;
      case "replace": keyOpen.add(`${id}:${b.dataset.env}`); draw(); root.querySelector(`[data-key="${CSS.escape(`${id}:${b.dataset.env}`)}"]`)?.focus(); break;
      case "savekey": if (p) saveKey(p, b.dataset.env); break;
      case "enable": if (p) { enabling.set(p.id, true); patch(p, { enabled: true }); } break;
      case "toggle": if (p) { const on = !switchedOn(p); enabling.set(p.id, on); patch(p, { enabled: on }); } break;
      case "test": if (p) { busy.set(p.id, "test"); notes.delete(p.id); post({ type: "orbit:pluginTest", id: p.id }); draw(); } break;
      case "install": if (p && armedTwice(`in:${p.id}`)) { busy.set(p.id, "install"); post({ type: "orbit:pluginInstall", id: p.id }); draw(); } break;
      case "uninstall": if (p && armedTwice(`un:${p.id}`)) { busy.set(p.id, "uninstall"); post({ type: "orbit:pluginUninstall", id: p.id }); draw(); } break;
    }
  }
  function onInput(e) {
    if (e.target.matches("[data-q]")) { q = e.target.value.trim().toLowerCase(); if (view !== "home") view = "home"; draw(); return; }
    if (e.target.dataset.key) drafts.set(e.target.dataset.key, e.target.value);
  }
  function onKey(e) {
    if (e.key === "Enter" && e.target.dataset.key) {
      const [id, env] = [e.target.dataset.key.slice(0, e.target.dataset.key.indexOf(":")), e.target.dataset.key.slice(e.target.dataset.key.indexOf(":") + 1)];
      const p = entries().find((x) => x.id === id);
      if (p) saveKey(p, env);
    }
  }

  return {
    render() { if (!reg) post({ type: "orbit:pluginsRegistry" }); draw(); },
    plugins(listIn) {
      plugs = listIn;
      for (const [id, on] of enabling) { const p = listIn.find((x) => x.id === id); if (!p || !!p.enabled === on) enabling.delete(id); }
      draw();
    },
    registry(m) { reg = m.error ? { error: m.error } : { plugins: m.plugins ?? [] }; draw(); },
    result(m) {
      if (m.action === "restart") { if (!m.ok) { restarting = false; notes.set("restart", { ok: false, text: m.error ?? "Kepler did not restart" }); } draw(); return; }
      busy.delete(m.id);
      if (m.action === "test") notes.set(m.id, { ok: m.ok, text: m.ok ? m.detail || "It answers." : m.error || m.detail || "It does not answer." });
      else if (!m.ok) { enabling.delete(m.id); notes.set(m.id, { ok: false, text: m.error || m.detail || "Refused." }); }
      else if (m.action === "install") { changed.set(m.id, "installed"); notes.set(m.id, { ok: true, text: "Installed — a restart starts it." }); post({ type: "orbit:pluginsRegistry" }); }
      else if (m.action === "uninstall") { changed.set(m.id, "uninstalled"); notes.set(m.id, { ok: true, text: "Uninstalled — gone after a restart." }); post({ type: "orbit:pluginsRegistry" }); }
      draw();
    },
    readme(m) { readmes.set(m.id, m.error ? { error: m.error } : { markdown: m.markdown ?? "" }); if (view === m.id) draw(); },
    show(id) { show(id); },
    // Esc: a plugin's page back to the front, then the search cleared; else the station's (false).
    escape() {
      if (view !== "home") { show("home"); return true; }
      if (q) { q = ""; const i = root.querySelector("[data-q]"); if (i) i.value = ""; draw(); return true; }
      return false;
    },
    // How many plugins need the owner (the rail's badge).
    needs: () => entries().filter(needsYou).length,
  };
}
