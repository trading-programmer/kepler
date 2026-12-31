// media/orbit.js — the orbit (extension.js openOrbit): Kepler in the middle, every session a light on one of two orbits
// around it, and who needs the owner as one large card (scene, needs). What somebody wants at hand stands around it where
// they put it (media/widgets.js); every other place is behind Everything (media/everything.js). A click on one of Kepler's
// sessions opens its chat as a pane of glass (media/desk.js; media/session.js, loaded after this, shares this webview's API
// through window.keplerVscode); one another Claude client has open opens a sheet: back to that client, or take it over.
(() => {
  const vscode = (window.keplerVscode = acquireVsCodeApi());
  // Who the page is of, as the server says (orbit:server): the assistant's name for what the page says about it, the
  // owner's first name to tell their own Teams messages; whether the setup is finished.
  let assistant = "the assistant", owner = null, setUp = true;
  const Who = () => assistant.charAt(0).toUpperCase() + assistant.slice(1);
  const offText = () => "The server is not reachable. Reconnecting…";
  // The plugins that run (orbit:plugins, core/plugins.js): a built-in part whose plugin is off does not show, and a
  // plugin's own widgets and stations (KeplerOrbit, below) come only from the active ones.
  const plugOn = new Set();
  const on = (id) => plugOn.has(id);
  const pluginStations = new Map(); // "plugin:<plugin>:<id>" → { plugin, id, title, icon, mount, inst, win, root }
  const pluginWidgets = new Map();  // "plugin:<plugin>:<id>" → { plugin, id, title, render, events, state }
  const $ = (id) => document.getElementById(id);
  const stage = $("stage"), orbit = $("oOrbit"), rings = $("oRings"), focusEl = $("oFocus"), rail = $("oRail"), sheet = $("oSheet");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const narrowQ = matchMedia("(max-width: 760px), (max-height: 520px)");
  // The tablet's keyboard makes the page low, not narrow: the card typed in stays.
  const narrow = () => narrowQ.matches && !(device === "tablet" && window.innerWidth > 760 && $("oNeed").contains(document.activeElement));
  // An ultrawide (21:9 and wider, 3000 px and more): the cockpit — the orbit in the middle, windows left and right of it.
  const cockpitQ = matchMedia("(min-width: 3000px) and (min-aspect-ratio: 21/9)");
  // The touch views (screens of their own for the phone and the tablet, media/touch.css): "phone" or
  // "tablet" in the app (media/host-client.js says which), null on the PC, whose views stay as they are.
  const device = document.documentElement.dataset.device ?? null;
  let touchTop = null, needN = 0; // the list's head on touch (the archive's search); how many need him
  let offline = false; // the server away (orbit:offline until its next list)
  const cockpitOn = () => stage.classList.contains("cockpit"), desktopOn = () => stage.classList.contains("desktop");
  // Which desk the stage is (its layout is kept per desk: a desktop screen's windows are not the ultrawide's), null: none
  // (a narrow page, the phone, the tablet: one thing at a time, the zoom).
  const deskMode = () => (cockpitOn() ? "cockpit" : desktopOn() ? "desktop" : null);
  const docked = () => deskMode() != null;
  // The orbit under a chat, not to be seen: zoomed, but not on a desk (there it stays in use beside the chats).
  const under = () => stage.classList.contains("zoomed") && !docked();
  // The app's other Keplers beside this one, or this page as one of them (media/keplers.js).
  const many = window.KeplerMany({
    app: device ? window.keplerApp : null, who: () => Who(), esc: (t) => esc(t), own: () => overview(), redraw: () => { if (visible) show(); else missed = true; if (focused === "settings") settingsStation.news(); },
    sheet(html, label) {
      if (html === null) { closeSheet(); return; }
      sheetKey = null;
      sheetKind = "box";
      sheet.setAttribute("aria-label", label);
      sheet.innerHTML = html;
      delete sheet.dataset.kbox;
      sheet.hidden = false;
    },
  });
  if (many.guest) { document.documentElement.classList.add("t-guest"); document.documentElement.style.setProperty("--guest", JSON.stringify(`${many.guest} · `)); }
  let sessions = [], focused = vscode.getState()?.orbit?.focused ?? null, restored = !focused, sheetKey = null, sheetKind = null;
  // The desk (media/desk.js): the session each chat pane shows (null: a free pane), the stations open on it, and what its
  // kept layout has still to open (once the sessions are known, once a station has its data).
  let deskChats = [], deskWant = null, sessionsIn = false;
  const deskOpen = new Set();
  // Each desk's windows and widgets as they were placed (desk.js rects, widgets.js layout, by deskMode). As this page left
  // them, until Kepler's come (deskHeard).
  const deskKept = vscode.getState()?.desk;
  let deskLayouts = { cockpit: null, desktop: null }, deskWidgets = { cockpit: null, desktop: null };
  if (deskKept?.widgets) { Object.assign(deskLayouts, deskKept.layouts); Object.assign(deskWidgets, deskKept.widgets); }
  let versionSeen = vscode.getState()?.orbit?.versionSeen ?? null, onceDone = false; // the new version the owner was led to; whether they were just told that it is looked for
  let cockpit = null; // api/cockpit.js: { meetings, mail } — the horizon, the line at the top
  // The widgets' and the card's: what Kepler asks itself (the stream's asks), on-call's overview (null where it does not run).
  let researchItems = []; // the recent research (assistant/research.js): the widget's last three, the station's list
  let holoItems = []; // the recent holograms (assistant/holodeck/): the widget's last three, the station's list
  let newsSum = null; // the newest morning edition and the days there are (assistant/edition.js): the News widget and station
  let music = null, musicAt = 0, musicNote = null; // the Spotify player (api/spotify.js): the Music widget; null: not connected
  let pluginList = [], marketNeeds = 0; // every plugin there is, and how many need the owner (media/marketplace.js): the Marketplace's horizon
  let asks = [], oncallO = null, questions = null; // questions: the knowledge questions' overview (assistant/factChecks.js)
  // Whether the orbit's tab shows, as the extension says it (orbit:visible): document.hidden follows the window, not
  // the tab. Hidden, nothing is drawn; what came meanwhile is drawn when it shows again (`missed`: the sessions).
  let visible = true, missed = false, quotas = {};
  // Background work on Claude held (assistant/claudeReserve.js): { kind: budget | rate-limit | billing, spentUsd?,
  // limitUsd?, reset, since, cause } — the bar says so.
  let reserve = null;
  const reserveLabel = (r) => (r.kind === "budget" ? `Budget spent · $${Number(r.spentUsd ?? 0).toFixed(2)} of $${Number(r.limitUsd ?? 0).toFixed(2)}`
    : r.kind === "requests" ? `Budget spent · ${+Number(r.usedRequests ?? 0).toFixed(2)} of ${r.limitRequests} requests`
    : r.kind === "billing" ? "Claude: billing" : "Claude: rate limit");
  const reserveTitle = (r) => (r.kind === "budget" ? "Today's background budget is spent: background work on Claude waits until it resets; your own chats and sessions go on."
    : r.kind === "requests" ? "Today's Copilot premium requests for background work are used: background work waits until it resets; your own chats and sessions go on."
    : `Claude refuses background work for now (${r.cause ?? r.kind}): it waits; your own chats and sessions go on.`);
  const shown = () => sessions;
  const slots = new Map(); // key → { slot, card }
  // Taken off the orbit with ×: Kepler's own session is ended, a dormant one forgotten, and one of
  // the panel's hidden by Kepler on every device until it is used again (assistant/orbitHidden.js; hiddenN of them now).
  // `all` is what Kepler sends, `sessions` what the orbit shows of it. What this page hid itself before
  // goes to the owner once.
  let hiddenHere = vscode.getState()?.orbit?.hidden ?? null, hiddenN = 0, all = [], whole = [];
  // The archive (assistant/orbitArchive.js): `known` is every session, `sessions` those that show — the active ones, with the
  // archive on (kept over a reload) the archived ones as well; archiveFind: what of them the phone's search field asks for.
  let known = [], archiveOn = vscode.getState()?.orbit?.archive === true, archiveFind = "";
  // The assistant's own session (assistant/ownerSession.js) is none of the owner's: no card, nothing to end, archive or forget. It has
  // a button of its own (assistantButton): in the ask bar, on touch in the head of the list, of several Keplers in each one's.
  let assistants = [];
  const assistantButton = (s, cls = "") => window.keplerAssistantButton(s, { esc, cls, state: stateOf(s) });
  const openAssistant = (key) => { const s = assistants.find((x) => x.key === key); if (s) open(s, null); };
  // The repo the owner says a session belongs to (a click on its repo: a session may run in one repo and work for
  // another): session id → repo name, over the one Kepler read off.
  let labels = vscode.getState()?.orbit?.labels ?? {};
  const idOf = (s) => s.sessionId ?? s.key;
  // Each session's seat in the orbit (seatAll): key → { i, seen }.
  let seats = vscode.getState()?.orbit?.seats ?? {}, seatsSaved = 0;
  const seatOf = (s) => seats[s.key]?.i ?? 1e9;

  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // innerHTML only when it changed: a push rewrote every card, the rings and the bar, each a style, layout and paint
  // pass (and every running animation in it restarted). True when it wrote; a part changed in place drops its entry.
  const painted = new WeakMap();
  let vpnState = null; // his VPN as Kepler last told (drawVpn) — up here: a cached list may draw the phone's chips before
  let signIn = null; // the Teams sign-in Microsoft waits for (drawSignIn) — up here for the same reason
  const setHTML = (el, html) => { if (painted.get(el) === html) return false; painted.set(el, html); el.innerHTML = html; return true; };
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  const ago = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  // A repo keeps its colour: one of six hues that are not the states' amber, green and red, handed out in the order
  // the repos come (by hash two of three repos shared one).
  const HUES = ["#8EA2FF", "#C59CFF", "#F28FB8", "#6FD6D0", "#9FD6FF", "#E6EBF2"];
  const hues = new Map();
  const colorOf = (repo) => {
    const r = repo ?? "";
    if (!hues.has(r)) hues.set(r, HUES[hues.size % HUES.length]);
    return hues.get(r);
  };
  const stateOf = (s) => (s.status === "waiting" ? "waiting" : s.status === "working" ? "working" : s.status === "ended" || s.status === "gone" ? "ended" : s.status === "dormant" ? "dormant" : s.status === "asks" ? "asks" : "idle");
  const ringOf = (s) => ({ waiting: 0, working: 1 }[stateOf(s)] ?? 2);
  const LABEL = { waiting: "Needs you", working: "Working", idle: "Idle", ended: "Ended", dormant: "Asleep", asks: "Asks you" };
  // By seat: a card keeps its place and its number key whatever its state.
  const ordered = () => shown().sort((a, b) => seatOf(a) - seatOf(b));
  const byKey = (k) => sessions.find((s) => s.key === k) ?? assistants.find((s) => s.key === k) ?? null;
  // What the zoom shows when it is no session's chat: a station's pane (Teams, the Backlog, On-call).
  const PLUG_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2"/></svg>';
  const STATIONS = ["teams", "backlog", "oncall", "knowledge", "research", "news", "settings", "holodeck", "git", "media", "marketplace"];
  const isStation = (k) => STATIONS.includes(k) || pluginStations.has(k);
  // "claude-opus-5-5[1m]" or Copilot's "claude-opus-5.5" → "Opus 5.5"; "gpt-6.1-sol" → "GPT 6.1".
  function shortModel(s) {
    const id = String(s.model ?? s.modelChoice ?? "").replace(/\[1m\]$/i, "").replace(/^claude-/, "");
    const x = /^([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-|$)/i.exec(id);
    return x ? `${x[1].length <= 3 ? x[1].toUpperCase() : cap(x[1])} ${x[2]}${x[3] ? `.${x[3]}` : ""}` : id || null;
  }
  const costOf = (s) => (s.kind === "panel" ? null : s.provider !== "claude" ? (s.requests ? `${+s.requests.toFixed(2)} req` : null) : s.costUsd ? `$${s.costUsd.toFixed(2)}` : null);
  const save = () => vscode.setState({ ...(vscode.getState() ?? {}), orbit: { focused, seats, labels, archive: archiveOn, teamsSel, teamsChip, teamsCtx: teamsCtxPref, versionSeen } });
  // A session without a prompt yet: a panel session as one.
  const titleOf = (s) => s.title || (s.kind === "panel" ? "Claude session" : "New session");

  // Its sub-agents at work (sessionHost digest's agents): how many, and how long the longest has run.
  const agentsChip = (s) => (s.agents?.running ? `<span class="o-agents" title="Sub-agents at work: open the chat for their details"><i></i>${s.agents.running} agent${s.agents.running === 1 ? "" : "s"} · ${Math.max(0, Math.floor((Date.now() - Date.parse(s.agents.since)) / 60_000))}m</span>` : "");

  // ── the sessions: cards in the list (a narrow page, the phone), lights on the orbits else ──
  const listed = () => stage.classList.contains("list");
  const mins = (ms) => { const s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return s < 60 ? `${s} s` : m < 60 ? `${m} min` : h < 24 ? `${h} h${m % 60 ? ` ${m % 60} min` : ""}` : `${Math.floor(h / 24)} d`; };
  // Its one line: what it does or how it stands, and since when.
  function lineOf(s) {
    const st = stateOf(s), time = `<i class="o-el" data-since="${esc((st === "working" || st === "waiting" ? s.since : s.lastAt ?? s.since) ?? "")}" data-kind="${st === "working" || st === "waiting" ? "for" : "ago"}"></i>`;
    if (docked() && deskChats.includes(s.key)) return "Open here";
    if (st === "waiting") return `Needs you, ${time}`;
    if (st === "working") {
      const what = s.agents?.running ? `${s.agents.running} ${s.agents.running === 1 ? "agent" : "agents"} at work` : s.doing || "At work";
      return `${esc(what)}, ${time}`;
    }
    const how = s.archived ? "Archived" : st === "dormant" ? "Asleep" : st === "ended" ? "Ended" : s.kind === "panel" ? "In another client" : "Done";
    return `${how}, ${time}`;
  }
  // What it would run, as it is: its first lines, and all of it on a click — said, so nobody allows what they did not see.
  const wholeCmd = new Set(); // the questions whose command stands open
  function cmdHTML(id, text, cls) {
    if (!text) return "";
    const lines = text.split("\n").length, all = wholeCmd.has(id);
    return `<code class="${cls}${all ? " all" : ""}">${esc(text)}</code><button type="button" class="o-whole" data-all="${esc(id)}" aria-expanded="${all}">${all ? "Less" : lines > 3 ? `All ${lines} lines` : `All ${text.length} characters`}</button>`;
  }
  // The button goes only where all of it is seen to stand there: measured, once it has its width.
  function wholeSeen(root) {
    for (const b of root.querySelectorAll("[data-all]")) { const c = b.previousElementSibling; if (c.clientHeight) b.hidden = !c.classList.contains("all") && c.scrollHeight <= c.clientHeight + 2; }
  }
  function allClick(e) {
    const id = e.target.closest?.("[data-all]")?.dataset.all;
    if (!id) return false;
    e.stopPropagation();
    e.preventDefault();
    if (!wholeCmd.delete(id)) wholeCmd.add(id);
    drawCards();
    relayout();
    return true;
  }
  document.addEventListener("click", allClick, true);
  // A light with its name; in the column beside an open pane its question is under it.
  function lightHTML(s) {
    const q = stage.classList.contains("open") && stateOf(s) === "waiting" && !deskChats.includes(s.key) ? needOf(s) : null;
    return `<i class="ol-d"></i><div class="ol-t"><b title="${esc([titleOf(s), placeOf(s), s.kind === "panel" ? "in another client" : null, s.operator ? `by ${Who()}` : null, shortModel(s)].filter(Boolean).join(" · "))}">${esc(titleOf(s))}</b><span>${lineOf(s)}</span>${q ? `<div class="ol-q"><p>${esc(q.question)}</p>${cmdHTML(q.id, q.detail, "")}<div>${q.opts.slice(0, 2).map((o, i) => `<button type="button" data-nd="${esc(q.key)}" data-opt="${i}"${i ? "" : ' class="go"'}>${esc(o.label)}</button>`).join("")}</div></div>` : ""}</div>`
      + `<button type="button" class="ol-m" data-do="menu" aria-label="What can be done with it" aria-haspopup="menu">⋯</button>`;
  }
  function cardHTML(s) {
    const st = stateOf(s);
    // kepler: Kepler drives it for the owner (a task he gave by voice or chat, assistant/operator.js).
    const flags = [s.kind === "panel" ? "another client" : null, s.operator ? "by Kepler" : null, s.provider === "copilot" ? "Copilot" : null].filter(Boolean);
    let mid = "";
    if (s.ask) {
      mid = `<div class="o-q">${esc(s.ask.says ?? s.ask.question)}</div>${cmdHTML(s.ask.id, s.ask.detail, "o-cmd")}<div class="o-opts">${s.ask.options
        ? '<button type="button" data-do="allow">Allow</button><button type="button" data-do="deny">Not now</button>'
        : '<button type="button" data-do="open">Answer…</button>'}</div>`;
    } else if (s.card) {
      const h = s.help, rec = h?.state === "done" && h.verified ? String(h.recommend ?? "") : "";
      const lean = h?.state === "done" ? `<div class="o-lean${h.verified ? "" : " not"}">${h.verified ? "Recommends" : "Leans"} ${esc(ADVICE[h.recommend] ?? h.recommend)}${h.verified ? " · verified" : " · not verified"}</div>`
        : h?.state === "running" ? '<div class="o-lean not">Help me reads the sources…</div>' : "";
      mid = `<div class="o-q">${esc(s.card.question)}</div>${lean}<div class="o-opts">${(s.card.options ?? []).slice(0, 3).map((o) => `<button type="button" data-card="${esc(o)}"${rec && rec === o.toLowerCase() ? ' class="rec"' : ""}>${esc(o)}</button>`).join("")}</div>`;
    } else if (st === "working" ? s.doing || s.tail : s.tail) mid = `<div class="o-tail">${esc(st === "working" ? s.doing || s.tail : s.tail)}</div>`;
    const foot = s.kind === "ask" ? (s.askKind === "fact" ? "a click: Help me, Later, your own words" : "a click opens it with its context") : [shortModel(s), s.kind === "dormant" ? "a click wakes it" : null, costOf(s)].filter(Boolean).join(" · ");
    const x = removeWord(s);
    const of = inAreas() && st === "waiting" ? `<span class="o-of">${esc(many.several() ? s.of.name : s.repo)}</span>` : ""; // whose it is; with one Kepler, where
    return `<div class="o-top"><i class="o-dot"></i>${of}<span class="o-repo" data-do="label" title="The repo this session belongs to: click to set it">${esc(placeOf(s))}</span>${flags.map((f) => `<span class="o-flag">${f}</span>`).join("")}<button type="button" class="o-x" data-do="remove" title="${x} (Del)" aria-label="${x}">×</button></div>
      <div class="o-title">${esc(titleOf(s))}</div>
      <div class="o-state"><span class="pill ${st}">${s.archived ? "Archived" : LABEL[st]}</span>${agentsChip(s)}<span class="o-el" data-since="${esc(s.since ?? "")}" data-kind="${st}"></span></div>
      ${mid}${foot ? `<div class="o-foot">${esc(foot)}</div>` : ""}`;
  }
  const removeWord = (s) => (s.kind === "kepler" ? "End this session (its transcript stays)" : s.kind === "dormant" ? "Forget this session (its transcript stays)"
    : s.askKind === "fact" ? "Later: laid aside until tomorrow" : s.kind === "ask" ? "Hide it here" : "Hide it here until it is used again");
  // Of several Keplers (the phone's list, media/keplers.js) a card has its Kepler's name and colour.
  // Not in the list: there each Kepler has its area.
  const placeOf = (s) => [listed() || !many.several() ? null : s.of?.name, s.repo].filter(Boolean).join(" · ");
  const tintOf = (s) => (many.several() ? s.of?.color : null) ?? colorOf(s.repo);
  const askLabel = (s) => vscode.postMessage({ type: "orbit:label", id: idOf(s), repo: s.repo ?? null, own: !!labels[idOf(s)] });
  function ensureSlot(s) {
    let o = slots.get(s.key);
    if (o) return o;
    const slot = document.createElement("div"), card = document.createElement("div");
    slot.className = "o-slot";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.addEventListener("click", (e) => {
      const cur = byKey(s.key) ?? s, b = e.target.closest("button");
      if (b?.dataset.nd) return; // its question, answered in the column (needClick)
      if (b?.dataset.do === "menu") { e.stopPropagation(); openMenu(cur, b.getBoundingClientRect()); return; }
      if (b?.dataset.do === "remove") { e.stopPropagation(); remove(cur); return; }
      // (Touch: the repo's name is no target of its own — a thumb hit it for the card and got the repo's question.)
      if (!device && e.target.closest("[data-do=label]") && cur.kind !== "ask") { e.stopPropagation(); askLabel(cur); return; }
      if (b?.dataset.do === "allow" || b?.dataset.do === "deny") {
        e.stopPropagation();
        const allow = b.dataset.do === "allow";
        if (many.away(cur)) many.send(cur, { do: "answer", key: cur.ownKey, id: cur.ask.id, allow });
        else vscode.postMessage({ type: "orbit:answer", key: cur.key, id: cur.ask.id, body: { allow } });
        b.parentElement.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        painted.delete(card); // the next push draws it as it is then
        return;
      }
      if (b?.dataset.card !== undefined) {
        e.stopPropagation();
        if (many.away(cur)) many.send(cur, { do: "card", key: cur.ownKey, text: b.dataset.card });
        else if (cur.offer) vscode.postMessage({ type: "orbit:offer", accept: b.dataset.card === "Yes" });
        else vscode.postMessage({ type: "orbit:card", id: cur.card.id, text: b.dataset.card, oncall: cur.askKind === "oncall" });
        b.parentElement.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        painted.delete(card);
        return;
      }
      open(cur, card);
    });
    card.addEventListener("contextmenu", (e) => { if (listed()) return; /* on the tablet a long press */ e.preventDefault(); openMenu(byKey(s.key) ?? s, { left: e.clientX, bottom: e.clientY }); });
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(byKey(s.key) ?? s, card); }
      if (e.key === "Delete") { e.preventDefault(); remove(byKey(s.key) ?? s); }
    });
    slot.append(card);
    orbit.append(slot);
    o = { slot, card };
    slots.set(s.key, o);
    return o;
  }
  // What can be done with a session besides opening it: a small menu where the pointer is.
  let menu = null;
  function closeMenu() { menu?.remove(); menu = null; }
  function openMenu(s, at) {
    closeMenu();
    const rests = (s.kind === "kepler" || s.kind === "dormant") && ringOf(s) === 2 && s.sessionId; // what works or asks stays
    const acts = [
      [s.kind === "dormant" ? "Wake it" : s.kind === "panel" ? "Take it over…" : "Open", () => open(s, slots.get(s.key)?.card)],
      ["Its repository…", () => askLabel(s)],
      ...(rests ? [[s.archived ? "Out of the archive" : "Into the archive", () => setArchived(s, !s.archived)]] : []),
      [s.kind === "kepler" ? "End it" : s.kind === "dormant" ? "Forget it" : "Hide it", () => remove(s), s.kind === "kepler" ? "red" : ""],
    ];
    menu = Object.assign(document.createElement("div"), { className: "o-menu" });
    menu.setAttribute("role", "menu");
    menu.innerHTML = `<small>${esc([placeOf(s), shortModel(s), costOf(s)].filter(Boolean).join(", ") || titleOf(s))}</small>` + acts.map(([t, , cls], i) => `<button type="button" role="menuitem" class="${cls ?? ""}" data-act="${i}">${t}</button>`).join("");
    menu.addEventListener("click", (e) => { const b = e.target.closest("[data-act]"); if (!b) return; closeMenu(); acts[b.dataset.act][1](); });
    stage.append(menu);
    const r = stage.getBoundingClientRect();
    menu.style.left = `${Math.max(12, Math.min(stage.clientWidth - menu.offsetWidth - 12, at.left - r.left))}px`;
    menu.style.top = `${Math.max(12, Math.min(stage.clientHeight - menu.offsetHeight - 12, at.bottom - r.top + 6))}px`;
    menu.querySelector("button").focus({ preventScroll: true });
  }
  document.addEventListener("pointerdown", (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);

  function drawCards() {
    const order = ordered(), keys = new Set(order.map((s) => s.key)), hid = under(), list = listed();
    // Under a chat the orbit does not show: zoomOut draws it once.
    for (const [key, o] of slots) if (!hid && !keys.has(key)) { o.slot.remove(); slots.delete(key); }
    if (!hid) order.forEach((s) => {
      const { card } = ensureSlot(s);
      const cls = `${list ? "ocard" : "olight"} ${stateOf(s)}${s.kind === "panel" ? " panel" : ""}${card === waking ? " waking" : ""}${docked() && deskChats.includes(s.key) ? " docked" : ""}${s.archived ? " archived" : ""}`;
      const label = `${placeOf(s)}: ${s.title ?? "session"}, ${LABEL[stateOf(s)]}`;
      const side = card.classList.contains("left") ? " left" : "";
      if (card.className !== cls + side) card.className = cls + (list ? "" : side);
      if (list) { const c = tintOf(s); if (card.style.getPropertyValue("--c") !== c) card.style.setProperty("--c", c); }
      if (card.getAttribute("aria-label") !== label) card.setAttribute("aria-label", label);
      if (setHTML(card, list ? cardHTML(s) : lightHTML(s)) && card === waking) card.querySelector(".pill, .ol-t span")?.replaceChildren("Waking…");
    });
    // A change of state wakes the stage from still; a working session's output alone does not.
    const state = order.map((s) => `${s.key}:${stateOf(s)}${s.ask || s.card ? "?" : ""}`).join() + keplerNeeds();
    if (state !== stateWas) { stateWas = state; stir(); }
    needN = order.filter((s) => s.kind !== "ask" && ringOf(s) === 0).length + keplerNeeds(); // an on-call alert, a report's handover (their cards are not counted above)
    $("oEmpty").hidden = order.length > 0;
    if ($("oEmpty").textContent !== NO_SESSIONS) $("oEmpty").textContent = NO_SESSIONS;
    times();
    if (device) { drawTouch(); reportChrome(); }
  }
  const NO_SESSIONS = "No sessions yet. Start one with New session; those you open in VS Code or a terminal show up here, too.";
  // Each second; a text only where it changed (a write is a layout and paint of its card), and none while the orbit is
  // hidden or under a chat (zoomOut counts again).
  function times() {
    if (!visible || document.hidden || under()) return;
    const now = Date.now();
    document.querySelectorAll(".o-el[data-since]").forEach((el) => {
      const t = Date.parse(el.dataset.since), k = el.dataset.kind;
      const text = !t ? "" : k === "for" ? mins(now - t) : k === "waits" ? `waits ${mins(now - t)}` : k === "ago" ? (now - t < 60_000 ? "just now" : `${mins(now - t).replace(/ h \d+ min$/, " h")} ago`)
        : k === "waiting" || k === "working" ? dur(now - t) : inAreas() ? ago(now - t).replace(/ ago$/, "") : ago(now - t); // the list's cards; short in the Keplers' areas
      if (el.textContent !== text) el.textContent = text;
    });
  }
  // ── where the lights stand: each session keeps the seat it got when it came — its side of Kepler and its order there
  // (scene) — and its state shows in its light, not in its place. Seats are kept over reloads; one whose session has been
  // gone 10 minutes is free again. ──
  const SEAT_HOLD_MS = 10 * 60_000;
  // Seats for the sessions shown; true when one was given or freed, or a minute passed (`seen` is kept over a reload).
  function seatAll(list) {
    const now = Date.now(), here = new Set(list.map((s) => s.key));
    let changed = now - seatsSaved > 60_000;
    for (const [k, v] of Object.entries(seats)) if (!here.has(k) && now - v.seen > SEAT_HOLD_MS) { delete seats[k]; changed = true; }
    const held = new Set(Object.values(seats).map((v) => v.i));
    for (const s of list) {
      const own = seats[s.key];
      if (own) { own.seen = now; if (s.sessionId && own.sid !== s.sessionId) { own.sid = s.sessionId; changed = true; } continue; }
      // The same session under a new key (woken, taken over from the panel): its seat and its place go with it.
      const before = s.sessionId ? Object.keys(seats).find((k) => !here.has(k) && seats[k].sid === s.sessionId) : null;
      if (before) { seats[s.key] = { ...seats[before], seen: now }; delete seats[before]; changed = true; continue; }
      let i = 0;
      while (held.has(i)) i++;
      held.add(i);
      seats[s.key] = { i, seen: now, sid: s.sessionId ?? null };
      changed = true;
    }
    if (changed) seatsSaved = now;
    return changed;
  }
  const heads = (device ? [] : ["Needs you", "Working", "Idle", "Archived"]).map((t) => { const h = document.createElement("div"); h.className = "o-ghead"; h.textContent = t; orbit.append(h); return h; });
  // The groups of the list, and of the tablet's beside a chat: there the asleep apart from the idle.
  const groupOf = (s) => (s.archived ? 4 : device && stateOf(s) === "dormant" ? 3 : ringOf(s));
  // Several Keplers on the phone: an area each, always in the same place; in it what works, then the rest by when it was last
  // at work, the last few and a line that names the others. The question that waits longest stands at the bottom, under the
  // thumb, whichever Kepler asks; the others wait on top of their area.
  const FEW = 3;
  const secs = new Map(); // Kepler's id → { el, head, none, more }
  const unfolded = new Set(); // the Keplers whose others show
  const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
  const dock = make("div", "t-dock");
  const inAreas = () => device && stage.classList.contains("list");
  function areaOf(k) {
    let sec = secs.get(k.id);
    if (!sec) {
      sec = { el: make("div", "t-sec"), head: make("div", "t-sech"), none: make("div", "t-none"), more: make("button", "t-more"), arch: make("div", "t-arch") };
      sec.arch.textContent = "Archived";
      sec.more.type = "button";
      sec.more.addEventListener("click", () => { if (!unfolded.delete(k.id)) unfolded.add(k.id); layoutAreas(ordered()); });
      sec.el.append(sec.head, sec.none, sec.more, sec.arch);
      secs.set(k.id, sec);
    }
    return sec;
  }
  function layoutAreas(order) {
    const last = (s) => Date.parse(s.lastAt) || 0;
    const asking = order.filter((s) => stateOf(s) === "waiting").sort((a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0))[0] ?? null;
    const areas = many.keplers().map((k) => {
      const own = order.filter((s) => s !== asking && s.of?.id === k.id).sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || ringOf(a) - ringOf(b) || (ringOf(a) === 2 ? last(b) - last(a) : 0));
      const rest = own.filter((s) => ringOf(s) === 2 && !s.archived), folds = rest.length > FEW + 1;
      // The repo most of them work in goes without saying.
      const n = {};
      for (const s of own) if (s.repo) n[s.repo] = (n[s.repo] ?? 0) + 1;
      const usual = Object.keys(n).filter((r) => n[r] > 1).sort((a, b) => n[b] - n[a])[0] ?? null;
      return { k, own, usual, folds, away: new Set(folds && !unfolded.has(k.id) ? rest.slice(FEW) : []) };
    });
    for (const { k, own, folds, away } of areas) {
      const sec = areaOf(k);
      sec.el.style.setProperty("--k", k.color);
      setHTML(sec.head, many.head(k));
      sec.none.textContent = asking?.of?.id === k.id ? "Nothing else here" : many.several() ? "No sessions" : "No sessions yet. Start one with the +; those you open in VS Code or a terminal show up here, too.";
      sec.none.hidden = own.length > 0;
      sec.more.hidden = !folds;
      sec.more.setAttribute("aria-expanded", String(!away.size));
      setHTML(sec.more, !folds ? "" : away.size ? `<b>${away.size} more</b><span>${esc([...away].map(titleOf).join(", "))}</span><i></i>` : "<b>Show fewer</b><span></span><i></i>");
    }
    const sig = `areas|${asking?.key}|${areas.map(({ k, own, usual, away }) => `${k.id}:${usual}:${own.map((s) => `${s.key}${away.has(s) ? "-" : ""}${s.archived ? "a" : ""}`).join(",")}`).join("|")}`;
    if (sig === placed) return;
    placed = sig;
    if (orbit.firstChild !== touchTop) orbit.prepend(touchTop); // moved, the archive's search would lose the keyboard
    for (const [id, sec] of secs) if (!areas.some(({ k }) => k.id === id)) { sec.el.remove(); secs.delete(id); }
    const put = (s, into, cls = "", hidden = false) => {
      const { slot } = slots.get(s.key);
      slot.className = `o-slot${cls}`;
      slot.hidden = hidden;
      slot.style.left = slot.style.top = "";
      into.append(slot);
    };
    for (const { k, own, usual, away } of areas) {
      const { el, more } = areaOf(k);
      const { arch } = areaOf(k), one = (s) => put(s, el, s.repo === usual ? " usual" : "", away.has(s));
      own.filter((s) => !s.archived).forEach(one);
      el.append(more, arch);
      const old = own.filter((s) => s.archived); // under a line of their own, the last ones used first
      arch.hidden = !old.length && !(archiveOn && archiveFind.trim());
      arch.textContent = old.length ? "Archived" : "Nothing archived is called so";
      old.forEach(one);
      orbit.append(el);
    }
    dock.hidden = !asking;
    if (asking) { dock.style.setProperty("--k", asking.of.color); put(asking, dock); }
    orbit.append(dock);
    rings.innerHTML = ringsWas = "";
  }
  let placed = ""; // the list's groups at the last placing: a change of state alone moves nothing there
  let sysView = null; // the system's load as last read (orbit:system, systemWidget)
  function layout(instant = false) {
    const list = narrow(), order = ordered(), was = deskMode(), turned = list !== listed();
    stage.classList.toggle("list", list);
    orbit.classList.toggle("list", list);
    stage.classList.toggle("cockpit", !device && cockpitQ.matches && !list);
    stage.classList.toggle("desktop", !device && !cockpitQ.matches && !list);
    // Onto the desk, what was open becomes a window of it; off it, its first chat is the zoom; from one desk to the other,
    // the windows take the other's layout.
    const now = deskMode();
    if (was !== now) {
      if (was && now) deskSwitch(was);
      else if (now) deskEnter();
      else deskLeave(was);
    }
    if (turned && !device) { show(); return; } // the list has cards the orbit has not (whole), and the other way round
    if (turned || was !== now) { drawCards(); drawAside(); }
    if (under()) { drawUnseen(); return; } // under a chat the orbit does not show: zoomOut lays it out
    if (secs.size && !list) { // back to the orbit: the cards out of the Keplers' areas
      for (const { slot } of slots.values()) { slot.hidden = false; orbit.append(slot); }
      for (const sec of secs.values()) sec.el.remove();
      dock.remove();
      secs.clear();
      placed = "";
    }
    if (list && device) { layoutAreas(order); return; }
    if (list) {
      // grouped again only when a card came, went or changed its group
      const part = (s) => (s.archived ? 3 : ringOf(s)), sig = `list|${order.map((s) => `${s.key}@${part(s)}`).join(",")}`;
      if (sig === placed) { drawUnseen(); return; }
      placed = sig;
      for (const { slot } of slots.values()) { slot.style.transform = ""; }
      for (const r of heads.keys()) {
        const inRing = order.filter((s) => part(s) === r);
        heads[r].hidden = !inRing.length;
        orbit.append(heads[r]);
        inRing.forEach((s) => { const { slot } = slots.get(s.key); slot.className = "o-slot"; orbit.append(slot); });
      }
      drawUnseen();
      return;
    }
    placed = "";
    scene(instant);
  }

  // ── the scene: where Kepler stands and how large, the orbits, the lights on them, the card, the words, the widgets — for
  // what the moment is: calm (Kepler large in the middle), someone asks (the card under it), a pane open beside (Kepler
  // small at the left, the sessions a column under it), arranging, Everything. All of it by transform, moved softly. ──
  const RINGS = [[430, 104, -7], [500, 152, 5]]; // rx, ry, tilt of the two orbits on a stage 1600 px wide
  const setVar = (k, v) => { if (stage.style.getPropertyValue(k) !== v) stage.style.setProperty(k, v); };
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  let ringsWas = "", openWas = false;
  // A point of a tilted orbit at the height y, on one side of its middle.
  function onRing([rx, ry, tilt], cx, cy, y, left) {
    const a = (tilt * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    let best = null;
    for (let d = 0; d < 360; d += 2) {
      const t = (d * Math.PI) / 180, ex = rx * Math.cos(t), ey = ry * Math.sin(t), x = ex * c - ey * s, py = ex * s + ey * c;
      if (x < 0 !== left || Math.abs(x) < rx * 0.34) continue;
      const off = Math.abs(cy + py - y);
      if (!best || off < best.off) best = { x: cx + x, y: cy + py, off };
    }
    return best;
  }
  let standWas = "";
  function scene(instant = false, again = false) {
    const W = stage.clientWidth, H = stage.clientHeight;
    if (!W || !H) return;
    const wide = cockpitOn(), u = clamp(Math.min(H / 1000, W / 1450), 0.8, 1.12), px = (v) => `${Math.round(v)}px`;
    const arranging = widgets.arranging, all = everything.shown, open = desktopOn() && windowsOpen() > 0;
    drawNeed(open);
    const asking = !needEl.hidden && !open;
    for (const [c, on] of [["open", open], ["asks", asking], ["arranging", arranging], ["all", all]]) stage.classList.toggle(c, on);
    if (open !== openWas) { openWas = open; drawCards(); } // the lights say other things in the column
    setVar("--u", u.toFixed(3));
    const ask = $("oAsk").offsetHeight ? 138 : 84, floor = H - ask - 16; // the line to talk to, the horizon under it
    const col = columnOf(W), midY = Math.max(190 * u, H * 0.356), midWords = Math.min(H * 0.606, floor - 170 * u); // Kepler's middle on the stage, and its words under it
    let kx = W / 2, ky, kz;
    if (instant) for (const el of moving) el.style.transition = "none";
    if (all) { ky = clamp(H * 0.104, 74, 110); kz = 0.44; }
    else if (open) { kx = col.w ? col.x + col.w / 2 - 6 : -200; ky = 74 + 112 * u; kz = 0.62 * u; }
    else if (arranging) { ky = Math.max(150, H * 0.226); kz = 0.72 * u; setVar("--calm", px(ky + 150 * u)); }
    else if (asking) {
      const nw = Math.min(540 * Math.max(u, 0.9), W - 48), more = needEl.querySelector(".nd-n") ? 40 : 0;
      setVar("--nw", px(nw));
      wholeSeen(needEl);
      const nh = needEl.offsetHeight, top = Math.max(H < 520 ? 12 : 150, Math.min(H * 0.446, floor - more - nh)), use = top - 52 * u; // the usage's line stands between the two
      const room = use - 58;
      kz = clamp(Math.min(0.76 * u, room / 215), 0.3, 1);
      ky = 58 + room / 2 - 4;
      setVar("--need", px(top));
      setVar("--use", px(use));
    } else {
      ky = midY;
      kz = 1.02 * u;
      const beside = widgets.rects().filter((w) => w.y < midWords + 130 * u && w.y + w.h > midWords).map((w) => (w.x + w.w / 2 < W / 2 ? W / 2 - w.x - w.w : w.x - W / 2) - 28);
      setVar("--calmw", px(clamp(2 * Math.min(430, ...beside), 320, W * 0.9))); // the words wrap where a widget stands beside them
      setVar("--calm", px(midWords));
      setVar("--use", px(midWords + 128 * u));
    }
    setVar("--kx", px(kx));
    setVar("--ky", px(ky));
    setVar("--kz", kz.toFixed(3));

    // The orbits: drawn again only as they move.
    const stand = widgets.rects(); // a name ends where a widget begins
    const [l, r] = wide ? wings() : [24, W - 24], half = Math.min(kx - l, r - kx);
    // Full columns of widgets on both sides: the orbits draw in, so the names have their room between.
    const high = open ? [] : stand.filter((w) => w.y < ky + 40 * u && w.y + w.h > ky - 150 * u), near = [high.filter((w) => w.x < kx).map((w) => kx - w.x - w.w), high.filter((w) => w.x > kx).map((w) => w.x - kx)];
    const f = Math.min(1, (half * 0.56) / RINGS[1][0], near.every((d) => d.length) ? Math.max(0.44, (Math.min(...near.flat()) - 180) / RINGS[1][0]) : 1) * (wide ? 1.06 : 1);
    const orbits = RINGS.map(([rx, ry, t]) => [rx * f, ry * Math.max(f, 0.8) * (asking && H < 860 ? 0.82 : 1), t]);
    const svg = open || all ? "" : `<defs><linearGradient id="oRing"><stop stop-color="rgb(var(--pale))" stop-opacity="0"/><stop offset=".18" stop-color="rgb(var(--pale))" stop-opacity=".42"/><stop offset=".5" stop-color="rgb(var(--pale))" stop-opacity=".07"/><stop offset=".82" stop-color="rgb(var(--pale))" stop-opacity=".42"/><stop offset="1" stop-color="rgb(var(--pale))" stop-opacity="0"/></linearGradient></defs>`
      + orbits.map(([rx, ry, t]) => `<ellipse cx="${kx}" cy="${Math.round(ky)}" rx="${Math.round(rx)}" ry="${Math.round(ry)}" transform="rotate(${t} ${kx} ${Math.round(ky)})"/>`).join("");
    if (svg !== ringsWas) { ringsWas = svg; rings.innerHTML = svg; }

    // The lights. A session keeps its side and its order there (its seat: seatAll); the one the card speaks for is in it.
    const inCard = asking ? needShown : null, order = ordered().filter((s) => s.key !== inCard), more = $("oMore");
    let rest = 0;
    const put = (s, x, y, left, room) => {
      if (!open) for (const w of stand) if (w.y < y + 34 * u && w.y + w.h > y - 16 * u) { if (left && w.x + w.w < x) room = Math.min(room, x - w.x - w.w - 44); if (!left && w.x > x) room = Math.min(room, w.x - x - 44); }
      const { slot, card } = slots.get(s.key);
      slot.hidden = false;
      slot.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      card.classList.toggle("left", left);
      card.style.setProperty("--room", px(Math.max(90, room)));
    };
    for (const s of ordered()) if (!order.includes(s)) slots.get(s.key).slot.hidden = true;
    let colEnd = 0;
    if (open) {
      const x = col.x + 14, bottom = H - 74;
      let y = ky + 122 * u;
      const first = [...order].sort((a, b) => Number(!deskChats.includes(a.key)) - Number(!deskChats.includes(b.key)) || ringOf(a) - ringOf(b) || Number(!!a.archived) - Number(!!b.archived)); // the open ones, who asks, who works
      const step = clamp((bottom - 130 - y) / Math.max(1, first.length), 52 * u + 4, 76 * u);
      for (const s of first) slots.get(s.key).slot.hidden = false; // hidden, a question has no height
      first.forEach((s) => {
        const t = slots.get(s.key).card.querySelector(".ol-t");
        slots.get(s.key).card.style.setProperty("--room", px(col.w - 44));
        wholeSeen(t);
        const h = Math.max(step, t.offsetHeight + 26 * u);
        if (!col.w || y + h - 20 > bottom) { slots.get(s.key).slot.hidden = true; rest++; return; }
        put(s, x, y, false, col.w - 44);
        y += h;
      });
      colEnd = y;
      if (rest && col.w) { more.style.transform = `translate(${x + 24}px, ${Math.round(y - 8)}px)`; colEnd += 26; }
    } else {
      const span = Math.max(...orbits.map(([, ry]) => ry)) * 0.94, least = 52 * u, most = Math.floor((2 * span) / least) + 1;
      // A side where widgets leave no room for a name gives its lights to the other one, while that has the room; both so, the
      // lights stand above the widgets: how far down they go there.
      const tight = (left) => stand.some((w) => w.y < ky + span && w.y + w.h > ky - span && (left ? w.x < kx && kx - orbits[1][0] - w.x - w.w < 170 : w.x + w.w > kx && w.x - kx - orbits[1][0] < 170));
      const [tl, tr] = [tight(true), tight(false)];
      const downTo = (left) => (tl && tr ? clamp(Math.min(...stand.filter((w) => w.y > ky && (left ? w.x < kx : w.x > kx)).map((w) => w.y - ky - 46 * u)), -span, span) : span);
      const down = { true: downTo(true), false: downTo(false) }, mostOf = (left) => Math.min(most, Math.floor((down[left] + span) / least) + 1);
      // More than there is room for: who asks and who works stand there, then the ones last used; each keeps its order.
      const at = (s) => Date.parse(s.lastAt ?? s.since) || 0, fits = mostOf(true) + mostOf(false);
      const there = order.length > fits ? new Set([...order].sort((a, b) => ringOf(a) - ringOf(b) || Number(!!a.archived) - Number(!!b.archived) || at(b) - at(a)).slice(0, fits)) : null;
      const lit = there ? order.filter((s) => there.has(s)) : order;
      if (there) { rest = order.length - lit.length; for (const s of order) if (!there.has(s)) slots.get(s.key).slot.hidden = true; }
      const sideOf = new Map(lit.map((s, i) => [s, tl === tr ? seatOf(s) % 2 === 0 : tl ? i >= most : i < most]));
      for (const left of [true, false]) { // one side too full gives to the other, the last first
        const side = lit.filter((s) => sideOf.get(s) === left);
        if (lit.length - side.length < mostOf(!left)) for (const s of side.slice(Math.max(mostOf(left), lit.length - mostOf(!left)))) sideOf.set(s, !left);
      }
      for (const left of [true, false]) {
        const side = lit.filter((s) => sideOf.get(s) === left);
        const n = mostOf(left);
        rest += Math.max(0, side.length - n);
        side.slice(n).forEach((s) => { slots.get(s.key).slot.hidden = true; });
        const here = side.slice(0, n), step = Math.min(108 * u, here.length > 1 ? (down[left] + span) / (here.length - 1) : 0);
        const offOf = (i) => (here.length === 1 ? span * (left ? 0.42 : -0.14) : clamp((i - (here.length - 1) / 2) * step + (here.length < 4 ? (left ? 14 : -10) * u : 0), -span, span));
        const up = Math.max(0, offOf(here.length - 1) - down[left]);
        here.forEach((s, i) => {
          const off = Math.max(-span, offOf(i) - up);
          const p = onRing(orbits[(i + (left ? 0 : 1)) % 2], kx, ky, ky + off, left) ?? onRing(orbits[1], kx, ky, ky, left);
          put(s, p.x, ky + off, left, Math.min(340 * Math.max(u, 0.94), left ? p.x - l - 40 : r - p.x - 40));
        });
      }
      if (rest) more.style.transform = `translate(calc(${px(kx)} - 50%), ${px(ky + span + 34)})`;
    }
    drawUnseen();
    more.hidden = !rest || (open && !col.w) || all || arranging;
    if (!more.hidden) more.textContent = `and ${rest} more`;

    // The widgets: none under the card, none under a pane; beside a pane the column's free part.
    const n = needEl.getBoundingClientRect(), st = stage.getBoundingClientRect();
    const taken = asking ? [{ x: (W - n.width) / 2, y: parseFloat(stage.style.getPropertyValue("--need")), w: n.width, h: n.height }] : [];
    if (open && !col.w) taken.push({ x: 0, y: 0, w: W, h: H }); // the pane has it all
    if (wide) for (const id of shownWindows()) { const q = desk.rect(id); if (q) taken.push(q); }
    widgets.fit({ taken, mid: { x: W / 2 - 170 * u, y: midY - 153 * u, w: 340 * u, h: midWords + 303 * u - midY }, column: open && col.w ? { x: col.x, w: col.w + 14, y: colEnd + 6, h: H - 70 - colEnd - 6 } : null });
    const stands = JSON.stringify(widgets.rects());
    if (stands !== standWas) { standWas = stands; if (!again && !arranging) { scene(instant, true); return; } } // the lights and the words make room for where the widgets are now
    if (instant) requestAnimationFrame(() => requestAnimationFrame(() => { for (const el of moving) el.style.transition = ""; orbit.classList.remove("instant"); }));
    keplerNow();
  }
  const moving = [$("oCore"), $("oUse"), $("oCalm"), $("oNeed"), document.querySelector(".o-beam"), $("oMore")];
  $("oMore").addEventListener("click", () => everything.open(true));
  // Laid out at once, not moving there (a push, a resize). Nothing while the orbit is hidden (it may measure 0):
  // orbit:visible lays it out.
  let sizeWas = "";
  function relayout() {
    if (!visible || !stage.clientWidth) return;
    const size = `${stage.clientWidth}x${stage.clientHeight}`, instant = size !== sizeWas;
    sizeWas = size;
    if (instant) orbit.classList.add("instant");
    layout(instant);
    if (listed()) wholeSeen(orbit);
  }

  // ── who needs the owner: one at a time, the one that waits longest first, as the card in the middle — a session's
  // question, on-call's alert, a report's handover, an offer, a red pipeline. The others stand under it; a click brings one
  // forward. A fact check blocks no work: it comes only when the owner asks for it (the calm words lead to it). ──
  const needEl = $("oNeed");
  let needSince = 0, needIs = null; // when the question that shows came, and which it is
  let needPick = null, needShown = null, needFirst = null; // the one the owner brought forward; whose card shows; the one that came first, held while it waits
  const said = (t) => String(t ?? "").trim();
  function needOf(s) {
    const far = many.away(s) ? (act) => () => many.send(s, { ...act, key: s.ownKey }) : null; // another Kepler's, on the tablet: answered there
    const base = { key: s.key, title: titleOf(s), where: placeOf(s), since: s.since, tone: "", go: () => open(s, slots.get(s.key)?.card) };
    if (s.ask) {
      const answer = (body) => (far ? far({ do: "answer", id: s.ask.id, allow: body.allow === true }) : () => vscode.postMessage({ type: "orbit:answer", key: s.key, id: s.ask.id, body }));
      if (s.ask.options) return { ...base, id: s.ask.id, question: s.ask.says ?? s.ask.question, detail: s.ask.detail, hint: true, opts: [{ label: "Allow", do: answer({ allow: true }) }, { label: "Not now", title: "It is not allowed: the session goes on without it", do: answer({ allow: false }) }] };
      const picks = (far ? [] : s.ask.choices ?? []).map((label) => ({ label, do: answer({ answers: { [s.ask.asked]: label } }) }));
      return { ...base, id: s.ask.id, question: s.ask.question, opts: picks.length ? picks : [{ label: "Answer…", do: base.go }], pick: picks.length > 0 };
    }
    if (s.card) return { ...base, id: s.card.id, question: s.card.question, pick: true, opts: (s.card.options ?? []).slice(0, 4).map((label) => ({ label, do: far ? far({ do: "card", text: label }) : () => vscode.postMessage({ type: "orbit:card", id: s.card.id, text: label }) })) };
    return { ...base, id: s.key, question: s.tail ?? "It waits for you.", opts: [{ label: "Open", do: base.go }] };
  }
  function needs() {
    const active = known.filter((s) => !s.archived).sort((a, b) => seatOf(a) - seatOf(b)); // the archive shown or not
    const list = [...active, ...assistants].filter((s) => stateOf(s) === "waiting" && s.kind !== "ask" && !(docked() ? deskChats.includes(s.key) : focused === s.key && !focusEl.hidden)).map(needOf);
    for (const a of asks) {
      if (a.kind === "operator") continue; // a session it drives asks: that session's own card carries it
      const h = a.help, quiet = a.kind === "fact";
      const tell = (text) => vscode.postMessage({ type: "orbit:card", id: a.id, text, oncall: a.kind === "oncall" });
      const extra = [];
      if (quiet) {
        if (h?.state === "idle" || h?.state === "failed") extra.push({ label: "Help me", do: () => vscode.postMessage({ type: "orbit:help", id: a.id }), stays: true });
        extra.push({ label: "Later", title: "Laid aside until tomorrow", do: () => { needPick = null; vscode.postMessage({ type: "orbit:later" }); } });
      }
      const rec = h?.state === "done" && h.verified ? h.recommend : null;
      const adv = h?.state === "running" ? "Reads the sources…" : h?.state === "failed" ? h.error ?? "Help me failed"
        : h?.state === "done" ? { b: `${h.verified ? "Recommends" : "Leans"} ${ADVICE[h.recommend] ?? h.recommend}`, t: [h.verified ? "verified" : "not verified", h.reason, h.recommend === "text" ? h.text : null].filter(Boolean).join(" · "), src: h.source } : null;
      list.push({ key: `ask:${a.id}`, id: a.id, title: a.title ?? ASK_TITLE[a.kind] ?? a.label ?? `${Who()} asks`, where: a.kind === "oncall" ? "On-call" : Who(), since: a.createdAt, tone: quiet ? "asks" : a.kind === "oncall" ? "red" : "", alarm: a.kind === "oncall", quiet, question: a.question, ctx: a.result, adv, bad: h?.state === "failed",
        pick: true, opts: [...(a.options ?? []).slice(0, 4).map((label) => ({ label, rec: rec === label.toLowerCase(), do: () => tell(label) })), ...extra], free: { hint: quiet ? "or what is right" : "or in your words", do: tell, value: h?.recommend === "text" ? h.text : "" } });
    }
    const offer = cockpit?.offer;
    if (offer) list.push({ key: `offer:${offer.id}`, id: offer.id, title: "An idea", where: Who(), until: offer.expiresAt, tone: "asks", question: offer.message, opts: [{ label: "Yes", do: () => vscode.postMessage({ type: "orbit:offer", accept: true }) }, { label: "No", do: () => vscode.postMessage({ type: "orbit:offer", accept: false }) }] });
    for (const g of redNow()) {
      list.push({ key: `ci:${g.repo}:${g.runId}`, id: g.runId, title: g.repo, where: g.branch, tone: "red", question: `${g.name || "A workflow"} is red.`, detail: g.cause || null, opts: [
        ...(g.url ? [{ label: "Open the run", do: () => vscode.postMessage({ type: "orbit:openLink", url: g.url }), stays: true }] : []),
        { label: "Seen", title: "Off the orbit until the next red one", do: () => vscode.postMessage({ type: "orbit:ack", repo: g.repo, runId: Number(g.runId) }) },
        ...(g.name ? [{ label: "Mute it", title: "This pipeline never comes up again, however many runs follow (Settings, GitHub hears it again)", do: () => vscode.postMessage({ type: "orbit:pipelineMute", repo: g.repo, workflow: g.name, muted: true }) }] : []),
      ] });
    }
    const first = (n) => (n.alarm ? 0 : 1);
    return list.sort((a, b) => first(a) - first(b) || (Date.parse(a.since) || Infinity) - (Date.parse(b.since) || Infinity));
  }
  let needList = [];
  const answered = new Map(); // what was answered here, until the next list has it answered: key → its question's id
  const sent = new Map(); // what was written for an answer, until it is through: its question's id → the words
  function drawNeed(open) {
    needList = inAreas() ? [] : needs().filter((n) => answered.get(n.key) !== n.id);
    if (open && !called) { needEl.hidden = true; needShown = null; return; } // beside a pane the question stands in the column
    const loud = needList.filter((n) => !n.quiet);
    if (needPick && !needList.some((n) => n.key === needPick)) needPick = null;
    if (!loud.some((n) => n.key === needFirst)) needFirst = loud[0]?.key ?? null; // it stays in front while it waits, whoever comes later —
    else if (loud[0]?.alarm && !loud.find((n) => n.key === needFirst).alarm && !needEl.contains(document.activeElement)) needFirst = loud[0].key; // but for an alarm of on-call's
    const n = needList.find((x) => x.key === (needPick ?? needFirst)) ?? null;
    drawCalm(loud.length === 0 && !n);
    needEl.hidden = !n;
    needShown = n?.key ?? null;
    if (needIs !== (n?.id ?? null)) { needIs = n?.id ?? null; needSince = performance.now(); }
    if (!n) { painted.delete(needEl); needEl.innerHTML = ""; return; }
    const len = n.question.length + (n.adv?.t?.length ?? 0) / 3;
    needEl.className = `o-need${n.tone ? ` ${n.tone}` : ""}${len > 330 ? " longer" : len > 130 ? " long" : ""}`;
    const go = n.pick ? n.opts.findIndex((o) => o.rec) : 0, rest = loud.filter((x) => x.key !== n.key), id = esc(n.key);
    const html = `<div class="nd-w"><i class="nd-l"></i><button type="button" data-nd-go title="${n.go ? "Open its chat" : ""}"${n.go ? "" : " disabled"}>${esc(n.title)}</button>${n.where && !n.title.startsWith(n.where) ? `<span>${esc(n.where)}</span>` : ""}${n.until ? `<i class="o-el" title="It is off the orbit then">until ${esc(hm(Date.parse(n.until)))}</i>` : n.since ? `<i class="o-el" data-since="${esc(n.since)}" data-kind="waits"></i>` : ""}</div>
      <h2>${esc(n.question)}</h2>${cmdHTML(n.id, n.detail, "")}${n.ctx ? `<div class="nd-c">${esc(n.ctx)}</div>` : ""}
      ${n.adv ? `<div class="nd-c${n.bad ? " bad" : ""}">${typeof n.adv === "string" ? esc(n.adv) : `<b>${esc(n.adv.b)}</b> · ${esc(n.adv.t)}${n.adv.src ? `<span class="src">${esc(n.adv.src)}</span>` : ""}`}</div>` : ""}
      <div class="nd-b">${n.opts.map((o, i) => `<button type="button" data-nd="${id}" data-opt="${i}"${i === go ? ' class="go"' : n.pick && !o.stays && !["Later", "Help me"].includes(o.label) ? ' class="also"' : ""}${o.title ? ` title="${esc(o.title)}"` : ""}>${esc(o.label)}</button>`).join("")}${n.hint ? "<em>or say “go ahead”</em>" : ""}</div>
      ${n.free ? `<input class="nd-f" type="text" data-draft="${esc(n.id)}" data-nd-free="${id}" placeholder="${n.free.hint}, Enter sends it" value="${esc(drafts[n.id] ?? n.free.value ?? "")}" autocomplete="off">` : ""}
      ${rest.length ? `<div class="nd-n">${rest.slice(0, 3).map((x) => `<button type="button" data-nd-pick="${esc(x.key)}">${esc(x.title)}</button>`).join("")}${rest.length > 3 ? `<button type="button" data-nd-pick="${esc(rest[3].key)}">${rest.length - 3} more</button>` : ""}</div>` : ""}`;
    const act = document.activeElement, keep = needEl.contains(act) && act.dataset.draft ? act.selectionStart : null;
    if (setHTML(needEl, html)) { if (keep !== null) { const i = needEl.querySelector("[data-draft]"); i?.focus(); i?.setSelectionRange(keep, keep); } times(); }
  }
  // A click on an answer, in the card or under a light of the column; true when it was one.
  function needClick(e) {
    const b = e.target.closest("button");
    if (!b || b.disabled) return false;
    if (b.dataset.ndPick) { needPick = b.dataset.ndPick; scene(); return true; }
    if (b.hasAttribute("data-nd-go")) { needList.find((n) => n.key === needShown)?.go?.(); return true; }
    const n = b.dataset.nd !== undefined ? needList.find((x) => x.key === b.dataset.nd) : null, o = n?.opts[Number(b.dataset.opt)];
    if (!o) return false;
    if (needEl.contains(b) && performance.now() - needSince < 600) return true; // a double click answers one question, not the next that stands there already
    o.do();
    if (!o.stays) settle(n);
    return true;
  }
  // Answered: the card goes at once, the next comes forward; what the server refused comes back with what was written
  // (orbit:refused), what it says nothing about after 8 s.
  function settle(n) {
    answered.set(n.key, n.id);
    setTimeout(() => { sent.delete(n.id); if (answered.get(n.key) === n.id) { answered.delete(n.key); if (visible) relayout(); } }, 8000);
    delete drafts[n.id];
    if (needPick === n.key) needPick = null;
    drawCards();
    relayout();
  }
  function refused(id) {
    for (const [k, v] of answered) if (v === id) answered.delete(k);
    if (sent.has(id)) drafts[id] = sent.get(id);
    sent.delete(id);
    for (const { card } of slots.values()) painted.delete(card); // its buttons are free again
    drawCards();
    relayout();
  }
  needEl.addEventListener("click", needClick);
  orbit.addEventListener("click", (e) => { if (!listed() && needClick(e)) { e.stopPropagation(); e.preventDefault(); } }, true);
  needEl.addEventListener("input", (e) => { const i = e.target.closest("[data-draft]"); if (i) drafts[i.dataset.draft] = i.value; });
  needEl.addEventListener("keydown", (e) => {
    const i = e.target.closest?.("[data-nd-free]");
    if (!i || e.key !== "Enter" || !said(i.value)) return;
    e.preventDefault();
    const n = needList.find((x) => x.key === i.dataset.ndFree);
    if (n) { sent.set(n.id, said(i.value)); n.free.do(said(i.value)); settle(n); }
  });
  // Who needs the owner and shows nowhere just now — beside a pane without a column, on a narrow page, under a chat: a word
  // in the line at the top counts them; a click brings the card over what is open.
  let called = false;
  function drawUnseen() {
    const b = $("oNeedWay"), over = under() || listed() || (desktopOn() && windowsOpen() > 0);
    const held = over && reserve && !device ? reserveLabel(reserve) : "";
    if ($("oHeldWay").textContent !== held) { $("oHeldWay").textContent = held; $("oHeldWay").title = reserve ? reserveTitle(reserve) : ""; }
    $("oHeldWay").hidden = !held;
    const seen = (n) => { const o = (slots.get(n.key) ?? slots.get(`ask:${n.key}`))?.slot; /* an offer's card has a name of its own */ return !!o && !o.hidden && o.isConnected && !under(); };
    const gone = device || !over ? [] : needs().filter((n) => !n.quiet && answered.get(n.key) !== n.id && !seen(n));
    if (called && !gone.length) called = false;
    b.hidden = !gone.length;
    b.textContent = gone.some((n) => n.alarm) ? "On-call needs you" : `${gone.length} ${gone.length === 1 ? "needs" : "need"} you`;
    b.title = gone.map((n) => `${n.title}: ${n.question}`).join("\n");
    stage.classList.toggle("called", called);
    if (!called) { if (over) needEl.hidden = true; return; }
    if (!gone.some((n) => n.key === needPick)) needPick = gone[0].key;
    drawNeed(true);
    setVar("--nw", `${Math.min(540, stage.clientWidth - 32)}px`);
    wholeSeen(needEl);
    setVar("--called", `${Math.round(clamp((stage.clientHeight - needEl.offsetHeight) * 0.3, 20, 160))}px`);
  }
  const uncall = () => { called = false; needPick = null; relayout(); };
  $("oNeedWay").addEventListener("click", () => { called = !called; if (called) relayout(); else uncall(); });
  stage.addEventListener("pointerdown", (e) => { if (called && !needEl.contains(e.target)) { e.preventDefault(); e.stopPropagation(); uncall(); } }, true);
  // Nothing needs the owner: said, and how many are at work; a question that can wait is a word in it.
  const COUNT = ["None", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
  function drawCalm(shown) {
    if (!shown) return;
    const works = ordered().filter((s) => stateOf(s) === "working").length, quiet = needList.filter((n) => n.quiet);
    const line = works ? `${COUNT[works] ?? works} ${works === 1 ? "session is working. I'll call you when it needs you." : "sessions are working. I'll call you when one needs you."}` : sessions.length ? "No session is working." : sessionsIn ? NO_SESSIONS : "";
    setHTML($("oCalm"), sessionsIn || works ? `<h2>Nothing needs you.</h2><p>${esc(line)}${quiet.length ? ` <button type="button" data-calm="${esc(quiet[0].key)}">${quiet.length === 1 ? "One question" : `${COUNT[quiet.length] ?? quiet.length} questions`} for a quiet minute.</button>` : ""}</p>` : "");
  }
  $("oCalm").addEventListener("click", (e) => { const k = e.target.closest("[data-calm]")?.dataset.calm; if (k) { needPick = k; scene(); } });
  // ── zooming in and out ──
  const metaOf = (s) => ({ key: s.key, provider: s.provider, sessionId: s.sessionId, cwd: s.cwd, title: s.title, status: s.status, ...(s.voice && { voice: s.voice, voiceAt: s.voiceAt }) });
  // A card: Kepler's session zooms in, the panel's opens its sheet; a dormant one (a Kepler restart ended it) is woken
  // on its transcript as it ran, and its chat opens from its card once it runs (orbit:focus).
  let waking = null;
  function open(s, from) {
    if (s.archived) setArchived(s, false); // opened, it is active again
    if (many.away(s)) { many.send(s, { do: "open", key: s.ownKey }); return; } // its Kepler's page comes to the front
    if (s.kind === "panel") { openSheet(s); return; }
    if (s.kind === "ask") { openKeplerSheet(); return; } // with its context, Help me, Later, his own words
    if (s.kind === "dormant") {
      if (waking) return;
      waking = from ?? slots.get(s.key)?.card ?? null;
      waking?.classList.add("waking");
      waking?.querySelector(".pill")?.replaceChildren("Waking…");
      vscode.postMessage({ type: "orbit:wake", sessionId: s.sessionId });
      return;
    }
    zoomIn(metaOf(s), from);
  }
  function zoomIn(meta, from, hint) {
    everything.close(); // opened by word or by a sign in the bar it would stand under it
    called = false; // and under the card that led there
    stage.classList.remove("called");
    // The desk: a window of its own (hint: the pane the host names).
    if (docked()) { deskZoom(meta, hint); return; }
    if (device) queueMicrotask(reportChrome); // the app's bar: where the page is now, a detail or not
    const switching = !focusEl.hidden;
    if (focused !== meta.key) leaveStation();
    focused = meta.key;
    save();
    closeSheet();
    for (const k of STATIONS) focusEl.classList.toggle(k, meta.station === k);
    focusEl.classList.toggle("pstation", pluginStations.has(meta.station));
    for (const w of focusEl.querySelectorAll(":scope > .dw-win")) w.classList.toggle("on", w.dataset.dw === meta.station);
    if (!meta.station) focusChat(meta, 0); // a station's pane binds no session
    const shownEl = () => focusEl.querySelector(meta.station ? ".dw-win.on" : ".chat");
    if (switching) {
      drawAside();
      if (!reduce) shownEl()?.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" });
      if (!device) setTimeout(() => window.keplerChat?.focus(), 50); // on touch the keyboard comes with a tap in the field
      return;
    }
    focusEl.hidden = false;
    stage.classList.add("zoomed");
    drawAside();
    drawUnseen(); // who asks is under the chat now
    // Touch: the next screen slides in (a short push, transform and opacity only).
    if (!reduce) focusEl.animate(device ? [{ opacity: 0, transform: "translateX(28px)" }, { opacity: 1, transform: "none" }] : [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    if (!device) setTimeout(() => window.keplerChat?.focus(), 50);
  }
  // A chat pane pointed at a session: drawn at once from the page's cache where its chat has it (media/session.js
  // restore), and the host told what it has — only the rest comes; without, as before (the host's init).
  // restore: the page's load brings back the chat it showed before Kepler's list came (restoreAtLoad).
  let restoreFocus = false;
  function focusChat(meta, pane) {
    const kept = window.keplerChats?.[pane]?.restore?.(meta);
    const m = kept ? metaOf({ ...kept.meta, ...meta }) : meta;
    vscode.postMessage({ type: "orbit:focus", meta: m, ...(pane ? { pane } : {}), ...(kept && { have: kept.have }), ...(restoreFocus && { restore: true }) });
  }
  // A page's load (on the phone the chat came three relay round trips after the page — the sessions'
  // list first, then the focus, then its snapshot): the session it showed is zoomed into at once, from the page's cache
  // (its chat's, else its row in the cached list), and its orbit:focus goes with the page's first messages — the host
  // binds it by its key or its session id and answers orbit:unfocus when Kepler has it no more. Not on the desk (it
  // restores its own chats once the sessions are in), nor for a station (it opens once its data is there).
  function restoreAtLoad() {
    if (!cache || restored || !focused || isStation(focused) || docked()) return;
    const s = byKey(focused);
    const meta = cache.get(`chat.${focused}`)?.meta ?? (s?.kind === "kepler" ? s : null);
    if (!meta) return;
    restored = true;
    restoreFocus = true;
    try { zoomIn(metaOf({ ...meta, key: focused })); } finally { restoreFocus = false; }
  }
  // Once media/session.js has mounted the chats: the chat back, then — drawn from the cache — the page has its first
  // real screen: the app may swap it in (media/host-client.js keplerPainted, once a load).
  document.addEventListener("DOMContentLoaded", () => {
    restoreAtLoad();
    deskRestore(); // the desk's, where Kepler was faster than the page's last scripts
    if (stale) window.keplerPainted?.("cache");
  });
  // Each pane's ×: on the desk its window closes, its stream ends; on a narrow page back to the list.
  function undockButton(p) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "o-undock";
    b.title = "Close (Esc)";
    b.setAttribute("aria-label", "Close this chat");
    b.textContent = "×";
    b.addEventListener("click", () => { if (docked()) deskChatClose(Number(p.dataset.pane)); else zoomOut(); });
    p.querySelector("header .h-side")?.append(maxButton(`chat-${p.dataset.pane}`), b);
  }
  focusEl.querySelectorAll(".o-pane").forEach(undockButton);
  // A station left: the extension's quick polls for it end (the open Teams chat's, the board's), the team's stream too.
  const LEFT = { teams: "orbit:teamsClose", backlog: "orbit:backlogClose", oncall: "orbit:oncallClose", knowledge: "orbit:knowledgeClose", settings: "orbit:settingsClose", marketplace: "orbit:marketClose" };
  function leaveStation(k = focused) {
    if (LEFT[k]) vscode.postMessage({ type: LEFT[k] });
    pluginStations.get(k)?.inst?.close?.();
  }
  // Whether a station shows: its window on the desk, else the zoom.
  const stationOpen = (k) => (docked() ? deskOpen.has(k) : focused === k && !focusEl.hidden);
  // The chat pane an element is in; outside them (the page) the first's — as media/session.js counts it.
  const paneOf = (el) => Number(el?.closest?.(".o-pane")?.dataset.pane ?? 0);
  function zoomOut() {
    if (focusEl.hidden) return;
    stage.classList.remove("zoomed");
    drawCards(); // what changed under the chat, drawn once
    const card = focused && slots.get(focused)?.card;
    leaveStation();
    focused = null;
    save();
    focusEl.hidden = true;
    relayout();
    drawAside();
    if (device) { $("oTeams").classList.remove("chat-open"); reportChrome(); return; }
    card?.focus({ preventScroll: true });
  }
  // The tablet's master beside a chat: every session by what it does, the open one marked — a tap opens
  // one as its card does; Orbit back to the orbit, + a new session.
  function drawRail() { if (device === "tablet" && !focusEl.hidden) setHTML(rail, tabletList()); }
  function tabletList() {
    const now = Date.now(), order = ordered();
    const when = (s) => { const st = stateOf(s), t = Date.parse(s.since ?? s.lastAt); return !t ? "" : st === "working" ? dur(now - t).replace(/ \d+s$/, "") : ago(now - t).replace(" ago", "").replace(" min", "m").replace(" h", "h").replace(" d", "d"); };
    const row = (s) => `<button type="button" class="t-row ${stateOf(s)}${s.key === focused ? " on" : ""}" data-key="${esc(s.key)}" style="--c: ${tintOf(s)}"><i></i>`
      + `<span class="t-rt"><b>${esc(titleOf(s))}</b><small>${esc(stateOf(s) === "working" && s.tail ? s.tail : [placeOf(s), s.kind === "panel" ? "in the panel" : null].filter(Boolean).join(" · "))}</small></span><span class="t-ra">${esc(when(s))}</span></button>`;
    return '<div class="t-lhead"><button type="button" class="t-orbit" data-home>Orbit</button><b>Sessions</b>' + assistants.map((s) => assistantButton(s, "t-own")).join("") + '<button type="button" class="t-add" data-new aria-label="New session">+</button></div>'
      + ["Needs you", "Working", "Idle", "Asleep", "Archived"].map((name, g) => { const xs = order.filter((s) => groupOf(s) === g); return xs.length ? `<div class="t-lgh">${name}</div>${xs.map(row).join("")}` : ""; }).join("");
  }
  rail.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-new")) { $("oNew").click(); return; }
    if (b.hasAttribute("data-home")) { zoomOut(); return; }
    if (b.dataset.assistant) { if (b.dataset.assistant !== focused) openAssistant(b.dataset.assistant); return; }
    const s = byKey(b.dataset.key);
    if (s && s.key !== focused) open(s, null);
  });

  // ── a session another Claude client (VS Code's Claude panel, a terminal) has open: back to it there, or take it over ──
  function openSheet(s) {
    sheetKey = s.key;
    sheetKind = "panel";
    sheet.setAttribute("aria-label", "A session in another Claude client");
    sheet.innerHTML = `<h2>${esc(titleOf(s))}</h2>
      <p>${esc([s.repo, LABEL[stateOf(s)]].filter(Boolean).join(" · "))}${s.tail ? `<br>${esc(s.tail)}` : ""}</p>
      <p>Another Claude client drives this session. ${esc(Who())} can take it over once that client has let it go: two drivers would interleave its transcript.</p>
      <div class="o-acts"><button type="button" class="go" data-sheet="panel">Open in the Claude panel</button><button type="button" data-sheet="takeover">Take over here</button><button type="button" data-sheet="close">Close</button></div>`;
    sheet.hidden = false;
    sheet.querySelector(".go").focus();
  }
  function closeSheet() { if (sheetKind === "box") many.closed(); sheet.hidden = true; sheetKey = null; sheetKind = null; if (device) reportChrome(); }

  // × on a card: Kepler's session ends (the extension asks first while it works or waits), a dormant one is forgotten,
  // one of the panel's Kepler hides on every device until it moves on — each leaves with Kepler's next list.
  function remove(s) {
    if (s.owner) return;
    if (many.away(s)) { many.send(s, { do: "remove", key: s.ownKey }); return; }
    if (s.kind === "kepler") { vscode.postMessage({ type: "orbit:end", key: s.key, busy: s.status === "working" || s.status === "waiting" }); return; }
    if (s.kind === "dormant") { slots.get(s.key)?.card.classList.add("leaving"); vscode.postMessage({ type: "orbit:forget", sessionId: s.sessionId }); return; }
    if (s.askKind === "fact") { slots.get(s.key)?.card.classList.add("leaving"); vscode.postMessage({ type: "orbit:later" }); return; }
    slots.get(s.key)?.card.classList.add("leaving");
    vscode.postMessage({ type: "orbit:hide", hidden: { [s.key]: Date.parse(s.lastAt) || Date.now() } });
  }
  function setArchived(s, on) {
    if (many.away(s)) { many.send(s, { do: "archive", key: s.ownKey, on }); return; }
    vscode.postMessage({ type: "orbit:archive", sessionId: s.sessionId, on });
  }
  const archivedN = () => known.filter((s) => s.archived).length;
  function showArchive(on) {
    archiveOn = on;
    archiveFind = "";
    if (touchFind) touchFind.value = "";
    save();
    show();
  }
  const labelled = (s) => (labels[idOf(s)] ? { ...s, repo: labels[idOf(s)] } : s);
  function show() {
    // A waiting Teams chat is no card (the owner, 2026-12-01: "not every message should pop up in the orbit"): the Teams
    // station's badge counts them, its head names them. On touch what Kepler asks is in the owner's chips.
    whole = listed() && !device ? [...all, ...askCards()] : [...all]; // on the orbit the card in the middle asks (needs)
    const merged = many.merge(whole.map(labelled));
    assistants = merged.filter((s) => s.owner);
    known = merged.filter((s) => !s.owner);
    drawAsker();
    const find = archiveFind.trim().toLowerCase();
    sessions = known.filter((s) => !s.archived || (archiveOn && (!find || `${titleOf(s)} ${s.repo ?? ""}`.toLowerCase().includes(find))));
    if (seatAll(sessions)) save();
    drawCards();
    relayout();
    drawAside(); // who waits changed with the list (a Teams chat opened)
    starMoment();
  }
  sheet.addEventListener("focusout", (e) => { if (sheetKind === "box") many.rename(e); }); // changed or not: the field goes
  sheet.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-kname]")) e.target.blur(); });
  // A Kepler's sheet goes as a phone's sheets do: pulled down by its head, or by a tap beside it.
  let pull = null;
  sheet.addEventListener("pointerdown", (e) => { if (e.target.closest(".t-bh") && !e.target.closest("input")) pull = { id: e.pointerId, y: e.clientY, at: e.timeStamp, dy: 0 }; });
  sheet.addEventListener("pointermove", (e) => {
    if (pull?.id !== e.pointerId) return;
    pull.dy = Math.max(0, e.clientY - pull.y);
    if (pull.dy > 6) { if (!pull.on) { pull.on = true; sheet.setPointerCapture(e.pointerId); } sheet.style.transition = "none"; sheet.style.transform = `translateY(${pull.dy}px)`; }
  });
  const letGo = (e) => {
    if (pull?.id !== e.pointerId) return;
    const { on, dy, at } = pull;
    pull = null;
    if (!on) return;
    sheet.style.transition = "";
    if (e.type === "pointerup" && (dy > 110 || dy / Math.max(1, e.timeStamp - at) > 0.6)) { sheet.style.transform = "translateY(105%)"; setTimeout(() => { closeSheet(); sheet.style.transform = ""; }, 170); } else sheet.style.transform = "";
  };
  sheet.addEventListener("pointerup", letGo);
  sheet.addEventListener("pointercancel", letGo);
  document.addEventListener("click", (e) => { if (device && sheetKind === "box" && !sheet.hidden && !sheet.contains(e.target) && e.target.isConnected) { e.preventDefault(); e.stopPropagation(); closeSheet(); } }, true);
  sheet.addEventListener("click", (e) => {
    if (sheetKind === "kepler" && asideClick(e)) return;
    if (sheetKind === "box") {
      const his = e.target.closest("[data-assistant]");
      if (his) { closeSheet(); openAssistant(his.dataset.assistant); return; }
      const own = many.click(e);
      if (own?.do === "typing") { const f = sheet.querySelector("[data-kname]"); f.focus(); f.select(); return; }
      if (own) act(own);
    }
    const does = e.target.closest("[data-sheet]")?.dataset.sheet, s = byKey(sheetKey);
    if (!does) return;
    if (does === "panel" && s) vscode.postMessage({ type: "orbit:panel", sessionId: s.sessionId });
    if (does === "takeover" && s) vscode.postMessage({ type: "orbit:takeover", sessionId: s.sessionId, cwd: s.cwd });
    closeSheet();
  });

  // ── the line at the top, Kepler, the keys ──
  const nextWaiting = () => [...ordered(), ...assistants].find((s) => stateOf(s) === "waiting");
  function drawAsker() {
    const s = device ? null : assistants[0];
    setHTML($("oAkOwn"), s ? assistantButton(s) : "");
    $("oAsk").classList.toggle("owns", !!s);
  }
  $("oAkOwn").addEventListener("click", (e) => { const b = e.target.closest("[data-assistant]"); if (b) openAssistant(b.dataset.assistant); });
  // The next one that needs the owner: a session, else what Kepler needs of the owner (an on-call alert, a report).
  const openNext = () => { const s = nextWaiting(); if (s) open(s, slots.get(s.key)?.card); else openKeplerSheet(); };
  $("oCore").addEventListener("click", () => { if (device) openNext(); else openKeplerSheet(); });
  $("oNew").addEventListener("click", () => { if (many.several()) many.openNew(); else vscode.postMessage({ type: "orbit:new" }); });
  // The screensaver (assistant/screensaver.js): every screen black, the turning Earth on the one this orbit is on — its
  // window's middle, in screen coordinates, says which.
  const startSaver = () => vscode.postMessage({ type: "orbit:screensaver", x: Math.round(window.screenX + window.outerWidth / 2), y: Math.round(window.screenY + window.outerHeight / 2) });
  // The places the line names, with how much waits there.
  function drawWays() {
    const way = (el, on, n, open) => { el.hidden = !!device || !on; if (el.lastElementChild) el.lastElementChild.textContent = n || ""; el.classList.toggle("on", open); };
    way($("oTeamsWay"), teamsChats.length > 0, teamsNeed(), stationOpen("teams"));
    way($("oBlWay"), blOn, blMark, stationOpen("backlog"));
    drawMailChip();
    drawBar();
  }
  $("oTeamsWay").addEventListener("click", () => zoomTeams());
  $("oBlWay").addEventListener("click", () => zoomBacklog());

  // ── Everything (media/everything.js): every place there is, in four groups; a plugin's stations say which is theirs. ──
  // The Marketplace: its horizon has every plugin there is, those not switched on yet lit, each a way to its page.
  function marketSky() {
    const able = pluginList.filter((p) => p.state !== "unsupported"), off = able.filter((p) => !p.enabled).length;
    return { line: off ? `${off} more to switch on` : `All ${able.length} are on`, items: able.map((p) => ({ id: p.id, name: p.name, icon: p.icon, lit: !p.enabled })), open(id) { zoomMarket(); marketStation.show(id); } };
  }
  function places() {
    const p = (group, title, go, { note = "", hot = false, words = "", does = false, bar = false, sky = null, on: there = true } = {}) => (there ? [{ group, title, go, note, hot, words, does, bar, sky }] : []); // does: it does something, no view opens; bar: it has its sign there, so it is only found, not listed; sky: it stands under the lists as a horizon of its own
    const wait = teamsNeed(), mail = cockpit?.mail?.length ?? 0, oc = oncallO?.status ? ocState(oncallO) : null, ask = questions?.forOwner ?? 0;
    const station = (group) => [...pluginStations].filter(([k, st]) => st.group === group && k !== MAIL_STATION).flatMap(([k, st]) => {
      const n = st.note?.() ?? null;
      return p(group, st.title, () => zoomPluginStation(k), { note: typeof n === "string" ? n : n?.text ?? "", hot: !!n?.hot, words: st.plugin });
    });
    const playing = music?.state?.isPlaying ? "plays" : "";
    return [
      ...p("people", Who(), () => openKeplerSheet(), { note: "what it asks itself", words: "assistant kepler" }),
      ...p("people", "Teams", () => zoomTeams(), { on: teamsChats.length > 0, note: wait ? `${wait} ${wait === 1 ? "waits" : "wait"}` : "", hot: wait > 0, words: "chat messages" }),
      ...p("people", "Mail", () => zoomPluginStation(MAIL_STATION), { on: pluginStations.has(MAIL_STATION), note: mail ? `${mail} for you` : "", hot: mail > 0, words: "outlook inbox" }),
      ...station("people"),
      ...p("work", "Backlog", () => zoomBacklog(), { on: blOn, note: blMark, words: "stories board tickets" }),
      ...p("work", "Repositories", () => zoomGit(), { on: !device, words: "git branches sync commit" }),
      ...p("work", "On-call", () => zoomOncall(), { on: !!oc, note: oc?.cls === "ok" ? "all quiet" : oc?.short ?? "", hot: oc?.cls === "alert", words: "watchdog alerts" }),
      ...station("work"),
      ...p("know", "Knowledge", () => zoomKnowledge(), { on: !!questions, note: ask ? `${ask} for you` : "", hot: ask > 0, words: "facts atlas questions" }),
      ...p("know", "Research", () => zoomResearch(), { words: "look up search sources" }),
      ...p("know", "News", () => zoomNews(), { on: newsOn(), note: newsSum?.pending ? "being written" : newsSum?.edition ? "" : "", words: "morning edition paper" }),
      ...station("know"),
      ...p("around", "Music", () => zoomMedia(), { on: mediaOn(), note: playing, words: "spotify playlists podcasts media" }),
      ...p("around", "Kepler One", () => oneGo(), { bar: true, on: !device && !inVsCode && !!oneNow, words: "tv television big screen" }),
      ...p("around", "Holodeck", () => zoomHolodeck(), { on: !device && on("holodeck"), words: "3d hologram" }),
      ...station("around"),
      ...p("around", "Marketplace", () => zoomMarket(), { on: !device, note: marketNeeds ? `${marketNeeds} to set up` : "", hot: marketNeeds > 0, words: "plugins", sky: marketSky() }),
      ...p("around", "Settings", () => zoomSettings(), { bar: window.innerWidth > 520, words: "options setup connections voice" }),
      ...p("around", "Hidden sessions", () => vscode.postMessage({ type: "orbit:unhide" }), { does: true, on: hiddenN > 0, note: `show ${hiddenN} again` }),
      ...p("around", archiveOn ? "Without the archive" : "With the archive", () => showArchive(!archiveOn), { does: true, bar: window.innerWidth > 520, on: archivedN() > 0, words: "archive archived sessions" }),
      ...p("around", "Screensaver", startSaver, { does: true, on: !device && on("screensaver"), words: "lock black earth" }),
      ...p("around", "Load again", () => vscode.postMessage({ type: "orbit:reload" }), { does: true, words: "reload refresh" }),
    ];
  }
  function sessionRows() {
    const now = Date.now(), at = (s) => Date.parse(s.lastAt ?? s.since) || 0;
    return known.filter((s) => s.kind !== "ask").sort((a, b) => Number(!!a.archived) - Number(!!b.archived) || ringOf(a) - ringOf(b) || at(b) - at(a)).map((s) => {
      const st = stateOf(s);
      return { title: titleOf(s), note: [placeOf(s), st === "working" ? s.doing || "at work" : st === "waiting" ? "needs you" : s.archived ? "in the archive" : ""].filter(Boolean).join(", "),
        tone: st === "waiting" ? "am" : st === "working" ? "" : "dim", when: at(s) && st !== "working" ? `${mins(now - at(s)).replace(/ h \d+ min$/, " h")} ago` : "", words: `session ${s.repo ?? ""} ${s.tail ?? ""}`, go: () => open(s, slots.get(s.key)?.card) };
    });
  }
  const everything = window.KeplerEverything({
    el: $("oAll"), places, sessions: sessionRows, name: () => Who(), ask: (t) => { if (under()) zoomOut(); pluginAsk(t); }, lookUp: (t) => research(t), talk: () => $("oAkMic").click(),
    changed(shown) { if (shown && called) uncall(); $("oCore").style.opacity = ""; drawBar(); for (const el of [orbit, needEl, $("oWidgets"), focusEl, $("oAsk"), $("oCore"), $("oCalm")]) el.inert = shown; if (shown) arrange(false); relayout(); },
  });
  $("oAll").addEventListener("scroll", () => { $("oCore").style.opacity = everything.shown ? String(Math.max(0, 1 - $("oAll").scrollTop / 60)) : ""; }, { passive: true }); // it stands over the page, which goes up under it
  $("oAllWay").addEventListener("click", () => { if (everything.shown) everything.close(); else everything.open(); });
  $("oSearch").addEventListener("click", () => everything.open(true));
  $("oMakeWay").addEventListener("click", () => arrange(true));
  // What the bar offers at its right, for what is open now; the widgets are arranged where the page has them.
  function drawBar() {
    const all = everything.shown, at = widgets.arranging;
    $("oAllWay").textContent = all ? "Close" : "Everything";
    $("oAllWay").hidden = at;
    $("oSearch").hidden = $("oNew").hidden = all || at;
    $("oMakeWay").hidden = all || at || !docked();
    $("oDone").hidden = $("oStartOver").hidden = !at;
    $("oOneSign").hidden = all || at || !!device || inVsCode || !oneNow;
    const n = archivedN(), arc = $("oArcSign"), set = $("oSetSign");
    arc.hidden = all || at || !!device || !n;
    arc.setAttribute("aria-pressed", String(archiveOn));
    arc.title = archiveOn ? "The archived sessions show, too: put them away again" : `Show the ${n === 1 ? "archived session" : `${n} archived sessions`}, too`;
    arc.setAttribute("aria-label", arc.title);
    setHTML(arc, `${ARCHIVE}<i>${n}</i>`);
    set.hidden = all || at || !!device;
    set.classList.toggle("on", stationOpen("settings"));
    set.classList.toggle("new", !!cockpit?.newVersion && versionSeen !== cockpit.newVersion);
    set.title = cockpit?.newVersion ? `Settings. Kepler ${cockpit.newVersion} is out: more under System` : "Settings";
    set.setAttribute("aria-label", set.title);
    setHTML(set, GEAR);
  }
  $("oArcSign").addEventListener("click", () => showArchive(!archiveOn));
  $("oSetSign").addEventListener("click", () => {
    zoomSettings();
    if (!cockpit?.newVersion || versionSeen === cockpit.newVersion) return;
    versionSeen = cockpit.newVersion; // led there once; from then on the light stands beside System in the settings
    save();
    settingsStation.showGroup("system");
    drawBar();
  });
  // A Kepler set up before it looked for new versions says so once; only then does it begin (core/updates.js).
  const looksForNew = (check) => vscode.postMessage({ type: "orbit:settingsSave", changes: { "updates.check": check } });
  function tellOnce() {
    if (onceDone || device || !$("oStar").hidden || !cockpit?.tellUpdates || document.visibilityState !== "visible") return;
    onceDone = true;
    $("oOnce").hidden = false;
    looksForNew(true);
  }
  document.addEventListener("visibilitychange", tellOnce);
  $("oOnceYes").addEventListener("click", () => { $("oOnce").hidden = true; });
  $("oOnceNo").addEventListener("click", () => { looksForNew(false); $("oOnce").hidden = true; });
  // Two days after the setup, once: whether the owner gives Kepler a star on GitHub (core/star.js). Not in the middle of
  // something: a session that worked for a minute or longer has ended well in the last ten, none waits, no chat lies over the
  // orbit, and nobody is writing. The server's word takes a while; the card waits with it for the next such moment.
  const worked = new Map(); // the sessions at work → since when
  let finishedAt = 0, star = null; // null, "asked", then { ticket, login, at }, at last "over"
  function starMoment() {
    for (const s of sessions) {
      const state = stateOf(s), since = worked.get(s.key);
      if (state === "working") { if (!since) worked.set(s.key, Date.now()); continue; }
      if (since && state === "idle" && !s.error && Date.now() - since >= 60_000) finishedAt = Date.now();
      if (state !== "waiting") worked.delete(s.key);
    }
    if (star?.at && Date.now() - star.at > 480_000) star = null; // its ticket runs out
    if (star === "asked" || star === "over" || device || (!star && !cockpit?.askStar) || Date.now() - finishedAt > 600_000) return;
    if (document.visibilityState !== "visible" || onceDone || under() || needs().some((n) => !n.quiet) || sessions.some((s) => stateOf(s) === "waiting" || stateOf(s) === "asks")) return;
    if (document.activeElement?.closest?.("input, textarea, [contenteditable]")) return;
    if (!star) { star = "asked"; vscode.postMessage({ type: "orbit:starAsk" }); return; }
    const { ticket, login } = star;
    starCard({ give: login, open: !login });
    $("oStar").dataset.ticket = ticket;
    star = "over";
    vscode.postMessage({ type: "orbit:starShown", ticket });
  }
  // give: the login one click gives the star as; open: the link to the page.
  function starCard({ title = null, says = null, give = null, open = false }) {
    if (title) $("oStarTitle").textContent = title;
    if (says) $("oStarSays").textContent = says;
    $("oStarGive").hidden = $("oStarAs").hidden = !give;
    if (give) $("oStarAs").textContent = `As ${give}, who is signed in to GitHub's program gh on this computer.`;
    $("oStarOpen").hidden = !open;
    $("oStarNo").hidden = !give && !open;
    $("oStar").hidden = false;
  }
  const starAnswer = (give) => vscode.postMessage({ type: "orbit:starAnswer", ticket: $("oStar").dataset.ticket, give });
  $("oStarGive").addEventListener("click", () => { $("oStarGive").disabled = true; starAnswer(true); });
  for (const id of ["oStarOpen", "oStarNo"]) $(id).addEventListener("click", () => { $("oStar").hidden = true; starAnswer(false); });
  // The greeting when it ends, at the stage's top for a minute (a click closes it).
  let greetTimer = null;
  function greet(text) {
    const el = $("oGreet");
    el.textContent = text;
    el.dataset.who = Who();
    el.classList.remove("fading");
    el.hidden = false;
    clearTimeout(greetTimer);
    greetTimer = setTimeout(() => { el.classList.add("fading"); greetTimer = setTimeout(() => { el.hidden = true; }, 700); }, 60_000);
  }
  $("oGreet").addEventListener("click", () => { clearTimeout(greetTimer); $("oGreet").hidden = true; });
  // Esc: the sheet, then — when the chat does not take it (its panel, a dictation, a turn to stop) — back to the orbit.
  const closedPicture = () => { const c = Object.values(window.keplerChats ?? {}).find((x) => x.pictureOpen()); c?.closePicture(); return !!c; }; // a chat's large picture first
  const endedWalk = () => { const c = Object.values(window.keplerChats ?? {}).find((x) => x.walking()); c?.endWalk(); return !!c; }; // a walk through a change, too
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k" && !device && !inVsCode) { // VS Code begins shortcuts of its own with it
       e.preventDefault(); if (everything.shown) everything.close(); else everything.open(true); return; }
    if (e.key === "Escape") {
      if (menu) { e.preventDefault(); closeMenu(); return; }
      if (everything.shown) { e.preventDefault(); e.stopImmediatePropagation(); everything.close(); return; }
      if (widgets.arranging) { e.preventDefault(); arrange(false); return; }
      if (!onePop.hidden) { e.preventDefault(); e.stopImmediatePropagation(); oneShut(); return; }
      if (called) { e.preventDefault(); e.stopImmediatePropagation(); uncall(); return; }
      if (closedPicture() || endedWalk()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (sess) { e.preventDefault(); e.stopImmediatePropagation(); closeSession(); return; } // the Teams session popover, and only it
      if (!sheet.hidden) { e.preventDefault(); closeSheet(); return; }
      if (docked()) { deskEscape(e); return; }
      if (focused === "teams" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); zoomOut(); return; }
      // The Backlog: its epic form or sheet first, then back to the orbit — never on to the chat hidden under it (an Esc
      // there stops its turn).
      if (focused === "backlog" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!backlog.escape()) zoomOut(); return; }
      if (focused === "holodeck" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!holoStation.escape()) zoomOut(); return; }
      if (focused === "git" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!gitStation.escape()) zoomOut(); return; }
      if (focused === "marketplace" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!marketStation.escape()) zoomOut(); return; }
      if (focused === "media" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!mediaStation.escape()) zoomOut(); return; }
      if ((focused === "oncall" || focused === "knowledge" || focused === "research" || focused === "news" || focused === "settings") && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); zoomOut(); return; }
      if (pluginStations.has(focused) && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!pluginStations.get(focused).inst?.escape?.()) zoomOut(); return; }
      const pane = paneOf(document.activeElement);
      if (!focusEl.hidden && !window.keplerChats?.[pane]?.takesEscape()) { e.preventDefault(); zoomOut(); }
      return;
    }
    if ((!focusEl.hidden && !docked()) || e.target.closest?.("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[1-9]$/.test(e.key)) { const s = ordered()[Number(e.key) - 1]; if (s) open(s, slots.get(s.key)?.card); }
  });

  // A sessions' list (orbit:sessions, or the cache's): the sessions, how many he hid, Kepler's asks, the gauges.
  function takeSessions(d) {
    all = d.sessions;
    hiddenN = d.hidden ?? 0;
    asks = d.asks ?? [];
    quotas = d.quotas ?? {};
    reserve = d.reserve ?? null;
  }
  // The list in the page's cache (the phone's orbit opened on skeleton rows for two relay round
  // trips; media/host-client.js keplerCache, per Kepler instance, none in VS Code): drawn at once on the next load,
  // "updating…" beside it (stale) until Kepler's own comes; kept as the owner's come — the first at once, then at most every
  // 5 s (it changes with every step a session takes), and as the page goes to the background. Up to 300k characters.
  const cache = window.keplerCache ?? null;
  let stale = false, keptList = null, keepListTimer = 0, keptOnce = false;
  function keepSessions(d) {
    if (!cache) return;
    keptList = d;
    if (!keptOnce) { keptOnce = true; keepListNow(); return; }
    keepListTimer ||= setTimeout(keepListNow, 5000);
  }
  function keepListNow() {
    clearTimeout(keepListTimer);
    keepListTimer = 0;
    if (!keptList) return;
    const json = JSON.stringify(keptList);
    keptList = null;
    if (json.length <= 300_000) cache.set("sessions", json);
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden && keptList) keepListNow(); });
  window.addEventListener("pagehide", () => { if (keptList) keepListNow(); });
  function drawStale() {
    $("oUpd").hidden = !stale;
    if (device) drawTouchHead();
  }
  // The list catching up (back on the phone after a while, a progress bar while it updates): while
  // Kepler's first list after the cache's (a load) or after the page came back to the front (resumed: media/host-client.js)
  // is on its way, the chats' bar (media/session.js syncStart) along the top of the list — after LIST_SHOW, for LIST_MIN
  // at least, over with the owner's list (assistant/orbitHost.js sends the last one again when its stream ran on), Kepler offline
  // (its line says so), or after LIST_GIVE_UP.
  const LIST_SHOW = 250, LIST_MIN = 300, LIST_GIVE_UP = 25_000;
  const listBar = $("oSync");
  let listWaits = false, listBarAt = 0, listShowT = 0, listHideT = 0, listGiveUpT = 0;
  function listSyncStart() {
    listWaits = true;
    clearTimeout(listHideT); // a bar about to go stays
    listHideT = 0;
    if (listBar.hidden && !listShowT) listShowT = setTimeout(() => { listShowT = 0; listBar.hidden = false; listBarAt = performance.now(); }, LIST_SHOW);
    clearTimeout(listGiveUpT);
    listGiveUpT = setTimeout(listSyncEnd, LIST_GIVE_UP);
  }
  function listSyncEnd() {
    if (!listWaits) return;
    listWaits = false;
    clearTimeout(listShowT);
    clearTimeout(listGiveUpT);
    listShowT = 0;
    if (!listBar.hidden) listHideT = setTimeout(() => { listHideT = 0; listBar.hidden = true; }, Math.max(0, listBarAt + LIST_MIN - performance.now()));
  }

  // What Kepler sent last, drawn (show draws the column too): as it comes, and when the orbit shows again if it came
  // while hidden. cached: the list the page's cache kept, drawn on a load before the owner's — nothing opened or closed for it.
  function drawSessions(cached = false) {
    drawGauges(quotas);
    show();
    if (cached) return;
    if (!sheet.hidden && sheetKind === "panel" && !byKey(sheetKey)) closeSheet();
    deskRestore(); // the desk's chats, as it kept them
    // After a reload: back into the session that was open, once it is known.
    if (!restored && focused && !isStation(focused)) { restored = true; const s = byKey(focused); if (s && s.kind === "kepler") zoomIn(metaOf(s)); else { focused = null; save(); } }
    else if (!restored && focused === "oncall" && (device || oncallO)) { restored = true; if (device) { focused = null; save(); } else zoomOncall(); }
    else if (!restored && focused === "knowledge") { restored = true; zoomKnowledge(); }
    else if (!restored && focused === "research") { restored = true; zoomResearch(); }
    else if (!restored && focused === "holodeck" && !device && on("holodeck")) { restored = true; zoomHolodeck(); }
    else if (!restored && pluginStations.has(focused)) { restored = true; if (device) { focused = null; save(); } else zoomPluginStation(focused); } // on the phone it would come to the front by itself
    else if (!restored && focused === "news") { restored = true; zoomNews(); }
    else if (!restored && focused === "settings") { restored = true; if (device) { focused = null; save(); } else zoomSettings(); }
    else if (!restored && focused === "git") { restored = true; zoomGit(); }
    else if (!restored && focused === "marketplace" && !device) { restored = true; zoomMarket(); }
    else if (!restored && focused === "media" && mediaOn()) { restored = true; zoomMedia(); }
    voiceBack();
  }
  // A session whose voice is on here is heard in the orbit too, its chat behind it. After a load — Kepler started again —
  // no chat has it: it is given to the first one again, unseen, as soon as the session is there under its new key. The host
  // says so too (orbit:hear): out of sight the page gets no list.
  function voiceBack(from = [...sessions, ...assistants].filter((s) => s.kind === "kepler")) {
    const chat = window.keplerChats?.[0];
    if (docked() || !focusEl.hidden || !chat) return;
    const here = from.filter((s) => s.voice && s.voiceAt === chat.voiceClient && s.status !== "ended");
    if (!here.length || here.some((s) => s.key === chat.key())) return;
    focusChat(metaOf(here.sort((a, b) => String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? "")))[0]), 0);
  }
  // Getting to know the owner (media/intro.js): its replies, its speech and its dictation are its own while it runs.
  const intro = mountIntro({ post: (m) => vscode.postMessage(m), avatar: window.KeplerAvatar });
  let introAsked = false;
  window.addEventListener("message", ({ data: m }) => {
    if (intro.receive(m)) return;
    switch (m.type) {
      case "orbit:sessions":
        if (hiddenHere) { if (Object.keys(hiddenHere).length) vscode.postMessage({ type: "orbit:hide", hidden: hiddenHere }); hiddenHere = null; save(); }
        document.documentElement.classList.remove("t-loading");
        const first = !sessionsIn;
        takeSessions(m.data);
        sessionsIn = true;
        offline = false;
        $("oOff").hidden = true;
        if (stale) { stale = false; drawStale(); }
        listSyncEnd();
        keepSessions(m.data);
        // The first is drawn even hidden (a page the app loads behind the one it shows): it is the page's first screen.
        if (visible || first) drawSessions(); else missed = true;
        window.keplerPainted?.("fresh"); // the first real screen where the cache had none (once a load)
        break;
      case "orbit:visible":
        visible = !!m.visible;
        stage.classList.toggle("away", !visible || document.hidden);
        if (!visible) break;
        if (missed) { missed = false; drawSessions(); } else relayout();
        times();
        drawDay();
        stir();
        keplerNow();
        holoStation.render(); // its hologram turns again (hidden, it stood still)
        break;
      case "orbit:focus": zoomIn({ ...m.meta }, slots.get(m.meta.key)?.card ?? (waking?.isConnected ? waking : null), m.pane); waking = null; break;
      // The session the load brought back is Kepler's no more (restoreAtLoad): back to the list, its chat out of the cache.
      case "orbit:hear": voiceBack([m.meta]); break;
      case "orbit:unfocus": {
        const p = m.pane ?? 0;
        window.keplerChats?.[p]?.forget?.(m.key);
        if (docked()) { if (deskChats[p] === m.key) deskChatClose(p); }
        else if (focused === m.key) zoomOut();
        break;
      }
      case "orbit:wakeFailed": wanted = false; reportChrome(); waking?.classList.remove("waking"); painted.delete(waking); waking = null; drawCards(); break;
      case "orbit:kept": drawCards(); break; // an end he declined, a forget that failed: the card as it was
      case "orbit:labeled": if (m.repo) labels[m.id] = m.repo; else delete labels[m.id]; save(); show(); break;
      case "orbit:rekey":
        if (docked()) { const p = m.pane ?? 0; if (m.to && deskChats[p] === m.from) { deskChats[p] = m.to; deskSave(); } }
        else if (focused === m.from && m.to) { focused = m.to; save(); drawRail(); }
        break;
      case "orbit:cockpit": {
        // What it adds to "need you" (the owner's offer, a red pipeline) changed: the count and the cards drawn again.
        const needy = (c) => JSON.stringify([c?.offer?.id ?? null, (c?.github ?? []).map((g) => [g.runId, !!g.waits])]);
        const was = needy(cockpit), newWas = cockpit?.newVersion, mutedWas = JSON.stringify(cockpit?.githubMuted ?? []);
        cockpit = m.data;
        if (cockpit?.newVersion !== newWas) drawBar();
        tellOnce();
        starMoment();
        if (needy(cockpit) !== was) { if (visible) show(); else missed = true; }
        if (JSON.stringify(cockpit?.githubMuted ?? []) !== mutedWas) settingsStation.render(); // its muted pipelines
        drawDay();
        drawAside();
        break;
      }
      case "orbit:star": star = { ticket: m.ticket, login: m.login, at: Date.now() }; starMoment(); break;
      case "orbit:starGiven":
        if (m.given) { starCard({ title: "Thank you!", says: "The star is there, and it helps." }); setTimeout(() => { $("oStar").hidden = true; }, 6000); }
        else starCard({ says: "Your GitHub login here may not give stars. On the page it is one click, too.", open: true });
        break;
      case "orbit:oncall":
        oncallO = m.data?.status ? m.data : null;
        drawAside();
        oncallStation.receive(m.data);
        if (!oncallO && stationOpen("oncall")) { if (docked()) deskStationClose("oncall"); else zoomOut(); } // the module stopped running here
        deskRestore();
        reportChrome(); // its tab and its badge
        break;
      case "orbit:questions": questions = m.data; drawAside(); break;
      case "orbit:one": oneHeard(m.data); break;
      // Settings: its state (a save's answer names the paths saved), a save refused, the connections, the embeddings, the
      // background tasks, the plugins and the marketplace, the pairing code, and the extension's word about the service.
      case "orbit:settings": settingsStation.receive(m.data, m.saved); break;
      case "orbit:gitReply": gitStation.receive(m); break;
      case "orbit:mediaReply": mediaStation.receive(m); break;
      case "orbit:settingsError": settingsStation.error(m.errors, m.paths); break;
      case "orbit:settingsConnections": settingsStation.connections(m.data); break;
      case "orbit:embeddings": settingsStation.embeddings(m.data); break;
      case "orbit:sttModel": settingsStation.sttModel(m.data, m.error); break;
      case "orbit:ttsVoices": settingsStation.ttsVoices(m.data, m.error); break;
      case "orbit:keplers": settingsStation.keplers(m); break;
      case "orbit:ttsSample": settingsStation.ttsSample(m); break;
      case "orbit:pluginsRegistry": marketStation.registry(m); break;
      case "orbit:pluginResult": settingsStation.pluginResult(m); marketStation.result(m); break;
      case "orbit:connectionResult": settingsStation.connectionResult(m); break;
      case "orbit:pluginReadme": marketStation.readme(m); break;
      case "orbit:pair": settingsStation.pair(m); break;
      // Who the page is of, and which plugins run (before anything they draw).
      case "orbit:server": serverHeard(m); break;
      case "orbit:plugins": pluginsHeard(m.plugins ?? []); break;
      case "orbit:theme": themeKept = m.theme; drawTheme(); break;
      // A plugin's answer to its UI, and what it says to every page (KeplerOrbit).
      case "plugin:reply": pluginReply(m); break;
      case "plugin:event": pluginEvent(m); break;
      case "orbit:bgHealth": settingsStation.bgHealth(m.data); break;
      case "ext:service": settingsStation.service(m); break;
      case "orbit:knowledge": knowledgeStation.receive(m.data); break;
      case "orbit:research": researchStation.receive(m.data); break;
      case "orbit:researchList": researchItems = m.items ?? []; researchStation.list(researchItems); drawAside(); break;
      // The Holodeck: a hologram's lines as they stream, the recent ones, a build started anywhere (its station opens), the
      // model and thinking its pickers show, a build refused.
      case "orbit:holo": holoStation.receive(m.data); break;
      case "orbit:holoList": holoItems = m.items ?? []; holoStation.list(holoItems); drawAside(); break;
      case "orbit:holoShow": if (!device && on("holodeck")) { zoomHolodeck(); holoStation.show(m.id, m.subject); } break;
      case "orbit:holoSettings": holoStation.settings(m.settings); break;
      case "orbit:holoFailed": holoStation.failed(m.subject, m.error); break;
      case "orbit:holoChangeFailed": holoStation.changeFailed(m.id, m.change, m.error); break;
      case "orbit:holoRemoveFailed": holoStation.removeFailed(m.id, m.error); break;
      case "orbit:news": newsSum = m.data; newsStation.receive(m.data); drawAside(); break;
      case "orbit:newsDay": newsStation.day(m); break;
      case "orbit:mascot": window.KeplerAvatar?.setSprite(m.image); break;
      case "orbit:greeting": greet(m.text); break;
      case "orbit:widget": widgetByWord(m); break; // the assistant moves one ("music to the right, small")
      case "orbit:go": goByWord(m); break; // or opens a place ("show me the backlog")
      case "orbit:system": takeSystem(m.data); break;
      case "orbit:vpn": vpnState = m.data; drawVpn(); drawTouch(); break;
      case "orbit:teamsLogin": signIn = m.login; drawSignIn(); drawTouch(); break;
      case "orbit:spotify": { music = m.data; musicAt = Date.now(); drawAside(); mediaStation.player(music); musicTick(); break; }
      case "orbit:spotifyNote": musicNote = { text: m.text, bad: !!m.bad, until: Date.now() + 6000 }; drawAside(); mediaStation.note(m.text, !!m.bad); setTimeout(() => { if (musicNote && Date.now() >= musicNote.until) { musicNote = null; drawAside(); } }, 6100); break;
      // The desk's layout as Kepler keeps it (data/orbit-host.json), sent before the sessions.
      case "orbit:desk": deskHeard(m.desk); break;
      case "orbit:widgets": widgetsHeard(m); break;
      case "orbit:teams": case "orbit:teamsThread": case "orbit:teamsSendFailed": case "orbit:teamsDraft": case "orbit:teamsImage":
      case "orbit:teamsGroups": case "orbit:teamsGone": case "orbit:teamsSent": case "orbit:teamsInsight": case "orbit:teamsContext":
      case "orbit:teamsRefs": onTeams(m); break;
      case "orbit:teamsSessionDraft": case "orbit:teamsSessionStarted": case "orbit:teamsSessionFailed": onSession(m); break;
      case "orbit:board": case "orbit:boardOffline": case "orbit:opDone": onBacklog(m); break;
      case "orbit:keplerHistory": case "orbit:keplerStream": case "orbit:keplerProactive": case "orbit:keplerSpeech": case "orbit:keplerDictation": case "orbit:keplerPicture": onKepler(m); break;
      // The commands Kepler: Open Backlog, Open On-call: that station.
      case "orbit:station":
        ({ teams: zoomTeams, backlog: zoomBacklog, oncall: zoomOncall, knowledge: zoomKnowledge, research: zoomResearch, news: zoomNews, settings: zoomSettings, holodeck: zoomHolodeck, git: zoomGit, media: zoomMedia, marketplace: zoomMarket })[m.station]();
        break;
      case "orbit:jstate": {
        if (!intro.active()) window.KeplerAvatar?.setState(m.state ?? {});
        const was = jmode;
        jmode = m.state?.mode ?? "offline";
        if (jmode !== was) { jsettle = performance.now() + SETTLE_MS; stir(); keplerNow(); }
        break;
      }
      case "orbit:offline": offline = true; drawTouch(); $("oOff").hidden = false; listSyncEnd(); break;
      // The page in front again (media/host-client.js): the list waits for Kepler's.
      case "resumed": listSyncStart(); break;
      case "orbit:refused": refused(m.id); break;
      case "orbit:error": $("oOff").textContent = m.error; $("oOff").hidden = false; setTimeout(() => { $("oOff").hidden = true; $("oOff").textContent = offText(); }, 8000); break;
    }
  });

  // ── what runs out: today's background spend against the daily budget (config budget.dailyUsd,
  // assistant/claudeReserve.js budgetQuota), a word under Kepler, amber from 80 %, red from 95 %; the reset on hover. ──
  const GAUGES = [{ label: "Budget today", color: "#7CC8FF", src: "claude", of: (q) => q, name: "Background spend today" }];
  function resetIn(iso) {
    const t = Date.parse(iso);
    if (!t) return "";
    const ms = t - Date.now();
    if (ms <= 0) return "resets now";
    if (ms < 86_400_000) return `resets in ${ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} h ` : ""}${Math.floor((ms % 3_600_000) / 60_000)} min`;
    return `resets ${new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;
  }
  function drawGauges(quotas) {
    const shown = GAUGES.map((g) => {
      const src = quotas[g.src];
      if (!src) return null;
      if (src.error) return { ...g, src, q: null };
      const q = g.of(src);
      return q && Number.isFinite(Number(q.percentUsed)) ? { ...g, src, q } : null;
    }).filter(Boolean);
    const tip = (g) => {
      if (!g.q) return `${g.name}: not read yet — ${g.src.error}`;
      const q = g.q, amount = q.unit === "usd" ? ` ($${Number(q.used).toFixed(2)} of $${Number(q.entitlement).toFixed(2)})` : "";
      const asOf = g.src.failed && g.src.readAt ? `, as of ${hm(g.src.readAt)} — the last read failed: ${g.src.failed}` : "";
      return `${g.name}: ${Math.round(Number(q.percentUsed))} % used${amount}, ${resetIn(q.reset)}${asOf}`;
    };
    setHTML($("oUse"), shown.map((g) => {
      const p = g.q ? Number(g.q.percentUsed) : null, cls = p === null ? "stale" : [p >= 95 ? "over" : p >= 80 ? "warn" : "", g.src.failed ? "stale" : ""].join(" ").trim();
      return `<span class="${cls}" title="${esc(tip(g))}">${esc(g.label)}<b>${p === null ? "?" : `${Math.round(p)}%`}</b></span>`;
    }).join("") + (reserve ? `<span class="held" title="${esc(reserveTitle(reserve))}">${esc(reserveLabel(reserve))}${reserve.reset ? `, until ${hm(Date.parse(reserve.reset))}` : ""}</span>` : ""));
  }
  // ── the day: a horizon of light below, its hours from 07:00 to 20:00, or wider for an earlier or later meeting and for
  // now; today's meetings are stretches of it with their time and name under them, "now" a light on it. A meeting that
  // begins within 15 minutes, or runs, is also said in the line at the top. ──
  const hm = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const inMin = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
  const cut = (t, n) => (String(t ?? "").length > n ? `${String(t).slice(0, n - 1)}…` : String(t ?? ""));
  // Today's meetings and tomorrow's first (the cockpit's `today`, its past ones too, and `meetings`, from now).
  function dayOfMeetings() {
    const now = Date.now(), day0 = new Date();
    day0.setHours(0, 0, 0, 0);
    const d0 = day0.getTime(), d1 = d0 + 86_400_000, seen = new Set();
    const all = [...(cockpit?.today ?? []), ...(cockpit?.meetings ?? [])]
      .filter((m) => { const k = `${m.startAt}|${m.subject}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((m) => ({ ...m, s: Date.parse(m.startAt), e: Date.parse(m.endAt) })).sort((a, b) => a.s - b.s);
    const today = all.filter((m) => !m.isAllDay && m.s < d1 && m.e > d0);
    return { now, d0, today, allDay: all.filter((m) => m.isAllDay && m.s < d1 && m.e > d0), tomorrow: all.filter((m) => !m.isAllDay && m.s >= d1), current: today.find((m) => m.s <= now && now < m.e), next: today.find((m) => m.s > now) };
  }
  function drawDay() {
    const { now, d0, today, allDay, current, next } = dayOfMeetings(), chip = $("oMeet"), soon = next && next.s - now <= 15 * 60000 ? next : null;
    chip.hidden = !(soon || current || (device && next));
    chip.className = `o-way${soon ? " soon" : ""}`;
    chip.textContent = soon ? `${cut(soon.subject, 40)} ${inMin(soon.s - now)}` : current ? `${cut(current.subject, 40)}, until ${hm(current.e)}` : next ? `${hm(next.s)} ${cut(next.subject, 40)}` : "";
    chip.title = [(soon ?? current ?? next)?.location, allDay[0] && `All day: ${allDay.map((m) => m.subject).join(", ")}`].filter(Boolean).join("\n");

    const svg = $("oHorizon"), W = stage.clientWidth, Hs = 190;
    if (!W || listed()) return;
    // A wide arc of light: its top a little above the edge, its ends below it.
    const top = Hs - 62, sag = 96, y = (x) => top + sag * ((x - W / 2) / (W / 2 + 60)) ** 2;
    const hours = (t) => (t - d0) / 3_600_000;
    const from = Math.max(0, Math.min(7, Math.floor(hours(now)), ...today.map((m) => Math.floor(hours(m.s)))));
    const to = Math.min(24, Math.max(20, Math.ceil(hours(now)), ...today.map((m) => Math.ceil(hours(m.e)))));
    const x0 = W * 0.17, x1 = W * 0.83, xOf = (t) => x0 + ((x1 - x0) * (Math.min(to, Math.max(from, hours(t))) - from)) / (to - from); // where the arc is in sight
    const along = (a, b) => { let p = ""; for (let x = a; x < b; x += 6) p += `${p ? "L" : "M"}${x.toFixed(1)} ${y(x).toFixed(1)}`; return `${p}L${b.toFixed(1)} ${y(b).toFixed(1)}`; };
    const arc = along(-60, W + 60);
    let out = `<defs><linearGradient id="oHz"><stop stop-color="rgb(var(--light))" stop-opacity="0"/><stop offset=".5" stop-color="rgb(var(--pale))"/><stop offset="1" stop-color="rgb(var(--light))" stop-opacity="0"/></linearGradient>
      <filter id="oHzA" x="-5%" y="-300%" width="110%" height="700%"><feGaussianBlur stdDeviation="16"/></filter><filter id="oHzB" x="-5%" y="-150%" width="110%" height="400%"><feGaussianBlur stdDeviation="4"/></filter></defs>
      <path d="${arc}" fill="none" stroke="url(#oHz)" stroke-width="26" opacity=".5" filter="url(#oHzA)"/><path d="${arc}" fill="none" stroke="url(#oHz)" stroke-width="7" opacity=".7" filter="url(#oHzB)"/><path d="${arc}" fill="none" stroke="url(#oHz)" stroke-width="2.2"/>`;
    // The words under it, one row: now first, then the meetings from the next on; one that has no room keeps its title for the pointer.
    const words = [], free = (x, w) => words.every(([a, b]) => x + w / 2 < a - 10 || x - w / 2 > b + 10);
    const say = (x, text, cls, must = false, w = text.length * 6.6) => { let at = Math.max(x0 - 40 + w / 2, Math.min(x1 + 40 - w / 2, x)); if (!free(at, w)) { if (!must) return ""; at = Math.max(...words.map(([, b]) => b)) + 12 + w / 2; } words.push([at - w / 2, at + w / 2]); return `<text x="${at.toFixed(1)}" y="${(Math.max(y(at - w / 2), y(at), y(at + w / 2)) + 21).toFixed(1)}" class="${cls}">${esc(text)}</text>`; };
    const nx = xOf(now);
    let labels = "";
    if (current) labels += say((xOf(current.s) + Math.max(xOf(current.s) + 6, xOf(current.e))) / 2, `${hm(now)} ${cut(current.subject, 30)}`, "on");
    else labels += say(nx, hm(now), "on");
    for (const m of [...today].sort((a, b) => Number(a.e <= now) - Number(b.e <= now) || a.s - b.s)) {
      const a = xOf(m.s), b = Math.max(a + 6, xOf(m.e)), st = m.e <= now ? "past" : m.s - now <= 15 * 60000 && m.s > now ? "soon" : m.s <= now ? "on" : "later";
      const d = along(a, b);
      out += `<path class="mglow ${st}" d="${d}" filter="url(#oHzB)"/><path class="meet ${st}" d="${d}"><title>${esc(`${hm(m.s)}–${hm(m.e)} ${m.subject}${m.location ? ` · ${m.location}` : ""}`)}</title></path>`;
      if (st !== "on" || m !== current) labels += say((a + b) / 2, `${hm(m.s)} ${cut(m.subject, 30)}`, st, m === next); // the next one is always named
    }
    out += `${labels}<circle cx="${nx.toFixed(1)}" cy="${y(nx).toFixed(1)}" r="9" fill="rgba(var(--light),.45)" filter="url(#oHzB)"/><circle cx="${nx.toFixed(1)}" cy="${y(nx).toFixed(1)}" r="4.5" fill="#fff"><title>Now, ${hm(now)}</title></circle>`;
    svg.setAttribute("viewBox", `0 0 ${W} ${Hs}`);
    setHTML(svg, out);
  }

  // ── the mails waiting for the owner: in the line at the top (amber with a deadline, one handed over or an
  // important one); a click opens the Mail station (the mail-calendar plugin's) ──
  const MAIL_STATION = "plugin:mail-calendar:mail";
  function drawMailChip() {
    const list = cockpit?.mail ?? [], chip = $("oMail"), there = pluginStations.has(MAIL_STATION);
    chip.hidden = device ? !list.length : !there;
    chip.classList.toggle("need", list.some((m) => m.importance === "high" || m.pinned || m.due));
    chip.classList.toggle("on", stationOpen(MAIL_STATION));
    setHTML(chip, `Mail<b>${list.length || ""}</b>`);
  }
  $("oMail").addEventListener("click", () => { if (pluginStations.has(MAIL_STATION)) zoomPluginStation(MAIL_STATION); });

  // ── His VPN (; assistant/vpn.js): in the line at the top — until when the VPN gateway lets the session run,
  // the login under way, or off: a click logs in (FortiClient's SAML Login; Duo's push on the owner's phone). The phone and the
  // tablet show it among their chips while it is not up — a login from the road. ──
  const VPN_STEPS = { starting: "starting", gui: "starting FortiClient", clicked: "logging in", password: "confirm Duo on your phone", page: "logging in" };
  const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function vpnView(v) {
    if (!v?.available) return null;
    if (v.busy) {
      const n = v.busy.tries > 1 ? ` (${v.busy.attempt}/${v.busy.tries})` : "";
      return { cls: "busy", text: `VPN · ${VPN_STEPS[v.busy.step] ?? "logging in"}${n}…`, title: v.busy.auto ? `The session ended: ${Who()} logs in again` : `${Who()} logs in through FortiClient` };
    }
    if (v.connected) return { cls: "up", text: v.endsAt ? `VPN · until ${hhmm(v.endsAt)}` : "VPN · on", title: `Connected since ${hhmm(v.since)}${v.endsAt ? `; the VPN gateway ends the session at ${hhmm(v.endsAt)}` : ""}` };
    return { cls: "off", text: "VPN off · connect", title: v.lastError ? `The last login did not connect: ${v.lastError.detail}` : "Log in through FortiClient; confirm Duo on your phone" };
  }
  function drawVpn() {
    const el = $("oVpn"), v = vpnView(vpnState);
    el.hidden = !!device || !v;
    if (!v) return;
    el.className = `o-way vpn ${v.cls}`;
    el.title = v.title;
    setHTML(el, esc(v.text));
  }
  const vpnLogin = () => { if (vpnState?.available && !vpnState.connected && !vpnState.busy) vscode.postMessage({ type: "orbit:vpnLogin" }); };
  $("oVpn").addEventListener("click", vpnLogin);

  // ── The Teams sign-in (; core/auth.js): Microsoft ended Kepler's Teams session, and the code it waits
  // for stood only in the log. At the stage's top until he signed in — the button copies the code and opens Microsoft's
  // page; the phone and the tablet show it among their chips (the code works in any browser). ──
  function drawSignIn() {
    const el = $("oSignIn");
    el.hidden = !!device || !signIn;
    if (!signIn) return;
    setHTML(el, `<div class="k">Teams · sign in again</div>
      <div class="t">Microsoft ended the Teams session. Enter this code at ${esc(signIn.url.replace(/^https:\/\//, ""))}:</div>
      <span class="code">${esc(signIn.code)}</span><button type="button" data-signin>Copy code &amp; open</button>
      <div class="until">valid until ${hhmm(signIn.expiresAt)}</div>`);
  }
  const teamsSignIn = () => { if (signIn) vscode.postMessage({ type: "orbit:teamsSignIn", code: signIn.code, url: signIn.url }); };
  $("oSignIn").addEventListener("click", (e) => { if (e.target.closest("[data-signin]")) teamsSignIn(); });

  // ── what Kepler asks itself, on-call and the red pipelines: on the PC the card in the middle speaks for each (needs); a
  // click on Kepler, and the phone's sheet, show them all together, with the context and the free word. ──
  const RCLS = { running: "run", quiet: "ok", held: "alert", kept: "alert", alerted: "alert", failed: "fail", unreached: "dim" };
  const ADVICE = { true: "True", false: "False", backlog: "Backlog", text: "In other words", unknown: "Don't know" };
  const drafts = {}; // ask id → what he typed, over the redraws
  const redNow = () => (cockpit?.github ?? []).filter((g) => !g.waits); // while the owner is away from work a red pipeline waits, in Kepler's sheet
  const keplerNeeds = () => asks.filter((a) => a.kind === "oncall" || a.kind === "report").length + redNow().length;
  // What Kepler asks himself, as cards in the orbit too (in the column alone he never saw them over
  // the orbit): an alert or a report waits for the owner (amber, counted once in keplerNeeds); a fact check and the owner's offer ask
  // (ice, counted nowhere). A click opens them in the Kepler sheet; their options answer on the card.
  const ASK_TITLE = { fact: "Fact check", oncall: "On-call alert", report: "Report" };
  const askCards = () => [
    ...(cockpit?.offer ? [{
      key: `ask:offer:${cockpit.offer.id}`, kind: "ask", askKind: "offer", offer: true, repo: Who(), title: "Offer", status: "asks",
      since: cockpit.offer.expiresAt, lastAt: cockpit.offer.expiresAt, card: { id: `offer-${cockpit.offer.id}`, question: cockpit.offer.message, options: ["Yes", "No"] },
    }] : []),
    // A question Kepler hands on from a session he drives (operator): that session's own card carries it in the orbit.
    ...asks.filter((a) => a.kind !== "operator").map((a) => ({
      key: `ask:${a.id}`, kind: "ask", askKind: a.kind, repo: a.kind === "oncall" ? "Watchdog" : Who(), title: a.title ?? ASK_TITLE[a.kind] ?? a.label ?? `${Who()} asks`,
      status: a.kind === "fact" ? "asks" : "waiting", since: a.createdAt, lastAt: a.createdAt, help: a.help,
      card: { id: a.id, question: a.question, options: a.options },
    })),
  ];
  const whenText = (iso) => {
    const t = Date.parse(iso), d = new Date(t);
    return d.toDateString() === new Date().toDateString() ? hm(t) : `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} ${hm(t)}`;
  };
  // What on-call is at (as the deck's On-call tab says it, media/oncall.js J.oncallStatus).
  function ocState(o) {
    const s = o.status;
    if (s.alert) return { cls: "alert", short: s.alert.notice ? "notice" : "alert", head: s.alert.notice ? "Notice" : "Alert", sub: `${s.alert.scope ? `${s.alert.scope}: ` : ""}${s.alert.title}` };
    if (s.round) return { cls: "run", short: "round", head: "Round running", sub: `A ${s.round.kind} round looks into the environment, since ${hm(Date.parse(s.round.createdAt))}.` };
    if (s.signals === 0) return { cls: "blind", short: "nothing to watch", head: "Nothing to watch", sub: `No signal is set up yet: the last survey says what it lacked.${s.planFull ? ` The next waits: background budget (${s.planFull.window}) at ${Math.round(s.planFull.percentUsed)} %.` : ""}` };
    if (!s.reachable) {
      const since = s.reachedAt ? whenText(s.reachedAt) : null;
      return { cls: "blind", short: since ? `blind since ${since}` : "blind", head: since ? `Blind since ${since}` : "Blind", sub: "Its sources do not answer (the network or this PC was offline): no round starts until a pass reaches them." };
    }
    const missed = Object.keys(s.lastPass?.missedBy ?? {}), f = s.planFull;
    return { cls: "ok", short: "watching", head: "Watching", sub: [s.watchAt ? `last pass ${hm(Date.parse(s.watchAt))}` : "no pass yet", `rounds today ${s.roundsToday}${f ? `, waiting: Claude ${f.window} at ${Math.round(f.percentUsed)} %` : ""}`, missed.length ? `not reached: ${missed.join(", ")}` : ""].filter(Boolean).join(" · ") };
  }
  // The last day on one line: the time it was blind, its rounds, the changes it found.
  function ocLine(o) {
    const now = Date.parse(o.now), from = now - 86_400_000, x = (ms) => `${Math.max(0, Math.min(100, ((ms - from) / 86_400_000) * 100)).toFixed(1)}%`;
    let h = "";
    if (!o.status.reachable) h += `<i class="band" style="left:${x(Math.max(from, Date.parse(o.status.reachedAt) || from))};right:0"></i>`;
    for (const e of o.events ?? []) { const at = Date.parse(e.at); if (at >= from) h += `<i class="ev" style="left:${x(at)}" title="${esc(`${hm(at)} ${e.name}: ${e.title ?? ""}`)}"></i>`; }
    for (const r of o.rounds ?? []) {
      const at = Date.parse(r.createdAt);
      if (at >= from) h += `<i class="dot ${RCLS[r.state] ?? "dim"}" style="left:${x(at)}" title="${esc(`${hm(at)} ${r.kind} round · ${r.state}${r.verdict?.title ? ` — ${r.verdict.title}` : ""}`)}"></i>`;
    }
    return `<div class="o-tl" aria-label="On-call, the last 24 hours">${h}</div>`;
  }
  const free = (pre, a, hint) => `<input class="j-free" id="${pre}${esc(a.id)}" data-draft="${esc(a.id)}" placeholder="${hint} — Enter sends" value="${esc(drafts[a.id] ?? "")}" autocomplete="off">`;
  function askCard(a, pre) {
    return `<div class="j-card amber" data-ask="${esc(a.id)}"${a.kind === "oncall" ? " data-oncall" : ""}>
      ${a.kind !== "oncall" && a.label ? `<div class="lb">${esc(a.label)}</div>` : ""}${a.result ? `<div class="ctx">${esc(a.result)}</div>` : ""}
      <div class="q">${esc(a.question)}</div>
      ${a.options.length ? `<div class="j-opts">${a.options.map((o) => `<button type="button" data-ans="${esc(o)}">${esc(o)}</button>`).join("")}</div>` : ""}
      ${free(pre, a, "or in your words")}</div>`;
  }
  function factCard(a, pre) {
    const h = a.help, rec = h?.state === "done" && h.verified ? h.recommend : null;
    let adv = "";
    if (h?.state === "running") adv = '<div class="j-adv run">Help me reads the sources…</div>';
    else if (h?.state === "failed") adv = `<div class="j-adv fail">${esc(h.error ?? "Help me failed")}</div>`;
    else if (h?.state === "done") {
      adv = `<div class="j-adv${h.verified ? "" : " lean"}"><span><b>${h.verified ? "Recommends" : "Leans"} ${esc(ADVICE[h.recommend] ?? h.recommend)}</b> · ${h.verified ? "verified" : "not verified"}</span>`
        + `${h.reason ? `<span>${esc(h.reason)}</span>` : ""}${h.source ? `<span class="src">${esc(h.source)}</span>` : ""}`
        + `${h.recommend === "text" && h.text ? `<span class="words">${esc(h.text)}</span><span class="j-acts"><button type="button" data-use>Use these words</button></span>` : ""}</div>`;
    }
    return `<div class="j-card ice" data-ask="${esc(a.id)}">
      <div class="lb">Fact check</div><div class="q">${esc(a.question)}</div>${a.result ? `<div class="ctx">${esc(a.result)}</div>` : ""}${adv}
      <div class="j-opts">${a.options.map((o) => `<button type="button" data-ans="${esc(o)}"${rec === o.toLowerCase() ? ' class="rec"' : ""}>${esc(o)}</button>`).join("")}</div>
      ${free(pre, a, "or what is right")}
      <div class="j-acts">${h?.state === "idle" || h?.state === "failed" ? '<button type="button" data-help>Help me</button>' : ""}<button type="button" class="quiet" data-later title="Lay it aside until tomorrow">Later</button></div></div>`;
  }
  const offerCard = (o) => `<div class="j-card ice"><div class="lb">Offer · expires ${esc(inMin(Date.parse(o.expiresAt) - Date.now()))}</div><div class="q">${esc(o.message)}</div>
      <div class="j-opts"><button type="button" data-offer="yes">Yes</button><button type="button" data-offer="no">No</button></div></div>`;
  // The sheet's sections, [id, html].
  function sheetParts(pre) {
    const parts = [];
    // On touch on-call has no place of its own: the alerts to answer are all of it there, each of them, and with or without
    // its overview (not read yet, or on-call has stopped since).
    const alerts = asks.filter((a) => a.kind === "oncall"), oc = oncallO?.status ? ocState(oncallO) : null;
    if (device ? alerts.length : oc) {
      parts.push(["oncall", `<div class="k">On-call${device ? "" : '<button type="button" class="go" data-oncall-open>open</button>'}</div>
        ${oc ? `<div class="o-oc ${oc.cls}"><div class="st"><i></i>${esc(oc.head)}</div><div class="sub">${esc(oc.sub)}</div>${ocLine(oncallO)}</div>` : ""}${(device ? alerts : alerts.slice(0, 1)).map((a) => askCard(a, pre)).join("")}`]);
    }
    const red = pipelinesHTML();
    if (red) parts.push(["pipelines", red]);
    const know = knowledgeCard();
    if (know) parts.push(["knowledge", `<div class="k">Knowledge<button type="button" class="go" data-knowledge-open>open</button></div>${know}`]);
    const mine = asks.filter((a) => a.kind !== "oncall"), offer = cockpit?.offer;
    if (mine.length || offer) parts.push(["asks", `<div class="k">${esc(Who())} asks</div>${offer ? offerCard(offer) : ""}${mine.map((a) => (a.kind === "fact" ? factCard(a, pre) : askCard(a, pre))).join("")}`]);
    return parts;
  }
  // Red pipelines (the cockpit's GitHub runs): open the run, or seen — off the list until the next red one.
  function pipelinesHTML() {
    const red = cockpit?.github ?? [];
    return red.length ? `<div class="k">Pipelines<span class="n">${red.length} red${red.every((g) => g.waits) ? ", can wait until you are back" : ""}</span></div>${red.map((g) => `<div class="j-card red">
        <div class="lb">CI · ${esc(g.repo)}</div><div class="q">${esc(g.name || "workflow")} is red</div><div class="ctx">${esc([g.branch, g.cause || "cause not parsed yet"].filter(Boolean).join(" · "))}</div>
        <div class="j-acts">${g.url ? `<button type="button" data-ci-open="${esc(g.url)}">Open</button>` : ""}<button type="button" class="quiet" data-ack="${esc(g.repo)}" data-run="${esc(g.runId)}" title="Seen — off the list">Seen</button>${g.name ? `<button type="button" class="quiet" data-mute-repo="${esc(g.repo)}" data-mute-wf="${esc(g.name)}" title="Mute this pipeline — it never pops up again (Settings › GitHub hears it again)">Mute</button>` : ""}</div></div>`).join("")}` : "";
  }
  // The knowledge questions (assistant/factChecks.js): Kepler researches each itself and settles it; only an important one
  // no source decides waits for the owner (on the deck, one at a time). The card opens the Knowledge station.
  function knowledgeCard() {
    const q = questions;
    if (!q) return "";
    const line = [q.forOwner && `${q.forOwner} for you`, q.checking && `${q.checking} being researched`, q.queued && `${q.queued} queued${q.waitsFor ? ` (waits for ${q.waitsFor})` : ""}`, q.settledToday && `${q.settledToday} settled today`].filter(Boolean).join(" · ");
    return `<button type="button" class="j-card ice" data-knowledge-open title="The knowledge net, the fact checks, the atlas"><div class="q">${esc(line || "Nothing open")}</div></button>`;
  }
  const keplerSheetHTML = () => `<h2>${esc(Who())}</h2><div class="o-aside">${sheetParts("js-").map(([, h]) => `<section class="o-as">${h}</section>`).join("") || `<p>Nothing from the watchdog or ${esc(assistant)} right now.</p>`}</div>${device ? stationLines().map((l) => `<div class="t-kl"><div>${esc(l.title)}${l.note ? `<small>${esc(l.note)}</small>` : ""}</div><button type="button" data-pstation-open="${esc(l.id)}">${esc(l.button)}</button></div>`).join("") : ""}<div class="o-acts"><button type="button" data-sheet="close">Close</button></div>`;
  function openKeplerSheet() {
    sheetKey = null;
    sheetKind = "kepler";
    sheet.setAttribute("aria-label", Who());
    sheet.innerHTML = sheetWas = keplerSheetHTML();
    sheet.hidden = false;
  }
  let sheetWas = "";

  // ── the widgets (media/widgets.js): the page's own and the plugins', each at one of three sizes, words and light. What
  // has nothing to show is not there. ──
  const line = (b, span = "", attr = "", cls = "") => `<button type="button" class="wd-r${cls ? ` ${cls}` : ""}" ${attr}><b>${esc(b)}</b>${span ? `<span>${esc(span)}</span>` : ""}</button>`;
  const LINES = { s: 1, m: 3, l: 7 }; // how many of them a size shows
  function widgetDefs() {
    const defs = [];
    if (music) defs.push({ id: "music", title: "Music", open: true, bare: () => true, html: musicWidget });
    if (newsOn() && newsSum) defs.push({ id: "news", title: "News", open: true, html: newsWidget });
    const { today, tomorrow, allDay, now } = dayOfMeetings();
    if (cockpit) defs.push({ id: "calendar", title: "Calendar", html: (size) => {
      const left = [...allDay.map((m) => ({ ...m, when: "All day" })), ...today.filter((m) => m.e > now).map((m) => ({ ...m, when: m.s <= now ? `until ${hm(m.e)}` : hm(m.s) })), ...tomorrow.map((m) => ({ ...m, when: `${new Date(m.s).toLocaleDateString("en-GB", { weekday: "short" })} ${hm(m.s)}` }))];
      return left.slice(0, LINES[size]).map((m) => `<div class="wd-r"><b>${esc(m.subject)}</b><span>${esc([m.when, m.location].filter(Boolean).join(", "))}</span></div>`).join("") || "<p>No meetings today.</p>";
    } });
    const oc = oncallO?.status ? ocState(oncallO) : null;
    if (oc) defs.push({ id: "oncall", title: "On-call", open: true, html: (size) => line(oc.cls === "ok" ? "All quiet" : oc.head, size === "s" ? oc.sub : "", "data-oncall-open", oc.cls === "alert" ? "am" : "") + (size === "s" ? "" : `${ocLine(oncallO)}<p>${esc(oc.sub)}</p>`)
      + (size === "l" ? (oncallO.rounds ?? []).slice(0, 5).map((r) => line(r.verdict?.title ?? `A ${r.kind} round`, `${r.state}, ${whenText(r.createdAt)}`, "data-oncall-open")).join("") : "") });
    if (questions) defs.push({ id: "knowledge", title: "Knowledge", open: true, sizes: ["s", "m"], html: (size) => {
      const q = questions, rows = [[q.forOwner, "for you", "am"], [q.checking, "being looked into", ""], [q.queued, `queued${q.waitsFor ? `, waits for ${q.waitsFor}` : ""}`, ""], [q.settledToday, "settled today", ""]].filter(([n]) => n);
      return rows.slice(0, LINES[size]).map(([n, t, cls]) => line(`${n} ${n === 1 ? "question" : "questions"}`, t, "data-knowledge-open", cls)).join("") || line("Nothing open", "", "data-knowledge-open");
    } });
    defs.push({ id: "research", title: "Research", open: true, html: (size) => `<input type="text" data-draft="research" placeholder="Look something up" aria-label="Look something up" value="${esc(drafts.research ?? "")}" autocomplete="off">${size === "s" ? "" : `<div style="margin-top: 14px">${researchItems.slice(0, size === "m" ? 3 : 8).map((i) => `<button type="button" class="wd-r" data-research-id="${esc(i.id)}"><b>${esc(i.q)}</b></button>`).join("")}</div>`}` });
    if (!device && on("holodeck")) defs.push({ id: "holodeck", title: "Holodeck", open: true, html: (size) => `<input type="text" data-draft="holodeck" placeholder="Build a system or a thing" aria-label="Build a system or a thing" value="${esc(drafts.holodeck ?? "")}" autocomplete="off">${size === "s" ? "" : `<div style="margin-top: 14px">${holoItems.slice(0, size === "m" ? 3 : 8).map((i) => `<button type="button" class="wd-r" data-holo-id="${esc(i.id)}"><b>${esc(i.title || i.subject)}</b></button>`).join("")}</div>`}` });
    if (sysView) defs.push({ id: "system", title: "System", html: systemWidget });
    // The plugins' (KeplerOrbit.registerWidget): its own HTML for the size, there while it has some; with a station of its
    // own its title leads there.
    for (const [k, w] of pluginWidgets) {
      const render = (size) => { try { return String(w.render(w.state, { size }) ?? ""); } catch (e) { console.error(`[plugin:${w.plugin}] widget ${w.id}: ${e.message}`); return `<p class="wd-bad">This widget failed: ${esc(e.message)}</p>`; } };
      defs.push({ id: k, title: w.title, sizes: w.sizes, empty: !render(w.sizes[0]), open: [...pluginStations.values()].some((s) => s.plugin === w.plugin), html: (size) => `<div class="o-pw" data-pw="${esc(k)}">${render(size)}</div>` });
    }
    return defs;
  }
  function newsWidget(size) {
    const e = newsSum.edition, de = newsStation.lang() === "de", side = e ? e[newsStation.lang()] ?? e.de : null;
    const pending = newsSum.pending && (newsSum.pending === "network" ? (de ? "Heutige Ausgabe wartet auf journalistischen Input" : "Today's edition awaits journalistic input") : (de ? "Heutige Ausgabe im Druck" : "Today's edition is at the press"));
    if (!side) return `<p>${esc(pending || (newsSum.next ? `${de ? "Die erste Ausgabe erscheint" : "The first edition comes out"} ${new Date(newsSum.next).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" })}.` : ""))}</p>`;
    const n = LINES[size] - (pending ? 1 : 0);
    return (pending ? `<p>${esc(pending)}</p>` : "") + side.pages.slice(0, Math.max(1, n)).map((p) => `<button type="button" class="wd-r" data-news-page="${esc(p.key)}" title="${esc(p.headline)}"><b>${esc(p.headline)}</b><span>${esc(p.title)}</span></button>`).join("");
  }
  const widgets = window.KeplerWidgets({ stage, box: $("oWidgets"), tray: $("oTray"), ghost: stage.appendChild(Object.assign(document.createElement("div"), { className: "wd-ghost", hidden: true })), changed: () => widgetsSave(), more: () => { arrange(false); zoomMarket(); } });
  // Arranging: the widgets in their frames, a tray with those there are; the windows stand aside meanwhile.
  function arrange(yes) {
    if (yes === widgets.arranging || !docked()) return;
    everything.close();
    closeSheet();
    widgets.arrange(yes);
    drawBar();
    $("oMakeHow").textContent = `Drag a widget to where you want it. Or tell ${Who()}: “music to the right, small”.`;
    for (const id of shownWindows()) desk.el(id).classList.toggle("dw-aside", yes);
    if (!yes && widgetsMissed) { const m = widgetsMissed; widgetsMissed = null; widgetsHeard(m); }
    relayout();
  }
  $("oDone").addEventListener("click", () => arrange(false));
  $("oStartOver").addEventListener("click", () => widgets.reset());
  // One placed by word (the assistant's tool: assistant/tools/orbit.js, orbit:widget).
  // The one meant by a word or two: called exactly so, else with these words in its name, else named in what was said, else
  // known by that word, too.
  function byWord(list, q, words = () => "") {
    const flat = (t) => ` ${String(t ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `, s = flat(q);
    if (!s.trim()) return null;
    const how = (x) => { const t = flat(x.title); return t === s ? 4 : t.includes(s) || s.trim().split(" ").every((w) => t.includes(` ${w}`)) ? 3 : t.trim() && s.includes(t) ? 2 : flat(words(x)).includes(s) ? 1 : 0; };
    let best = null, k = 0;
    for (const x of list) if (how(x) > k) { best = x; k = how(x); }
    return best;
  }
  const notInFront = () => (document.hidden ? "the page it is on is not in front" : "");
  function widgetByWord(m) {
    if (!docked()) return; // the PC's
    const all = widgets.ids(), w = byWord(all, m.widget);
    const is = w ? widgets.put(w.id, { size: m.size ?? null, x: m.x ?? null, y: m.y ?? null, away: !!m.away }) : null;
    const note = [is && !is.asked && `it does not come in that size, it is ${is.size}`, is?.empty && "it has nothing to show now and appears as soon as it has", is && !is.room && "this screen has no room for it now", is?.beside && "it stands beside the middle, that is where the assistant is", notInFront()].filter(Boolean).join("; ");
    vscode.postMessage({ type: "orbit:done", rid: m.rid, ok: !!w, name: w?.title, note, names: all.map((x) => x.title) });
  }
  // A place or a session opened by word (orbit:go).
  function goByWord(m) {
    if (!docked()) return;
    const all = places().filter((x) => x.title !== "Load again"), p = byWord([...all, ...sessionRows()], m.place, (x) => (x.group ? x.words : "")); // loaded again, the page could not answer
    if (p) p.go();
    vscode.postMessage({ type: "orbit:done", rid: m.rid, ok: !!p, name: p?.title, note: notInFront(), names: all.map((x) => x.title) });
  }
  const OPENS = { music: () => zoomMedia(), news: () => zoomNews(), oncall: () => zoomOncall(), knowledge: () => zoomKnowledge(), research: () => zoomResearch(), holodeck: () => zoomHolodeck() };
  // Drawn again when what they show changed; what is typed in one and where its cursor is stay.
  function drawAside() {
    drawRail();
    if (sheetKind === "kepler" && !sheet.hidden && !sheet.contains(document.activeElement?.closest("input"))) setSheet();
    if (device) { drawTouch(); return; }
    drawWays();
    if (everything.shown) everything.draw();
    if (listed() || !visible) return;
    const act = document.activeElement, keep = act?.dataset?.draft && $("oWidgets").contains(act) ? { w: act.closest(".wd").dataset.w, at: act.selectionStart } : null;
    widgets.draw(widgetDefs());
    if (JSON.stringify(widgets.rects()) !== standWas && !widgets.arranging) relayout();
    musicTick();
    if (keep) { const i = $("oWidgets").querySelector(`[data-w="${CSS.escape(keep.w)}"] [data-draft]`); if (i && i !== document.activeElement) { i.focus(); i.setSelectionRange(keep.at, keep.at); } }
  }
  function setSheet() { const html = keplerSheetHTML(); if (sheetWas !== html) sheet.innerHTML = sheetWas = html; }
  function answerAsk(card, text) {
    const t = String(text ?? "").trim();
    if (!t) return;
    card.querySelectorAll("button, input").forEach((x) => { x.disabled = true; });
    delete drafts[card.dataset.ask];
    vscode.postMessage({ type: "orbit:card", id: card.dataset.ask, text: t, oncall: card.hasAttribute("data-oncall") });
  }
  // A click in a widget or the sheet; true when it was theirs.
  function asideClick(e) {
    const b = e.target.closest("button, img[data-media-open]");
    if (!b || b.disabled) return false;
    if (b.dataset.open) { const st = OPENS[b.dataset.open] ?? (() => { const w = pluginWidgets.get(b.dataset.open), k = [...pluginStations].find(([, x]) => x.plugin === w?.plugin)?.[0]; if (k) zoomPluginStation(k, b); }); st(); return true; }
    const card = b.closest("[data-ask]"), sk = b.closest("[data-skey]");
    const off = () => b.closest(".j-card")?.querySelectorAll("button, input").forEach((x) => { x.disabled = true; });
    if (b.hasAttribute("data-oncall-open")) { closeSheet(); zoomOncall(); return true; }
    if (b.hasAttribute("data-knowledge-open")) { closeSheet(); zoomKnowledge(); return true; }
    if (b.dataset.pstationOpen) { closeSheet(); zoomPluginStation(b.dataset.pstationOpen, b); return true; }
    if (b.hasAttribute("data-research-open")) { zoomResearch(); return true; }
    if (b.dataset.researchId) { zoomResearch(); vscode.postMessage({ type: "orbit:researchOpen", id: b.dataset.researchId }); return true; }
    if (b.hasAttribute("data-holo-open")) { zoomHolodeck(); return true; }
    if (b.dataset.holoId) { zoomHolodeck(); holoStation.open(b.dataset.holoId); return true; }
    if (b.dataset.mu) { musicButton(b.dataset.mu); return true; }
    if (b.dataset.muRate) { musicRate(Number(b.dataset.muRate)); return true; }
    if (b.hasAttribute("data-media-open")) { zoomMedia(); return true; }
    if (b.hasAttribute("data-mu-connect")) { vscode.postMessage({ type: "orbit:mediaConnect" }); return true; }
    if (b.hasAttribute("data-mu-setup")) { zoomMarket(); marketStation.show("spotify"); return true; }
    if (b.hasAttribute("data-media-pods")) { zoomMedia(); mediaStation.open("pnew"); return true; }
    if (b.dataset.muSeek) { vscode.postMessage({ type: "orbit:spotifyCtl", action: "seek", deltaMs: Number(b.dataset.muSeek) }); return true; }
    if (b.hasAttribute("data-news-open")) { zoomNews(); return true; }
    if (b.dataset.newsPage) { zoomNews(); newsStation.open(b.dataset.newsPage); return true; }
    if (b.dataset.ciOpen) { vscode.postMessage({ type: "orbit:openLink", url: b.dataset.ciOpen }); return true; }
    if (b.dataset.ack) { off(); vscode.postMessage({ type: "orbit:ack", repo: b.dataset.ack, runId: Number(b.dataset.run) }); return true; } // the run id a number, as the cockpit has it
    if (b.dataset.muteRepo) { off(); vscode.postMessage({ type: "orbit:pipelineMute", repo: b.dataset.muteRepo, workflow: b.dataset.muteWf, muted: true }); return true; }
    if (b.dataset.ans !== undefined && card) { answerAsk(card, b.dataset.ans); return true; }
    if (b.hasAttribute("data-help") && card) { b.disabled = true; vscode.postMessage({ type: "orbit:help", id: card.dataset.ask }); return true; }
    if (b.hasAttribute("data-later")) { off(); vscode.postMessage({ type: "orbit:later" }); return true; }
    if (b.hasAttribute("data-use") && card) {
      const words = asks.find((a) => a.id === card.dataset.ask)?.help?.text, input = card.querySelector(".j-free");
      if (words && input) { input.value = words; drafts[card.dataset.ask] = words; input.focus(); }
      return true;
    }
    if (b.dataset.offer) { off(); vscode.postMessage({ type: "orbit:offer", accept: b.dataset.offer === "yes" }); return true; }
    if (sk) {
      const s = byKey(sk.dataset.skey);
      if (!s) return true;
      if (b.dataset.sans && s.ask) { off(); vscode.postMessage({ type: "orbit:answer", key: s.key, id: s.ask.id, body: { allow: b.dataset.sans === "allow" } }); }
      else if (b.dataset.cans !== undefined && s.card) { off(); vscode.postMessage({ type: "orbit:card", id: s.card.id, text: b.dataset.cans }); }
      else if (b.hasAttribute("data-go")) { closeSheet(); open(s, slots.get(s.key)?.card); }
      return true;
    }
    return false;
  }
  const asideKey = (e) => {
    const i = e.target.closest?.("[data-draft]");
    if (!i || e.key !== "Enter") return;
    e.preventDefault();
    if (i.dataset.draft === "research") { research(i.value); drafts.research = ""; i.value = ""; return; }
    if (i.dataset.draft === "holodeck") { holodeck(i.value); drafts.holodeck = ""; i.value = ""; return; }
    answerAsk(i.closest("[data-ask]"), i.value);
  };
  const asideInput = (e) => { const i = e.target.closest?.("[data-draft]"); if (i) drafts[i.dataset.draft] = i.value; };
  for (const el of [$("oWidgets"), sheet]) { el.addEventListener("keydown", asideKey); el.addEventListener("input", asideInput); }
  // The Music widget's slider and device list: the volume once the slider is let go, the device as it is picked.
  const asideChange = (e) => {
    if (e.target.matches?.("[data-mu-vol]")) vscode.postMessage({ type: "orbit:spotifyCtl", action: "volume", percent: Number(e.target.value) });
    if (e.target.matches?.("[data-mu-dev]") && e.target.value) vscode.postMessage(e.target.value === "here" ? { type: "orbit:spotifyCtl", action: "here" } : { type: "orbit:spotifyCtl", action: "transfer", deviceId: e.target.value });
  };
  $("oWidgets").addEventListener("change", asideChange);
  $("oWidgets").addEventListener("click", asideClick);
  // ── On-call (the Kepler view's tab, a station now): the module's whole overview (media/oncall.js),
  // the host's poll of it (every 30 s while the station shows, every minute else for the satellite). ──
  const ocKept = () => vscode.getState()?.oncall ?? {};
  const oncallStation = mountOncall({
    root: $("oOncall"),
    post: (m) => vscode.postMessage({ ...m, type: "orbit:oncall" + cap(m.type) }),
    state: ocKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), oncall: { ...ocKept(), ...patch } }),
    active: () => stationOpen("oncall"),
  });
  function zoomOncall(from) {
    zoomIn({ key: "oncall", station: "oncall" }, from);
    vscode.postMessage({ type: "orbit:oncallOpen" });
    oncallStation.render();
  }

  // ── Knowledge: the knowledge net, the fact checks, the atlas, their care and use (media/knowledge.js)
  // — from the Knowledge widget or the rail; the host polls it every 60 s while it shows. ──
  const knowledgeStation = mountKnowledge({ root: $("oKnowledge"), active: () => stationOpen("knowledge") });
  function zoomKnowledge(from) {
    zoomIn({ key: "knowledge", station: "knowledge" }, from);
    vscode.postMessage({ type: "orbit:knowledgeOpen" });
    knowledgeStation.render();
  }

  // ── Research ("like the Google widget on the phones"): a term or a question looked up in every
  // source this PC has, written up (media/research.js, assistant/research.js) — from the Research widget or the rail. ──
  const researchStation = mountResearch({ root: $("oResearch"), post: (m) => vscode.postMessage(m), active: () => stationOpen("research") });
  function zoomResearch(from) {
    zoomIn({ key: "research", station: "research" }, from);
    vscode.postMessage({ type: "orbit:researchList" });
    researchStation.render();
  }
  // A question from the widget: the station opens on it.
  function research(q) {
    if (!String(q ?? "").trim()) return;
    zoomResearch();
    researchStation.search(q);
  }

  // ── The Holodeck ("a super fast 3D object renderer", Tony Stark's hologram workshop): a system or a
  // thing, streamed part by part and drawn as each part arrives (media/holodeck.js, assistant/holodeck/), the owner's own systems
  // from the atlas and the knowledge net — from the Holodeck widget, the rail, a voice or chat turn (orbit:holoShow). ──
  const holoStation = mountHolodeck({ root: $("oHolodeck"), post: (m) => vscode.postMessage(m), active: () => stationOpen("holodeck") && visible });
  function zoomHolodeck(from) {
    zoomIn({ key: "holodeck", station: "holodeck" }, from);
    vscode.postMessage({ type: "orbit:holoList" });
    holoStation.render();
  }
  // A subject from the widget: the station opens and builds it.
  function holodeck(subject) {
    if (!String(subject ?? "").trim()) return;
    zoomHolodeck();
    holoStation.build(subject);
  }

  // ── Music (a Spotify widget): what plays, on which device, its controls; the host reads the player
  // every 5 s while it plays (30 s else). The progress runs on here between reads, the bar alone redrawn. ──
  const MU_ICON = {
    previous: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 3v10M13 3.5v9L6 8z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M12 3v10M3 3.5v9L10 8z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    play: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" fill="currentColor"/></svg>',
    shuffle: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 4h3l6 8h3M2 12h3l1.6-2.1M9.4 6.1L11 4h3M12.5 2.5L14 4l-1.5 1.5M12.5 10.5L14 12l-1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    like: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13.5S2.5 10 2.5 6.2A2.7 2.7 0 0 1 8 5a2.7 2.7 0 0 1 5.5 1.2C13.5 10 8 13.5 8 13.5z" fill="currentColor"/></svg>',
  };
  const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const MU_DEVICE = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="4.4" y="1.6" width="7.2" height="12.8" rx="1.6"/><circle cx="8" cy="9.8" r="2"/></svg>';
  MU_ICON.back = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 8.2a5 5 0 1 0 1.6-3.7"/><path d="M2.6 2.4v2.8h2.8"/><text x="8.2" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">15</text></svg>';
  MU_ICON.fwd = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M13 8.2a5 5 0 1 1-1.6-3.7"/><path d="M13.4 2.4v2.8h-2.8"/><text x="7.8" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">30</text></svg>';
  // What plays and its controls: small in one line, medium with where it stands, large with the volume, the device, the
  // radio and the owner's rating of its pick. Playlists, podcasts and the search are the Music station's.
  function musicWidget(size) {
    // Not signed in to Spotify yet: the way there (the browser's consent on the PC), nothing else — without the app's keys
    // first those, on the plugin's page in the Marketplace.
    if (music.connected === false) return music.keys === false
      ? '<p>Spotify needs its app\'s keys first.</p><div class="wd-b"><button type="button" data-mu-setup>Set it up</button></div>'
      : '<p>Spotify is not connected yet.</p><div class="wd-b"><button type="button" data-mu-connect>Connect it</button></div>';
    const st = music.state, devices = music.devices ?? [], active = devices.find((d) => d.isActive), radio = music.radio;
    const note = musicNote && Date.now() < musicNote.until ? `<div class="mu-note${musicNote.bad ? " bad" : ""}">${esc(musicNote.text)}</div>` : "";
    const btn = (attr, title, icon, cls = "") => `<button type="button" class="mu-btn${cls}" ${attr} title="${title}" aria-label="${title}">${icon}</button>`;
    // The device list, this PC in it (api/spotify.js here): named so while its Spotify runs, else offered to start it.
    const here = music.here, offerHere = here && !here.deviceId;
    const where = devices.length || offerHere
      ? `<label class="mu-devw" title="Plays on: ${esc(active ? (active.id === here?.deviceId ? `This PC, ${active.name}` : active.name) : "pick a device")}">${MU_DEVICE}<select data-mu-dev aria-label="Device">${active ? "" : '<option value="">Pick a device</option>'}${devices.map((d) => `<option value="${esc(d.id)}"${d.isActive ? " selected" : ""}>${esc(d.id === here?.deviceId ? `This PC, ${d.name}` : d.name)}</option>`).join("")}${offerHere ? '<option value="here">This PC, start Spotify</option>' : ""}</select></label>`
      : "";
    const radioBtn = radio ? `<button type="button" class="wd-link${radio.on ? " on" : ""}" data-mu="radio" title="${radio.on ? "The radio plays: the next songs are picked as you listen" : "The next song always, picked for your taste"}">${radio.on ? "Radio plays" : "Radio"}</button>` : "";
    if (!st?.trackName) return `<div class="mu-now"><button type="button" class="mu-cover" data-media-open aria-label="Open Music" style="border: 0"></button><div class="mu-t"><b>Nothing plays</b><span>${devices.length ? "" : "No Spotify device is open"}</span></div>${where}</div>${size === "s" ? "" : `<div class="wd-b">${radioBtn}<button type="button" data-media-open>Choose something</button></div>`}${note}`;
    const episode = st.itemType === "episode", pc = music.podcasts;
    const back = episode ? btn('data-mu-seek="-15000"', "Back 15 seconds", MU_ICON.back) : btn('data-mu="previous"', "The one before", MU_ICON.previous);
    const fwd = episode ? btn('data-mu-seek="30000"', "On 30 seconds", MU_ICON.fwd) : btn('data-mu="next"', "The next one", MU_ICON.next);
    const play = btn(`data-mu="${st.isPlaying ? "pause" : "play"}"`, st.isPlaying ? "Pause" : "Play", st.isPlaying ? MU_ICON.pause : MU_ICON.play);
    const cover = st.albumImageUrl ? `<img class="mu-cover" src="${esc(st.albumImageUrl)}" alt="" data-media-open style="cursor: pointer">` : '<div class="mu-cover"></div>';
    const what = `<div class="mu-t" title="${esc(`${st.trackName}\n${st.artistName ?? ""}`)}"><b>${esc(st.trackName)}</b><span>${esc(st.artistName ?? "")}</span></div>`;
    if (size === "s") return `<div class="mu-now">${cover}${what}<div class="mu-ctl">${back}${play}${fwd}</div></div><div class="mu-prog"><div class="mu-bar"><i></i></div></div>${note}`;
    const like = st.trackUri?.startsWith("spotify:track:") ? btn('data-mu="like"', music.liked ? "In your liked songs" : "Add to your liked songs", MU_ICON.like, ` mu-q mu-like${music.liked ? " on" : ""}`) : "";
    const top = `<div class="mu-now">${cover}${what}</div><div class="mu-prog"><div class="mu-bar"><i></i></div><div class="mu-time"><span data-mu-at></span><span>${mmss(st.durationMs ?? 0)}</span></div></div>
      <div class="mu-ctl">${episode ? "" : btn('data-mu="shuffle"', `Shuffle ${st.shuffleState ? "on" : "off"}`, MU_ICON.shuffle, ` mu-q${st.shuffleState ? " on" : ""}`)}${back}${play}${fwd}${like}</div>`;
    if (size === "m") return `${top}${note}`;
    const vol = active?.volumePercent ?? null, more = pc ? pc.shows.length - 2 : 0;
    return `${top}<div class="mu-more">${vol != null ? `<input type="range" class="mu-vol" min="0" max="100" value="${vol}" data-mu-vol title="Volume" aria-label="Volume">` : '<span style="flex: 1"></span>'}${where}</div>${musicRating()}
      <div class="wd-b">${radioBtn}<button type="button" data-media-open>Playlists</button></div>
      ${pc?.newCount ? `<div style="margin-top: 16px">${line(`${pc.newCount} new ${pc.newCount === 1 ? "episode" : "episodes"}`, `${pc.shows.slice(0, 2).join(", ")}${more > 0 ? ` and ${more} more` : ""}`, "data-media-pods")}</div>` : ""}${note}`;
  }
  // ── System (; assistant/systemLoad.js): the PC's CPU (the last 10 min as a curve, Kepler's part in it)
  // and RAM, Kepler's part — the owner's server with its helpers, the owner's sessions, this orbit — and the three busiest programs
  // besides the owner. The orbit measures itself (the process drawing it is VS Code's or the browser's, not to be told from
  // outside): its long tasks' time on the machine's cores, and its JS heap; Kepler's line adds it (so VS Code or the
  // browser, in "Also busy", counts it as well). ──
  const orbitSelf = { busyMs: 0, since: performance.now() };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) orbitSelf.busyMs += e.duration; }).observe({ type: "longtask" });
  function takeSystem(v) {
    if (v) {
      const t = performance.now(), cores = navigator.hardwareConcurrency || v.cores;
      v.orbit = { cpu: ((orbitSelf.busyMs / Math.max(1, t - orbitSelf.since)) * 100) / cores, ram: performance.memory?.usedJSHeapSize ?? 0 };
      orbitSelf.busyMs = 0;
      orbitSelf.since = t;
    }
    sysView = v;
    drawAside();
  }
  const sysPct = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} %`;
  const sysBytes = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);
  // The last 10 min, newest at the right: the system's CPU, Kepler's part over it — up to the next 10 % over the
  // window's highest, at least 20 % (on 0–100 a PC at 15–25 % was a flat line, Kepler's part a pixel).
  function sysSpark(history) {
    const pts = history.slice(-60), w = 200, h = 30, step = w / 59;
    const top = Math.max(20, Math.ceil((Math.max(0, ...pts.map((p) => p.total)) * 1.1) / 10) * 10);
    const x = (i) => (w - (pts.length - 1 - i) * step).toFixed(1), y = (v) => (h - (Math.min(top, v) / top) * h).toFixed(1);
    const area = (key) => (pts.length < 2 ? "" : `M${x(0)},${h} ${pts.map((p, i) => `L${x(i)},${y(p[key])}`).join(" ")} L${w},${h} Z`);
    return `<svg class="sy-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><title>CPU, the last 10 min (0–${Math.min(100, top)} %): all, and Kepler's part</title><path class="all" d="${area("total")}"/><path class="j" d="${area("kepler")}"/></svg>`;
  }
  function systemWidget(size) {
    const v = sysView, o = v.orbit ?? { cpu: 0, ram: 0 }, jCpu = v.cpu.kepler + o.cpu, jRam = v.ram.kepler + o.ram;
    const top = `<div class="sy"><div class="sy-v">${Math.round(v.cpu.total)}<small>% CPU</small></div><div class="sy-v">${(v.ram.used / 2 ** 30).toFixed(1)}<small>of ${Math.round(v.ram.total / 2 ** 30)} GB</small></div><div class="sy-l">${esc(Who())} ${sysPct(jCpu)}</div><div class="sy-l" title="What it holds in RAM">${esc(Who())} ${sysBytes(jRam)}</div></div>`;
    if (size === "s") return top;
    const row = (name, cpu, ram, cls = "") => `<tr${cls}><td title="${esc(name)}">${esc(name)}</td><td>${sysPct(cpu)}</td><td>${sysBytes(ram)}</td></tr>`;
    const busy = v.top.slice(0, 3).map((t) => row(t.name, t.cpu, t.ram)).join("");
    if (size === "m") return `${top}${sysSpark(v.history)}<table class="sy-t">${v.top.slice(0, 2).map((t) => row(t.name, t.cpu, t.ram)).join("")}</table>`;
    return `${top}${sysSpark(v.history)}<table class="sy-t">${row(Who(), jCpu, jRam)}${row("Server", v.kepler.server.cpu, v.kepler.server.ram, ' class="in"')}${row(`Sessions (${v.kepler.sessions.count})`, v.kepler.sessions.cpu, v.kepler.sessions.ram, ' class="in"')}${row("This view", o.cpu, o.ram, ' class="in"')}${busy}</table>`;
  }
  // A track Kepler picked and not rated yet: the owner's 1 to 10 for it, what the radio learns the owner's taste from (changing it later
  // is the station's); none says nothing.
  function musicRating() {
    const pick = music.pick;
    if (!pick || pick.rating) return "";
    const why = pick.reason ? `Why the radio picked it: ${pick.reason}` : "Rate it: the radio learns your taste";
    return `<div class="mu-rate" title="${esc(why)}"><span>Rate pick</span>${Array.from({ length: 10 }, (_, i) => i + 1).map((n) =>
      `<button type="button" class="mu-r" data-mu-rate="${n}" aria-label="Rate ${n} of 10">${n}</button>`).join("")}</div>`;
  }
  // The bar and the clock between the host's reads: the progress it read, plus the time since, while it plays.
  function musicTick() {
    const st = music?.state;
    if (!st?.durationMs) return;
    const at = Math.min(st.durationMs, (st.progressMs ?? 0) + (st.isPlaying ? Date.now() - musicAt : 0));
    for (const bar of document.querySelectorAll(".mu-bar i")) bar.style.width = `${(at / st.durationMs) * 100}%`;
    for (const t of document.querySelectorAll("[data-mu-at]")) t.textContent = mmss(at);
  }
  setInterval(() => { if (visible && music?.state?.isPlaying) musicTick(); }, 1000);
  function musicRate(n) {
    const pick = music?.pick, uri = music?.state?.trackUri;
    if (!pick || !uri) return;
    const rating = pick.rating === n ? null : n; // his rating again takes it back
    music.pick = { ...pick, rating };
    drawAside();
    vscode.postMessage({ type: "orbit:spotifyCtl", action: "rate", uri, rating });
  }
  function musicButton(action) {
    const st = music?.state;
    if (action === "like") vscode.postMessage({ type: "orbit:spotifyCtl", action, uri: st?.trackUri, liked: !music.liked });
    else if (action === "shuffle") vscode.postMessage({ type: "orbit:spotifyCtl", action, on: !st?.shuffleState });
    else vscode.postMessage({ type: "orbit:spotifyCtl", action });
  }

  // ── News (plugin morning-edition): the morning edition — the front page, a page per
  // area of work (media/news.js, assistant/edition.js) — from the News widget or the rail, once there is one. ──
  const newsOn = () => on("morning-edition"); // with the plugin, before its first edition too (the station says when it comes)
  const newsStation = mountNews({ root: $("oNews"), post: (m) => vscode.postMessage(m), active: () => stationOpen("news"), changed: () => drawAside() });
  function zoomNews(from) {
    zoomIn({ key: "news", station: "news" }, from);
    newsStation.render();
  }

  // ── Settings: every setting Kepler reads, the plugins and the marketplace, the connections, pairing a phone, the
  // service on this PC (VS Code only: the extension runs it), the muted Teams chats, the background tasks
  // (media/settings.js) — from Everything. The host reads it while it shows; "Show advanced" and the group are kept. On
  // touch a screen a level, the app's own settings (keplerApp.settings) its first row; another Kepler's on its page. ──
  const inVsCode = !device && !document.querySelector("script[data-transport]");
  const stKept = () => vscode.getState()?.settings ?? {};
  const settingsStation = mountSettings({
    intro: { start: () => intro.start(), profile: () => intro.openProfile() },
    root: $("oSettingsStation"),
    post: (m) => vscode.postMessage(m),
    state: stKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), settings: { ...stKept(), ...patch } }),
    active: () => stationOpen("settings"),
    inVsCode,
    mutedChats: () => teamsChats.filter((c) => c.muted).map((c) => ({ id: c.chatId, name: chatName(c) })),
    unmute: (id) => teamsMute(chatOf(id)),
    mutedPipelines: () => cockpit?.githubMuted ?? [],
    unmutePipeline: (repo, workflow) => vscode.postMessage({ type: "orbit:pipelineMute", repo, workflow, muted: false }),
    openMarket: (id) => { zoomMarket(); if (id) marketStation.show(id); },
    themes: () => themeChoice(),
    touch: device ? { name: () => many.name(), others: () => many.settings(), goto: (id) => many.openSettings(id), device: many.guest ? null : () => window.keplerApp?.settings(), leave: () => closeSettings() } : null,
  });
  let settingsOver = null; // on touch the tab they opened over: Back goes there
  function zoomSettings(from) {
    if (device && focused !== "settings") settingsOver = destOf();
    zoomIn({ key: "settings", station: "settings" }, from);
    vscode.postMessage({ type: "orbit:settingsOpen" });
    if (device) settingsStation.home(); else settingsStation.render();
  }
  function closeSettings() {
    zoomOut();
    if (settingsOver !== "sessions") window.keplerTouch.go(settingsOver);
  }
  // ── Git ("EGit is the only good tool to manage repos — build one for the orbit, with sync jobs"):
  // every repo under the repo folders, its branches, its sync (media/git.js, git/ in Kepler); the PC's.
  const gitStation = mountGit({ root: $("oGitStation"), post: (m) => vscode.postMessage(m), active: () => stationOpen("git") });
  function zoomGit(from) {
    zoomIn({ key: "git", station: "git" }, from);
    gitStation.render();
  }
  // ── Marketplace ("like an online shop where I put my Kepler together, not an endless list"): the plugins on and to
  // get, each one's page with its setup as a checklist (media/marketplace.js); the PC's. A plugin's own station opens from its page; its settings stay in Settings › Plugins. ──
  // The station a plugin brings, where it can open now: the built-in ones by their plugin, a plugin's own (KeplerOrbit).
  function pluginStationOf(id) {
    const own = { teams: ["Teams", teamsChats.length > 0, () => zoomTeams(teamsSel)], spotify: ["Music", mediaOn(), () => zoomMedia()],
      holodeck: ["Holodeck", !device && on("holodeck"), () => zoomHolodeck()], "morning-edition": ["News", newsOn(), () => zoomNews()],
      watchdog: ["On-call", !!oncallO?.status, () => zoomOncall()] }[id];
    if (own) return own[1] ? { title: own[0], open: own[2] } : null;
    const k = [...pluginStations.keys()].find((x) => pluginStations.get(x).plugin === id);
    return k ? { title: pluginStations.get(k).title, open: () => zoomPluginStation(k) } : null;
  }
  const marketStation = mountMarketplace({
    root: $("oMarketStation"),
    post: (m) => vscode.postMessage(m),
    active: () => stationOpen("marketplace"),
    who: () => Who(),
    station: (id) => pluginStationOf(id)?.title ?? null,
    openStation: (id) => { const st = pluginStationOf(id); if (!st) return false; st.open(); return true; },
    openSettings: (id) => { zoomSettings(); settingsStation.showPlugin(id); },
  });
  function zoomMarket(from) {
    zoomIn({ key: "marketplace", station: "marketplace" }, from);
    vscode.postMessage({ type: "orbit:marketOpen" });
    marketStation.render();
  }
  // ── Media ("the Spotify widget smaller, and a Media station with more"): Kepler Radio, playlists
  // Kepler builds, every playlist, search, the player (media/media.js, api/spotify.js) — where Spotify is
  // connected; the PC's for now, as the widget is. ──
  const mediaOn = () => !device && !!music;
  const mediaStation = mountMedia({ root: $("oMedia"), post: (m) => vscode.postMessage(m), active: () => stationOpen("media"), setUp: () => { zoomMarket(); marketStation.show("spotify"); } });
  function zoomMedia(from) {
    zoomIn({ key: "media", station: "media" }, from);
    mediaStation.player(music);
    mediaStation.render();
  }
  // ── Kepler One (assistant/one/): the big screen led by voice. One sign in the bar, Kepler's face on a screen: asleep while it is
  // off, awake while it is on; it always opens the card with its screen, microphone and speaker, there it is opened and closed. ──
  let oneNow = null, onePicking = false;
  const onePop = $("oOnePop"), oneSay = (m) => vscode.postMessage({ type: "orbit:one", ...m });
  const ONE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3.6" width="20" height="13.6" rx="4.6"/><path d="M8.6 20.6h6.8"/><path class="zz" d="M7.1 10.9h2.8M14.1 10.9h2.8"/><path class="oo" stroke-width="2.5" d="M8.6 9.2v2.7M15.4 9.2v2.7"/></svg>';
  function oneHeard(v) {
    const was = oneNow?.state;
    oneNow = { ...oneNow, ...v };
    const b = $("oOneSign"), on = oneNow.screen ?? "its screen";
    setHTML(b, ONE);
    b.classList.toggle("busy", oneNow.state === "opening" || oneNow.state === "closing");
    b.setAttribute("aria-pressed", String(oneNow.state === "on"));
    b.title = { opening: `Kepler One comes up on ${on}`, on: `Kepler One is open on ${on}`, closing: "Kepler One goes out" }[oneNow.state] ?? "Kepler One: the big screen you lead by voice";
    b.setAttribute("aria-label", b.title);
    drawBar();
    if (onePicking) { if (v.error) oneAsk("error"); else if (v.devices || (v.state && v.state !== was)) oneAsk("devices"); }
    else if (v.error && was && was !== "off" && oneNow.state === "off") oneAsk("error");
    else if (v.state && v.state !== was) oneShut();
  }
  function oneShut() { onePicking = false; onePop.hidden = true; }
  // The card with its screen, microphone and speaker, as before a call: preset with what holds, or the best there is.
  function oneCard() {
    const d = oneNow.devices, tv = (x) => !x.id.startsWith("monitor:"), on = oneNow.state !== "off", shut = on ? `<button type="button" data-one="close">${oneNow.state === "opening" ? "Stop it" : "Close it"}</button>` : "";
    const about = on ? `${oneNow.state === "opening" ? "Comes up" : "Open"} on ${esc(oneNow.screen ?? "its screen")}.` : "The big screen you lead by voice alone. Of televisions only Samsung ones work for now, with the Samsung TV plugin on.";
    if (!d) return `<p>${about}</p><p>Looking for screens and microphones…</p>${shut}`;
    const first = d.picked.screen ?? (d.screens.find(tv) ?? d.screens.find((x) => !x.main) ?? d.screens[0])?.id;
    const row = (key, label, list, at, none) => `<label><span>${label}</span><select data-one-dev="${key}"${list.length ? "" : " disabled"}>${list.length ? list.map((x) => `<option value="${esc(x.id)}"${x.id === at ? " selected" : ""}>${esc(x.name)}${x.ready === false ? " (not there right now)" : ""}</option>`).join("") : `<option>${none}</option>`}</select></label>`;
    return `<p>${about}</p>
      ${row("screen", "Screen", d.screens, first, "None found")}${row("mic", "Microphone", d.mics, d.picked.mic, "None that can be used yet")}${row("speaker", "Speaker", d.speakers.map((s) => ({ id: s.value, name: s.label })), d.picked.speaker, "")}
      <button type="button" class="go" data-one="start"${d.screens.length ? "" : " disabled"}>${on ? "Done" : "Open"}</button>${shut}`;
  }
  function oneAsk(what) {
    onePop.hidden = false;
    setHTML(onePop, what === "voice" ? `<h3>Kepler One needs your voice</h3><p>${esc(oneNow.why)}</p><button type="button" class="go" data-one="voice">Set up the voice</button>`
      : what === "error" ? `<h3>Kepler One did not come up</h3><p>${esc(oneNow.error)}</p><button type="button" class="go" data-one="pick">Try again</button>`
      : `<h3>Kepler One</h3>${oneCard()}`);
  }
  function oneGo() {
    if (!onePop.hidden) { oneShut(); return; }
    if (oneNow.needs === "voice") { oneAsk("voice"); return; }
    onePicking = true;
    oneNow.devices = null;
    oneAsk("devices");
    oneSay({ do: "devices" });
  }
  $("oOneSign").addEventListener("click", oneGo);
  document.addEventListener("pointerdown", (ev) => { if (!onePop.hidden && !onePop.contains(ev.target) && !$("oOneSign").contains(ev.target)) oneShut(); }, true);
  onePop.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.one === "start") {
      const devices = Object.fromEntries([...onePop.querySelectorAll("[data-one-dev]:not(:disabled)")].map((e) => [e.dataset.oneDev, e.value])), open = oneNow.state === "off";
      oneShut();
      oneNow.needs = null;
      if (open) oneHeard({ state: "opening", error: null }); // at once, before the server has said it
      oneSay({ do: "pick", devices, open });
    }
    else if (b.dataset.one === "close") { oneShut(); oneSay({ do: "close" }); }
    else if (b.dataset.one === "voice") { oneShut(); zoomSettings(); settingsStation.showGroup("voice"); }
    else if (b.dataset.one === "pick") { oneShut(); oneGo(); }
  });

  // ── Teams: a station in the sky's top left; a 1:1 waiting for the owner's answer a card in the orbit (it needs
  // the owner) until he opened it; zoomed, a pane like the chat's — the chats on its left, the open one with its messages and a
  // composer: he sends; Kepler only drafts in the owner's voice (api/teamsTab.js /teams/draft). The poll is Kepler's (30 s). ──
  // The audit log keeps one row per incoming message by what Kepler did with it: skipped-manual (no auto-reply), dry-run
  // — still unanswered; the owner's own messages are owner-replied (Teams) and manual-reply (sent from Kepler).
  // What came in (every message is to reach the owner, a group's too): a 1:1's unanswered rows, a group's
  // message or mention; the owner's own are owner-replied and manual-reply.
  const INCOMING = new Set(["skipped-manual", "dry-run", "group-message", "group-mention", "channel-mention"]), MINE = new Set(["manual-reply", "owner-replied"]);
  let teamsChats = [], teamsSel = vscode.getState()?.orbit?.teamsSel ?? null, teamsDraftMeta = null, teamsSending = [];
  let teamsChip = vscode.getState()?.orbit?.teamsChip ?? "all"; // touch: what the list shows (drawTeamsList)
  const teamsMsgs = new Map(), teamsPics = new Map(), teamsSeen = {};
  // The station grown by what Teams itself cannot do (media/teams.js the message helpers): the Context column (null: by the
  // pane's width); per chat the read of it (its reply chips and topic, api/teamsTab.js /teams/insight) and its context,
  // each for the last message it was asked at; the Jira issues and pull requests the threads name (null: none Kepler can
  // resolve).
  const KT = window.KeplerTeams;
  let teamsCtxPref = vscode.getState()?.orbit?.teamsCtx ?? null, teamsWide = false, teamsCtxPhone = false;
  const teamsInsights = new Map(), teamsContexts = new Map(); // chatId → { key, busy } | { key, insight | context } | { key, error }
  const teamsRefs = { jira: new Map(), prs: new Map() }, refsAsked = new Map(); // what was asked, when (asked again after 2 min)
  const chatOf = (id) => teamsChats.find((c) => c.chatId === id) ?? null;
  const chatName = (c) => (c?.isGroup ? c.title || c.contactName : c?.contactName || c?.title) || "Unknown";
  // A chat whose last message is someone else's, of the last day, not opened since.
  // A muted chat (the header's Mute) never waits: no dot, no badge, no card, no "need you".
  const teamsWaits = (c) => !c.muted && INCOMING.has(c.lastAction) && Date.now() - Date.parse(c.lastTs) < 86_400_000
    && !(c.lastSeenTs && c.lastSeenTs >= c.lastTs) && !(teamsSeen[c.chatId] >= c.lastTs);
  const teamsNeed = () => teamsChats.filter(teamsWaits).length;
  const mineMsg = (m) => (owner && m.sender === owner) || MINE.has(m.action);
  // A message sent from here comes back as two rows (manual-reply, then the poll's owner-replied): the poll's stays.
  function teamsThreadOf(id) {
    const list = teamsMsgs.get(id) ?? [];
    return list.filter((m) => !(m.action === "manual-reply" && list.some((k) => k.action === "owner-replied"
      && (k.message || "").trim() === (m.message || "").trim() && Math.abs(Date.parse(k.ts) - Date.parse(m.ts)) < 300_000)));
  }
  const dayOf = (iso) => new Date(iso).toDateString();
  // His groups of chats (as in Teams — a group made, chats dragged into it): [{ id, name, open, chats }],
  // kept by the extension (orbit:teamsGroups); a chat in no group stands under Chats. Not drawn again while a chat is
  // dragged or a name typed.
  let teamsGroups = [], listBusy = false, dragChat = null;
  const saveGroups = () => vscode.postMessage({ type: "orbit:teamsGroupsSave", groups: teamsGroups });
  // In the list: the time today, the weekday this week, else the date (a whole date cut the names short).
  function listWhen(iso) {
    const t = Date.parse(iso), d = new Date(t), now = new Date();
    if (d.toDateString() === now.toDateString()) return hm(t);
    if (now - d < 6 * 86_400_000) return d.toLocaleDateString("en-GB", { weekday: "short" });
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  const avatar = (name, cls = "") => `<span class="tl-av${cls ? ` ${cls}` : ""}" style="--av:${KT.colorOf(name)}" aria-hidden="true">${esc(KT.initials(name))}</span>`;
  const chatItem = (c) => `<button type="button" class="tl-item${c.chatId === teamsSel ? " on" : ""}" data-chat="${esc(c.chatId)}" draggable="true">
      ${avatar(chatName(c))}<b>${teamsWaits(c) ? "<i></i>" : ""}<span class="nm">${esc(chatName(c))}</span>${c.isGroup ? '<span class="g">GROUP</span>' : ""}${c.muted ? '<span class="g mu" title="Muted: it never waits for you">MUTED</span>' : ""}</b><span class="w">${esc(listWhen(c.lastTs))}</span>
      <span class="s">${esc(c.lastMessage || "")}</span></button>`;
  const byNeed = (a, b) => Number(teamsWaits(b)) - Number(teamsWaits(a)) || b.lastTs.localeCompare(a.lastTs);
  function drawTeamsList() {
    drawTeamsStories();
    if (listBusy) return;
    const inGroup = new Set(teamsGroups.flatMap((g) => g.chats));
    const sec = (g, chats) => {
      const open = !g || g.open !== false, waits = chats.filter(teamsWaits).length;
      const head = g
        ? `<header class="tl-gh" data-toggle="${esc(g.id)}" draggable="true" title="A click folds it; drag it to move the group"><span class="car">${open ? "▾" : "▸"}</span><b data-rename="${esc(g.id)}">${esc(g.name)}</b><span class="n">${chats.length}</span>${waits ? `<i class="wt" title="${waits} waiting"></i>` : ""}<button type="button" class="tl-ren" data-ren="${esc(g.id)}" title="Rename the group" aria-label="Rename the group">✎</button><button type="button" class="tl-del" data-del="${esc(g.id)}" title="Delete the group (its chats go back to Chats)" aria-label="Delete the group">×</button></header>`
        : `<header class="tl-gh"><span class="car"></span><b>Chats</b><span class="n">${chats.length}</span></header>`;
      return `<section class="tl-sec" data-drop="${g ? esc(g.id) : ""}">${head}${open ? (g ? chats : chats.sort(byNeed)).map(chatItem).join("") || '<div class="tl-hint">Drag chats here</div>' : ""}</section>`;
    };
    const sections = teamsGroups.map((g) => sec(g, g.chats.map(chatOf).filter(Boolean))).join("")
      + sec(null, teamsChats.filter((c) => !inGroup.has(c.chatId)).slice(0, 80));
    if (!teamsChats.length) { $("oTList").innerHTML = '<div class="tl-empty">No Teams chats yet.</div>'; return; }
    if (!device) {
      $("oTList").innerHTML = '<div class="tl-tools"><button type="button" data-newgroup title="A group of your own for chats; drag chats into it">+ Group</button></div>' + sections;
      return;
    }
    // On touch (the design's): chips over the list — all of it (the owner's groups as its sections), what waits, one
    // group, each with what waits in it — and no "+ Group" (a group is made and filled by dragging, on the PC).
    const groupChats = (g) => g.chats.map(chatOf).filter(Boolean);
    const unread = teamsChats.filter(teamsWaits);
    const chips = [["all", "All", 0], ["unread", "Unread", unread.length], ...teamsGroups.map((g) => [g.id, g.name, groupChats(g).filter(teamsWaits).length])];
    if (!chips.some(([id]) => id === teamsChip)) teamsChip = "all";
    const only = teamsChip === "all" ? null : teamsChip === "unread" ? unread : groupChats(teamsGroups.find((g) => g.id === teamsChip));
    $("oTList").innerHTML = `<div class="t-tchips" role="tablist" aria-label="Show">${chips.map(([id, name, n]) => `<button type="button" role="tab" aria-selected="${id === teamsChip}" data-tchip-t="${esc(id)}">${esc(name)}${n ? `<span>${n}</span>` : ""}</button>`).join("")}</div>`
      + (only ? only.sort(byNeed).map(chatItem).join("") || `<div class="tl-empty">${teamsChip === "unread" ? "Nothing unread." : "No chats in this group."}</div>` : sections);
  }
  // A group named: a new one (id null) or a rename, in a field in the list; Enter or leaving it keeps the name, Esc not.
  function editGroupName(id) {
    const g = teamsGroups.find((x) => x.id === id) ?? null;
    listBusy = true;
    const input = document.createElement("input");
    input.className = "tl-name";
    input.value = g?.name ?? "";
    input.placeholder = "Group name — Enter keeps it";
    (g ? $("oTList").querySelector(`[data-toggle="${CSS.escape(g.id)}"]`) : $("oTList").querySelector(".tl-tools")).after(input);
    input.focus();
    input.select();
    let ended = false;
    const end = (keep) => {
      if (ended) return;
      ended = true;
      const name = input.value.replace(/\s+/g, " ").trim().slice(0, 60);
      if (keep && name) {
        if (g) g.name = name;
        else teamsGroups.push({ id: `g${Date.now().toString(36)}`, name, open: true, chats: [] });
        saveGroups();
      }
      listBusy = false;
      drawTeamsList();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); end(true); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(false); }
    });
    input.addEventListener("blur", () => end(true));
  }
  // A message's words from its HTML when it has one — Teams' emoji live there only (the plain text of "Same 🤣" was
  // "Same") —, read in an inert document: nothing of it is shown as HTML. A picture or a GIF is no word (it was its alt
  // text, "Lets Go GIF by 1huddle (GIF Image)"): it shows as itself (media/teams.js picturesIn). Kept per row.
  const parser = new DOMParser(), words = new Map();
  function textOf(m) {
    if (!m.messageHtml) return (m.message || "").trim();
    if (words.has(m.id)) return words.get(m.id);
    const doc = parser.parseFromString(m.messageHtml, "text/html");
    for (const e of doc.querySelectorAll("emoji, img")) {
      if (e.tagName !== "EMOJI" && KT.pictureKind(e.getAttribute("src"))) e.remove();
      else e.replaceWith(e.getAttribute("alt") ?? "");
    }
    for (const b of doc.querySelectorAll("br")) b.replaceWith("\n");
    for (const el of doc.querySelectorAll("p, div, li, tr, blockquote")) el.append("\n");
    const t = doc.body.textContent.replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || (m.message || "").trim();
    words.set(m.id, t);
    return t;
  }
  // The Graph id a reaction goes to: the row's message, or the last of those the poll took at once.
  const midOf = (m) => m.messageId ?? (Array.isArray(m.messageIds) ? m.messageIds.at(-1) : null);
  // Reactions: everyone's as Teams has them (the live thread), the owner's set and taken back through Kepler
  // (Graph setReaction) — shown at once, the next read confirms them.
  const REACT = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const EMOJI = "👍 ❤️ 😂 😮 😢 🙏 👏 🎉 🔥 ✅ ❌ 👀 🤔 😅 😊 😉 😎 🙂 🙃 😬 🤝 💪 🚀 ⚠️ 💡 ☕ 🍻 👋 🤷 🙈 😴 🤯 🥳 💯 📌 🐛 🙌 😇 🤓 😤".split(" ");
  function react(mid, r, remove) {
    const m = (teamsMsgs.get(teamsSel) ?? []).find((x) => midOf(x) === mid);
    if (m) {
      const rs = (m.reactions ?? []).filter((x) => !(x.mine && x.type === r));
      m.reactions = remove ? rs : [...rs, { type: r, by: "You", mine: true }];
    }
    vscode.postMessage({ type: "orbit:teamsReact", chatId: teamsSel, messageId: mid, reaction: r, remove: !!remove });
    drawTeamsThread();
  }
  // The emoji panel: into the composer at the cursor, or as a reaction to a message.
  let pickFor = null;
  function openPicker(target) {
    pickFor = target;
    const p = $("oTPick");
    p.innerHTML = EMOJI.map((e) => `<button type="button" data-emo="${e}">${e}</button>`).join("");
    p.hidden = false;
  }
  const closePicker = () => { $("oTPick").hidden = true; pickFor = null; };
  function insertAtCaret(t) {
    const box = $("oTMsg"), a = box.selectionStart ?? box.value.length, b = box.selectionEnd ?? a;
    box.value = box.value.slice(0, a) + t + box.value.slice(b);
    box.focus();
    box.setSelectionRange(a + t.length, a + t.length);
  }
  // What waits for him, as stories along the station's top ("wie bei Instagram mit den Stories"): every chat whose last
  // message is someone else's, of the last day, not opened since — a mention first, then a 1:1, then a group, the newest
  // first. A tap opens the chat; opened, it waits no more and leaves the row. Nothing waits: no row.
  const TEAMS_MENTION = new Set(["group-mention", "channel-mention"]);
  const chatUrgency = (c) => (TEAMS_MENTION.has(c.lastAction) ? 0 : c.isGroup ? 2 : 1);
  function drawTeamsStories() {
    const waits = teamsChats.filter(teamsWaits).sort((a, b) => chatUrgency(a) - chatUrgency(b) || b.lastTs.localeCompare(a.lastTs));
    const story = (x) => {
      const name = chatName(x), at = TEAMS_MENTION.has(x.lastAction);
      const said = x.lastMessage ? `\n${x.isGroup && x.lastSender ? `${x.lastSender}: ` : ""}${x.lastMessage}` : "";
      return `<button type="button" class="tl-story${at ? " at" : x.isGroup ? " grp" : ""}" data-story="${esc(x.chatId)}" title="${esc(`${name} · ${hm(Date.parse(x.lastTs))}${said}`)}">`
        + `<span class="ring">${avatar(name, "lg")}${at ? "<i>@</i>" : ""}</span><span class="nm">${esc(x.isGroup ? name : name.split(/\s+/)[0])}</span></button>`;
    };
    setHTML($("oTStories"), waits.map(story).join(""));
    readAhead(waits);
  }
  // The first stories' reply chips read ahead while the station shows, once per chat and last message: opened, a chat
  // that waits has them at once, not after the model's 5–40 s.
  const READ_AHEAD = 6, readAsked = new Set();
  function readAhead(waits) {
    if (!stationOpen("teams")) return;
    for (const c of waits.slice(0, READ_AHEAD)) {
      const k = `${c.chatId} ${c.lastTs}`;
      if (readAsked.has(k) || teamsInsights.get(c.chatId)?.busy) continue;
      readAsked.add(k);
      vscode.postMessage({ type: "orbit:teamsInsight", chatId: c.chatId, lastTs: c.lastTs, ahead: true }); // background work: holds apply
    }
  }
  // The Context column by the pane's width unless the owner chose (its button), on the phone over the chat when asked.
  const ctxShown = () => (device === "phone" ? teamsCtxPhone : teamsCtxPref ?? teamsWide);
  function layoutTeams() {
    const t = $("oTeams"), on = ctxShown(), w = t.clientWidth;
    t.classList.toggle("with-ctx", on && device !== "phone");
    t.classList.toggle("ctx-phone", on && device === "phone");
    t.classList.toggle("no-list", on && device !== "phone" && w > 0 && w < 900);
  }
  new ResizeObserver(() => {
    const w = $("oTeams").clientWidth;
    if (!w) return; // not shown
    const wide = w >= 1080;
    if (wide !== teamsWide) { teamsWide = wide; drawTeamsHead(); teamsWant(); drawTeamsCtx(); }
    layoutTeams();
  }).observe($("oTeams"));
  function drawTeamsHead() {
    const c = chatOf(teamsSel);
    const ctxBtn = `<button type="button" class="tl-ctxbtn" data-ctx aria-pressed="${ctxShown()}" title="What ${esc(Who())} knows about this chat: its topic, facts, code, the issues it names, the person">Context</button>`;
    $("oTHead").innerHTML = (device === "phone" ? '<button type="button" class="t-back" data-tback aria-label="Back to the chats"></button>' : "")
      + (c ? `${avatar(chatName(c), "lg")}<div class="tl-ht"><b>${esc(chatName(c))}</b><span title="${esc(c.isGroup ? "Group chat" : `1:1${c.contactRole ? ` · ${c.contactRole}` : ""}`)}">${c.isGroup ? "Group chat" : `1:1${c.contactRole ? ` · ${esc(c.contactRole)}` : ""}`}</span></div>`
          + (device === "phone" ? '<button type="button" class="tl-more" data-tmore aria-label="More: context, session, mute, hide">⋯</button>' : "")
          + `<div class="tl-hbtns">${ctxBtn}`
          + `<button type="button" class="tl-sessbtn" data-tsession title="A Claude session on this chat: its messages go along">Session</button>`
          + `<button type="button" class="tl-mute${c.muted ? " on" : ""}" data-mute title="${c.muted ? "Muted: it never waits for you and wakes nothing. Click to hear it again" : "Mute: it stays here, but never waits for you and wakes nothing"}">${c.muted ? "Muted" : "Mute"}</button>`
          + `<button type="button" class="tl-rm" data-remove title="${c.isGroup ? "Hide the chat in Teams, or leave it" : "Hide the chat in Teams"}">${c.isGroup ? "Hide / leave…" : "Hide…"}</button></div>` : "<b>Teams</b>");
  }
  // The day over a run: today, yesterday, else its date.
  function dayLabel(iso) {
    const d = new Date(iso), now = new Date(), y = new Date(now - 86_400_000);
    return d.toDateString() === now.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday"
      : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  }
  // A Jira issue or a pull request named in a message, as a card with its status (null: none Kepler could resolve —
  // the key stays plain text).
  function jiraCard(r) {
    if (!r) return "";
    const tone = KT.statusTone(r);
    return `<div class="tm-card ${tone}"${r.url ? ` data-href="${esc(r.url)}"` : ""}${r.from === "sync" ? ` title="As Kepler's sync last read it${r.syncedAt ? `, ${esc(listWhen(r.syncedAt))}` : ""}"` : ""}>`
      + `<div class="k">${esc(r.key)}${r.status ? `<span class="tm-st ${tone}">${esc(r.status)}</span>` : ""}</div>`
      + (r.title ? `<div class="ttl">${esc(r.title)}</div>` : "")
      + (r.assignee ? `<div class="meta">${esc(r.assignee)}</div>` : "") + "</div>";
  }
  function prPills(p) {
    const ci = p.ci ?? { total: 0 };
    return (ci.total ? `<span class="tm-st ${ci.failed ? "bad" : ci.running ? "prog" : "ok"}" title="${ci.passed} passed, ${ci.failed} failed, ${ci.running} running">CI ${ci.passed}/${ci.total}</span>` : "")
      + (p.state === "merged" ? '<span class="tm-st ok">Merged</span>' : p.state === "closed" ? '<span class="tm-st bad">Closed</span>' : p.draft ? '<span class="tm-st">Draft</span>' : "");
  }
  function prCard(p) {
    if (!p) return "";
    const meta = [p.repo.split("/").pop(), p.additions != null ? `+${p.additions} −${p.deletions}` : null, p.createdAt ? `opened ${listWhen(p.createdAt)}` : null].filter(Boolean);
    return `<div class="tm-card pr${p.ci?.failed ? " bad" : ""}" data-href="${esc(p.url)}"><div class="k">PR #${esc(p.number)}${prPills(p)}</div>`
      + `<div class="ttl">${esc(p.title)}</div><div class="meta">${meta.map(esc).join(" · ")}</div>${prSessionButton(p)}</div>`;
  }
  const prSessionButton = (p) => `<button type="button" class="tl-prsess" data-prsession="${esc(p.url)}" title="A Claude session reviews it: its branch, its diff, what the tests miss">Review in a session</button>`;
  // One message: its words (the owner's mentions, resolved Jira keys), its pictures and GIFs, the cards of what it names,
  // the reactions; the time on hover (the run's head has the first).
  function messageHtml(m) {
    const text = textOf(m), mid = midOf(m);
    const pics = KT.picturesIn(m.messageHtml).map((p) => (p.kind === "attachment"
      ? `<img class="pv" data-tpic="${esc(p.src)}"${teamsPics.get(p.src) ? ` src="${teamsPics.get(p.src)}"` : ""} alt="${esc(p.alt || "picture")}">`
      : `<img class="pv${p.kind === "gif" ? " gif" : ""}" src="${esc(p.src)}" alt="${esc(p.alt || (p.kind === "gif" ? "GIF" : "picture"))}" title="${esc(p.alt ?? "")}" loading="lazy">`)).join("")
      + (m.thumbs ?? []).map((u) => `<img class="pv" src="${u}" alt="screenshot">`).join("");
    const named = KT.refsIn([text]);
    const cards = [...named.keys.map((k) => jiraCard(teamsRefs.jira.get(k))), ...named.prs.map((u) => prCard(teamsRefs.prs.get(u)))].filter(Boolean).slice(0, 3).join("");
    // Reactions per emoji: how many, by whom, the owner's among them.
    const rx = new Map();
    for (const r of m.reactions ?? []) { const e = rx.get(r.type) ?? { n: 0, mine: false, by: [] }; e.n++; e.mine ||= r.mine; if (r.by) e.by.push(r.mine ? "You" : r.by); rx.set(r.type, e); }
    const bar = mid && !m.pending ? `<div class="tm-react">${REACT.map((r) => `<button type="button" data-react="${r}" title="React with ${r}">${r}</button>`).join("")}<button type="button" data-react-more title="More">＋</button>`
      + `<button type="button" class="tm-sess" data-msession title="A Claude session on this message">Session from here</button></div>` : "";
    return `<div class="tm${mineMsg(m) ? " mine" : ""}${m.pending ? " pending" : ""}"${mid ? ` data-mid="${esc(mid)}"` : ""} title="${esc(hm(Date.parse(m.ts)))}">${bar}`
      + (text ? `<div class="tm-b">${KT.richText(text, { mentions: m.mentionsMe ?? [], refs: teamsRefs.jira })}</div>` : "")
      + (pics ? `<div class="tm-pics">${pics}</div>` : "") + cards + (m.pending ? '<span class="tm-pend">sending…</span>' : "")
      + `${rx.size ? `<div class="tm-rs">${[...rx].map(([t, e]) => `<button type="button" class="tm-r${e.mine ? " mine" : ""}" ${e.mine ? `data-unreact="${t}"` : `data-react="${t}"`} title="${esc((e.by.length ? e.by.join(", ") : `${e.n}`) + (e.mine ? " — a click takes yours back" : " — a click adds yours"))}">${t}${e.n > 1 ? ` <span>${e.n}</span>` : ""}</button>`).join("")}</div>` : ""}</div>`;
  }
  // The thread stays at its end while he reads there, whatever moves it: a message drawn, the reply cards coming in
  // under it after the message (the log's box shrinks — computed at the next draw, he no longer stood "at the end" and
  // the next message stayed hidden under the cards), a picture loading. Scrolled up, it stays where he is.
  let teamsPinned = true;
  const pinTeamsLog = () => { if (teamsPinned) { const log = $("oTLog"); log.scrollTop = log.scrollHeight; } };
  $("oTLog").addEventListener("scroll", () => { const log = $("oTLog"); teamsPinned = log.scrollHeight - log.scrollTop - log.clientHeight < 60; }, { passive: true });
  new ResizeObserver(pinTeamsLog).observe($("oTLog"));
  $("oTLog").addEventListener("load", (e) => { if (e.target.tagName === "IMG") pinTeamsLog(); }, true);
  function drawTeamsThread() {
    drawTeamsHead();
    layoutTeams();
    const log = $("oTLog");
    // Runs: one sender's messages in a row under one name, time and face; the owner's on the right.
    const runs = KT.runsOf([...teamsThreadOf(teamsSel), ...teamsSending.filter((p) => p.chatId === teamsSel)], { mine: mineMsg, who: (m) => (mineMsg(m) ? "You" : m.sender || "Unknown") });
    let day = null, h = "";
    for (const r of runs) {
      if (dayOf(r.ts) !== day) { day = dayOf(r.ts); h += `<div class="tl-day">${esc(dayLabel(r.ts))}</div>`; }
      h += `<div class="tl-run${r.mine ? " mine" : ""}">${r.mine ? "" : avatar(r.sender)}<div class="tl-rb"><div class="tl-who">${esc(r.sender)} <span>${esc(hm(Date.parse(r.ts)))}</span></div>`
        + `<div class="tl-msgs">${r.msgs.map(messageHtml).join("")}</div></div></div>`;
    }
    // Only when it changed: a GIF drawn again would start over.
    setHTML(log, h || `<div class="tl-empty">${teamsMsgs.has(teamsSel) ? "No messages in the last weeks." : "Loading…"}</div>`);
    for (const img of log.querySelectorAll("img[data-tpic]:not([src])")) {
      const src = img.dataset.tpic;
      if (teamsPics.has(src)) continue;
      teamsPics.set(src, "");
      vscode.postMessage({ type: "orbit:teamsImage", src });
    }
    pinTeamsLog();
    drawTeamsChips();
    drawTeamsCtx();
  }
  // ── What the station reads for what it shows (api/teamsTab.js): the open chat's read — its replies in the owner's
  // voice while the last message is someone else's — and its context while the column shows, each once per last
  // message; the Jira issues and pull requests its thread names. Nothing for a chat that is not on screen. ──
  const keyOfMsg = (m) => m?.id ?? m?.messageId ?? m?.ts ?? null;
  function teamsWant() {
    if (!teamsSel || !stationOpen("teams") || (device === "phone" && !$("oTeams").classList.contains("chat-open"))) return;
    const list = teamsMsgs.get(teamsSel);
    if (!list?.length) return; // its thread first
    const last = list.at(-1), key = keyOfMsg(last);
    // asked for this last message already (a failure: again after two minutes)
    const had = (st) => st && (st.busy || (st.key === key && !(st.error && Date.now() - st.at > 120_000)));
    const ins = teamsInsights.get(teamsSel);
    if (repliesDue(last) && !had(ins)) {
      teamsInsights.set(teamsSel, { key, busy: true });
      vscode.postMessage({ type: "orbit:teamsInsight", chatId: teamsSel });
    }
    const cx = teamsContexts.get(teamsSel);
    if (ctxShown() && !had(cx)) {
      teamsContexts.set(teamsSel, { key, busy: true });
      vscode.postMessage({ type: "orbit:teamsContext", chatId: teamsSel });
    }
    askRefs(list.map(textOf));
  }
  function askRefs(texts) {
    const { keys, prs } = KT.refsIn(texts), now = Date.now();
    const due = (map, k) => !map.has(k) && now - (refsAsked.get(k) ?? 0) > 120_000;
    const k2 = keys.filter((k) => due(teamsRefs.jira, k)).slice(0, 12), p2 = prs.filter((u) => due(teamsRefs.prs, u)).slice(0, 6);
    if (!k2.length && !p2.length) return;
    for (const k of [...k2, ...p2]) refsAsked.set(k, now);
    vscode.postMessage({ type: "orbit:teamsRefs", keys: k2, prs: p2 });
  }
  // The reply cards over the composer: while the last message is someone else's and not older than three days, its three
  // replies in the owner's voice, side by side, each labelled with what it does. A click or Alt+1–3 fills the composer
  // (he sends — the draft's coaching follows what he does with it); DE · EN asks them in that language, ↻ three others.
  const REPLY_DAYS = 3, REPLY_KIND = { answer: "Answer", ask: "Ask back", take: "Take it", pass: "Hand on" };
  const LANGS = [["German", "DE"], ["English", "EN"]];
  const repliesDue = (last) => !!last && !mineMsg(last) && Date.now() - Date.parse(last.ts) < REPLY_DAYS * 86_400_000;
  function drawTeamsChips() {
    const el = $("oTChips"), last = (teamsMsgs.get(teamsSel) ?? []).at(-1), st = teamsInsights.get(teamsSel);
    let h = "";
    if (repliesDue(last) && st && !teamsSending.some((p) => p.chatId === teamsSel)) {
      const ins = st.insight;
      if (st.error) h = `<div class="tl-rhead"><span class="lbl">In your voice</span><span class="wait">no replies: ${esc(st.error)}</span></div>`;
      else if (ins?.replies?.length) {
        const who = ins.incoming?.sender ?? chatName(chatOf(teamsSel)), about = ins.why || ins.topic;
        const langs = LANGS.map(([lang, short]) => `<button type="button" data-lang="${lang}"${ins.lang === lang ? ' class="on" aria-pressed="true"' : ""}${st.busy ? " disabled" : ""} title="The replies in ${lang}">${short}</button>`).join("");
        h = `<div class="tl-rhead"><span class="lbl">In your voice</span><span class="who">${st.busy ? "writing new ones…" : `${esc(who)} waits${about ? ` · <b>${esc(about)}</b>` : ""}`}</span>`
          + `<span class="tl-rlang">${langs}</span><button type="button" class="tl-ragain" data-again${st.busy ? " disabled" : ""} title="Three other replies" aria-label="Three other replies">↻</button></div>`
          + `<div class="tl-cards${st.busy ? " busy" : ""}">${ins.replies.map((r, i) => `<button type="button" class="tl-card" data-reply="${i}"${st.busy ? " disabled" : ""}>`
          + `<span class="k">${esc(REPLY_KIND[r.kind] ?? "Reply")}<i>Alt+${i + 1}</i></span><span class="tx">${esc(r.text)}</span><span class="full">${esc(r.text)}</span></button>`).join("")}</div>`;
      } else if (st.busy) h = '<div class="tl-rhead"><span class="lbl">In your voice</span><span class="wait">reading the chat…</span></div>';
    }
    el.hidden = !h;
    setHTML(el, h);
  }
  // The whole reply over its card on hover, only where its two lines cut it (measured then: a hidden station has no height).
  $("oTChips").addEventListener("mouseover", (e) => {
    const c = e.target.closest(".tl-card"), tx = c?.querySelector(".tx");
    if (tx) c.classList.toggle("cut", tx.scrollHeight > tx.clientHeight + 1);
  });
  // A reply into the composer, as a draft: sent as it is, it was right; edited, his words correct it (api/teamsTab.js
  // /teams/send's coaching).
  function takeReply(i) {
    const st = teamsInsights.get(teamsSel), r = st?.insight?.replies?.[i];
    if (!r || st.busy) return false;
    $("oTMsg").value = r.text;
    composed();
    $("oTMsg").focus();
    teamsDraftMeta = { draftReplyId: r.id, draftOriginal: r.text, draftIncoming: st.insight.incoming?.message ?? "", draftIncomingSender: st.insight.incoming?.sender ?? null };
    $("oTNote").textContent = "In your voice — edit it if you like, then send";
    return true;
  }
  // The replies asked again — in a language, or three others: the cards stay, dimmed, until the new ones come.
  function askReplies({ lang = null, again = false }) {
    const st = teamsInsights.get(teamsSel), last = (teamsMsgs.get(teamsSel) ?? []).at(-1);
    if (!st?.insight || st.busy) return;
    teamsInsights.set(teamsSel, { key: keyOfMsg(last), busy: true, insight: st.insight });
    vscode.postMessage({ type: "orbit:teamsInsight", chatId: teamsSel, lang: lang ?? st.insight.lang ?? undefined, again });
    drawTeamsChips();
  }
  // What the assistant knows about the chat, beside it: the topic, the net's facts by trust, the code, what it names,
  // the person. A section with nothing is left out.
  const TRUST_DOT = { confirmed: "confirmed", plain: "unchecked", doubtful: "doubtful" };
  const shortDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  function drawTeamsCtx() {
    if (!ctxShown()) return;
    const box = $("oTCtx"), c = chatOf(teamsSel), st = teamsContexts.get(teamsSel);
    const head = device === "phone" ? '<div class="tl-ctxhead"><button type="button" data-ctxclose>← Back to the chat</button></div>' : "";
    if (!c || (!st && !teamsMsgs.has(teamsSel))) { setHTML(box, `${head}<div class="wait">Open a chat to see what ${esc(Who())} knows about it.</div>`); return; }
    if (!st || st.busy) { setHTML(box, `${head}<div class="wait">${esc(Who())} reads what it knows about this chat…</div>`); return; }
    if (st.error) { setHTML(box, `${head}<div class="wait">No context: ${esc(st.error)}</div>`); return; }
    const x = st.context, parts = [];
    if (x.topic) parts.push(`<div class="tl-topic"><b>${esc(x.topic.title)}</b><span>${esc(x.topic.about)} · from the knowledge net and the atlas</span></div>`);
    if (x.facts.length) parts.push(`<section><h3>What the net knows <em>${x.facts.length} fact${x.facts.length === 1 ? "" : "s"}</em></h3>${x.facts.map((f) => `<div class="tl-fact"><i class="${esc(f.trust)}" title="${esc(TRUST_DOT[f.trust] ?? f.trust)}"></i><div><div class="tx" title="A click shows all of it">${factHTML(f.text)}</div>`
      + `<div class="src">${[f.source, f.at && shortDate(f.at), f.said].filter(Boolean).map(esc).join(" · ")}</div></div></div>`).join("")}</section>`);
    if (x.code.length) parts.push(`<section><h3>In the code</h3>${x.code.map((u) => `<div class="tl-mini" title="${esc(u.key)}"><div class="k"><span>${esc(u.where)}</span></div><div class="ttl">${esc(u.name)}</div>${u.summary ? `<div class="sub">${esc(cut(u.summary, 160))}</div>` : ""}</div>`).join("")}</section>`);
    const named = [...x.mentioned.jira.map((r) => `<div class="tl-mini"${r.url ? ` data-href="${esc(r.url)}"` : ""}><div class="k"><span>${esc(r.key)}</span>${r.status ? `<span class="tm-st ${KT.statusTone(r)}">${esc(r.status)}</span>` : ""}</div>${r.title ? `<div class="ttl">${esc(r.title)}</div>` : ""}</div>`),
      ...x.mentioned.prs.map((p) => `<div class="tl-mini" data-href="${esc(p.url)}"><div class="k"><span>PR #${esc(p.number)}</span><span>${prPills(p)}</span></div><div class="ttl">${esc(p.title)}</div>${prSessionButton(p)}</div>`)];
    if (named.length) parts.push(`<section><h3>Mentioned here</h3>${named.join("")}</section>`);
    const p = x.person;
    if (p) {
      const oneOnOne = c.isGroup ? teamsChats.find((o) => !o.isGroup && KT.nameKey(chatName(o)) === KT.nameKey(p.name)) : null;
      const line = [p.role, p.owns?.length ? `owns ${p.owns.join(", ")}` : null].filter(Boolean).join(" · ");
      const stats = (p.commitsWeek ? `<span><b>${p.commitsWeek}</b> commit${p.commitsWeek === 1 ? "" : "s"} this week</span>` : "")
        + (p.openCount ? `<span title="${esc(p.openTickets.map((t) => `${t.key} ${t.title}`).join("\n"))}"><b>${p.openCount}</b> open ticket${p.openCount === 1 ? "" : "s"}</span>` : "")
        + (oneOnOne ? `<span>last 1:1 · ${esc(listWhen(oneOnOne.lastTs))}</span>` : "");
      if (line || stats) parts.push(`<section><h3>${esc(p.name)}</h3><div class="tl-person">${avatar(p.name, "lg")}<b>${esc(p.name)}</b><span>${esc(line || (c.isGroup ? "wrote last here" : "1:1"))}</span></div>${stats ? `<div class="tl-stats">${stats}</div>` : ""}</section>`);
    }
    setHTML(box, head + (parts.join("") || `<div class="wait">${esc(Who())} knows nothing more about this chat.</div>`));
  }
  $("oTChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-reply], [data-lang], [data-again]");
    if (!b || b.disabled) return;
    if (b.dataset.reply != null) takeReply(Number(b.dataset.reply));
    else if (b.dataset.lang) { if (!b.classList.contains("on")) askReplies({ lang: b.dataset.lang }); }
    else askReplies({ again: true });
  });
  // Alt+1–3 takes a reply while the Teams station shows its cards — also from the composer.
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !/^[1-3]$/.test(e.key) || !stationOpen("teams") || $("oTChips").hidden) return;
    if (takeReply(Number(e.key) - 1)) e.preventDefault();
  });
  // A fact as the notes write it: its **bold** and `code` drawn, nothing else (escaped first, so no markup of its own).
  const factHTML = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // ── A Claude session from the chat (api/teamsTab.js /teams/session-draft, /teams/session-brief): the head's Session, a
  // pull request's "Review in a session", a message's "Session from here". The popover offers the task and the
  // repository Kepler thinks it belongs to; Start (Enter) has the host start it as New session does and the page goes
  // into its chat; Esc closes the popover and nothing else. A failure stays in the popover. ──
  let sess = null; // { ask, chatId, pr, messageId, typed, busy }
  function openSession({ pr = null, messageId = null } = {}) {
    if (!teamsSel) return;
    sess = { ask: `s${Date.now().toString(36)}`, chatId: teamsSel, pr, messageId, typed: false, busy: false };
    const el = $("oTSess");
    el.innerHTML = `<div class="ov" data-sessbg><div class="ovbox" role="dialog" aria-modal="true" aria-label="Start a Claude session">`
      + `<div class="ovhead"><span class="ovt">${pr ? "Review in a session" : "Start a session"}</span><button type="button" class="ib bare" data-sessclose aria-label="Close (Esc)" title="Close (Esc)">×</button></div>`
      + `<div class="ovbody"><label>Task<textarea id="oTSessTask" rows="5" placeholder="Reading the chat…"></textarea></label>`
      + `<label>Repository<select id="oTSessRepo" disabled><option value="">Reading…</option></select></label>`
      + `<p class="hint">The chat's last 40 messages go along, as data${pr ? ", and the pull request's facts" : ""}. It starts on your last model, effort and mode. Enter starts, Shift+Enter is a new line.</p></div>`
      + `<div class="ovfoot"><span class="err" id="oTSessErr"></span><button type="button" class="btn" data-sessclose>Cancel</button><button type="button" class="btn primary" data-sessgo disabled>Start</button></div></div></div>`;
    el.hidden = false;
    $("oTSessTask").addEventListener("input", () => { if (sess) sess.typed = true; });
    $("oTSessTask").focus();
    vscode.postMessage({ type: "orbit:teamsSessionDraft", ask: sess.ask, chatId: teamsSel, pr, messageId });
  }
  function closeSession() {
    sess = null;
    $("oTSess").hidden = true;
    $("oTSess").innerHTML = "";
  }
  function startSession() {
    if (!sess || sess.busy) return;
    const task = $("oTSessTask").value.trim();
    if (!task) { $("oTSessErr").textContent = "Say what the session should do."; return; }
    sess.busy = true;
    const go = $("oTSess").querySelector("[data-sessgo]");
    go.disabled = true;
    go.textContent = "Starting…";
    $("oTSessErr").textContent = "";
    vscode.postMessage({ type: "orbit:teamsSession", ask: sess.ask, chatId: sess.chatId, task, repo: $("oTSessRepo").value || null, messageId: sess.messageId, pr: sess.pr });
  }
  function onSession(m) {
    if (!sess || m.ask !== sess.ask) return; // one closed meanwhile, or another's
    if (m.type === "orbit:teamsSessionStarted") { closeSession(); return; }
    const err = $("oTSessErr"), go = $("oTSess").querySelector("[data-sessgo]");
    if (m.type === "orbit:teamsSessionFailed") { sess.busy = false; go.disabled = false; go.textContent = "Start"; err.textContent = `Not started: ${m.error}`; return; }
    // the draft: the task (unless he typed already), the checkouts, the likely one
    if (m.error) { err.textContent = `No draft: ${m.error}`; go.disabled = false; $("oTSessRepo").disabled = false; $("oTSessRepo").innerHTML = '<option value="">None — the first repository folder</option>'; return; }
    const d = m.draft, box = $("oTSessTask"), sel = $("oTSessRepo");
    if (!sess.typed) { box.value = d.task; box.placeholder = "What should the session do?"; }
    sel.innerHTML = '<option value="">None — the first repository folder</option>'
      + d.repos.map((r) => `<option value="${esc(r.path)}"${r.path === d.repo ? " selected" : ""} title="${esc(r.path)}">${esc(r.label)}</option>`).join("");
    sel.disabled = false;
    go.disabled = false;
  }
  $("oTSess").addEventListener("click", (e) => {
    if (e.target.closest("[data-sessgo]")) { startSession(); return; }
    if (e.target.closest("[data-sessclose]") || e.target.hasAttribute?.("data-sessbg")) closeSession();
  });
  $("oTSess").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSession(); return; }
    if (e.key === "Enter" && !e.shiftKey && (e.target.id === "oTSessTask" || e.target.id === "oTSessRepo")) { e.preventDefault(); startSession(); }
  });
  $("oTCtx").addEventListener("click", (e) => {
    const prs = e.target.closest("[data-prsession]");
    if (prs) { openSession({ pr: prs.dataset.prsession }); return; }
    if (e.target.closest("[data-ctxclose]")) { teamsCtxPhone = false; layoutTeams(); drawTeamsHead(); return; }
    const fact = e.target.closest(".tl-fact .tx");
    if (fact) { fact.classList.toggle("open"); return; }
    const a = e.target.closest("[data-href]");
    if (a) vscode.postMessage({ type: "openLink", url: a.dataset.href });
  });
  function drawStation() { drawAside(); }
  // The Teams pane, on a chat (else the one open last, else the latest that waits for nothing): what waits is in the
  // stories, not opened (and so read) unasked.
  function zoomTeams(chatId, from) {
    const latest = teamsChats.slice().sort((a, b) => b.lastTs.localeCompare(a.lastTs)), first = latest.find((c) => !teamsWaits(c)) ?? latest[0];
    // the zoom first, from the card while it stands: opened, the chat is read and its card goes
    zoomIn({ key: "teams", station: "teams" }, from);
    // The phone: the list first, a chat when one is asked for (its own screen); touch: no keyboard unasked.
    if (device === "phone") { if (chatId) openTeamsChat(chatId); else { $("oTeams").classList.remove("chat-open"); drawTeamsList(); } return; }
    pickChat(chatId ?? teamsSel ?? first?.chatId ?? null);
    if (!device && !restoring) setTimeout(() => $("oTMsg").focus(), reduce ? 0 : 460); // not when the desk reopens it
  }
  // The phone's Teams: a chat over the list, Back to the list.
  function openTeamsChat(id) { pickChat(id); $("oTeams").classList.add("chat-open"); reportChrome(); teamsWant(); }
  const closeTeamsChat = () => { $("oTeams").classList.remove("chat-open"); teamsCtxPhone = false; layoutTeams(); closePicker(); document.activeElement?.blur?.(); drawTeamsList(); reportChrome(); };
  function pickChat(id) {
    if (teamsSel !== id) { teamsDraftMeta = null; $("oTNote").textContent = ""; teamsImages = []; drawTray(); closePicker(); if (sess) closeSession(); teamsPinned = true; $("oTHead").classList.remove("more"); }
    teamsSel = id;
    save();
    const c = chatOf(id);
    if (c) { teamsSeen[id] = c.lastTs; vscode.postMessage({ type: "orbit:teamsOpen", chatId: id, ts: c.lastTs }); }
    drawTeamsList();
    drawTeamsThread();
    teamsWant();
    show();
  }
  // Screenshots pasted (or dropped) into the composer go with the text as pictures (≤ 6, the endpoint's limit).
  let teamsImages = [];
  function addTeamsImage(file) {
    if (!/^image\//.test(file?.type ?? "") || teamsImages.length >= 6) return;
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      teamsImages.push({ type: file.type, name: file.name || `screenshot-${teamsImages.length + 1}.png`, url, data: url.slice(url.indexOf(",") + 1) });
      drawTray();
    };
    r.readAsDataURL(file);
  }
  function drawTray() {
    $("oTTray").innerHTML = teamsImages.map((img, i) => `<span class="tt"><img src="${img.url}" alt="screenshot ${i + 1}" data-tview><button type="button" data-trm="${i}" aria-label="Remove the screenshot">×</button></span>`).join("");
    $("oTTray").hidden = !teamsImages.length;
  }
  function teamsSend() {
    const box = $("oTMsg"), text = box.value.trim(), images = teamsImages;
    if ((!text && !images.length) || !teamsSel) return;
    teamsSending.push({ chatId: teamsSel, ts: new Date().toISOString(), message: text, thumbs: images.map((i) => i.url), images, action: "manual-reply", pending: true });
    vscode.postMessage({ type: "orbit:teamsSend", chatId: teamsSel, text, draft: teamsDraftMeta, images: images.map(({ type, name, data }) => ({ type, name, data })) });
    teamsImages = [];
    drawTray();
    box.value = "";
    composed();
    teamsDraftMeta = null;
    $("oTNote").textContent = "";
    teamsPinned = true; // what he sent, in sight
    drawTeamsThread();
  }
  $("oTList").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tchip-t]");
    if (chip) { teamsChip = chip.dataset.tchipT; save(); drawTeamsList(); $("oTList").scrollTop = 0; return; }
    if (e.target.closest("[data-newgroup]")) { editGroupName(null); return; }
    const del = e.target.closest("[data-del]");
    if (del) { teamsGroups = teamsGroups.filter((g) => g.id !== del.dataset.del); saveGroups(); drawTeamsList(); return; }
    const ren = e.target.closest("[data-ren]");
    if (ren) { editGroupName(ren.dataset.ren); return; }
    const head = e.target.closest("[data-toggle]");
    if (head) { const g = teamsGroups.find((x) => x.id === head.dataset.toggle); if (g) { g.open = g.open === false; saveGroups(); drawTeamsList(); } return; }
    const b = e.target.closest("[data-chat]");
    if (b && device === "phone") openTeamsChat(b.dataset.chat);
    else if (b) { pickChat(b.dataset.chat); if (!device) $("oTMsg").focus(); }
  });
  // A story: its chat opened (the phone: its own screen). A wheel scrolls the row sideways.
  $("oTStories").addEventListener("click", (e) => {
    const b = e.target.closest("[data-story]");
    if (!b) return;
    if (device === "phone") openTeamsChat(b.dataset.story);
    else { pickChat(b.dataset.story); if (!device) $("oTMsg").focus(); }
  });
  $("oTStories").addEventListener("wheel", (e) => {
    if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    e.currentTarget.scrollLeft += e.deltaY;
  }, { passive: false });
  $("oTList").addEventListener("dblclick", (e) => { const r = e.target.closest("[data-rename]"); if (r) { e.preventDefault(); editGroupName(r.dataset.rename); } });
  // Dragged: a chat — into a group, onto a chat in one (its place: before it, or after it in its lower half), back under
  // Chats — or a group by its head, before another (or last, on Chats).
  let dragGroup = null;
  const marks = () => $("oTList").querySelectorAll(".drop, .drop-before, .drop-after");
  const clearMarks = () => { for (const x of marks()) x.classList.remove("drop", "drop-before", "drop-after"); };
  $("oTList").addEventListener("dragstart", (e) => {
    const gh = e.target.closest?.("header[data-toggle]"), b = e.target.closest?.("[data-chat]");
    if (gh) dragGroup = gh.dataset.toggle;
    else if (b) dragChat = b.dataset.chat;
    else return;
    listBusy = true;
    e.dataTransfer.setData("text/plain", dragGroup ?? dragChat);
    e.dataTransfer.effectAllowed = "move";
    (gh?.closest(".tl-sec") ?? b).classList.add("dragging");
  });
  // Where a drop lands: [group section, the chat it is dropped on and whether after it].
  function dropAt(e) {
    const sec = e.target.closest?.("[data-drop]");
    if (!sec) return null;
    const onChat = dragChat && sec.dataset.drop ? e.target.closest("[data-chat]") : null;
    const after = onChat ? e.clientY > onChat.getBoundingClientRect().top + onChat.offsetHeight / 2 : false;
    return { sec, onChat: onChat && onChat.dataset.chat !== dragChat ? onChat : null, after };
  }
  $("oTList").addEventListener("dragover", (e) => {
    const at = (dragChat || dragGroup) && dropAt(e);
    if (!at) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    clearMarks();
    if (dragGroup) at.sec.classList.add(at.sec.dataset.drop && at.sec.dataset.drop !== dragGroup ? "drop-before" : "drop-after");
    else if (at.onChat) at.onChat.classList.add(at.after ? "drop-after" : "drop-before");
    else at.sec.classList.add("drop");
  });
  $("oTList").addEventListener("drop", (e) => {
    const at = (dragChat || dragGroup) && dropAt(e);
    if (!at) return;
    e.preventDefault();
    const to = at.sec.dataset.drop;
    if (dragGroup) {
      const moving = teamsGroups.find((g) => g.id === dragGroup);
      if (!moving || to === dragGroup) return;
      teamsGroups = teamsGroups.filter((g) => g !== moving);
      const i = to ? teamsGroups.findIndex((g) => g.id === to) : -1;
      teamsGroups.splice(i < 0 ? teamsGroups.length : i, 0, moving);
    } else {
      for (const g of teamsGroups) g.chats = g.chats.filter((id) => id !== dragChat);
      const g = teamsGroups.find((x) => x.id === to); // none: back under Chats
      if (g) {
        const i = at.onChat ? g.chats.indexOf(at.onChat.dataset.chat) : -1;
        g.chats.splice(i < 0 ? g.chats.length : i + (at.after ? 1 : 0), 0, dragChat);
        g.open = true;
      }
    }
    saveGroups();
  });
  $("oTList").addEventListener("dragend", () => { dragChat = null; dragGroup = null; listBusy = false; clearMarks(); drawTeamsList(); });
  $("oTLog").addEventListener("click", (e) => {
    // a session: a pull request's review (its card opens it on a click elsewhere), or the message the bar is on
    const prs = e.target.closest("[data-prsession]");
    if (prs) { openSession({ pr: prs.dataset.prsession }); return; }
    const ms = e.target.closest("[data-msession]")?.closest("[data-mid]");
    if (ms) { openSession({ messageId: ms.dataset.mid }); return; }
    const a = e.target.closest("[data-href]");
    if (a) { e.preventDefault(); vscode.postMessage({ type: "openLink", url: a.dataset.href }); return; }
    const rb = e.target.closest("[data-react], [data-react-more], [data-unreact]"), mid = rb?.closest("[data-mid]")?.dataset.mid;
    if (rb && mid) {
      if (rb.dataset.unreact) react(mid, rb.dataset.unreact, true);
      else if (rb.hasAttribute("data-react-more")) openPicker({ mid });
      else react(mid, rb.dataset.react, (teamsMsgs.get(teamsSel) ?? []).find((x) => midOf(x) === mid)?.reactions?.some((x) => x.mine && x.type === rb.dataset.react));
      return;
    }
    const img = e.target.closest("img.pv");
    if (img?.src) window.keplerChat?.showPicture(img.src);
  });
  $("oTMsg").addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(addTeamsImage);
  });
  const tcomp = $("oTMsg").closest(".tl-comp");
  tcomp.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  tcomp.addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    files.forEach(addTeamsImage);
  });
  $("oTTray").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-trm]");
    if (rm) { teamsImages.splice(Number(rm.dataset.trm), 1); drawTray(); return; }
    const v = e.target.closest("[data-tview]");
    if (v) window.keplerChat?.showPicture(v.src);
  });
  $("oTEmoji").addEventListener("click", (e) => { e.stopPropagation(); if ($("oTPick").hidden || pickFor !== "compose") openPicker("compose"); else closePicker(); });
  $("oTPick").addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("[data-emo]");
    if (!b) return;
    if (pickFor === "compose") insertAtCaret(b.dataset.emo);
    else if (pickFor?.mid) react(pickFor.mid, b.dataset.emo, false);
    closePicker();
  });
  document.addEventListener("click", (e) => { if (!$("oTPick").hidden && !e.target.closest("#oTPick, [data-react-more]")) closePicker(); });
  $("oTMsg").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); teamsSend(); } });
  // What the composer holds: while he writes himself (or took a reply in), the reply cards step aside on the phone — the
  // keyboard leaves room for the chat or the cards, not both —, and there the field grows with its lines, up to five.
  function composed() {
    const box = $("oTMsg");
    box.closest(".tl-comp").classList.toggle("typing", !!box.value.trim());
    if (device === "phone") { box.style.height = "0px"; box.style.height = `${Math.max(40, Math.min(120, box.scrollHeight + 2))}px`; } // from nothing: "auto" would measure its two rows
  }
  $("oTMsg").addEventListener("input", composed);
  $("oTSend").addEventListener("click", teamsSend);
  $("oTHead").addEventListener("click", (e) => {
    // The phone's ⋯: the head's buttons under it; any of them, or back, folds them away again.
    if (e.target.closest("[data-tmore]")) { $("oTHead").classList.toggle("more"); return; }
    $("oTHead").classList.remove("more");
    if (e.target.closest("[data-tback]")) { closeTeamsChat(); return; }
    if (e.target.closest("[data-tsession]")) { openSession(); return; }
    // Context: what the assistant knows beside the chat — on or off (the PC keeps the choice), on the phone over it.
    if (e.target.closest("[data-ctx]")) {
      if (device === "phone") teamsCtxPhone = !teamsCtxPhone;
      else { teamsCtxPref = !ctxShown(); save(); }
      layoutTeams();
      drawTeamsHead();
      drawTeamsCtx();
      teamsWant();
      return;
    }
    const c = chatOf(teamsSel);
    if (e.target.closest("[data-remove]") && c) vscode.postMessage({ type: "orbit:teamsRemove", chatId: c.chatId, name: chatName(c), group: !!c.isGroup });
    if (e.target.closest("[data-mute]") && c) teamsMute(c);
  });
  // Muted or heard again: at once here (the chats' next read from Teams takes seconds), Kepler keeps it.
  function teamsMute(c) {
    c.muted = !c.muted;
    vscode.postMessage({ type: "orbit:teamsMute", chatId: c.chatId, muted: c.muted });
    onTeams({ type: "orbit:teams", chats: teamsChats });
    drawTeamsThread();
  }
  $("oTDraft").addEventListener("click", () => {
    if (!teamsSel) return;
    $("oTDraft").disabled = true;
    $("oTNote").textContent = `${Who()} writes a draft…`;
    vscode.postMessage({ type: "orbit:teamsDraft", chatId: teamsSel });
  });
  function onTeams(m) {
    switch (m.type) {
      case "orbit:teams":
        teamsChats = m.chats ?? [];
        drawStation();
        reportChrome(); // the app's Teams tab: only with chats
        show();
        if (stationOpen("teams")) drawTeamsList();
        settingsStation.render(); // its muted chats
        if (!restored && focused === "teams" && teamsChats.length) { restored = true; zoomTeams(teamsSel); }
        deskRestore();
        break;
      case "orbit:teamsThread":
        teamsMsgs.set(m.chatId, m.messages ?? []);
        // a pending message stays until the thread has it
        teamsSending = teamsSending.filter((p) => !(p.chatId === m.chatId && (m.messages ?? []).some((x) => mineMsg(x) && (x.message || "").trim() === p.message))
          && Date.now() - Date.parse(p.ts) < 120_000);
        if (m.chatId === teamsSel) { drawTeamsThread(); teamsWant(); }
        break;
      case "orbit:teamsSendFailed": {
        const lost = teamsSending.find((p) => p.chatId === m.chatId && p.message === m.text);
        teamsSending = teamsSending.filter((p) => p !== lost);
        if (m.chatId === teamsSel && !$("oTMsg").value.trim()) { $("oTMsg").value = m.text; composed(); }
        if (m.chatId === teamsSel && lost?.images?.length && !teamsImages.length) { teamsImages = lost.images; drawTray(); }
        drawTeamsThread();
        break;
      }
      // The read of a chat (its reply chips) and its context: kept for the last message they were asked at.
      case "orbit:teamsInsight":
      case "orbit:teamsContext": {
        const map = m.type === "orbit:teamsInsight" ? teamsInsights : teamsContexts, prev = map.get(m.chatId), asked = prev?.key ?? null;
        // Replies asked again that failed: the ones shown stay, the note says why.
        if (m.error && prev?.insight) {
          map.set(m.chatId, { key: asked, insight: prev.insight });
          if (m.chatId === teamsSel) $("oTNote").textContent = `No other replies: ${m.error}`;
        }
        // A read ahead was asked with no key: the insight names the last message it read.
        else map.set(m.chatId, m.error ? { key: asked, error: m.error, at: Date.now() } : { key: m.insight?.key ?? asked, [m.type === "orbit:teamsInsight" ? "insight" : "context"]: m.insight ?? m.context });
        if (m.chatId !== teamsSel) break;
        drawTeamsChips();
        drawTeamsCtx();
        teamsWant(); // a message came while it was read: that one next
        break;
      }
      case "orbit:teamsRefs": {
        if (m.failed) break; // asked again in a while (refsAsked)
        let named = false;
        for (const [k, r] of Object.entries(m.jira ?? {})) { teamsRefs.jira.set(k, r); named ||= !!r; }
        for (const [u, r] of Object.entries(m.prs ?? {})) { teamsRefs.prs.set(u, r); named ||= !!r; }
        if (named && stationOpen("teams")) drawTeamsThread();
        break;
      }
      // Hidden or left (the owner's word, the extension's modal): off the list at once; a left chat out of the owner's groups too.
      case "orbit:teamsGone": {
        teamsChats = teamsChats.filter((c) => c.chatId !== m.chatId);
        if (m.left) { for (const g of teamsGroups) g.chats = g.chats.filter((id) => id !== m.chatId); saveGroups(); }
        if (teamsSel === m.chatId) {
          teamsSel = null;
          const next = teamsChats.find(teamsWaits) ?? teamsChats[0];
          if (next) pickChat(next.chatId); else { drawTeamsList(); drawTeamsThread(); }
        } else drawTeamsList();
        show();
        break;
      }
      case "orbit:teamsGroups":
        teamsGroups = (m.groups ?? []).map((g) => ({ ...g, chats: Array.isArray(g.chats) ? g.chats : [] }));
        drawTeamsList();
        break;
      case "orbit:teamsDraft":
        $("oTDraft").disabled = false;
        if (m.chatId !== teamsSel) break;
        if (m.error) { $("oTNote").textContent = `No draft: ${m.error}`; break; }
        $("oTMsg").value = m.draft;
        composed();
        $("oTMsg").focus();
        teamsDraftMeta = { draftReplyId: m.draftReplyId, draftOriginal: m.draft, draftIncoming: m.incoming?.message ?? "", draftIncomingSender: m.incoming?.sender ?? null };
        $("oTNote").textContent = `The draft to ${m.incoming?.sender ?? "the last message"} — edit it, then send`;
        break;
      case "orbit:teamsImage":
        teamsPics.set(m.src, m.data);
        for (const img of document.querySelectorAll("img[data-tpic]")) if (img.dataset.tpic === m.src) { if (m.data) img.src = m.data; else img.remove(); }
        break;
    }
  }

  // ── the Backlog: a station like Teams — Kepler's own backlog as the Kepler view's tab draws it
  // (media/backlog.js), in a pane; the extension loads the board (every 15 s while it shows, every minute else for the
  // station's mark) and runs the edits. Only where Kepler has its backlog enabled. Its filters are kept over reloads. ──
  let blOn = false, blMark = "";
  const blKept = () => vscode.getState()?.backlog ?? {};
  const backlog = mountBacklog({
    root: $("oBlBoard"), sheet: $("oBlSheet"), overlay: $("oBlEpic"),
    post: (m) => vscode.postMessage({ ...m, type: `orbit:${m.type}` }),
    state: blKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), backlog: { ...blKept(), ...patch } }),
    active: () => stationOpen("backlog"),
    onCount: (mark) => { blMark = mark; drawStation(); },
  });
  function zoomBacklog(from) {
    zoomIn({ key: "backlog", station: "backlog" }, from);
    vscode.postMessage({ type: "orbit:backlogOpen" });
    backlog.render();
  }

  function onBacklog(m) {
    if (m.type === "orbit:board" && blOn !== m.data.enabled) {
      blOn = m.data.enabled;
      reportChrome(); // the app's Backlog tab: only with a board
      if (!blOn && stationOpen("backlog")) { if (docked()) deskStationClose("backlog"); else zoomOut(); }
      drawStation();
    }
    backlog.receive({ ...m, type: m.type.slice("orbit:".length) });
    if (!restored && focused === "backlog" && blOn) { restored = true; zoomBacklog(); }
    deskRestore();
  }

  // ── Kepler himself, to talk to ("we have nothing in the orbit to chat with Kepler" — the orbit took
  // the dashboard's place on the PC): a bar at the stage's bottom, always there (Ctrl+Space focuses it: VS Code's Ctrl+J
  // is its panel, the browsers' their downloads), and the owner's thread — the dashboard's, dashboard:owner — folding open above
  // it while the bar has the focus or he answers, away again on a click elsewhere or Esc. Its last 40 items load on the
  // first opening (orbit:keplerHistory; the host's ask still under way comes with them). Enter sends (orbit:keplerAsk,
  // /api/ask-deep in the host), Shift+Enter is a new line, pasted or dropped screenshots go along (≤ 6); the owner's tools show as
  // chips while he works, the owner's words stream in the chat's markdown (session.js md); each of the owner's messages can be read
  // aloud (orbit:keplerSpeak → /api/speak; played as session.js plays a turn's readout, the phone's player unlocked by a
  // silent WAV in the click). What he says on the owner's own comes in while the orbit shows (orbit:keplerProactive), set apart.
  // The mic: Kepler records on the PC (orbit:keplerDictate, as a chat's composer); on the phone its own recognizer.
  // Nothing of it moves at rest. ──
  const akRoot = $("oAsk"), akPanel = $("oAkPanel"), akLog = $("oAkLog"), akMsg = $("oAkMsg"), akMic = $("oAkMic"), akSendB = $("oAkSend");
  const AK_MAX_IMAGES = 6;
  let akItems = [], akLoaded = false, akLoading = false, akBusy = null, akUnread = 0, akImages = [], akN = 0;
  const akNodes = new Map(); // item key → its element in the log
  // His tools as he calls them, by the system they reach (the dashboard's chips): Jira…, Memory…, else the tool's name.
  const TOOL_WORDS = [[/jira/i, "Jira"], [/confluence/i, "Confluence"], [/jenkins/i, "Jenkins"], [/azure|kql|containerapp/i, "Azure"], [/github|workflow/i, "GitHub"],
    [/teams/i, "Teams"], [/calendar|event/i, "Calendar"], [/mail/i, "Mail"], [/atlas/i, "Atlas"], [/repo|^(read|grep|glob)$/i, "Code"],
    [/memory|insight|entity|recallpast|knowledge/i, "Memory"], [/spotify|music|radio/i, "Music"], [/session/i, "Sessions"], [/^web/i, "Web"], [/bash|powershell/i, "Shell"]];
  const toolWord = (name) => { const bare = String(name ?? "").replace(/^mcp__.+?__/, ""); return TOOL_WORDS.find(([re]) => re.test(bare))?.[1] ?? bare; };
  function toolChips(it) {
    const runs = [];
    for (const t of it.tools ?? []) {
      const w = toolWord(t.name), last = runs.at(-1);
      if (last?.w === w) { last.n++; last.detail = t.detail; } else runs.push({ w, n: 1, detail: t.detail });
    }
    return runs.map((r, i) => `<span class="ak-tool${it.state === "streaming" && i === runs.length - 1 ? " on" : ""}" title="${esc(r.detail ?? "")}">${esc(r.w)}${r.n > 1 ? ` ×${r.n}` : ""}${it.state === "streaming" && i === runs.length - 1 ? "…" : ""}</span>`).join("");
  }
  const whenOf = (ts) => (ts ? new Date(ts).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "");
  // The assistant's pictures (a sketch it drew): its server's paths, each asked of the host once (orbit:keplerPicture)
  // and kept as a data URL; null while it comes, false when it did not.
  const akPics = new Map();
  function akPicsHTML(it) {
    const pics = (it.pictures ?? []).map((p) => {
      if (!akPics.has(p.url)) { akPics.set(p.url, null); vscode.postMessage({ type: "orbit:keplerPicture", src: p.url }); }
      const data = akPics.get(p.url), alt = esc(p.caption || "picture");
      return data ? `<img src="${data}" alt="${alt}" title="${alt}" data-akview>`
        : `<span class="ak-pic-wait">${data === false ? "The picture did not load" : "Loading the picture…"}</span>`;
    }).join("");
    return pics ? `<div class="ak-pics">${pics}</div>` : "";
  }
  function akHTML(it) {
    if (it.from === "owner") {
      const pics = (it.images ?? []).map((src, i) => `<img src="${src}" alt="screenshot ${i + 1}" data-akview>`).join("");
      return `${pics ? `<div class="ak-pics">${pics}</div>` : ""}${it.text ? `<div class="ak-b">${esc(it.text)}</div>` : ""}`;
    }
    const head = it.from === "proactive" ? `<div class="ak-lb">On his own${it.severity && it.severity !== "info" ? ` · ${esc(it.severity)}` : ""} · ${esc(whenOf(it.ts))}</div>` : "";
    const chips = it.tools?.length ? `<div class="ak-tools">${toolChips(it)}</div>` : "";
    const body = it.text ? `<div class="md">${window.keplerChat.md(it.text)}</div>`
      : it.state === "streaming" ? `<div class="ak-wait">${it.tools?.length ? "Working…" : `${esc(Who())} is on it…`}</div>` : "";
    const err = it.state === "error" ? `<div class="ak-err">${esc(it.error)}</div>` : "";
    const foot = it.state === "streaming" || !it.text ? "" : `<div class="ak-foot">${akSayHTML(it.key)}${it.deep ? '<span class="ak-deep" title="Deep work: a turn with his repos and tools">deep</span>' : ""}</div>`;
    return head + chips + body + akPicsHTML(it) + err + foot;
  }
  // One item drawn (made, or its content again); stuck to the end while he reads there.
  function akDraw(it) {
    const atEnd = akLog.scrollHeight - akLog.scrollTop - akLog.clientHeight < 48;
    let el = akNodes.get(it.key);
    if (!el) {
      el = document.createElement("div");
      el.dataset.key = it.key;
      akNodes.set(it.key, el);
      akLog.append(el);
    }
    el.className = `ak-e ${it.from}${it.state === "error" ? " bad" : ""}`;
    el.title = whenOf(it.ts);
    setHTML(el, akHTML(it));
    if (it.state !== "streaming") window.keplerChat?.drawDiagrams(el);
    if (atEnd) akLog.scrollTop = akLog.scrollHeight;
  }
  function akDrawAll() {
    akNodes.clear();
    akLog.textContent = "";
    if (!akItems.length) akLog.innerHTML = `<div class="ak-empty">${akLoading ? "Loading the thread…" : "Nothing said yet. Ask him anything — Enter sends."}</div>`;
    akItems.forEach(akDraw);
    akLog.scrollTop = akLog.scrollHeight;
  }
  // A streaming reply redraws at most every 100 ms.
  const akDirty = new Set();
  let akTimer = 0;
  function akSoon(it) {
    akDirty.add(it);
    akTimer ||= setTimeout(() => { akTimer = 0; for (const x of akDirty) akDraw(x); akDirty.clear(); }, 100);
  }
  function akDrawBar() {
    akRoot.classList.toggle("busy", !!akBusy);
    akSendB.disabled = !!akBusy;
    akSendB.title = akBusy ? `${Who()} is answering` : "Send (Enter)";
    const n = $("oAkNew");
    n.hidden = !akUnread || !akPanel.hidden;
    n.textContent = `${akUnread} new`;
  }
  function akFold(open) {
    if (open === !akPanel.hidden) return;
    akPanel.hidden = !open;
    akRoot.classList.toggle("open", open);
    if (open) {
      akUnread = 0;
      if (!akLoaded && !akLoading) { akLoading = true; vscode.postMessage({ type: "orbit:keplerHistory" }); }
      akDrawAll();
    }
    akDrawBar();
  }
  function akLeave() {
    akFold(false);
    if (akRoot.contains(document.activeElement)) document.activeElement.blur();
  }
  akRoot.addEventListener("focusin", () => akFold(true));
  // A click elsewhere folds it away — not while he answers, nor the lightbox's own (a screenshot shown large).
  document.addEventListener("pointerdown", (e) => {
    if (akPanel.hidden || akBusy || akRoot.contains(e.target) || e.target.closest?.(".lightbox")) return;
    akFold(false);
  });
  // Esc in the bar or the panel — or with nothing focused while the panel is open — is the bar's: a dictation thrown
  // away, else the panel folds and the field is left. Taken in the capture, so it never reaches the orbit's keys or a
  // chat's (there it would zoom out, or stop a session's turn); the lightbox's own first (a screenshot shown large).
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || window.keplerChat?.pictureOpen?.()) return;
    if (!akRoot.contains(e.target) && (akPanel.hidden || (e.target !== document.body && e.target !== document.documentElement))) return;
    e.preventDefault();
    e.stopPropagation();
    if (akDictation === "recording") akDictate("cancel");
    else akLeave();
  }, true);
  akMsg.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); akSend(); } });
  // Ctrl+Space, anywhere in the orbit: to the bar, or — there already — back out. Stopped here, so VS Code's webview hands
  // it on to nothing.
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || !e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement === akMsg) akLeave();
    else akMsg.focus();
  });
  // The field grows with what he writes, to six lines.
  const akFit = () => { akMsg.style.height = "auto"; akMsg.style.height = `${Math.min(akMsg.scrollHeight, 132)}px`; };
  akMsg.addEventListener("input", akFit);

  // ── screenshots: pasted or dropped, a tray of thumbnails (× takes one out) ──
  function akAddImage(file) {
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file?.type ?? "") || akImages.length >= AK_MAX_IMAGES) return;
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      akImages.push({ type: file.type, name: file.name || `screenshot-${akImages.length + 1}.png`, url, data: url.slice(url.indexOf(",") + 1) });
      akDrawTray();
    };
    r.readAsDataURL(file);
  }
  function akDrawTray() {
    const tray = $("oAkTray");
    tray.innerHTML = akImages.map((img, i) => `<span class="tt"><img src="${img.url}" alt="screenshot ${i + 1}" data-akview><button type="button" data-akrm="${i}" aria-label="Remove the screenshot">×</button></span>`).join("");
    tray.hidden = !akImages.length;
  }
  akMsg.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(akAddImage);
  });
  $("oAkBar").addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  $("oAkBar").addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    files.forEach(akAddImage);
  });
  akRoot.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-akrm]");
    if (rm) { akImages.splice(Number(rm.dataset.akrm), 1); akDrawTray(); akMsg.focus(); return; }
    const pic = e.target.closest("[data-akview]");
    if (pic) { window.keplerChat?.showPicture(pic.src); return; }
    const sayB = e.target.closest("[data-aksay]");
    if (sayB) { akSay(sayB.dataset.aksay); return; }
    const link = e.target.closest("[data-href]");
    if (link) { e.preventDefault(); vscode.postMessage({ type: "orbit:openLink", url: link.dataset.href }); return; }
    if (e.target.closest("#oAkClose")) akLeave();
  });

  // ── sending, and the owner's answer as it comes ──
  function akSend() {
    const text = akMsg.value.trim();
    if ((!text && !akImages.length) || akBusy || akDictation !== "idle") return;
    const id = `a${Date.now().toString(36)}${++akN}`, ts = new Date().toISOString();
    akItems.push({ key: `${id}:q`, from: "owner", text, ts, images: akImages.map((i) => i.url) });
    const reply = { key: id, from: "kepler", text: "", tools: [], state: "streaming", ts };
    akItems.push(reply);
    akBusy = id;
    vscode.postMessage({ type: "orbit:keplerAsk", id, text, images: akImages.map(({ type, name, data }) => ({ type, name, data })) });
    akMsg.value = "";
    akFit();
    akImages = [];
    akDrawTray();
    if (akPanel.hidden) akFold(true);
    else if (akLog.querySelector(".ak-empty")) akDrawAll();
    else { akDraw(akItems.at(-2)); akDraw(reply); }
    akLog.scrollTop = akLog.scrollHeight;
    akDrawBar();
  }
  akSendB.addEventListener("click", akSend);
  const akByKey = (k) => akItems.find((x) => x.key === k) ?? null;
  // What went wrong, on the orbit's own line for a while (as orbit:error shows it).
  function akNote(text) {
    $("oOff").textContent = text;
    $("oOff").hidden = false;
    setTimeout(() => { $("oOff").hidden = true; $("oOff").textContent = offText(); }, 8000);
  }
  function onKepler(m) {
    switch (m.type) {
      case "orbit:keplerHistory": {
        akLoading = false;
        if (m.error) { akDrawAll(); akLog.insertAdjacentHTML("afterbegin", `<div class="ak-err">The thread did not load: ${esc(m.error)}</div>`); return; }
        akLoaded = true;
        const items = m.items.map((x, i) => ({ ...x, key: `h${i}` }));
        // An ask under way when this page loaded (the host's, a reload's): its question and what came of it so far.
        const p = m.pending;
        if (p && !akByKey(p.id)) {
          items.push({ key: `${p.id}:q`, from: "owner", text: p.question + (p.images ? ` [+${p.images} image${p.images > 1 ? "s" : ""}]` : ""), ts: null });
          items.push({ key: p.id, from: "kepler", text: p.text, tools: p.tools, state: "streaming", ts: null });
          akBusy = p.id;
        }
        akItems = [...items, ...akItems]; // what he sent before it came stays last
        akDrawAll();
        akDrawBar();
        return;
      }
      case "orbit:keplerStream": {
        const it = akByKey(m.id), l = m.line;
        if (!it) return;
        if (l.type === "tool") it.tools.push({ name: l.name, detail: l.detail });
        else if (l.type === "picture") (it.pictures ??= []).push({ url: l.url, caption: l.caption });
        else if (l.type === "delta") it.text += l.text;
        else if (l.type === "answer") { it.text = l.answer || it.text; it.deep = !!l.deep; it.state = "done"; }
        else if (l.type === "error") { it.state = "error"; it.error = l.message; }
        if (it.state !== "streaming") {
          clearTimeout(akTimer);
          akTimer = 0;
          akDirty.clear();
          akDraw(it);
          if (akBusy === m.id) akBusy = null;
          if (akPanel.hidden) akUnread++;
          akDrawBar();
        } else if (!akPanel.hidden) akSoon(it);
        return;
      }
      case "orbit:keplerProactive": {
        const seen = new Set(akItems.map((x) => `${x.ts}|${x.text}`));
        const fresh = m.items.filter((x) => !seen.has(`${x.ts}|${x.text}`));
        if (!fresh.length) return;
        if (akLoaded) for (const x of fresh) { const it = { ...x, key: `p${++akN}` }; akItems.push(it); if (!akPanel.hidden) akDraw(it); }
        if (akPanel.hidden) akUnread += fresh.length;
        akDrawBar();
        return;
      }
      case "orbit:keplerPicture": {
        akPics.set(m.src, m.data || false);
        for (const it of akItems) if (it.pictures?.some((p) => p.url === m.src) && akNodes.has(it.key)) akDraw(it);
        return;
      }
      case "orbit:keplerSpeech": akSpeech(m); return;
      case "orbit:keplerDictation": akDictated(m); return;
    }
  }

  // ── read aloud: as session.js says a turn — a click asks, the speech plays here, a second click stops it, later ones
  // play it again ──
  const akSaid = new Map(); // item key → { busy: true } while the voice is made, then { url }
  const akVoice = new Audio();
  let akSaying = null, akUnlocked = false;
  const SAY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6h2.5l3.5-3v10l-3.5-3h-2.5z M11 5.5a3.5 3.5 0 0 1 0 5 M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>';
  const STOP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5h7v7h-7z"/></svg>';
  // A WAV of no samples, played within the click: the phone's WebView plays media only on a gesture (session.js).
  const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  function akSayHTML(key) {
    const s = akSaid.get(key), on = akSaying === key;
    const [inner, title] = s?.busy ? ['<span class="ag-spin"></span>Preparing…', "The voice is on its way"]
      : on ? [`${STOP_ICON}Stop`, "Stop reading"] : [`${SAY_ICON}${s ? "Again" : "Read aloud"}`, s ? "Hear it again" : `${Who()} reads this to you`];
    return `<button type="button" class="say${on ? " on" : ""}" data-aksay="${esc(key)}"${s?.busy ? " disabled" : ""} title="${title}">${inner}</button>`;
  }
  const akRedrawKey = (key) => { const it = akByKey(key); if (it) akDraw(it); };
  function akHush() {
    const was = akSaying;
    if (!was) return;
    akSaying = null;
    akVoice.pause();
    akRedrawKey(was);
  }
  function akPlay(key) {
    akHush();
    akSaying = key;
    akVoice.src = akSaid.get(key).url;
    akVoice.play().catch((e) => {
      if (e.name === "AbortError") return; // stopped, or another one started, before it began
      if (akSaying === key) { akSaying = null; akRedrawKey(key); }
      akNote(`Could not play it: ${e.message}`);
    });
    akRedrawKey(key);
  }
  akVoice.addEventListener("ended", () => { const was = akSaying; akSaying = null; if (was) akRedrawKey(was); });
  function akSay(key) {
    if (akSaying === key) { akHush(); return; }
    const s = akSaid.get(key), it = akByKey(key);
    if (s?.busy || !it?.text) return;
    if (s) { akPlay(key); return; }
    if (!akUnlocked && !akSaying) { akUnlocked = true; akVoice.src = SILENCE; akVoice.play().catch(() => {}); }
    akSaid.set(key, { busy: true });
    akDraw(it);
    vscode.postMessage({ type: "orbit:keplerSpeak", id: key, text: it.text });
  }
  function akSpeech({ id, audio, error }) {
    if (!akSaid.get(id)?.busy) return;
    if (error) { akSaid.delete(id); akRedrawKey(id); akNote(`Read aloud: ${error}`); return; }
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    akSaid.set(id, { url: URL.createObjectURL(new Blob([bytes], { type: audio.startsWith("UklGR") ? "audio/wav" : "audio/mpeg" })) });
    akPlay(id);
  }

  // ── dictation: on the PC Kepler records and the words come into the bar as he speaks (session.js's composer); the
  // phone's own recognizer writes into the field (media/host-client.js keplerApp.dictate) ──
  let akDictation = "idle", akSpot = null, akRecSince = 0, akRecTimer = 0; // idle | starting | recording | writing
  if (device) { akMsg.dataset.ownMic = ""; akMsg.placeholder = `Ask ${Who()}…`; akMsg.dataset.namePlaceholder = "Ask {name}…"; } // its own mic, no floating one; no keys on touch
  function akDrawMic() {
    akMic.className = `icon mic ak-mic${akDictation === "recording" ? " recording" : akDictation === "idle" ? "" : " busy"}`;
    const secs = Math.floor((Date.now() - akRecSince) / 1000);
    $("oAkMicText").textContent = akDictation === "recording" ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : akDictation === "idle" ? "" : "…";
    akMic.title = akDictation === "recording" ? "Click to stop and keep the text (Esc throws it away)" : "Dictate: the words appear as you speak";
  }
  function akWrite(text) {
    const t = String(text ?? "").trim();
    const lead = t && akSpot.before && !/\s$/.test(akSpot.before) ? " " : "";
    akMsg.value = akSpot.before + lead + t + akSpot.after;
    akFit();
  }
  function akDictate(action) {
    if (action === "start") { akSpot = { before: akMsg.value.slice(0, akMsg.selectionStart ?? akMsg.value.length), after: akMsg.value.slice(akMsg.selectionEnd ?? akMsg.value.length) }; akDictation = "starting"; }
    else if (action === "stop") akDictation = "writing";
    else { akDictation = "idle"; if (akSpot) akWrite(""); akSpot = null; akMsg.readOnly = false; akMsg.classList.remove("live"); }
    clearInterval(akRecTimer);
    akDrawMic();
    vscode.postMessage({ type: "orbit:keplerDictate", action });
  }
  function akDictated(m) {
    if (m.state === "recording") {
      akDictation = "recording";
      akRecSince = Date.now();
      akRecTimer = setInterval(akDrawMic, 1000);
      akMsg.readOnly = true;
      akMsg.classList.add("live");
      akDrawMic();
      return;
    }
    if (m.state === "live") { if (akSpot) akWrite(m.text); return; }
    akDictation = "idle";
    clearInterval(akRecTimer);
    akDrawMic();
    if (akSpot) akWrite(m.error ? "" : m.text);
    akSpot = null;
    akMsg.readOnly = false;
    akMsg.classList.remove("live");
    if (m.error) akNote(`Dictation: ${m.error}`);
    else if (m.text != null && !m.text.trim()) akNote("Nothing was understood.");
    akMsg.focus();
  }
  akMic.addEventListener("pointerdown", (e) => { if (device) e.preventDefault(); }); // the phone's keyboard stays
  akMic.addEventListener("click", () => {
    if (device) { window.keplerApp?.dictate(akMsg); return; }
    if (akDictation === "idle") akDictate("start");
    else if (akDictation === "recording") akDictate("stop");
  });
  akDrawBar();

  // ── Kepler itself in the middle: media/avatar.js (a frame is one image and a few gradients), drawn on every k-th vsync
  // as its state needs it — some 30 frames a second speaking or thinking, 15 idle (it floats and blinks) or linking — and at
  // rest (dnd, offline, or idle with nobody there for a while, .still, and always on the phone and the tablet) one frame once it has settled, the loop stopped until its state
  // changes or somebody comes (orbit.html lets that frame breathe); never while the orbit is hidden, at most 1.5 device
  // pixels per pixel of what shows. ──
  const FPS = { speaking: 30, listening: 30, thinking: 30, idle: 15, linking: 15 };
  const SETTLE_MS = 1500; // a state at rest is eased into first (the glow fades), at 15 frames a second
  const jcan = $("oKepler"), jctx = jcan.getContext("2d");
  const NO_NET = { nodeScreenPos: () => null, findMention: () => null, hubKeys: () => [] };
  let jmode = "offline", jframe = 0, jtick = 0, jlast = 0, jsettle = performance.now() + SETTLE_MS, vsync = 1000 / 60;
  function keplerFrame(now) {
    jframe = 0;
    // Not drawable (hidden, the list): stopped; keplerNow starts it again (orbit:visible, a resize, a new state).
    if (!visible || document.hidden || !window.KeplerAvatar || !jcan.clientWidth) { jlast = 0; return; }
    // The display's refresh, from the frames themselves (a dropped one only lets it creep up): every k-th vsync is
    // evenly spaced, where a timer's wait for the next frame was not.
    if (jlast) vsync = Math.max(4, Math.min(now - jlast, vsync + 0.02));
    jlast = now;
    const calm = (device || stage.classList.contains("still")) && (jmode === "idle" || jmode === "linking");
    const fps = (calm ? 0 : FPS[jmode]) || (now < jsettle ? 15 : 0);
    if (fps && jtick++ % Math.max(1, Math.round(1000 / fps / vsync))) { jframe = requestAnimationFrame(keplerFrame); return; }
    const size = Math.max(0.4, Number(stage.style.getPropertyValue("--kz")) || 1), dpr = Math.min(1.5, window.devicePixelRatio || 1) * Math.min(1.1, size), W = jcan.clientWidth, H = jcan.clientHeight;
    if (jcan.width !== Math.round(W * dpr) || jcan.height !== Math.round(H * dpr)) { jcan.width = Math.round(W * dpr); jcan.height = Math.round(H * dpr); }
    jctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    jctx.clearRect(0, 0, W, H);
    window.KeplerAvatar.frame(jctx, W, H, now, NO_NET, { lite: true, status: false });
    jcan.classList.toggle("rest", !fps);
    if (fps) jframe = requestAnimationFrame(keplerFrame);
    else jlast = 0;
  }
  // Now, not at the next tick: a new state (it starts to speak), the orbit shown again, the stage wide again after the list.
  function keplerNow() { if (!jframe) { jtick = 0; jframe = requestAnimationFrame(keplerFrame); } }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) keplerNow(); });
  document.addEventListener("visibilitychange", () => stage.classList.toggle("away", !visible || document.hidden));

  // ── still (no fan for a pretty background): 30 s without the owner's pointer or keys and without a change of state
  // (drawCards, Kepler's mode), every animation on the stage rests (orbit.html .stage.still); the next one wakes it ──
  let stillTimer = 0, stateWas = "";
  function stir() {
    if (stage.classList.contains("still")) { stage.classList.remove("still"); keplerNow(); }
    clearTimeout(stillTimer);
    stillTimer = setTimeout(() => { stage.classList.add("still"); jsettle = performance.now() + SETTLE_MS; }, 30_000);
  }
  for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) document.addEventListener(type, stir, { passive: true });

  // ── the touch views (the phone and the tablet get screens of their own — the design canvas "Kepler
  // Touch"; media/touch.css draws them). The app's bar or rail leads (Sessions · Teams · Backlog; Kepler's
  // voice is a tab of its own): it says where to go (keplerTouch.go), Back (.back: true when the page took it) and which
  // Kepler is shown (.instances); the page says where it is, whether a detail shows (the phone's bar goes then) and the
  // bar's counts, and whether there are Teams and a backlog (their tabs; media/host-client.js keplerApp.chrome). The list: an
  // area per Kepler (media/keplers.js); on the tablet's orbit a chip each. ──
  const TITLES = { sessions: "Sessions", teams: "Teams", backlog: "Backlog" };
  const GEAR = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  const ARCHIVE = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/></svg>';
  let touchHead = null, touchChips = null, touchFind = null, chromeWas = "";
  const destOf = () => (focusEl.hidden || !isStation(focused) || pluginStations.has(focused) || focused === "settings" ? "sessions" : focused); // a plugin's and the settings have no tab: over the sessions, as a chat
  // What the plugins' stations show of themselves on the phone (KeplerOrbit.registerStation touch), while they do.
  const stationLines = () => [...pluginStations].flatMap(([id, st]) => { const t = st.touch?.(); return t ? [{ id, title: t.title ?? st.title, note: t.note ?? null, button: t.button ?? "Open", busy: t.busy ?? null }] : []; });
  function detailOf() {
    if (!sheet.hidden) return true;
    if (focusEl.hidden) return false;
    if (focused === "teams") return device === "phone" && $("oTeams").classList.contains("chat-open");
    if (focused === "backlog") return backlog.detail();
    return true; // a session's chat
  }
  function reportChrome() {
    if (!device) return;
    const detail = detailOf(), dest = destOf();
    document.documentElement.classList.toggle("t-detail", detail);
    document.documentElement.classList.toggle("t-place", dest !== "sessions"); // touch.css .t-guest
    if (detail) wanted = false; // it is here
    const state = { dest, detail, front: detail || wanted || dialogs > 0, locked: !setUp, teams: teamsChats.length > 0, backlog: blOn, badges: { sessions: needN, teams: teamsNeed() } };
    const json = JSON.stringify(state);
    if (json === chromeWas) return;
    chromeWas = json;
    drawTouchHead();
    window.keplerApp?.chrome(state);
  }
  function drawTouchHead() {
    if (!touchHead) return;
    const gear = `<button type="button" class="t-ic" data-tsettings aria-label="Settings">${GEAR}</button>`;
    if (destOf() !== "sessions") { setHTML(touchHead, `<h1 class="t-title">${TITLES[destOf()]}</h1>${many.name() ? `<span class="t-say">${esc(many.name())}</span><i class="t-gap"></i>` : ""}${gear}`); return; } // with several Keplers, whose
    // The sessions: what the owner looks for first, in words; the archive a button beside it, its way back in it.
    const n = archivedN(), wait = [...known, ...assistants].filter((s) => stateOf(s) === "waiting"), works = known.filter((s) => stateOf(s) === "working").length;
    const asked = wait.length ? 0 : many.asks();
    const says = wait.length === 1 ? `<b>${esc(titleOf(wait[0]))}</b> needs you` : wait.length ? `${wait.length} need you` : asked ? `${esc(Who())} asks you` : "Nothing needs you";
    setHTML(touchHead, `<h1 class="t-title now${wait.length || asked ? " need" : ""}">${says}</h1><span class="t-say">${stale ? "updating…" : works ? `${works} working` : ""}</span><i class="t-gap"></i>${inAreas() ? "" : assistants.map((s) => assistantButton(s, "t-own")).join("")}${n ? `<button type="button" class="t-ic t-arc" data-tarc aria-pressed="${archiveOn}" aria-label="${archiveOn ? "Put the archived sessions away again" : `Show the archived sessions, too: ${n}`}">${ARCHIVE}${n}</button>` : ""}${gear}`);
  }
  // The head, and off the list a chip per Kepler: in the list each has its area.
  function drawTouch() {
    drawTouchHead();
    many.tell();
    if (!touchChips) return;
    const listed = stage.classList.contains("list");
    touchFind.hidden = !archiveOn || (archivedN() <= FEW * 2 && !archiveFind); // a few are seen at once
    if (listed) for (const k of many.keplers()) { const sec = secs.get(k.id); if (sec) setHTML(sec.head, many.head(k)); }
    touchChips.hidden = listed || !!many.guest; // a guest's own list never shows (touch.css .t-guest)
    setHTML(touchChips, touchChips.hidden ? "" : many.rows());
    if (sheetKind === "box") many.drawBox(sheet);
  }
  // What the owner tapped on this Kepler in the main one's list (media/keplers.js): done here, on a page that comes to the
  // front for a chat, a sheet or a dialog (reportChrome's front) and goes back behind once that is over.
  let wanted = false, wantedTimer = 0, dialogs = 0;
  function want() {
    wanted = true;
    clearTimeout(wantedTimer);
    wantedTimer = setTimeout(() => { wanted = false; reportChrome(); }, 40_000); // nothing came of it
    reportChrome();
  }
  function act(a) {
    const s = a.key ? [...known, ...assistants].find((x) => x.key === a.key) : null;
    if (a.key && !s) return; // gone meanwhile: the next list says so
    if (a.do === "open") { want(); open(s, null); }
    else if (a.do === "new") { want(); vscode.postMessage({ type: "orbit:new" }); }
    else if (a.do === "remove") remove(s);
    else if (a.do === "archive") setArchived(s, a.on === true);
    else if (a.do === "answer") vscode.postMessage({ type: "orbit:answer", key: s.key, id: a.id, body: { allow: a.allow === true } });
    else if (a.do === "card" && s.card) vscode.postMessage(s.offer ? { type: "orbit:offer", accept: a.text === "Yes" } : { type: "orbit:card", id: s.card.id, text: a.text, oncall: s.askKind === "oncall" });
    else if (a.do === "station" && pluginStations.has(a.id)) { want(); zoomPluginStation(a.id, null, a.at); }
    else if (a.do === "settings") { want(); zoomSettings(); }
    else if (a.do === "sheet") { openKeplerSheet(); reportChrome(); }
    else if (a.do === "vpn") vpnLogin();
    else if (a.do === "signin") teamsSignIn();
    else if (a.do === "unhide") vscode.postMessage({ type: "orbit:unhide" });
  }
  // This Kepler as its line and its sheet show it (media/keplers.js), here or on the phone's main Kepler.
  function overview() {
    const gauges = GAUGES.map((g) => ({ g, q: quotas[g.src] && !quotas[g.src].error ? g.of(quotas[g.src]) : null })).filter(({ q }) => q && Number.isFinite(Number(q.percentUsed)))
      .map(({ g, q }) => { const p = Math.round(Number(q.percentUsed)); return { label: g.label, name: g.name, percent: p, tone: p >= 95 ? "#FF6B6B" : p >= 80 ? "#FFB86B" : g.color, note: resetIn(q.reset) }; });
    const vpn = vpnView(vpnState);
    return {
      sessions: all.map(labelled), gauges, offline, hidden: hiddenN, reserve: reserve ? reserveLabel(reserve) : null, vpn: vpn && { cls: vpn.cls, text: vpn.text },
      red: cockpit?.github?.length ?? 0, asks: asks.length + (cockpit?.offer ? 1 : 0), forOwner: questions?.forOwner ?? 0, signIn: signIn && { code: signIn.code }, lines: stationLines(), settings: true,
    };
  }
  if (device) {
    // A row swiped left: its actions show behind it, a tap does one; a tap elsewhere or another row's swipe closes it. The
    // tap that ends a swipe opens nothing. Rows pan vertically only (touch.css), so a sideways move comes here.
    const swipeRows = (root, rowSel, actionsOf) => {
      let drag = null, open = null, eat = false;
      const close = () => {
        if (!open) return;
        open.row.style.translate = "";
        open.acts.remove();
        open = null;
      };
      // A touch anywhere but on the open row and its actions closes them (another tab, the bar, another row).
      document.addEventListener("pointerdown", (e) => { if (open && !open.row.contains(e.target) && !open.acts.contains(e.target)) close(); }, true);
      root.addEventListener("pointerdown", (e) => {
        eat = false; // a new touch: the swipe before it brought no click (its first tap on an action was lost)
        if (e.pointerType === "mouse" || e.target.closest(".t-swipe")) return;
        const row = e.target.closest(rowSel);
        if (row) drag = { row, id: e.pointerId, x: e.clientX, y: e.clientY, base: open ? -open.w : 0, on: false, dx: 0 };
      });
      root.addEventListener("pointermove", (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.on) {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
          if (Math.abs(dx) < 12) return;
          if (!open) {
            const acts = actionsOf(drag.row);
            if (!acts?.length) { drag = null; return; }
            const el = document.createElement("div");
            el.className = "t-swipe";
            el.innerHTML = acts.map((a, i) => `<button type="button" class="${a.tone}" data-act="${i}">${esc(a.label)}</button>`).join("");
            el.addEventListener("click", (ev) => { const b = ev.target.closest("[data-act]"); if (b) { acts[b.dataset.act].run(); close(); } });
            const row = drag.row, w = 84 * acts.length;
            Object.assign(el.style, { top: `${row.offsetTop}px`, left: `${row.offsetLeft + row.offsetWidth - w}px`, width: `${w}px`, height: `${row.offsetHeight}px` });
            row.before(el);
            open = { row, acts: el, w };
          }
          drag.on = true;
          drag.row.style.transition = "none";
        }
        drag.dx = Math.min(0, Math.max(-open.w - 24, drag.base + dx));
        drag.row.style.translate = `${drag.dx}px 0`;
      });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const d = drag;
        drag = null;
        if (!d.on) return;
        eat = true;
        d.row.style.transition = "";
        if (d.dx < -open.w / 2) d.row.style.translate = `${-open.w}px 0`; else close();
      };
      root.addEventListener("pointerup", end);
      root.addEventListener("pointercancel", end);
      root.addEventListener("click", (e) => { if (eat) { eat = false; e.stopPropagation(); e.preventDefault(); } }, true);
    };
    // A session in the list: Kepler's ends, a dormant one is forgotten, the panel's hidden (on every device) — the ×'s.
    swipeRows(orbit, ".ocard", (row) => {
      if (!orbit.classList.contains("list")) return null;
      const s = byKey([...slots].find(([, o]) => o.card === row)?.[0]);
      if (!s) return null;
      const label = s.kind === "kepler" ? "End" : s.kind === "dormant" ? "Forget" : s.kind === "panel" ? "Hide" : null;
      if (!label) return null;
      const rests = (s.kind === "kepler" || s.kind === "dormant") && ringOf(s) === 2 && s.sessionId; // what works or asks stays
      return [...(rests ? [{ label: s.archived ? "Restore" : "Archive", tone: "ice", run: () => setArchived(s, !s.archived) }] : []),
        { label, tone: s.kind === "kepler" ? "red" : "dim", run: () => remove(s) }];
    });
    // A Teams chat: read (seen up to its last message) while it waits; hidden in Teams (asked first).
    swipeRows($("oTList"), ".tl-item", (row) => {
      const c = chatOf(row.dataset.chat);
      if (!c) return null;
      return [
        ...(teamsWaits(c) ? [{ label: "Read", tone: "ice", run: () => vscode.postMessage({ type: "orbit:teamsSeen", chatId: c.chatId, ts: c.lastTs }) }] : []),
        { label: c.muted ? "Unmute" : "Mute", tone: "ice", run: () => teamsMute(c) },
        { label: c.isGroup ? "Hide…" : "Hide…", tone: "red", run: () => vscode.postMessage({ type: "orbit:teamsRemove", chatId: c.chatId, name: chatName(c), group: !!c.isGroup }) },
      ];
    });
    $("oTMsg").placeholder = "Reply…"; // no keys to explain on a touch screen
    // The Teams reply's own mic beside Send (the design's): into the field, a second tap ends it; no floating one over it.
    $("oTMsg").dataset.ownMic = "";
    const tmic = document.createElement("button");
    tmic.type = "button";
    tmic.className = "t-mic";
    tmic.setAttribute("aria-label", "Dictate the reply");
    tmic.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
    tmic.addEventListener("pointerdown", (e) => e.preventDefault());
    tmic.addEventListener("click", () => window.keplerApp?.dictate($("oTMsg")));
    $("oTSend").before(tmic);
    touchHead = document.createElement("div");
    touchHead.className = "t-head";
    document.querySelector(".obar").prepend(touchHead);
    touchHead.addEventListener("click", (e) => {
      if (e.target.closest("[data-tsettings]")) zoomSettings();
      const own = e.target.closest("[data-assistant]");
      if (own) openAssistant(own.dataset.assistant);
      const side = e.target.closest("[data-tarc]");
      if (side) showArchive(!archiveOn);
    });
    // On top of the list (where it shows: the phone, the tablet upright) the archive's search; the Keplers' chips are the bar's.
    touchTop = document.createElement("div");
    touchTop.className = "t-top";
    touchChips = document.createElement("div");
    touchChips.className = "t-chips";
    touchFind = Object.assign(document.createElement("input"), { className: "t-find", type: "search", placeholder: "Search the archive", hidden: true });
    touchFind.setAttribute("aria-label", "Search the archive");
    touchFind.addEventListener("input", () => { archiveFind = touchFind.value; show(); });
    orbit.addEventListener("click", (e) => {
      const plus = e.target.closest("[data-tn]"), b = e.target.closest(".t-sech [data-tk]"), at = b?.dataset.tst;
      const his = e.target.closest("[data-assistant]");
      if (his) { openAssistant(his.dataset.assistant); return; }
      if (at) { const own = many.station(b.dataset.tk, at); if (own) act(own); return; }
      if (plus) { const own = many.start(plus.dataset.tn); if (own) act(own); } else if (b) many.openBox(b.dataset.tk);
    });
    touchChips.addEventListener("click", (e) => {
      const chip = e.target.closest("[data-tk]"), at = chip?.dataset.tst;
      if (at) { const own = many.station(chip.dataset.tk, at); if (own) act(own); } else if (chip) many.openBox(chip.dataset.tk);
    });
    touchHead.after(touchChips);
    touchTop.append(touchFind);
    orbit.prepend(touchTop);
    // Until the first sessions' list (the laptop's answer through the relay takes a moment): rows that wait in the list,
    // a line under the sun in the orbit.
    document.documentElement.classList.add("t-loading");
    const wait = document.createElement("div");
    wait.className = "t-skel";
    wait.setAttribute("role", "status");
    wait.innerHTML = "<i></i><i></i><i></i><span>Loading sessions…</span>";
    orbit.append(wait); // in the page from the start (the list's layout keeps it first); hidden off the list
    // New session: in the tablet's bar; in the list each Kepler's area has its own.
    const fab = $("oNew");
    fab.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>New session';
    // Back out of a chat (its head's first button).
    for (const p of focusEl.querySelectorAll(".o-pane")) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "t-back";
      b.setAttribute("aria-label", "Back");
      b.addEventListener("click", () => window.keplerTouch.back());
      p.querySelector("header").prepend(b);
    }
    // What a tap changed (a story opened, a sheet): the app's bar follows once the tap is through.
    document.addEventListener("click", () => setTimeout(reportChrome), true);
    window.keplerTouch = {
      guests: (d) => many.take(d), act,
      // A dialog of the page's (media/host-client.js) opens, or closes with its answer: none, and nothing comes of it.
      dialog(on, value = null) { dialogs += on ? 1 : -1; if (!on && value === null) wanted = false; reportChrome(); },
      go(dest) {
        // The app names its tab as the page loads (onPageFinished): a chat the load brought back (restoreAtLoad) is in
        // that tab and stays. Only then:
        // with Kepler away for good, a tap on the tab still goes back to the list after the page's first 3 s.
        if (!sessionsIn && performance.now() < 3000 && dest === destOf()) { reportChrome(); return; }
        if (!sheet.hidden) closeSheet();
        if (dest === "sessions") zoomOut();
        else if (dest === "teams") { if (focusEl.hidden || focused !== "teams") zoomTeams(); else if (device === "phone") closeTeamsChat(); }
        else if (dest === "backlog") { if (focusEl.hidden || focused !== "backlog") zoomBacklog(); else backlog.escape(); }
        reportChrome();
      },
      back() {
        if (closedPicture() || endedWalk()) return true;
        if (wanted) { wanted = false; reportChrome(); return true; }
        if (!sheet.hidden) { closeSheet(); return true; }
        if (everything.shown) { everything.close(); return true; }
        if (focusEl.hidden) return false;
        if (focused === "teams") {
          if (sess) { closeSession(); return true; } // the session popover first
          if (device !== "phone" || !$("oTeams").classList.contains("chat-open")) return false;
          if (teamsCtxPhone) { teamsCtxPhone = false; layoutTeams(); drawTeamsHead(); return true; } // the context over the chat first
          closeTeamsChat();
          return true;
        }
        if (focused === "backlog") { const took = backlog.escape(); reportChrome(); return took; }
        if (pluginStations.get(focused)?.inst?.escape?.()) return true;
        if (focused === "settings") { if (!settingsStation.up()) closeSettings(); return true; }
        zoomOut(); // a session's chat, a plugin's station
        return true;
      },
    };
  }

  // ── the desk (media/desk.js): on the PC each chat and each station is a window of glass. Where nobody moved it, it
  // stands where the scene has room for it: on a desktop screen right of Kepler's column, side by side while they fit; on an
  // ultrawide left and right of the orbit. Moved or sized by hand, it stays there. Kepler keeps the layout (data/orbit-host.json,
  // orbit:deskSave) with the chats and stations open and the widgets' places: the next page opens them again (a chat only
  // while its session runs — after a restart they sleep, and a click wakes them, not a reload). ──
  let deskHeardIt = false, deskTimer = 0, restoring = false;
  const docks = new Set(); // the panes whose chat has what it changed beside it (media/changes.js)
  const shownWindows = () => [...deskChats.flatMap((k, p) => (k == null ? [] : [`chat-${p}`])), ...deskOpen];
  const windowsOpen = () => (docked() ? shownWindows().length : 0);
  // Kepler's column beside open windows, on a desktop screen; none where there is no room for both.
  const columnOf = (W) => (W < 1000 ? { x: 24, w: 0 } : { x: 46, w: Math.round(Math.min(300, Math.max(232, W * 0.176))) });
  // The free middle of an ultrawide, [left, right]: what the windows left and right of it leave.
  function wings() {
    const W = stage.clientWidth, half = Math.min(850, Math.max(560, W * 0.227));
    return [W / 2 - half, W / 2 + half];
  }
  // Where windows stand by themselves: one stretch on a desktop screen, two on an ultrawide (between the widgets at its
  // edges and the orbit).
  function zones() {
    const W = stage.clientWidth, H = stage.clientHeight;
    if (cockpitOn()) { const [l, r] = wings(), y = 104, h = H - y - 150; return [{ x: 400, y, w: l - 420, h }, { x: r + 20, y, w: W - r - 420, h }]; }
    const c = columnOf(W), x = c.w ? c.x + c.w + 28 : 24;
    return [{ x, y: 72, w: W - x - 32, h: H - 72 - 86 }];
  }
  const MIN = { teams: [560, 320], backlog: [560, 320], oncall: [420, 260], knowledge: [420, 300], research: [520, 360], news: [560, 360], settings: [560, 360], holodeck: [560, 420], git: [900, 480], media: [760, 460], marketplace: [620, 420] };
  const minOf = (id) => (id.startsWith("chat-") ? [docks.has(Number(id.slice(5))) ? 900 : 440, 280] : MIN[id] ?? [420, 260]);
  const WIDE = new Set(["teams", "backlog", "git", "media", "marketplace", "holodeck"]); // these use whatever there is; the others keep a reading width
  const mostOf = (id) => (id.startsWith("chat-") ? (docks.has(Number(id.slice(5))) ? 2200 : 1100) : WIDE.has(id) || pluginStations.has(id) ? 1700 : 1180);
  function homeOf(id) {
    const zs = zones(), auto = shownWindows().filter((x) => !desk.own(x));
    // On an ultrawide a chat goes left, the next right, and so on; a station begins on the right.
    const side = (x) => (zs.length < 2 ? 0 : (x.startsWith("chat-") ? Number(x.slice(5)) : 1 + shownWindows().filter((y) => !y.startsWith("chat-")).indexOf(x)) % 2);
    const z = zs[side(id)], gap = 20, here = auto.filter((x) => side(x) === side(id)), GAP_MIN = 440;
    const many = Math.max(1, Math.min(here.length, Math.floor((z.w + gap) / (GAP_MIN + gap))));
    const i = here.indexOf(id), slot = Math.min(i, many - 1), weight = (x) => (docks.has(Number(x.slice(5))) && x.startsWith("chat-") ? 2 : 1), row = here.slice(0, many);
    const all = row.reduce((n, x) => n + weight(x), 0), w1 = (z.w - gap * (many - 1)) / all;
    const w = w1 * weight(row[slot] ?? id);
    if (many === 1 || w < minOf(id)[0]) { const full = Math.min(z.w, mostOf(id)); return { x: z.x + (z.w - full) / 2, y: z.y, w: full, h: z.h }; } // alone, or too narrow so: all of it, over the others
    return { x: z.x + row.slice(0, slot).reduce((n, x) => n + w1 * weight(x) + gap, 0), y: z.y, w, h: z.h };
  }
  // What a maximized window fills: all there is above the horizon.
  const deskArea = () => ({ x: 14, y: 56, w: stage.clientWidth - 28, h: stage.clientHeight - 56 - 74 });
  const desk = window.KeplerDesk({ stage, changed: () => deskSave(), area: deskArea, top: 56 });
  // A window's maximize button (beside its ×): all there is, or back where it stood.
  function maxButton(id) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "o-maxb";
    b.title = "Maximize (double-click its head)";
    b.setAttribute("aria-label", "Maximize or restore");
    b.innerHTML = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect class="i-max" x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.2"/><path class="i-back" d="M3.5 3.5V1.5h7v7h-2M1.5 3.5h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    b.addEventListener("click", () => desk.maximize(id));
    return b;
  }
  // A chat that has what it changed beside it needs twice the room: where nobody moved it the windows are laid out anew;
  // one placed by hand grows by that page's width, and gives it back when it closes.
  stage.addEventListener("kepler:dock", (e) => {
    const p = paneOf(e.target), id = `chat-${p}`;
    if (e.detail.on) docks.add(p); else docks.delete(p);
    if (!desk.on) return;
    if (desk.own(id)) { const zs = zones(), left = zs[0].x, last = zs.at(-1); desk.grow(id, e.detail.on ? e.detail.width : -e.detail.width, { left, right: last.x + last.w }); }
    else desk.fit();
  });
  for (const w of focusEl.querySelectorAll(".dw-win")) {
    desk.add(w.dataset.dw, w, { handle: ".dw-bar", min: MIN[w.dataset.dw], home: () => homeOf(w.dataset.dw) });
    w.querySelector(".dw-x")?.before(maxButton(w.dataset.dw));
  }
  focusEl.addEventListener("click", (e) => { const k = e.target.closest("[data-dw-close]")?.dataset.dwClose; if (k) { if (docked()) deskStationClose(k); else zoomOut(); } });

  // A chat pane for the desk: the first two are in the page, the next made from the template and mounted as they are.
  function deskPane(p) {
    for (let i = 2; i <= p; i++) {
      if (focusEl.querySelector(`.o-pane[data-pane="${i}"]`)) continue;
      const el = document.createElement("div");
      el.className = "o-pane";
      el.dataset.pane = String(i);
      el.append($("oPaneTpl").content.cloneNode(true));
      focusEl.querySelector(`.o-pane[data-pane="${i - 1}"]`).after(el);
      undockButton(el);
      window.keplerMountChat(el, i);
    }
    const id = `chat-${p}`;
    if (!desk.has(id)) desk.add(id, focusEl.querySelector(`.o-pane[data-pane="${p}"] > .chat`), { handle: "header", min: [380, 280], home: () => homeOf(id) });
    return id;
  }
  const appear = (el) => { if (!reduce) el?.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 320, easing: "cubic-bezier(.3,.7,.2,1)" }); };
  // One came or went: the others take their share anew, the orbit makes room.
  function rearrange() { desk.fit(); drawCards(); drawAside(); relayout(); }
  // A light, a station, the host's word (hint: the pane it names): its window, on top. A session shows in one window.
  function deskZoom(meta, hint) {
    closeSheet();
    everything.close();
    arrange(false);
    if (meta.station) {
      const k = meta.station;
      if (!deskOpen.has(k)) { deskOpen.add(k); desk.show(k, true); rearrange(); appear(desk.el(k)); deskSave(); }
      if (!restoring) desk.front(k);
      return;
    }
    let p = hint ?? deskChats.indexOf(meta.key);
    if (p < 0) { p = deskChats.findIndex((k) => k == null); if (p < 0) p = deskChats.length; }
    const other = deskChats.indexOf(meta.key);
    if (other >= 0 && other !== p) deskChatClose(other);
    const id = deskPane(p);
    if (deskChats[p] !== meta.key) {
      deskChats[p] = meta.key;
      focusChat(meta, p);
      desk.show(id, true);
      rearrange();
      appear(desk.el(id));
      deskSave();
    }
    if (restoring) return;
    desk.front(id);
    setTimeout(() => window.keplerChats?.[p]?.focus(), 50);
  }
  function deskChatClose(p) {
    if (deskChats[p] == null) return;
    deskChats[p] = null;
    while (deskChats.length && deskChats[deskChats.length - 1] == null) deskChats.pop();
    window.keplerChats?.[p]?.endWalk(); // while its session still hears that it is quiet
    vscode.postMessage({ type: "orbit:release", pane: p });
    desk.show(`chat-${p}`, false);
    rearrange();
    deskSave();
  }
  function deskStationClose(k) {
    if (!deskOpen.delete(k)) return;
    leaveStation(k);
    desk.show(k, false);
    rearrange();
    deskSave();
  }
  // Esc in a window: its own first (the Backlog's form, a picture, a turn to stop), else the window closes; outside of one
  // the one on top does.
  function deskEscape(e) {
    const el = document.activeElement, k = el?.closest?.(".dw-win")?.dataset.dw, pane = el?.closest?.(".o-pane");
    if (k) {
      if (k === "teams" && window.keplerChat?.pictureOpen?.()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if ((k === "backlog" && backlog.escape()) || (k === "holodeck" && holoStation.escape()) || (k === "media" && mediaStation.escape()) || (k === "marketplace" && marketStation.escape()) || (k === "git" && gitStation.escape()) || pluginStations.get(k)?.inst?.escape?.()) return;
      deskStationClose(k);
      return;
    }
    const p = pane ? Number(pane.dataset.pane) : null;
    if (p != null && deskChats[p] != null) { if (!window.keplerChats?.[p]?.takesEscape()) { e.preventDefault(); deskChatClose(p); } return; }
    if (el && el !== document.body && !orbit.contains(el)) return; // in the line to talk to: that one's
    const top = desk.top(shownWindows());
    if (!top) return;
    e.preventDefault();
    if (top.startsWith("chat-")) deskChatClose(Number(top.slice(5))); else deskStationClose(top);
  }

  // Onto the desk (the stage grew, or the page loaded so): what the zoom showed is a window now.
  function deskEnter() {
    restored = true; // the desk opens what it kept itself
    const was = focusEl.hidden ? null : focused;
    focusEl.hidden = true;
    stage.classList.remove("zoomed");
    for (const k of STATIONS) focusEl.classList.remove(k);
    focused = null;
    save();
    desk.load(deskLayouts[deskMode()]);
    widgets.load(deskWidgets[deskMode()]);
    desk.enable(true);
    if (was && isStation(was)) { deskOpen.add(was); desk.show(was, true); }
    else if (was) { deskPane(0); deskChats[0] = was; desk.show("chat-0", true); } // its pane is bound to it already
    deskRestore();
  }
  // From one desk to the other (the window moved to the other screen): the windows open stay open, each where that desk
  // has it.
  function deskSwitch(was) {
    deskLayouts[was] = desk.rects();
    deskWidgets[was] = widgets.layout();
    desk.enable(false);
    desk.load(deskLayouts[deskMode()]);
    widgets.load(deskWidgets[deskMode()]);
    desk.enable(true);
  }
  // Off it: the first chat stays open as the zoom; the other chats and the stations close (the layout kept stays).
  function deskLeave(was) {
    deskLayouts[was] = desk.rects();
    deskWidgets[was] = widgets.layout();
    if (widgets.arranging) { widgets.arrange(false); drawBar(); }
    const first = deskChats[0] ?? null;
    deskChats.forEach((k, p) => { if (k != null && p > 0) { window.keplerChats?.[p]?.endWalk(); vscode.postMessage({ type: "orbit:release", pane: p }); } desk.show(`chat-${p}`, false); });
    for (const k of deskOpen) { leaveStation(k); desk.show(k, false); }
    deskChats = [];
    deskOpen.clear();
    desk.enable(false);
    const s = first && byKey(first);
    if (s) zoomIn(metaOf(s));
  }
  // What the kept layout had open: a station once its data is there, a chat once the sessions are known — in its own
  // pane, and only while its session runs. Each where it was, none brought to the front over the others.
  function deskRestore() {
    const w = deskWant;
    if (!docked() || !w) return;
    restoring = true;
    try {
      for (const k of [...w.open]) {
        if (deskOpen.has(k)) { w.open.delete(k); continue; }
        if (!(k === "knowledge" || k === "research" || k === "settings" || (k === "holodeck" && !device && on("holodeck")) || (k === "git" && !device) || (k === "marketplace" && !device) || pluginStations.has(k) || (k === "media" && !device) || (k === "news" && newsOn()) || (k === "teams" && teamsChats.length) || (k === "backlog" && blOn) || (k === "oncall" && oncallO))) continue;
        w.open.delete(k);
        ({ teams: () => zoomTeams(teamsSel), backlog: () => zoomBacklog(), oncall: () => zoomOncall(), knowledge: () => zoomKnowledge(), research: () => zoomResearch(), news: () => zoomNews(), settings: () => zoomSettings(), holodeck: () => zoomHolodeck(), git: () => zoomGit(), media: () => zoomMedia(), marketplace: () => zoomMarket() })[k]?.() ?? zoomPluginStation(k);
      }
      // Only into panes that are mounted: media/session.js loads after this script, and a pane's first word lets go of the
      // session it follows — a chat opened before it stood at "Connecting" for good.
      if (w.chats && sessionsIn && window.keplerChats) {
        const chats = w.chats;
        w.chats = null;
        chats.forEach((key, p) => { const s = key && byKey(key); if (s?.kind === "kepler" && !deskChats.includes(key)) deskZoom(metaOf(s), p); });
      }
    } finally {
      restoring = false;
    }
    if (!w.open.size && !w.chats) deskWant = null;
  }
  // The layout to keep: where each window and each widget stands, the chats and stations open — what the kept one has still
  // to open counts as open. To Kepler only once the owner's came: the places a page took before it would overwrite the owner's.
  function deskState() {
    const chats = Array.from(deskChats, (k) => k ?? null);
    deskWant?.chats?.forEach((k, p) => { if (k && chats[p] == null && !chats.includes(k)) chats[p] = k; });
    const mode = deskMode();
    if (mode) { deskLayouts[mode] = desk.rects(); deskWidgets[mode] = widgets.layout(); }
    return {
      layouts: { cockpit: deskLayouts.cockpit ?? {}, desktop: deskLayouts.desktop ?? {} }, widgets: { cockpit: deskWidgets.cockpit ?? null, desktop: deskWidgets.desktop ?? null },
      chats: Array.from(chats, (k) => k ?? null), open: [...new Set([...deskOpen, ...(deskWant?.open ?? [])])],
    };
  }
  // ── who the page is of (orbit:server) and which plugins run (orbit:plugins) ──
  function serverHeard(m) {
    assistant = String(m.assistant ?? "").trim() || "the assistant";
    owner = m.owner ?? null;
    setUp = m.setUp !== false;
    window.keplerAssistantName = assistant; // media/session.js names it so too
    nameUi();
    settingsStation.identity({ assistant });
    drawSetup();
    drawAside();
    drawTouch();
    reportChrome();
    // Once after the setup, on the PC: the assistant introduces itself and gets to know the owner (unless done or skipped).
    if (setUp && !device && !introAsked) { introAsked = true; Promise.resolve(window.KeplerBoot?.over).then(() => intro.start({ auto: true })).catch((e) => console.warn("[intro]", e.message)); }
  }
  // The page's own words that name the assistant: data-name-text, -label, -placeholder with "{name}" in them.
  function nameUi() {
    for (const el of document.querySelectorAll("[data-name-text], [data-name-label], [data-name-placeholder]")) {
      if (el.dataset.nameText) el.textContent = el.dataset.nameText.replace("{name}", Who());
      if (el.dataset.nameLabel) el.setAttribute("aria-label", el.dataset.nameLabel.replace("{name}", Who()));
      if (el.dataset.namePlaceholder) el.placeholder = el.dataset.namePlaceholder.replace("{name}", Who());
    }
  }
  // The setup not finished (the server runs, but without a name, a model or keys): a card that leads to the wizard. On a
  // phone or tablet the whole page waits instead (the wizard runs only on the computer); the app hides its tabs then
  // (reportChrome's locked), and the page that loads after the setup's restart is the orbit.
  function drawSetup() {
    if (device) {
      let lock = $("oLock");
      if (setUp) { if (lock) lock.hidden = true; return; }
      if (!lock) {
        lock = Object.assign(document.createElement("div"), { id: "oLock", className: "o-lock" });
        lock.setAttribute("role", "alert");
        document.body.append(lock);
        // The app's own settings stay in reach (the server, pairing): the page's gear is under this.
        lock.addEventListener("click", (e) => { if (e.target.closest("[data-lock-settings]")) window.keplerApp?.settings(); });
      }
      setHTML(lock, `<div class="o-lock-card"><div class="o-lock-dot" aria-hidden="true"></div><h1>${esc(Who())} is being set up</h1><p>Finish the setup on your computer. This screen opens by itself once it is done.</p>${window.keplerApp ? '<button type="button" class="o-lock-settings" data-lock-settings>App settings</button>' : ""}</div>`);
      lock.hidden = false;
      return;
    }
    let el = $("oSetup");
    if (setUp) { if (el) el.hidden = true; return; }
    if (!el) {
      el = Object.assign(document.createElement("div"), { id: "oSetup", className: "o-signin o-setup" });
      el.setAttribute("role", "alert");
      document.querySelector(".o-pops").prepend(el);
      el.addEventListener("click", (e) => { if (e.target.closest("[data-setup]")) vscode.postMessage({ type: "orbit:openSetup" }); });
    }
    setHTML(el, `<div class="t">Finish the setup: the assistant needs your name, a model and its key before it can work.</div><button type="button" class="go" data-setup>Finish the setup</button>`);
    el.hidden = false;
  }
  function pluginsHeard(list) {
    plugOn.clear();
    pluginList = list;
    for (const p of list) if (p.state === "active") plugOn.add(p.id);
    settingsStation.plugins(list);
    marketStation.plugins(list);
    marketNeeds = marketStation.needs();
    themesDeclared = list.filter((p) => p.state === "active").flatMap((p) => (p.themes ?? []).map((t) => ({ key: `${p.id}/${t.id}`, title: t.title })));
    drawTheme();
    if (!on("holodeck") && stationOpen("holodeck")) { if (docked()) deskStationClose("holodeck"); else zoomOut(); }
    drawAside();
    deskRestore();
  }

  // ── themes: the light, the colours and what lies behind the orbit — the page's own ones or a plugin's (its manifest's
  // themes, its look by KeplerOrbit.registerTheme). One for every client, kept by the host (orbit:theme); picked in
  // Settings › General (media/settings.js themeSection). A theme is a set of the variables orbit.html names (the light, the
  // sky, a pane's glass …), and may draw into the sky. Kepler stays in the middle and takes the light on. A theme this page
  // cannot show (its plugin off, or switched on after the page loaded its scripts) leaves the usual light. ──
  const LIGHTS = {
    night: { title: "Night", vars: {} },
    ember: { title: "Ember", vars: { "--space": "#0A0605", "--light": "255,158,92", "--pale": "255,226,200", "--deep": "150,66,28", "--glass": "130,70,44", "--glass-low": "46,24,18", "--rim": "255,190,150", "--meet": "255,172,196", "--call": "255,214,120", "--go": "linear-gradient(180deg, #FFF3E8, #FFC79B)", "--ice": "#FFB98A", "--ice-hi": "#FFE0C8", "--ice-soft": "rgba(255,158,92,.12)", "--ice-edge": "rgba(255,190,150,.34)", "--on-ice": "#200E05", "--kepler-filter": "hue-rotate(178deg) saturate(.92) brightness(1.06)" } },
    moss: { title: "Moss", vars: { "--space": "#040907", "--light": "104,224,178", "--pale": "206,250,230", "--deep": "24,112,84", "--glass": "34,104,84", "--glass-low": "12,38,32", "--rim": "140,236,204", "--meet": "186,206,255", "--go": "linear-gradient(180deg, #ECFFF7, #A2EFCF)", "--ice": "#7FE3BE", "--ice-hi": "#CFFBE8", "--ice-soft": "rgba(104,224,178,.12)", "--ice-edge": "rgba(140,236,204,.32)", "--on-ice": "#04150F", "--kepler-filter": "hue-rotate(-52deg) saturate(.86)" } },
    moon: { title: "Moon", vars: { "--space": "#08090B", "--light": "206,216,230", "--pale": "240,244,250", "--deep": "84,96,116", "--glass": "92,104,122", "--glass-low": "26,30,38", "--rim": "200,212,228", "--meet": "214,200,240", "--go": "linear-gradient(180deg, #FFFFFF, #CFD7E1)", "--ice": "#CBD6E4", "--ice-hi": "#F0F4FA", "--ice-soft": "rgba(206,216,230,.11)", "--ice-edge": "rgba(200,212,228,.32)", "--on-ice": "#12161C", "--kepler-filter": "saturate(.16) brightness(1.14)" } },
  };
  const themeLooks = new Map(); // "<plugin>/<theme>" → { vars, apply }
  const themeStarts = new Map(); // "<plugin>/<theme>" → what the start sequence shows for it, or null
  let themesDeclared = [], themeKept = "night", themeShown = { key: "night", undo: null };
  // What Settings lists: the page's own and every running plugin's themes, ready once this page has their look.
  const themeChoice = () => ({
    shown: themeShown.key,
    list: [...Object.entries(LIGHTS).map(([key, l]) => ({ key, title: l.title, ready: true })), ...themesDeclared.map((t) => ({ ...t, ready: themeLooks.has(t.key) }))],
  });
  const lookOf = (key) => LIGHTS[key] ?? (themesDeclared.some((t) => t.key === key) ? themeLooks.get(key) : null) ?? null;
  function drawTheme() {
    const want = lookOf(themeKept) ? themeKept : "night";
    if (want === themeShown.key) { settingsStation.render(); return; }
    const stood = new Set(stage.children);
    try { themeShown.undo?.(); } catch (e) { console.error(`[theme ${themeShown.key}] taking it off: ${e.stack ?? e.message}`); }
    const root = document.documentElement, put = ({ vars = {}, apply = null }) => {
      for (const [k, v] of Object.entries(vars)) { if (!k.startsWith("--")) throw new Error(`a theme sets variables ("--light"), not "${k}"`); root.style.setProperty(k, v); }
      const undo = apply?.({ stage, sky: $("oSky") });
      if (apply && typeof undo !== "function") throw new Error("apply() must return a function that takes the theme off again");
      return () => { for (const k of Object.keys(vars)) root.style.removeProperty(k); undo?.(); };
    };
    themeShown = { key: "night", undo: null };
    delete stage.dataset.theme;
    if (want !== "night") {
      stage.dataset.theme = want;
      try { themeShown = { key: want, undo: put(lookOf(want)) }; } catch (e) {
        delete stage.dataset.theme;
        for (const k of Object.keys(lookOf(want).vars ?? {})) root.style.removeProperty(k);
        for (const el of [...stage.children]) if (!stood.has(el)) el.remove(); // what it had put there before it failed
        console.error(`[theme ${want}] ${e.stack ?? e.message}`);
        akNote(`The theme ${want} does not work on this orbit: ${e.message}`);
      }
    }
    settingsStation.render();
  }

  // ── KeplerOrbit: the plugins' UI in the orbit (a plugin's ui.scripts, inlined after this script). A widget is a section
  // of the column (on the desk a window of its own); a station a pane with a rail button (on the desk a window). The
  // plugin's server side answers with ctx.orbit.on(msg, handler); ctx.orbit.broadcast(msg, data) reaches on(). ──
  const PLUGIN_ID = /^[a-z][a-z0-9-]{1,39}$/, PART_ID = /^[\w-]{1,64}$/;
  const keyOf = (plugin, id, what) => {
    if (!PLUGIN_ID.test(String(plugin ?? ""))) throw new Error(`KeplerOrbit.${what}: "plugin" must be the plugin's id`);
    if (!PART_ID.test(String(id ?? ""))) throw new Error(`KeplerOrbit.${what}: "id" must be letters, digits, - or _`);
    return `plugin:${plugin}:${id}`;
  };
  let pluginRid = 0;
  const pluginWaits = new Map();     // request id → { resolve, reject, timer }
  const pluginListeners = new Map(); // "<plugin>:<msg>" → Set(fn)
  function pluginReply(m) {
    const w = pluginWaits.get(m.rid);
    if (!w) return;
    pluginWaits.delete(m.rid);
    clearTimeout(w.timer);
    if (m.ok) w.resolve(m.data ?? null); else w.reject(new Error(m.error ?? "the plugin did not answer"));
  }
  function pluginEvent(m) {
    for (const fn of pluginListeners.get(`${m.plugin}:${m.msg}`) ?? []) {
      try { fn(m.data ?? null); } catch (e) { console.error(`[plugin:${m.plugin}] ${m.msg}: ${e.stack ?? e.message}`); }
    }
  }
  function pluginSend(plugin, msg, data) {
    return new Promise((resolve, reject) => {
      const rid = ++pluginRid;
      const timer = setTimeout(() => { pluginWaits.delete(rid); reject(new Error(`${plugin}: no answer to "${msg}" within 2 min`)); }, 120_000);
      pluginWaits.set(rid, { resolve, reject, timer });
      vscode.postMessage({ type: "plugin", plugin, msg, data: data ?? null, rid });
    });
  }
  function pluginOn(plugin, msg, fn) {
    if (typeof fn !== "function") throw new Error("KeplerOrbit.on needs a function");
    const k = `${plugin}:${msg}`;
    if (!pluginListeners.has(k)) pluginListeners.set(k, new Set());
    pluginListeners.get(k).add(fn);
    return () => pluginListeners.get(k)?.delete(fn);
  }
  // A plugin's station shown: mounted on its first opening, drawn again on each. at: "busy" where it is at work.
  function zoomPluginStation(k, from, at = null) {
    const st = pluginStations.get(k);
    if (!st) return;
    if (!st.inst) {
      const api = {
        plugin: st.plugin,
        send: (msg, data) => pluginSend(st.plugin, msg, data),
        on: (msg, fn) => pluginOn(st.plugin, msg, fn),
        active: () => stationOpen(k),
        who: () => many.name() ?? Who(),
        close: () => { if (docked()) deskStationClose(k); else if (focused === k) zoomOut(); },
      };
      try { st.inst = st.mount(st.root, api) ?? {}; } catch (e) {
        console.error(`[plugin:${st.plugin}] station ${st.id}: ${e.stack ?? e.message}`);
        st.inst = {};
        st.root.innerHTML = `<p class="j-hint">This station failed to start: ${esc(e.message)}</p>`;
      }
    }
    restored = true; // opened before the sessions' first list: what the page kept from before no longer counts
    zoomIn({ key: k, station: k }, from);
    st.inst.render?.(at);
  }
  // A plugin's line in the top bar (KeplerOrbit.registerBar): each its own HTML, shown while it has some.
  const pluginBars = new Map(); // "plugin:<plugin>:<id>" → { plugin, id, render, events, state }
  function drawBars() {
    const box = $("oPBar");
    if (!box) return;
    const parts = [];
    for (const [k, b] of pluginBars) {
      let html = "";
      try { html = b.render(b.state) ?? ""; } catch (e) { console.error(`[plugin:${b.plugin}] bar ${b.id}: ${e.stack ?? e.message}`); }
      if (html) parts.push(`<span class="o-pb" data-pb="${esc(k)}">${html}</span>`);
    }
    box.innerHTML = parts.join("");
    box.hidden = !parts.length;
  }
  // The owner's question from a plugin, in the assistant's bar: unfolded, written in, sent.
  function pluginAsk(text) {
    const t = String(text ?? "").trim();
    if (!t) return;
    akFold(true);
    akMsg.value = t;
    akSend();
  }
  // What a plugin widget's or bar line's user does (its events: click, input, change, keydown — each (target, event)).
  for (const type of ["click", "input", "change", "keydown"]) {
    document.addEventListener(type, (e) => {
      const wb = e.target.closest?.("[data-pw]"), pb = !wb && e.target.closest?.("[data-pb]");
      const it = wb ? pluginWidgets.get(wb.dataset.pw) : pb ? pluginBars.get(pb.dataset.pb) : null, fn = it?.events?.[type];
      if (!fn) return;
      try { fn(e.target, e); } catch (err) { console.error(`[plugin:${it.plugin}] ${wb ? "widget" : "bar"} ${it.id} ${type}: ${err.stack ?? err.message}`); }
    });
  }
  window.KeplerOrbit = Object.freeze({
    send: (plugin, msg, data) => pluginSend(plugin, msg, data),
    on: (plugin, msg, fn) => pluginOn(plugin, msg, fn),
    // { plugin, id, title, render(state, { size }) → html, sizes?, events?, state? } → { state, set(patch), refresh() }. size:
    // "s", "m" or "l" (300 px wide, 104, 228 or 476 high, its title in it); sizes: the ones it has, all three by default. No
    // widget grows: what is more than its size scrolls. While render gives nothing the widget does not show.
    registerWidget({ plugin, id, title, render, sizes = ["s", "m", "l"], events = {}, state = {} }) {
      const k = keyOf(plugin, id, "registerWidget");
      if (typeof render !== "function") throw new Error("KeplerOrbit.registerWidget needs render(state, { size }) → html");
      if (!sizes.length || sizes.some((z) => !["s", "m", "l"].includes(z))) throw new Error('KeplerOrbit.registerWidget: sizes are "s", "m" and "l"');
      const w = { plugin, id, title: String(title ?? id), render, sizes, events, state };
      pluginWidgets.set(k, w);
      drawAside();
      return {
        get state() { return w.state; },
        set(patch) { Object.assign(w.state, patch); drawAside(); },
        refresh() { drawAside(); },
      };
    },
    // { plugin, id, render(state) → html, events?, state? } → { state, set(patch), refresh() }: a line of the plugin's own in
    // the orbit's top bar, shown while render gives some HTML.
    registerBar({ plugin, id, render, events = {}, state = {} }) {
      const k = keyOf(plugin, id, "registerBar");
      if (typeof render !== "function") throw new Error("KeplerOrbit.registerBar needs render(state) → html");
      const b = { plugin, id, render, events, state };
      pluginBars.set(k, b);
      drawBars();
      return {
        get state() { return b.state; },
        set(patch) { Object.assign(b.state, patch); drawBars(); },
        refresh() { drawBars(); },
      };
    },
    // The owner's question, written into the assistant's bar and sent (its thread unfolds).
    ask: (text) => pluginAsk(text),
    // A new session — { prompt, cwd, title? } — with the owner's last picks (model, effort, mode), opened as a chat.
    startSession: ({ prompt, cwd, title = null, files = [] } = {}) => vscode.postMessage({ type: "orbit:pluginSession", prompt: String(prompt ?? ""), cwd: cwd ?? null, title, files }),
    // A web address in the owner's browser (http and https only).
    open: (url) => { if (/^https?:\/\//.test(String(url ?? ""))) vscode.postMessage({ type: "orbit:openLink", url: String(url) }); },
    // { plugin, id, title, icon (an <svg>), wide?, group?, note?, mount(root, api) → { render?(at), escape?, close? }, touch?() } →
    // { open(), refresh() }. group: where Everything lists it — "people", "work", "know" or "around" (the default); note():
    // what it says beside its name there, a text or { text, hot } (hot: something waits there), or null. touch: on the phone, its
    // line in this Kepler's sheet — { title?, note?, button?, busy? }, busy a word under the Kepler's name while it is at work
    // (a tap on it renders at "busy") —, or null for none; refresh() asks both again.
    registerStation({ plugin, id, title, icon, wide = false, group = "around", note = null, mount, touch = null }) {
      const k = keyOf(plugin, id, "registerStation");
      if (typeof mount !== "function") throw new Error("KeplerOrbit.registerStation needs mount(root, api)");
      if (!["people", "work", "know", "around"].includes(group)) throw new Error(`KeplerOrbit.registerStation: "${group}" is no group (people, work, know, around)`);
      const name = String(title ?? id);
      const win = Object.assign(document.createElement("div"), { className: "dw-win" });
      win.dataset.dw = k;
      win.innerHTML = `<div class="dw-bar"><b>${esc(name)}</b><button type="button" class="dw-x" data-dw-close="${esc(k)}" title="Close (Esc)" aria-label="Close ${esc(name)}">×</button></div>`;
      const root = Object.assign(document.createElement("section"), { className: "o-pstation kit" });
      root.dataset.plugin = plugin;
      if (wide) root.dataset.wide = "";
      root.setAttribute("aria-label", name);
      win.append(root);
      focusEl.append(win);
      desk.add(k, win, { handle: ".dw-bar", min: [420, 260], home: () => homeOf(k) });
      win.querySelector(".dw-x").before(maxButton(k));
      pluginStations.set(k, { plugin, id, title: name, icon: String(icon ?? "").trim().startsWith("<svg") ? icon : PLUG_ICON, group, note, mount, touch, inst: null, win, root });
      drawAside();
      deskRestore();
      return { open: () => zoomPluginStation(k), refresh: () => { if (device) drawTouch(); drawAside(); } };
    },
    // { plugin, id, vars?, apply?({ stage, sky }) → undo(), start? }: the look of a theme the plugin's manifest lists
    // (themes). vars: the variables of orbit.html it sets ({ "--light": "255,158,92", … }, docs/plugins.md); apply: what it
    // draws into the sky behind the orbit. The stage carries data-theme="<plugin>/<id>" while it stands, for the plugin's
    // styles. start: what the start sequence shows (media/boot.js) — { colors: [cold, warm] as #rrggbb, points() → [[x, y, z], …] }.
    registerTheme({ plugin, id, vars = {}, apply = null, start = null }) {
      keyOf(plugin, id, "registerTheme");
      if (apply !== null && typeof apply !== "function") throw new Error("KeplerOrbit.registerTheme: apply must be a function ({ stage, sky }) → undo()");
      themeLooks.set(`${plugin}/${id}`, { vars, apply });
      themeStarts.set(`${plugin}/${id}`, start);
      drawTheme();
    },
  });
  function deskSave() {
    vscode.setState({ ...(vscode.getState() ?? {}), desk: deskState() });
    if (!deskHeardIt) return;
    clearTimeout(deskTimer);
    deskTimer = setTimeout(() => vscode.postMessage({ type: "orbit:deskSave", desk: deskState() }), 400);
  }
  // The widgets' places on their own: a page that only opened a window does not take back what another arranged. The other
  // pages of this desk take them over (orbit:widgets), but for one where the owner arranges, too.
  const PAGE = Math.random().toString(36).slice(2);
  let widgetsTimer = 0, widgetsMissed = null;
  function widgetsSave() {
    const mode = deskMode();
    if (!mode) return;
    deskWidgets[mode] = widgets.layout();
    widgetsMissed = null;
    if (!widgets.arranging) relayout(); // put by word: the rest makes room at once
    if (!deskHeardIt) return;
    clearTimeout(widgetsTimer);
    widgetsTimer = setTimeout(() => { widgetsTimer = 0; vscode.postMessage({ type: "orbit:widgetsSave", mode, widgets: deskWidgets[mode], by: PAGE }); }, 400);
  }
  function widgetsHeard({ mode, widgets: layout, by }) {
    if (by === PAGE) return;
    if (mode === deskMode() && (widgets.arranging || widgetsTimer)) { widgetsMissed = { mode, widgets: layout, by }; return; } // once done here, unless something was changed here since
    deskWidgets[mode] = layout;
    if (mode === deskMode()) { widgets.load(layout); if (visible) relayout(); }
  }
  function deskHeard(d) {
    deskHeardIt = true;
    if (d) {
      // Kept before the orbit had widgets of their own places (their layout is not there): its windows stood where that
      // orbit had room; here they begin where this one has it.
      if (d.widgets) { deskLayouts = { cockpit: d.layouts?.cockpit ?? null, desktop: d.layouts?.desktop ?? null }; deskWidgets = { cockpit: d.widgets.cockpit ?? null, desktop: d.widgets.desktop ?? null }; }
      if (deskMode()) { desk.load(deskLayouts[deskMode()]); widgets.load(deskWidgets[deskMode()]); }
      deskWant = { chats: d.chats ?? [], open: new Set(d.open ?? []) };
      drawAside();
      deskRestore();
    }
    deskSave();
  }

  stir();
  keplerNow();
  setInterval(times, 1000);
  new ResizeObserver(() => { relayout(); desk.fit(); drawDay(); keplerNow(); }).observe(stage);
  setInterval(() => { if (visible) drawDay(); }, 30_000); // "now" moves along the horizon, the countdown counts down
  // The list as the cache kept it, at once (keepSessions): Kepler's own replaces it as it comes.
  const listKept = cache?.get("sessions");
  if (listKept) {
    takeSessions(listKept);
    stale = true;
    drawStale();
    listSyncStart();
    document.documentElement.classList.remove("t-loading");
    drawSessions(true);
  }
  if (!window.KeplerBoot) try { sessionStorage.setItem("orbit-seen", "1"); } catch { /* storage off */ } // open already when Kepler starts anew: no film over it
  // The first orbit after a start: Kepler comes up over it (media/boot.js) while it loads underneath.
  window.KeplerBoot?.start({
    figure: () => $("oCore"),
    look: (key) => { const v = lookOf(key)?.vars ?? {}; return { light: v["--light"] ?? "110,190,255", pale: v["--pale"] ?? "207,233,255", ...(themeStarts.get(key) ?? {}) }; },
    sessions: () => (sessionsIn ? { all: sessions.length, need: sessions.filter((s) => s.kind !== "ask" && ringOf(s) === 0).length } : null),
    today: () => (cockpit ? (cockpit.today ?? []).filter((m) => !m.isAllDay).length : null),
  });
  vscode.postMessage({ type: "orbit:ready" });
  if (!device) vscode.postMessage({ type: "orbit:systemWanted" }); // the System widget, on the PC only
  vscode.postMessage({ type: "orbit:researchList" }); // the Research widget's last questions
  if (!device) vscode.postMessage({ type: "orbit:holoList" }); // the Holodeck widget's last holograms
  vscode.postMessage({ type: "orbit:newsRead" }); // the News widget's edition
  vscode.postMessage({ type: "orbit:spotifyRead" }); // the Music widget's player
})();
